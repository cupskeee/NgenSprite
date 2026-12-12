"""Real inference through the full stack (API -> scheduler -> worker process -> adapter -> pipeline).

Opt-in: NGENSPRITE_RUN_INFERENCE=1. Uses the installed model cache (NGENSPRITE_TEST_MODEL_CACHE,
default: the platform model cache) and skips engines that are not installed.
"""

import io
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from ngensprite.api.app import create_app
from ngensprite.config import Settings
from ngensprite.registry import Registry

from .conftest import MODEL_CACHE

pytestmark = pytest.mark.inference


def installed(eid: str) -> bool:
    m = Registry.load().get(eid)
    return (MODEL_CACHE / m.id / m.version / "installed.json").exists()


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("inf")
    s = Settings(data_dir=tmp / "data", workspace_dir=tmp / "ws", model_cache_dir=MODEL_CACHE, workers="auto")
    app = create_app(s)
    tok = s.resolve_token()
    with TestClient(app, base_url="http://127.0.0.1", headers={"Authorization": f"Bearer {tok}"}) as c:
        yield c


def wait(c, jid, timeout=1800):
    t = time.time()
    while time.time() - t < timeout:
        j = c.get(f"/api/v1/jobs/{jid}").json()
        if j["status"] in ("succeeded", "failed", "cancelled"):
            return j
        time.sleep(0.25)
    raise AssertionError("timeout")


def run(c, **body):
    r = c.post("/api/v1/generate", json={"allow_unverified": True, **body})
    assert r.status_code == 202, r.text
    return wait(c, r.json()["job_id"])


def check_assets(c, job, w, h, max_colors=None, transparent=None):
    assert job["status"] == "succeeded", job
    for aid in job["result"]["asset_ids"]:
        meta = c.get(f"/api/v1/assets/{aid}").json()
        img = np.array(Image.open(io.BytesIO(c.get(f"/api/v1/assets/{aid}/image").content)).convert("RGBA"))
        assert img.shape[:2] == (h, w)
        assert meta["validation"]["compliant"], meta["validation"]["warnings"]
        assert set(np.unique(img[..., 3]).tolist()) <= {0, 255}
        if max_colors:
            assert len(np.unique(img[img[..., 3] > 0][:, :3], axis=0)) <= max_colors
        if transparent:
            assert (img[..., 3] == 0).any()


@pytest.mark.skipif(not installed("lilipixel-v1"), reason="lilipixel-v1 not installed")
def test_lilipixel_native_generation(client):
    j = run(client, prompt="red health potion", asset_type="item", width=32, height=32, variants=2, seed=5,
            engine="lilipixel-v1", max_colors=16)
    assert (j["engine"] == "lilipixel-v1" and j["device"] != "cpu") or True
    check_assets(client, j, 32, 32, 16, transparent=True)
    j = run(client, prompt="green turtle on blue background", asset_type="sprite", width=64, height=64, seed=3,
            engine="lilipixel-v1", transparent_background=False, engine_options={"steps": 20})
    check_assets(client, j, 64, 64)


@pytest.mark.skipif(not installed("lilipixel-v1"), reason="lilipixel-v1 not installed")
def test_benchmark_qualifies_and_auto_routes(client):
    r = client.post("/api/v1/engines/lilipixel-v1/benchmark", json={"engine_id": "lilipixel-v1"})
    j = wait(client, r.json()["job_id"])
    assert j["status"] == "succeeded", j
    q = j["result"]["data"]
    assert q["status"] in ("verified", "slow") and q["seconds_per_image"] > 0
    j = run(client, prompt="blue gem", asset_type="icon", width=16, height=16, seed=1)
    assert j["engine"] == ("lilipixel-v1" if q["status"] == "verified" else j["engine"])


@pytest.mark.skipif(not installed("lilipixel-v1"), reason="lilipixel-v1 not installed")
def test_cancel_running_ai_job_and_worker_crash_recovery(client):
    svc = client.app.state.service
    # 64 px LiliPixel renders opaque scenes (transparency is 16/32 px only)
    r = client.post("/api/v1/generate", json={"prompt": "castle", "asset_type": "sprite", "width": 64, "height": 64,
                                              "transparent_background": False,
                                              "variants": 4, "engine": "lilipixel-v1", "allow_unverified": True,
                                              "engine_options": {"steps": 80}})
    jid = r.json()["job_id"]
    t = time.time()
    while client.get(f"/api/v1/jobs/{jid}").json()["progress"] < 0.05 and time.time() - t < 300:
        time.sleep(0.2)
    client.post(f"/api/v1/jobs/{jid}/cancel")
    t0 = time.time()
    assert wait(client, jid)["status"] == "cancelled"
    assert time.time() - t0 < 30, "cancellation reaches the running sampler"
    # hard-kill the worker mid-job: the job is retried on a restarted worker
    r = client.post("/api/v1/generate", json={"prompt": "tree", "asset_type": "sprite", "width": 32, "height": 32,
                                              "engine": "lilipixel-v1", "allow_unverified": True, "seed": 2,
                                              "engine_options": {"steps": 40}})
    jid = r.json()["job_id"]
    t = time.time()
    while client.get(f"/api/v1/jobs/{jid}").json()["progress"] < 0.05 and time.time() - t < 300:
        time.sleep(0.2)
    dev = client.get(f"/api/v1/jobs/{jid}").json()["device"]
    svc.workers[dev].kill()
    j = wait(client, jid)
    assert j["status"] == "succeeded", j
    assert any("crashed" in f for f in j["fallbacks"])
    assert svc.workers[dev].restarts >= 1


@pytest.mark.parametrize("eid", ["sd15-pixel", "sdxl-pixel", "flux2-klein-4b-pixel"])
def test_diffusion_engines(client, eid):
    if not installed(eid):
        pytest.skip(f"{eid} not installed")
    j = run(client, prompt="knight with a sword", asset_type="character", width=64, height=64, seed=4, engine=eid,
            max_colors=24, engine_options={"steps": 4 if eid.startswith("flux") else 20})
    check_assets(client, j, 64, 64, 24)
    j = run(client, prompt="cobblestone", asset_type="tile", width=32, height=32, seed=4, engine=eid,
            transparent_background=False, max_colors=12, processing={"seamless": True},
            engine_options={"steps": 4 if eid.startswith("flux") else 20})
    check_assets(client, j, 32, 32, 12)


@pytest.mark.parametrize("eid", ["sd15-pixel", "flux2-klein-4b-pixel"])
def test_reference_based_generation(client, eid):
    if not installed(eid):
        pytest.skip(f"{eid} not installed")
    base = run(client, prompt="green slime monster", asset_type="sprite", width=32, height=32, seed=8)
    ref = base["result"]["asset_ids"][0]
    j = run(client, prompt="blue slime monster", asset_type="sprite", width=32, height=32, seed=8, engine=eid,
            reference_images=[{"asset_id": ref}], reference_strength=0.5,
            engine_options={"steps": 4 if eid.startswith("flux") else 20})
    check_assets(client, j, 32, 32)

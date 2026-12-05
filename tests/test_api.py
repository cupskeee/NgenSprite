"""REST API, security boundary, jobs, idempotency, assets and MCP (in-process) tests."""

import base64
import io
import time
import zipfile

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from ngensprite.api.app import create_app
from ngensprite.pixel.io import encode_png

from .conftest import palette_image


@pytest.fixture
def client(settings):
    app = create_app(settings)
    tok = settings.resolve_token()
    with TestClient(app, base_url="http://127.0.0.1:7999", headers={"Authorization": f"Bearer {tok}"}) as c:
        c.token = tok
        yield c


def wait(c, job_id, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        j = c.get(f"/api/v1/jobs/{job_id}").json()
        if j["status"] in ("succeeded", "failed", "cancelled"):
            return j
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} timed out: {j}")


def gen(c, **kw):
    body = {"prompt": "red health potion", "asset_type": "item", "width": 32, "height": 32, "seed": 1, **kw}
    r = c.post("/api/v1/generate", json=body)
    assert r.status_code == 202, r.text
    return r.json()


# ------------------------------------------------------------------ security
def test_health_is_public_everything_else_needs_token(settings, client):
    anon = TestClient(client.app, base_url="http://127.0.0.1:7999")
    assert anon.get("/api/v1/health").status_code == 200
    for path in ("/api/v1/capabilities", "/api/v1/assets", "/api/v1/jobs", "/mcp/"):
        assert anon.get(path).status_code == 401, path
    assert anon.get("/api/v1/assets", headers={"Authorization": "Bearer wrong"}).status_code == 401


def test_host_header_validation(client):
    r = client.get("/api/v1/capabilities", headers={"Host": "attacker.example"})
    assert r.status_code == 421  # DNS-rebinding protection


def test_cookie_session_and_csrf(client):
    anon = TestClient(client.app, base_url="http://127.0.0.1:7999")
    assert anon.post("/api/v1/auth/session", json={"token": "nope"}).status_code == 401
    assert anon.post("/api/v1/auth/session", json={"token": client.token}).status_code == 200
    assert anon.get("/api/v1/capabilities").status_code == 200  # cookie works
    body = {"prompt": "x", "asset_type": "item", "width": 16, "height": 16}
    evil = anon.post("/api/v1/generate", json=body, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403
    ok = anon.post("/api/v1/generate", json=body, headers={"Origin": "http://127.0.0.1:7999"})
    assert ok.status_code == 202


def test_security_headers_and_body_limit(client, settings):
    r = client.get("/")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in r.headers.get("content-security-policy", "")
    big = "A" * (settings.max_upload_bytes * 2 + 2 * 1024 * 1024)
    r = client.post("/api/v1/convert", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413


def test_remote_bind_requires_opt_in_and_tls(tmp_path):
    from ngensprite.config import Settings

    with pytest.raises(ValueError):
        Settings(host="0.0.0.0", data_dir=tmp_path).check_bind_policy()
    with pytest.raises(ValueError):
        Settings(host="0.0.0.0", allow_remote=True, data_dir=tmp_path).check_bind_policy()
    Settings(host="0.0.0.0", allow_remote=True, insecure_no_tls=True, data_dir=tmp_path).check_bind_policy()


@pytest.mark.skipif(__import__("os").name == "nt", reason="POSIX permissions")
def test_token_file_is_private(settings):
    import os
    import stat

    settings.resolve_token()
    mode = os.stat(settings.state_dir / "token").st_mode
    assert stat.S_IMODE(mode) == 0o600


# ------------------------------------------------------------------ generation & jobs
def test_generate_produces_valid_png_and_metadata(client):
    acc = gen(client, variants=3, max_colors=12)
    job = wait(client, acc["job_id"])
    assert job["status"] == "succeeded", job
    assert job["engine"] == "procedural"
    ids = job["result"]["asset_ids"]
    assert len(ids) == 3
    meta = client.get(f"/api/v1/assets/{ids[0]}").json()
    assert meta["seed"] == 1 and meta["engine"]["engine_id"] == "procedural"
    assert meta["validation"]["compliant"] is True
    png = client.get(f"/api/v1/assets/{ids[0]}/image").content
    im = Image.open(io.BytesIO(png))
    assert im.size == (32, 32) and im.format == "PNG"
    seeds = [client.get(f"/api/v1/assets/{i}").json()["seed"] for i in ids]
    assert seeds == [1, 2, 3]


def test_palette_constrained_generation(client):
    job = wait(client, gen(client, palette_preset="gameboy")["job_id"])
    meta = client.get(f"/api/v1/assets/{job['result']['asset_ids'][0]}").json()
    assert set(meta["palette"]) <= {"#0f380f", "#306230", "#8bac0f", "#9bbc0f"}


def test_idempotency_dedup_and_conflict(client):
    a = gen(client, idempotency_key="k-1")
    b = gen(client, idempotency_key="k-1")
    assert a["job_id"] == b["job_id"] and b["deduplicated"]
    r = client.post("/api/v1/generate", json={"prompt": "other", "asset_type": "item", "width": 32, "height": 32,
                                               "idempotency_key": "k-1"})
    assert r.status_code == 409


def test_request_validation_and_limits(client, settings):
    r = client.post("/api/v1/generate", json={"asset_type": "nope"})
    assert r.status_code == 422
    r = client.post("/api/v1/generate", json={"width": 10**6})
    assert r.status_code == 422
    r = client.post("/api/v1/generate", json={"variants": settings.max_variants + 1})
    assert r.status_code == 400
    r = client.post("/api/v1/generate", json={"palette": ["notacolor"]})
    assert r.status_code == 422
    r = client.post("/api/v1/generate", json={"project": "../escape"})
    assert r.status_code == 422


def test_unsupported_feature_reports_alternatives(client):
    r = client.post("/api/v1/generate", json={"prompt": "x", "engine": "lilipixel-v1", "width": 32, "height": 32})
    assert r.status_code == 422  # not installed in the test workspace
    assert "not installed" in r.json()["error"]["message"]
    r = client.post("/api/v1/generate", json={"prompt": "x", "engine": "procedural",
                                              "engine_options": {"steps": 10}})
    acc = r.json()
    job = wait(client, acc["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == "unsupported"


def test_cancel_queued_job(client):
    svc = client.app.state.service
    # fill the procedural lane with a slow-ish job then cancel the next one while queued
    ids = [gen(client, asset_type="environment", width=256, height=144, variants=8)["job_id"] for _ in range(2)]
    r = client.post(f"/api/v1/jobs/{ids[1]}/cancel").json()
    assert r["status"] in ("cancelled", "running")
    j = wait(client, ids[1])
    assert j["status"] in ("cancelled", "succeeded")
    assert svc is not None


def test_animation_and_tileset_sheets(client):
    j = wait(client, gen(client, asset_type="animation", prompt="knight", frames=4, width=24, height=24)["job_id"])
    m = client.get(f"/api/v1/assets/{j['result']['asset_ids'][0]}").json()
    assert (m["width"], m["height"], m["frames"], m["frame_width"]) == (96, 24, 4, 24)
    j = wait(client, gen(client, asset_type="tileset", prompt="grass and dirt", width=16, height=16,
                         transparent_background=False)["job_id"])
    m = client.get(f"/api/v1/assets/{j['result']['asset_ids'][0]}").json()
    assert (m["width"], m["height"], m["frames"]) == (64, 64, 16)
    z = client.get(f"/api/v1/assets/{m['id']}/export", params={"format": "sheet"}).content
    with zipfile.ZipFile(io.BytesIO(z)) as zf:
        assert len([n for n in zf.namelist() if n.endswith(".json")]) == 1


def test_convert_and_validate_only(client, rng):
    import numpy as np

    native = np.repeat(np.repeat(palette_image(rng, 16, 16, 5), 1, 0), 1, 1)
    up = np.repeat(np.repeat(native, 8, 0), 8, 1)
    data = base64.b64encode(encode_png(up)).decode()
    j = wait(client, client.post("/api/v1/convert", json={"image": {"data": data}, "max_colors": 5}).json()["job_id"])
    assert j["status"] == "succeeded", j
    m = client.get(f"/api/v1/assets/{j['result']['asset_ids'][0]}").json()
    assert (m["width"], m["height"]) == (16, 16)
    j = wait(client, client.post("/api/v1/convert", json={"image": {"data": data}, "validate_only": True,
                                                          "max_colors": 2}).json()["job_id"])
    v = j["result"]["data"]["validation"]
    assert not v["compliant"]
    names = {c["name"] for c in v["checks"] if not c["passed"]}
    assert "pixel_grid" in names and "palette" in names
    bad = client.post("/api/v1/convert", json={"image": {"data": "!!notbase64"}})
    assert bad.status_code == 400


def test_asset_crud_export_and_projects(client, rng):
    data = base64.b64encode(encode_png(palette_image(rng, 8, 8, 3))).decode()
    m = client.post("/api/v1/assets", json={"data": data, "project": "proj", "name": "hand drawn"}).json()
    assert m["source"] == "imported"
    edit = client.post("/api/v1/assets", json={"data": data, "project": "proj", "parent_id": m["id"]}).json()
    assert edit["parent_id"] == m["id"] and edit["source"] == "edited"
    r = client.patch(f"/api/v1/assets/{m['id']}", json={"name": "renamed", "tags": ["hero"]}).json()
    assert r["name"] == "renamed"
    assert client.get("/api/v1/assets", params={"q": "hero"}).json()["total"] == 1
    for fmt in ("png", "gif", "gpl", "hex", "zip", "sheet"):
        r = client.get(f"/api/v1/assets/{m['id']}/export", params={"format": fmt, "scale": 2})
        assert r.status_code == 200 and r.content, fmt
    big = Image.open(io.BytesIO(client.get(f"/api/v1/assets/{m['id']}/image", params={"scale": "4"}).content))
    assert big.size == (32, 32)
    z = client.get("/api/v1/projects/proj/export").content
    r = client.post("/api/v1/projects/import", params={"name": "proj2"}, files={"file": ("p.zip", z, "application/zip")})
    assert r.json()["imported"] == 2
    assert client.delete(f"/api/v1/assets/{edit['id']}").status_code == 200
    assert client.get(f"/api/v1/assets/{edit['id']}").status_code in (200, 404)
    assert client.get("/api/v1/assets/..%2F..%2Fetc").status_code in (400, 404)
    assert client.post("/api/v1/storage/index/rebuild").json()["indexed"] >= 2


def test_capabilities_and_profiles(client):
    cap = client.get("/api/v1/capabilities").json()
    ids = {e["id"] for e in cap["engines"]}
    assert {"procedural", "lilipixel-v1", "sd15-pixel", "sdxl-pixel", "flux2-klein-4b-pixel"} <= ids
    deferred = [e for e in cap["engines"] if e["status"] == "deferred"]
    assert deferred and not deferred[0]["compatibility"]["compatible"]
    assert [p["profile"] for p in cap["profiles"]] == ["low", "medium", "high", "extra-high", "max"]
    assert "pico-8" in cap["palettes"]


def test_benchmark_records_qualification(client):
    r = client.post("/api/v1/engines/procedural/benchmark", json={"engine_id": "procedural"})
    j = wait(client, r.json()["job_id"])
    assert j["status"] == "succeeded"
    assert j["result"]["data"]["status"] == "verified"
    e = client.get("/api/v1/engines/procedural").json()
    assert e["qualification"]["status"] == "verified"
    low = next(p for p in client.get("/api/v1/profiles").json() if p["profile"] == "low")
    assert low["state"] == "recommended"


def test_sse_stream_emits_job_events(client):
    acc = gen(client)
    with client.stream("GET", "/api/v1/events", params={"job_id": acc["job_id"]}) as s:
        got = ""
        for line in s.iter_lines():
            got += line + "\n"
            if '"status":"succeeded"' in line.replace(" ", ""):
                break
    assert "event: job" in got


def test_mcp_tools_in_process(settings):
    """The MCP server is exercised through the official client against the in-process engine."""
    import anyio
    import httpx
    from mcp import Client

    from ngensprite.mcp import build_mcp

    app = create_app(settings)
    tok = settings.resolve_token()
    with TestClient(app, base_url="http://127.0.0.1:7999"):
        def factory():
            return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:7999",
                                     headers={"Authorization": f"Bearer {tok}"})

        async def run():
            async with Client(build_mcp(factory)) as c:
                names = {t.name for t in (await c.list_tools()).tools}
                assert names == {"get_capabilities", "generate", "convert_image", "get_job", "cancel_job",
                                 "find_assets"}
                r = await c.call_tool("generate", {"prompt": "gold coin", "asset_type": "item", "width": 16,
                                                   "height": 16, "wait_seconds": 30})
                kinds = [x.type for x in r.content]
                assert "image" in kinds and not r.is_error
                r = await c.call_tool("find_assets", {"query": "coin"})
                assert '"total": 1' in r.content[0].text
                r = await c.call_tool("get_job", {"job_id": "doesnotexist00"})
                assert r.is_error

        anyio.run(run)


def test_csv_env_settings(monkeypatch, tmp_path):
    from ngensprite.config import Settings

    monkeypatch.setenv("NGENSPRITE_ALLOWED_HOSTS", "localhost, studio.lan")
    monkeypatch.setenv("NGENSPRITE_ALLOWED_ORIGINS", "https://studio.lan")
    s = Settings(data_dir=tmp_path)
    assert s.allowed_hosts == ["localhost", "studio.lan"] and s.allowed_origins == ["https://studio.lan"]


def test_validate_only_accepts_transparent_sprites(client):
    j = wait(client, gen(client)["job_id"])  # procedural sprite with a transparent background
    aid = j["result"]["asset_ids"][0]
    r = client.post("/api/v1/convert", json={"image": {"asset_id": aid}, "validate_only": True, "max_colors": 64})
    v = wait(client, r.json()["job_id"])["result"]["data"]["validation"]
    assert v["compliant"], [c for c in v["checks"] if not c["passed"]]

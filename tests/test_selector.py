"""Hardware compatibility, qualification-driven profiles and engine routing (synthetic hardware)."""

from datetime import UTC, datetime

import pytest

from ngensprite.engines.base import EngineError, Unsupported
from ngensprite.hardware import Qualification, QualificationStore, assign_profiles, classify, compatibility
from ngensprite.registry import Registry
from ngensprite.schemas import GenerateRequest
from ngensprite.selector import Selector

GB = 1024**3


def hw(devices, system="Linux", torch=True):
    return {"os": {"system": system}, "torch": {"installed": torch, "devices": devices}}


CUDA_24 = {"id": "cuda:0", "backend": "cuda", "memory_total_bytes": 24 * GB, "unified_memory": False,
           "precisions": ["fp32", "fp16", "bf16"], "bench": {"ok": True}}
CUDA_8 = {**CUDA_24, "memory_total_bytes": 8 * GB}
MPS_16 = {"id": "mps", "backend": "mps", "memory_total_bytes": 16 * GB, "unified_memory": True,
          "precisions": ["fp32", "fp16", "bf16"], "bench": {"ok": True}}
CPU = {"id": "cpu", "backend": "cpu", "memory_total_bytes": 16 * GB, "unified_memory": True,
       "precisions": ["fp32", "bf16"], "bench": {"ok": True}}
BROKEN_GPU = {**CUDA_24, "bench": {"ok": False, "error": "driver"}}


@pytest.fixture
def reg():
    return Registry.load()


def q(store, eid, status, device="cuda:0", spi=2.0, variant="fp16"):
    store.put(Qualification(engine_id=eid, engine_version="1.0.0", variant=variant, device=device, status=status,
                            measured_at=datetime.now(UTC), seconds_per_image=spi))


def test_compatibility_memory_backend_storage(reg):
    sdxl = reg.get("sdxl-pixel")
    assert compatibility(sdxl, hw([CUDA_24, CPU]), 100 * GB, False).compatible
    small = compatibility(sdxl, hw([CUDA_8]), 100 * GB, False)
    assert small.variant == "fp16-offload" and small.compatible  # offload variant fits 8 GB, full fp16 does not
    flux = compatibility(reg.get("flux2-klein-4b-pixel"), hw([MPS_16]), 100 * GB, False)
    assert not flux.compatible and "needs" in flux.reasons[0]
    nostore = compatibility(sdxl, hw([CUDA_24]), 1 * GB, False)
    assert not nostore.compatible and any("storage" in r for r in nostore.reasons)
    notorch = compatibility(sdxl, hw([], torch=False), 100 * GB, False)
    assert not notorch.compatible and "PyTorch" in notorch.reasons[0]


def test_failed_backend_falls_back_to_cpu(reg):
    c = compatibility(reg.get("lilipixel-v1"), hw([BROKEN_GPU, CPU]), 100 * GB, False)
    assert c.compatible and c.device == "cpu" and c.variant == "fp32"


def test_deferred_engine_never_compatible(reg):
    assert not compatibility(reg.get("blender-animation"), hw([CUDA_24]), 100 * GB, True).compatible


def test_classify():
    assert classify(2.0, True, None) == "verified"
    assert classify(120.0, True, None) == "slow"
    assert classify(2.0, False, None) == "failed"
    assert classify(None, True, "boom") == "failed"


def test_profiles_follow_measurements(reg, tmp_path):
    store = QualificationStore(tmp_path / "q.json")
    q(store, "procedural", "verified", device="cpu", spi=0.01, variant="cpu")
    prof = {p["profile"]: p for p in assign_profiles(reg, store, set())}
    assert prof["low"]["state"] == "recommended" and prof["low"]["default"]
    assert prof["high"]["state"] in ("unverified", "unavailable")
    q(store, "sdxl-pixel", "verified")
    prof = {p["profile"]: p for p in assign_profiles(reg, store, {"sdxl-pixel"})}
    assert prof["high"]["state"] == "recommended" and prof["high"]["default"]
    q(store, "sdxl-pixel", "slow", spi=200)
    store2 = QualificationStore(tmp_path / "q2.json")
    q(store2, "sdxl-pixel", "slow", spi=200)
    prof = {p["profile"]: p for p in assign_profiles(reg, store2, {"sdxl-pixel"})}
    assert prof["high"]["state"] == "slow"


def req(**kw):
    return GenerateRequest.model_validate({"prompt": "x", "asset_type": "sprite", "width": 32, "height": 32, **kw})


def test_routing_by_mode(reg, tmp_path):
    store = QualificationStore(tmp_path / "q.json")
    for eid, spi in (("lilipixel-v1", 3.0), ("sd15-pixel", 5.0), ("sdxl-pixel", 12.0), ("flux2-klein-4b-pixel", 20.0)):
        q(store, eid, "verified", spi=spi)
    sel = Selector(reg, store)
    machine = hw([CUDA_24, CPU])
    inst = {"lilipixel-v1", "sd15-pixel", "sdxl-pixel", "flux2-klein-4b-pixel"}
    assert sel.choose(req(), machine, inst).manifest.id == "lilipixel-v1"  # auto: small sprite
    # 64px transparent sprites are not routed to LiliPixel (its 64px mode is opaque)
    assert sel.choose(req(width=64, height=64), machine, inst).manifest.id != "lilipixel-v1"
    assert sel.choose(req(mode="fast"), machine, inst).manifest.id == "procedural"
    assert sel.choose(req(mode="quality"), machine, inst).manifest.id == "flux2-klein-4b-pixel"
    assert sel.choose(req(mode="precision"), machine, inst).manifest.id == "lilipixel-v1"
    ref = req(reference_images=[{"data": "AAAA"}])
    assert sel.choose(ref, machine, inst).manifest.id == "flux2-klein-4b-pixel"
    assert sel.choose(req(asset_type="tileset"), machine, inst).manifest.id == "procedural"
    assert sel.choose(req(asset_type="environment", width=160, height=90), machine, inst).manifest.id == \
        "flux2-klein-4b-pixel"
    # profile cap: user selected "medium" -> SDXL/FLUX excluded from automatic routing
    assert sel.choose(req(mode="quality"), machine, inst, profile="medium").manifest.id == "sd15-pixel"
    # custom mode requires an explicit engine
    with pytest.raises(EngineError):
        sel.choose(req(mode="custom"), machine, inst)


def test_unverified_needs_opt_in_and_reports(reg, tmp_path):
    store = QualificationStore(tmp_path / "q.json")
    sel = Selector(reg, store)
    machine = hw([CUDA_24])
    with pytest.raises(EngineError) as e:
        sel.choose(req(engine="sdxl-pixel"), machine, {"sdxl-pixel"})
    assert e.value.code == "unverified"
    c = sel.choose(req(engine="sdxl-pixel", allow_unverified=True), machine, {"sdxl-pixel"})
    assert c.notes and "untested" in c.notes[0]
    # without AI engines, auto falls back to procedural and says so
    c = sel.choose(req(), machine, set())
    assert c.manifest.id == "procedural" and c.notes


def test_explicit_engine_errors(reg, tmp_path):
    sel = Selector(reg, QualificationStore(tmp_path / "q.json"))
    with pytest.raises(EngineError):
        sel.choose(req(engine="nope"), hw([CPU]), set())
    with pytest.raises(EngineError):
        sel.choose(req(engine="blender-animation"), hw([CPU]), set())
    with pytest.raises(Unsupported):
        sel.choose(req(engine="procedural", reference_images=[{"data": "AAAA"}]), hw([CPU]), set())


def test_real_probe_runs():
    from ngensprite.hardware import run_probe

    rep = run_probe()
    assert rep["cpu"]["logical_cores"] >= 1 and rep["memory"]["total_bytes"] > 0
    if rep["torch"]["installed"]:
        assert any(d["id"] == "cpu" and d["bench"]["ok"] for d in rep["torch"]["devices"])
    else:  # procedural-only install: reported explicitly, never assumed
        assert rep["torch"]["devices"] == [] and rep["torch"]["error"]

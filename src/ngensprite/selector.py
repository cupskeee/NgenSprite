"""Engine selector: route a generation request to a qualified engine configuration.

Routing depends on the generation *mode* (Auto/Fast/Quality/Precision/Consistency/Custom), the
asset, measured qualifications and the user's profile preference — never on hardware names.
Every fallback is reported in the job (spec §16).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .engines.base import EngineError, Unsupported
from .hardware import QualificationStore, compatibility
from .registry import PROFILES, EngineManifest, Registry

# Quality tier per engine (used by Quality mode); higher = more capable.
QUALITY_TIER = {"procedural": 0, "lilipixel-v1": 1, "sd15-pixel": 2, "sdxl-pixel": 3,
                "flux2-klein-4b-pixel": 4, "z-image-turbo-pixel": 4}
REFERENCE_PREF = {"flux2-klein-4b-pixel": 3, "sdxl-pixel": 2, "sd15-pixel": 1}
NATIVE_ENGINES = {"procedural", "lilipixel-v1"}


@dataclass
class Choice:
    manifest: EngineManifest
    variant: str | None
    device: str
    status: str
    notes: list[str] = field(default_factory=list)


def _profile_rank(p: str) -> int:
    return PROFILES.index(p) if p in PROFILES else len(PROFILES) - 1


def supports(m: EngineManifest, req: Any) -> str | None:
    """Return a reason string when the engine cannot serve the request, else None."""
    at = req.asset_type.value
    if at not in m.asset_types:
        return f"does not generate {at}"
    res = m.resolutions
    side = max(req.width, req.height)
    if res.get("max") and side > res["max"]:
        return f"max size {res['max']}px"
    if req.reference_images and not m.features.get("reference"):
        return "no reference image support"
    if m.id == "lilipixel-v1" and at in ("tile",):
        return "no seamless tiles"
    if m.id == "lilipixel-v1" and req.transparent_background and side > 32 and at != "environment":
        return "transparent sprites only up to 32px (64px mode renders opaque scenes)"
    return None


class Selector:
    def __init__(self, registry: Registry, quals: QualificationStore) -> None:
        self.registry = registry
        self.quals = quals

    def _config(self, m: EngineManifest, hw: dict[str, Any], installed: bool,
                forced_device: str | None) -> tuple[str | None, str | None, str]:
        """(variant, device, status) for an engine on this machine."""
        if m.adapter == "procedural":
            q = self.quals.best(m.id, m.version)
            return "cpu", "cpu", q.status if q else "verified"
        q = self.quals.best(m.id, m.version)
        if q and (forced_device is None or q.device == forced_device) and q.status in ("verified", "slow"):
            return q.variant, q.device, q.status
        c = compatibility(m, hw, None, installed, forced_device)
        if not c.compatible:
            return None, None, "incompatible"
        return c.variant, c.device, q.status if q else "untested"

    def choose(self, req: Any, hw: dict[str, Any], installed: set[str], profile: str = "max",
               forced_device: str | None = None) -> Choice:
        mode = req.mode.value
        if req.engine:
            return self._explicit(req, hw, installed, forced_device)
        if mode == "custom":
            raise EngineError("engine_required", "Custom mode requires an explicit engine")
        cands = []
        rejected: list[str] = []
        cap = _profile_rank(profile)
        for m in self.registry.active():
            why = supports(m, req)
            if why:
                rejected.append(f"{m.id}: {why}")
                continue
            if m.needs_download and m.id not in installed:
                continue
            if m.profiles and _profile_rank(m.profiles[0]) > cap:
                rejected.append(f"{m.id}: above selected profile '{profile}'")
                continue
            variant, device, status = self._config(m, hw, m.id in installed, forced_device)
            if device is None:
                rejected.append(f"{m.id}: incompatible with this machine")
                continue
            if status == "failed" or (status == "untested" and not req.allow_unverified):
                rejected.append(f"{m.id}: qualification {status}")
                continue
            q = self.quals.best(m.id, m.version)
            cands.append((m, variant, device, status, q.seconds_per_image if q else None))
        if not cands:
            raise EngineError("no_engine", "no qualified engine can serve this request: " + "; ".join(rejected),
                              alternatives=["procedural"])

        def speed(c: tuple) -> float:
            return c[4] if c[4] is not None else (0.05 if c[0].id == "procedural" else 1e6)

        at = req.asset_type.value
        ai = [c for c in cands if c[0].id != "procedural"]
        if mode == "fast":
            pick = min(cands, key=lambda c: (c[3] == "slow", speed(c)))
        elif mode == "quality":
            pick = max(cands, key=lambda c: (c[3] != "slow", QUALITY_TIER.get(c[0].id, 1), -speed(c)))
        elif mode == "precision":
            native = [c for c in cands if c[0].id in NATIVE_ENGINES]
            pick = max(native or cands, key=lambda c: (c[0].id != "procedural", -speed(c)))
        elif mode == "consistency" or req.reference_images:
            refs = [c for c in cands if REFERENCE_PREF.get(c[0].id)]
            if not refs:
                raise Unsupported("no installed engine supports reference-based generation",
                                  alternatives=list(REFERENCE_PREF))
            pick = max(refs, key=lambda c: (c[3] != "slow", REFERENCE_PREF[c[0].id]))
        else:  # auto
            if at in ("tileset", "animation"):
                pick = next(c for c in cands if c[0].id == "procedural")
            elif at == "tile":
                diff = [c for c in ai if c[3] == "verified" and c[0].features.get("seamless") == "native-circular"]
                pick = min(diff, key=speed) if diff else next(c for c in cands if c[0].id == "procedural")
            elif max(req.width, req.height) <= 64 and any(c[0].id == "lilipixel-v1" and c[3] == "verified" for c in ai) \
                    and at in ("sprite", "item", "icon", "object", "character"):
                pick = next(c for c in ai if c[0].id == "lilipixel-v1")
            else:
                good = [c for c in ai if c[3] == "verified"] or [c for c in ai if c[3] == "slow"] or ai
                if good:
                    # best quality among engines that finish within the "verified" latency budget
                    pick = max(good, key=lambda c: (QUALITY_TIER.get(c[0].id, 1), -speed(c)))
                else:
                    pick = next(c for c in cands if c[0].id == "procedural")
        m, variant, device, status, _ = pick
        notes = []
        if m.id == "procedural" and ai == [] and at not in ("tileset", "animation"):
            notes.append("no qualified AI engine installed for this request; used procedural generator")
        if status == "slow":
            notes.append(f"{m.id} is qualified as Slow on {device}")
        if status == "untested":
            notes.append(f"{m.id} has not been benchmarked on {device} (unverified configuration)")
        return Choice(m, variant, device or "cpu", status, notes)

    def _explicit(self, req: Any, hw: dict[str, Any], installed: set[str], forced_device: str | None) -> Choice:
        if req.engine not in self.registry:
            raise EngineError("unknown_engine", f"unknown engine {req.engine!r}")
        m = self.registry.get(req.engine)
        if m.status != "active" or not m.adapter:
            raise EngineError("engine_unavailable", f"{m.id} is {m.status} and cannot run")
        if m.needs_download and m.id not in installed:
            raise EngineError("not_installed", f"{m.id} is not installed", alternatives=["procedural"])
        why = supports(m, req)
        if why:
            raise Unsupported(f"{m.id} {why}", alternatives=["procedural"])
        variant, device, status = self._config(m, hw, True, forced_device)
        if device is None:
            raise EngineError("incompatible", f"{m.id} is not compatible with this machine")
        notes = []
        if status in ("untested", "failed"):
            if not req.allow_unverified:
                raise EngineError("unverified", f"{m.id} qualification is '{status}' on {device}; "
                                  "benchmark it or set allow_unverified to attempt it", retryable=False)
            notes.append(f"attempting {status} configuration {m.id} on {device}")
        elif status == "slow":
            notes.append(f"{m.id} is qualified as Slow on {device}")
        return Choice(m, variant, device, status, notes)

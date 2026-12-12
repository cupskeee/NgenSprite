"""Hardware detection, compatibility checks, qualification records and profile assignment."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from ..registry import PROFILES, EngineManifest, Registry

QualStatus = Literal["verified", "slow", "untested", "failed"]

# Provisional: per-image latency above which a configuration is marked Slow (spec §2 step 8).
SLOW_SECONDS_PER_IMAGE = 60.0


def run_probe(timeout: float = 180.0) -> dict[str, Any]:
    """Run the probe in a subprocess and return its JSON report."""
    proc = subprocess.run(
        [sys.executable, "-m", "ngensprite.hardware.probe"], capture_output=True, text=True, timeout=timeout,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"hardware probe failed: {proc.stderr.strip()[-500:]}")
    return json.loads(proc.stdout)


def storage_info(paths: dict[str, Path]) -> dict[str, Any]:
    out = {}
    for name, p in paths.items():
        p.mkdir(parents=True, exist_ok=True)
        du = shutil.disk_usage(p)
        out[name] = {"path": str(p), "total_bytes": du.total, "free_bytes": du.free}
    return out


class Compatibility(BaseModel):
    engine_id: str
    variant: str | None
    device: str | None
    compatible: bool
    reasons: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    required_memory_mb: int = 0
    available_memory_mb: int | None = None
    download_bytes: int = 0
    free_storage_bytes: int | None = None


class Qualification(BaseModel):
    engine_id: str
    engine_version: str
    variant: str | None
    device: str
    status: QualStatus
    measured_at: datetime
    seconds_per_image: float | None = None
    load_seconds: float | None = None
    peak_memory_bytes: int | None = None
    technical_pass_rate: float | None = None
    error: str | None = None
    benchmark: dict[str, Any] = Field(default_factory=dict)


def _device_by_backend(hw: dict[str, Any]) -> dict[str, dict[str, Any]]:
    devs = {}
    for d in hw.get("torch", {}).get("devices", []):
        devs.setdefault(d["backend"], d)
    return devs


def accel_devices(hw: dict[str, Any]) -> list[dict[str, Any]]:
    return [d for d in hw.get("torch", {}).get("devices", []) if d.get("bench", {}).get("ok", True)]


def compatibility(
    m: EngineManifest, hw: dict[str, Any], free_storage: int | None, installed: bool,
    forced_device: str | None = None,
) -> Compatibility:
    """Pre-download checks: backend support, memory and storage (spec §2 steps 3-4)."""
    if m.status == "deferred" or not m.adapter:
        return Compatibility(engine_id=m.id, variant=None, device=None, compatible=False,
                             reasons=["engine is deferred and not implemented"])
    os_name = {"Darwin": "darwin", "Linux": "linux", "Windows": "windows"}.get(hw.get("os", {}).get("system", ""), "")
    reasons: list[str] = []
    warnings: list[str] = []
    if os_name and m.platforms.get("os") and os_name not in m.platforms["os"]:
        reasons.append(f"operating system {os_name} not supported")
    if m.adapter == "procedural":
        return Compatibility(engine_id=m.id, variant="cpu", device="cpu", compatible=not reasons, reasons=reasons)
    t = hw.get("torch", {})
    if not t.get("installed"):
        return Compatibility(engine_id=m.id, variant=None, device=None, compatible=False,
                             reasons=[*reasons, "PyTorch is not installed (install the 'ml' extra)"],
                             download_bytes=m.download_size)
    devices = accel_devices(hw)
    if forced_device:
        devices = [d for d in devices if d["id"] == forced_device] or devices
    best: Compatibility | None = None
    for dev in devices:
        backend = dev["backend"]
        if backend not in m.platforms.get("backends", []):
            continue
        for v in m.variants:
            if backend not in v.backends:
                continue
            if v.runtime == "mlx":
                if not hw.get("mlx", {}).get("installed"):
                    continue
            elif v.precision not in ("n/a",) and v.precision not in dev["precisions"]:
                continue
            mem_total = dev.get("memory_total_bytes") or 0
            if dev.get("unified_memory"):
                # unified memory is shared with the OS and the service; keep headroom
                avail_mb = int(mem_total / 1024**2 * (0.75 if backend == "mps" else 0.7))
            else:
                avail_mb = int(mem_total / 1024**2 * 0.92)
            c = Compatibility(engine_id=m.id, variant=v.id, device=dev["id"], compatible=True,
                              required_memory_mb=v.est_memory_mb, available_memory_mb=avail_mb,
                              download_bytes=0 if installed else m.download_size, free_storage_bytes=free_storage)
            if v.est_memory_mb and avail_mb < v.est_memory_mb:
                c.compatible = False
                c.reasons.append(f"needs ~{v.est_memory_mb} MB on {dev['id']}, {avail_mb} MB usable")
            if not installed and free_storage is not None and free_storage < m.download_size * 1.1:
                c.compatible = False
                c.reasons.append(f"needs {m.download_size / 1e9:.1f} GB free storage, "
                                 f"{free_storage / 1e9:.1f} GB available")
            if backend == "cpu":
                c.warnings.append("CPU inference: expect slow generation")
            if best is None or (c.compatible and not best.compatible):
                best = c
            if c.compatible:
                return c
    if best is None:
        return Compatibility(engine_id=m.id, variant=None, device=None, compatible=False,
                             reasons=[*reasons, "no supported acceleration backend/precision detected"],
                             warnings=warnings, download_bytes=m.download_size)
    best.reasons = reasons + best.reasons
    return best


class QualificationStore:
    """Persistent qualification records (``state/qualifications.json``)."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._data: dict[str, Qualification] = {}
        if path.exists():
            try:
                raw = json.loads(path.read_text())
                self._data = {k: Qualification.model_validate(v) for k, v in raw.items()}
            except (ValueError, OSError):
                self._data = {}

    @staticmethod
    def key(engine_id: str, variant: str | None, device: str) -> str:
        return f"{engine_id}|{variant or '-'}|{device}"

    def put(self, q: Qualification) -> None:
        with self._lock:
            self._data[self.key(q.engine_id, q.variant, q.device)] = q
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({k: v.model_dump(mode="json") for k, v in self._data.items()}, indent=2))
            tmp.replace(self.path)

    def get(self, engine_id: str, variant: str | None, device: str) -> Qualification | None:
        return self._data.get(self.key(engine_id, variant, device))

    def for_engine(self, engine_id: str, version: str | None = None) -> list[Qualification]:
        return [q for q in self._data.values() if q.engine_id == engine_id
                and (version is None or q.engine_version == version)]

    def best(self, engine_id: str, version: str) -> Qualification | None:
        order = {"verified": 0, "slow": 1, "untested": 2, "failed": 3}
        qs = sorted(self.for_engine(engine_id, version), key=lambda q: (order[q.status], -q.measured_at.timestamp()))
        return qs[0] if qs else None

    def remove_engine(self, engine_id: str) -> None:
        with self._lock:
            self._data = {k: v for k, v in self._data.items() if v.engine_id != engine_id}
            self.path.write_text(json.dumps({k: v.model_dump(mode="json") for k, v in self._data.items()}, indent=2))


def classify(seconds_per_image: float | None, passed: bool, error: str | None) -> QualStatus:
    if error or not passed:
        return "failed"
    if seconds_per_image is not None and seconds_per_image > SLOW_SECONDS_PER_IMAGE:
        return "slow"
    return "verified"


def assign_profiles(registry: Registry, quals: QualificationStore, installed: set[str]) -> list[dict[str, Any]]:
    """Derive profile availability from measured qualifications (never from hardware names).

    A profile is *recommended* when at least one engine serving it is Verified on this machine,
    *slow* when its best engine is Slow, *unverified* when engines are installed but untested or
    compatible but not installed, and *unavailable* otherwise.
    """
    out = []
    for p in PROFILES:
        engines = []
        for m in registry.active():
            if p not in m.profiles:
                continue
            q = quals.best(m.id, m.version)
            engines.append({
                "engine_id": m.id, "installed": m.id in installed or not m.needs_download,
                "status": q.status if q else "untested",
                "seconds_per_image": q.seconds_per_image if q else None,
                "variant": q.variant if q else None, "device": q.device if q else None,
            })
        # A profile is characterised by engines that are "native" to it (first profile listed).
        native = [e for e in engines if registry.get(e["engine_id"]).profiles[:1] == [p]] or engines
        statuses = {e["status"] for e in native if e["installed"]}
        if "verified" in statuses:
            state = "recommended"
        elif "slow" in statuses:
            state = "slow"
        elif native:
            state = "unverified"
        else:
            state = "unavailable"
        out.append({"profile": p, "state": state, "engines": engines})
    # Highest recommended profile becomes the default suggestion.
    rec = [o for o in out if o["state"] == "recommended"]
    top = rec[-1]["profile"] if rec else "low"
    for o in out:
        o["default"] = o["profile"] == top
    return out


class HardwareService:
    def __init__(self, state_dir: Path, storage_paths: dict[str, Path]) -> None:
        self.cache = state_dir / "hardware.json"
        self.storage_paths = storage_paths
        self._report: dict[str, Any] | None = None
        self._lock = threading.Lock()

    def report(self, refresh: bool = False) -> dict[str, Any]:
        with self._lock:
            if self._report is None and not refresh and self.cache.exists():
                try:
                    cached = json.loads(self.cache.read_text())
                    if time.time() - cached.get("_ts", 0) < 7 * 86400:
                        self._report = cached
                except (ValueError, OSError):
                    pass
            if self._report is None or refresh:
                rep = run_probe()
                rep["_ts"] = time.time()
                rep["detected_at"] = datetime.now(UTC).isoformat()
                self.cache.write_text(json.dumps(rep))
                self._report = rep
            rep = dict(self._report)
        rep["storage"] = storage_info(self.storage_paths)
        import psutil

        vm = psutil.virtual_memory()
        rep["memory"] = {"total_bytes": vm.total, "available_bytes": vm.available}
        return rep

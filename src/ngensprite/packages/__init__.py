"""Engine package manager: resumable verified downloads, staged installs, rollback and removal.

Layout under the model cache::

    .downloads/<sha256>.part   partial downloads (resumable with HTTP Range)
    .blobs/<sha256>            verified content-addressed files (shared between engines)
    .staging/<engine>-<uuid>/  install being assembled
    <engine_id>/<version>/     installed package (hard links into .blobs) + installed.json
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from .. import __version__
from ..registry import EngineManifest, ManifestFile

CHUNK = 1024 * 1024
SEGMENT_THRESHOLD = 64 * 1024 * 1024
ProgressFn = Callable[[int, int, str], None]


class PackageError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


class Cancelled(Exception):
    pass


@dataclass
class InstallState:
    engine_id: str
    version: str
    path: Path
    installed_at: str
    size: int


class PackageManager:
    def __init__(self, root: Path, hf_endpoint: str = "https://huggingface.co", offline: bool = False,
                 transport: httpx.BaseTransport | None = None, segments: int = 4) -> None:
        self.root = root
        self.segments = segments
        self.hf_endpoint = hf_endpoint
        self.offline = offline
        self.transport = transport
        for d in (".downloads", ".blobs", ".staging"):
            (root / d).mkdir(parents=True, exist_ok=True)
        self._locks: dict[str, threading.Lock] = {}
        self._glock = threading.Lock()

    # ------------------------------------------------------------------ queries
    def install_dir(self, m: EngineManifest) -> Path:
        return self.root / m.id / m.version

    def is_installed(self, m: EngineManifest) -> bool:
        if not m.needs_download:
            return True
        return (self.install_dir(m) / "installed.json").exists()

    def installed(self) -> list[InstallState]:
        out = []
        for marker in self.root.glob("*/*/installed.json"):
            try:
                data = json.loads(marker.read_text())
                out.append(InstallState(data["engine_id"], data["version"], marker.parent, data["installed_at"],
                                        data.get("size", 0)))
            except (ValueError, KeyError, OSError):
                continue
        return out

    def missing_bytes(self, m: EngineManifest) -> int:
        total = 0
        for f in m.files:
            if (self.root / ".blobs" / f.sha256).exists():
                continue
            part = self.root / ".downloads" / f"{f.sha256}.part"
            total += f.size - (part.stat().st_size if part.exists() else 0)
        return total

    def usage(self) -> dict[str, Any]:
        def du(p: Path) -> int:
            seen: set[int] = set()
            total = 0
            for root, _, files in os.walk(p):
                for name in files:
                    try:
                        st = os.lstat(os.path.join(root, name))
                    except OSError:
                        continue
                    if st.st_ino in seen:
                        continue
                    seen.add(st.st_ino)
                    total += st.st_size
            return total

        return {"blobs_bytes": du(self.root / ".blobs"), "partial_bytes": du(self.root / ".downloads"),
                "free_bytes": shutil.disk_usage(self.root).free}

    # ------------------------------------------------------------------ install
    def _lock(self, key: str) -> threading.Lock:
        with self._glock:
            return self._locks.setdefault(key, threading.Lock())

    def preflight(self, m: EngineManifest) -> None:
        need = self.missing_bytes(m)
        free = shutil.disk_usage(self.root).free
        margin = 512 * 1024 * 1024
        if need + margin > free:
            raise PackageError(
                "insufficient_storage",
                f"{m.name} needs {(need + margin) / 1e9:.2f} GB free in {self.root}; {free / 1e9:.2f} GB available",
            )

    def install(self, m: EngineManifest, progress: ProgressFn | None = None,
                cancelled: Callable[[], bool] | None = None) -> InstallState:
        if not m.needs_download:
            raise PackageError("nothing_to_install", f"{m.id} has no downloadable files")
        with self._lock(m.id):
            self.preflight(m)
            total = sum(f.size for f in m.files)
            done_before = 0
            for f in m.files:
                blob = self.root / ".blobs" / f.sha256
                if not blob.exists():
                    self._download(f, progress, cancelled, done_before, total)
                done_before += f.size
                if progress:
                    progress(done_before, total, f.dest)
            return self._assemble(m)

    def _download(self, f: ManifestFile, progress: ProgressFn | None, cancelled: Callable[[], bool] | None,
                  base: int, total: int, attempt: int = 0) -> None:
        if self.offline:
            raise PackageError("offline", "offline mode: downloads are disabled")
        single_partial = (self.root / ".downloads" / f"{f.sha256}.part").exists()
        if f.size >= SEGMENT_THRESHOLD and self.segments > 1 and not single_partial:
            return self._download_segmented(f, progress, cancelled, base, total, attempt)
        url = f.resolve_url(self.hf_endpoint)
        part = self.root / ".downloads" / f"{f.sha256}.part"
        h = hashlib.sha256()
        have = 0
        if part.exists():
            have = part.stat().st_size
            if have > f.size:
                part.unlink()
                have = 0
            else:
                with part.open("rb") as fh:
                    for chunk in iter(lambda: fh.read(CHUNK), b""):
                        h.update(chunk)
        headers = {"User-Agent": f"ngensprite/{__version__}"}
        if have:
            headers["Range"] = f"bytes={have}-"
        try:
            with httpx.Client(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True,
                              transport=self.transport) as client:
                if have < f.size:
                    with client.stream("GET", url, headers=headers) as r:
                        if r.status_code == 416:
                            pass
                        elif have and r.status_code == 200:
                            # server ignored Range: restart from scratch
                            h = hashlib.sha256()
                            have = 0
                            part.unlink(missing_ok=True)
                        elif r.status_code not in (200, 206):
                            raise PackageError("download_failed", f"HTTP {r.status_code} for {f.dest}",
                                               retryable=r.status_code >= 500 or r.status_code == 429)
                        if r.status_code != 416:
                            mode = "ab" if have else "wb"
                            last = 0.0
                            with part.open(mode) as fh:
                                for chunk in r.iter_bytes(CHUNK):
                                    if cancelled and cancelled():
                                        raise Cancelled()
                                    fh.write(chunk)
                                    h.update(chunk)
                                    have += len(chunk)
                                    if have > f.size:
                                        raise PackageError("corrupt_package", f"{f.dest} larger than manifest size")
                                    now = time.monotonic()
                                    if progress and now - last > 0.25:
                                        progress(base + have, total, f.dest)
                                        last = now
        except httpx.HTTPError as e:
            raise PackageError("download_interrupted", f"{f.dest}: {e} (partial download kept for resume)",
                               retryable=True) from e
        if have != f.size or h.hexdigest() != f.sha256:
            part.unlink(missing_ok=True)
            if attempt == 0:
                # corrupt package: reject and redownload once from scratch
                return self._download(f, progress, cancelled, base, total, attempt=1)
            raise PackageError("corrupt_package", f"integrity check failed for {f.dest} (sha256 mismatch)")
        os.replace(part, self.root / ".blobs" / f.sha256)

    def _download_segmented(self, f: ManifestFile, progress: ProgressFn | None,
                            cancelled: Callable[[], bool] | None, base: int, total: int, attempt: int) -> None:
        """Parallel HTTP Range download; each segment resumes independently, then the joined file
        is verified against the manifest SHA-256."""
        url = f.resolve_url(self.hf_endpoint)
        n = self.segments
        bounds = [(i * f.size // n, (i + 1) * f.size // n) for i in range(n)]
        parts = [self.root / ".downloads" / f"{f.sha256}.seg{i}" for i in range(n)]
        done = [p.stat().st_size if p.exists() else 0 for p in parts]
        for i, (a, b) in enumerate(bounds):
            if done[i] > b - a:
                parts[i].unlink()
                done[i] = 0
        errors: list[BaseException] = []
        lock = threading.Lock()
        stop = threading.Event()

        def worker(i: int) -> None:
            a, b = bounds[i]
            if done[i] >= b - a:
                return
            try:
                with httpx.Client(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True,
                                  transport=self.transport) as client, client.stream(
                        "GET", url, headers={"User-Agent": f"ngensprite/{__version__}",
                                             "Range": f"bytes={a + done[i]}-{b - 1}"}) as r:
                    if r.status_code != 206:
                        raise PackageError("download_failed", f"HTTP {r.status_code} (range) for {f.dest}",
                                           retryable=r.status_code >= 500 or r.status_code == 429)
                    with parts[i].open("ab") as fh:
                        for chunk in r.iter_bytes(CHUNK):
                            if stop.is_set() or (cancelled and cancelled()):
                                raise Cancelled()
                            fh.write(chunk)
                            with lock:
                                done[i] += len(chunk)
                            if done[i] > b - a:
                                raise PackageError("corrupt_package", f"{f.dest}: segment overflow")
            except BaseException as e:
                stop.set()
                with lock:
                    errors.append(e)

        threads = [threading.Thread(target=worker, args=(i,), daemon=True) for i in range(n)]
        for t in threads:
            t.start()
        while any(t.is_alive() for t in threads):
            for t in threads:
                t.join(timeout=0.5)
            if progress:
                progress(base + sum(done), total, f.dest)
        if errors:
            # Segments stopped by a sibling's failure raise Cancelled internally; only a real user
            # cancellation is reported as such.
            if cancelled and cancelled():
                raise Cancelled()
            e = next((x for x in errors if not isinstance(x, Cancelled)), errors[0])
            if isinstance(e, Cancelled):
                raise Cancelled()
            if isinstance(e, PackageError):
                raise e
            raise PackageError("download_interrupted", f"{f.dest}: {e} (partial download kept for resume)",
                               retryable=True) from e
        joined = self.root / ".downloads" / f"{f.sha256}.part"
        h = hashlib.sha256()
        with joined.open("wb") as out:
            for p in parts:
                with p.open("rb") as fh:
                    for chunk in iter(lambda fh=fh: fh.read(CHUNK * 8), b""):
                        h.update(chunk)
                        out.write(chunk)
        for p in parts:
            p.unlink(missing_ok=True)
        if joined.stat().st_size != f.size or h.hexdigest() != f.sha256:
            joined.unlink(missing_ok=True)
            if attempt == 0:
                return self._download_segmented(f, progress, cancelled, base, total, attempt=1)
            raise PackageError("corrupt_package", f"integrity check failed for {f.dest} (sha256 mismatch)")
        os.replace(joined, self.root / ".blobs" / f.sha256)

    def _assemble(self, m: EngineManifest) -> InstallState:
        stage = self.root / ".staging" / f"{m.id}-{uuid.uuid4().hex[:8]}"
        target = self.install_dir(m)
        try:
            for f in m.files:
                dest = (stage / f.dest).resolve()
                if not str(dest).startswith(str(stage.resolve())):
                    raise PackageError("invalid_manifest", f"path escapes package: {f.dest}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                blob = self.root / ".blobs" / f.sha256
                try:
                    os.link(blob, dest)
                except OSError:
                    shutil.copy2(blob, dest)
            marker = {
                "engine_id": m.id, "version": m.version, "installed_at": datetime.now(UTC).isoformat(),
                "size": sum(f.size for f in m.files),
                "files": [{"dest": f.dest, "sha256": f.sha256, "size": f.size} for f in m.files],
            }
            (stage / "installed.json").write_text(json.dumps(marker, indent=2))
            target.parent.mkdir(parents=True, exist_ok=True)
            backup = None
            if target.exists():
                backup = target.with_name(f"{target.name}.old-{int(time.time())}")
                os.replace(target, backup)
            try:
                os.replace(stage, target)
            except OSError:
                if backup:  # rollback to the previous install
                    os.replace(backup, target)
                raise
            if backup:
                shutil.rmtree(backup, ignore_errors=True)
            return InstallState(m.id, m.version, target, marker["installed_at"], marker["size"])
        finally:
            if stage.exists():
                shutil.rmtree(stage, ignore_errors=True)

    # ------------------------------------------------------------------ verify / remove
    def verify(self, m: EngineManifest, deep: bool = False) -> list[str]:
        """Return a list of problems (empty when the install is intact)."""
        if not m.needs_download:
            return []
        d = self.install_dir(m)
        if not (d / "installed.json").exists():
            return ["not installed"]
        problems = []
        for f in m.files:
            p = d / f.dest
            if not p.exists():
                problems.append(f"missing {f.dest}")
            elif p.stat().st_size != f.size:
                problems.append(f"size mismatch {f.dest}")
            elif deep:
                h = hashlib.sha256()
                with p.open("rb") as fh:
                    for chunk in iter(lambda: fh.read(CHUNK * 8), b""):
                        h.update(chunk)
                if h.hexdigest() != f.sha256:
                    problems.append(f"checksum mismatch {f.dest}")
        return problems

    def repair(self, m: EngineManifest, progress: ProgressFn | None = None) -> InstallState:
        """Re-verify blobs, drop corrupt ones and reinstall."""
        for f in m.files:
            blob = self.root / ".blobs" / f.sha256
            if blob.exists():
                h = hashlib.sha256()
                with blob.open("rb") as fh:
                    for chunk in iter(lambda: fh.read(CHUNK * 8), b""):
                        h.update(chunk)
                if h.hexdigest() != f.sha256:
                    blob.unlink()
        d = self.install_dir(m)
        if d.exists():
            shutil.rmtree(d)
        return self.install(m, progress)

    def remove(self, m: EngineManifest) -> int:
        d = self.root / m.id
        if d.exists():
            shutil.rmtree(d)
        return self.gc()

    def gc(self) -> int:
        """Delete blobs no installed package links to, plus stale staging dirs. Returns bytes freed."""
        freed = 0
        for blob in (self.root / ".blobs").iterdir():
            with contextlib.suppress(OSError):
                st = blob.stat()
                if st.st_nlink <= 1 and not self._referenced(blob.name):
                    freed += st.st_size
                    blob.unlink()
        for s in (self.root / ".staging").iterdir():
            shutil.rmtree(s, ignore_errors=True)
        return freed

    def _referenced(self, sha: str) -> bool:
        # copies (no hard-link support) are referenced through installed.json
        for st in self.installed():
            try:
                data = json.loads((st.path / "installed.json").read_text())
            except (OSError, ValueError):
                continue
            if any(f["sha256"] == sha for f in data.get("files", [])):
                return True
        return False

    def clear_partial(self) -> int:
        freed = 0
        for p in (self.root / ".downloads").glob("*.part"):
            freed += p.stat().st_size
            p.unlink()
        return freed

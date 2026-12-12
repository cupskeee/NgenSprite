"""Per-device inference worker process.

One worker per compute device (spec §5). The service talks to it over a pipe; cancellation uses a
shared event so it works while the worker is busy. A crashed worker is detected by the parent and
restarted; the affected job is failed or retried by the scheduler.
"""

from __future__ import annotations

import multiprocessing as mp
import os
import threading
import time
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .base import EngineContext, EngineError, EngineTask


def _worker_main(device: str, conn: Any, cancel_event: Any, manifests_json: dict[str, str]) -> None:
    """Worker entry point (spawned process)."""
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    # Cap Apple GPU (MPS) allocations at the recommended working set. PyTorch's default (1.7) lets a large
    # render spill far into swap, which can stall macOS until its watchdog reboots the machine; with the
    # cap the job fails with a clean out-of-memory error instead. Override by setting the variable.
    # PyTorch requires the low watermark (default 1.4) <= the high one, so set both unless the user set either.
    if "PYTORCH_MPS_HIGH_WATERMARK_RATIO" not in os.environ and "PYTORCH_MPS_LOW_WATERMARK_RATIO" not in os.environ:
        os.environ["PYTORCH_MPS_HIGH_WATERMARK_RATIO"] = "1.0"
        os.environ["PYTORCH_MPS_LOW_WATERMARK_RATIO"] = "0.8"
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    os.environ["HF_HUB_OFFLINE"] = "1"  # weights come only from verified packages
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    from ..registry import EngineManifest
    from . import create_adapter

    adapters: dict[str, Any] = {}
    current: str | None = None
    while True:
        try:
            msg = conn.recv()
        except (EOFError, OSError):
            return
        op = msg.get("op")
        if op == "shutdown":
            return
        if op == "unload":
            for a in adapters.values():
                a.unload()
            adapters.clear()
            current = None
            conn.send({"type": "unloaded"})
            continue
        if op == "status":
            conn.send({"type": "status", "loaded": current})
            continue
        if op != "run":
            continue
        job_id = msg["job_id"]
        cancel_event.clear()
        try:
            eid = msg["engine_id"]
            m = EngineManifest.model_validate_json(manifests_json[eid])
            if current and current != eid:
                adapters[current].unload()
                del adapters[current]
                current = None
            ad = adapters.get(eid) or create_adapter(m)
            adapters[eid] = ad
            current = eid

            def progress(p: float, stage: str, job_id: str = job_id) -> None:
                conn.send({"type": "progress", "job_id": job_id, "progress": p, "stage": stage})

            ctx = EngineContext(device=device, model_dir=Path(msg["model_dir"]) if msg.get("model_dir") else None,
                                variant=msg.get("variant"), progress=progress, cancelled=cancel_event.is_set)
            t0 = time.perf_counter()
            was_loaded = ad.loaded_key == (device, msg.get("variant"))
            progress(0.0, "loading model" if not was_loaded else "model ready")
            ad.load(ctx)
            load_s = time.perf_counter() - t0
            task: EngineTask = msg["task"]
            t1 = time.perf_counter()
            out = ad.generate(task, ctx)
            gen_s = time.perf_counter() - t1
            conn.send({
                "type": "result", "job_id": job_id,
                "images": [(img.tobytes(), img.shape) for img in out.images],
                "native": out.native, "info": out.info, "peak_memory_bytes": out.peak_memory_bytes,
                "load_seconds": 0.0 if was_loaded else load_s, "generate_seconds": gen_s,
            })
        except EngineError as e:
            if e.code == "out_of_memory" and current:
                adapters[current].unload()
                adapters.pop(current, None)
                current = None
            conn.send({"type": "error", "job_id": job_id, "error": e.to_dict()})
        except Exception as e:
            conn.send({"type": "error", "job_id": job_id, "error": {
                "code": "inference_failed", "message": f"{type(e).__name__}: {e}"[:600], "retryable": False,
                "alternatives": [], "trace": traceback.format_exc()[-2000:]}})


@dataclass
class WorkerResult:
    images: list[Any]
    native: bool
    info: dict[str, Any]
    peak_memory_bytes: int | None
    load_seconds: float
    generate_seconds: float


class WorkerCrashed(EngineError):
    def __init__(self, msg: str) -> None:
        super().__init__("worker_crash", msg, retryable=True)


class DeviceWorker:
    """Parent-side handle for a worker process. ``run`` is blocking (call it from a thread)."""

    def __init__(self, device: str, manifests_json: dict[str, str], idle_unload_seconds: float = 900) -> None:
        self.device = device
        self.manifests_json = manifests_json
        self.idle_unload_seconds = idle_unload_seconds
        self._ctx = mp.get_context("spawn")
        self._proc: Any = None
        self._conn: Any = None
        self._cancel = self._ctx.Event()
        self._lock = threading.Lock()
        self.loaded: str | None = None
        self.last_used = 0.0
        self.restarts = 0
        self.busy_job: str | None = None

    def _ensure(self) -> None:
        if self._proc is not None and self._proc.is_alive():
            return
        parent, child = self._ctx.Pipe()
        self._proc = self._ctx.Process(target=_worker_main, args=(self.device, child, self._cancel,
                                                                  self.manifests_json),
                                       name=f"ngensprite-worker-{self.device}", daemon=True)
        self._proc.start()
        child.close()
        self._conn = parent
        self.loaded = None

    def cancel(self) -> None:
        self._cancel.set()

    def run(self, job_id: str, engine_id: str, variant: str | None, model_dir: str | None, task: EngineTask,
            on_progress: Callable[[float, str], None]) -> WorkerResult:
        import numpy as np

        with self._lock:
            self._ensure()
            self.busy_job = job_id
            try:
                self._conn.send({"op": "run", "job_id": job_id, "engine_id": engine_id, "variant": variant,
                                 "model_dir": model_dir, "task": task})
                while True:
                    if not self._conn.poll(0.5):
                        if not self._proc.is_alive():
                            code = self._proc.exitcode
                            self._proc = None
                            self.restarts += 1
                            raise WorkerCrashed(f"inference worker on {self.device} exited (code {code})")
                        continue
                    try:
                        msg = self._conn.recv()
                    except (EOFError, OSError) as e:
                        self._proc = None
                        self.restarts += 1
                        raise WorkerCrashed(f"inference worker on {self.device} disconnected") from e
                    t = msg.get("type")
                    if t == "progress":
                        on_progress(msg["progress"], msg["stage"])
                    elif t == "result":
                        self.loaded = engine_id
                        self.last_used = time.monotonic()
                        imgs = [np.frombuffer(b, dtype=np.uint8).reshape(shape).copy() for b, shape in msg["images"]]
                        return WorkerResult(imgs, msg["native"], msg["info"], msg["peak_memory_bytes"],
                                            msg["load_seconds"], msg["generate_seconds"])
                    elif t == "error":
                        err = msg["error"]
                        if err["code"] == "out_of_memory":
                            self.loaded = None
                        raise EngineError(err["code"], err["message"], err.get("retryable", False),
                                          err.get("alternatives"))
            finally:
                self.busy_job = None

    def unload(self) -> None:
        with self._lock:
            if self._proc is not None and self._proc.is_alive():
                self._conn.send({"op": "unload"})
                if self._conn.poll(30):
                    self._conn.recv()
            self.loaded = None

    def maybe_idle_unload(self) -> bool:
        if self.loaded and self.busy_job is None and time.monotonic() - self.last_used > self.idle_unload_seconds:
            if self._lock.acquire(blocking=False):
                try:
                    if self._proc is not None and self._proc.is_alive():
                        self._conn.send({"op": "unload"})
                        if self._conn.poll(30):
                            self._conn.recv()
                    self.loaded = None
                    return True
                finally:
                    self._lock.release()
        return False

    def shutdown(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.is_alive():
                    self._conn.send({"op": "shutdown"})
                    self._proc.join(5)
            except (OSError, ValueError):
                pass
            if self._proc.is_alive():
                self._proc.terminate()
                self._proc.join(5)
            self._proc = None

    def kill(self) -> None:
        """Test hook / last resort: hard-kill the worker process."""
        if self._proc is not None and self._proc.is_alive():
            self._proc.kill()

    def status(self) -> dict[str, Any]:
        return {"device": self.device, "alive": bool(self._proc and self._proc.is_alive()),
                "pid": self._proc.pid if self._proc else None, "loaded": self.loaded,
                "busy_job": self.busy_job, "restarts": self.restarts}

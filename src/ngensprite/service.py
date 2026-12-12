"""Engine service: the single orchestrator shared by the REST API, studio, MCP and CLI.

Holds the registry, package manager, hardware qualification, selector, job scheduler, inference
workers and workspace storage. Exactly one instance owns the inference workers, so every client
shares the same loaded models and queue.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np

from . import PIPELINE_VERSION, __version__
from .config import Settings
from .engines import create_adapter
from .engines.base import EngineAdapter, EngineContext, EngineError, EngineTask
from .engines.worker import DeviceWorker, WorkerResult
from .hardware import (
    HardwareService,
    Qualification,
    QualificationStore,
    assign_profiles,
    classify,
    compatibility,
)
from .jobs import TERMINAL, JobStore, request_hash, utcnow
from .packages import Cancelled as PkgCancelled
from .packages import PackageError, PackageManager
from .pixel.io import ImageDecodeError, decode_b64, load_rgba
from .pixel.palette import PRESETS, rgb_to_hex
from .pixel.pipeline import OutputContract, process
from .registry import Registry
from .schemas import (
    AssetMeta,
    AssetType,
    ConvertRequest,
    EngineInfo,
    GenerateRequest,
    ImageRef,
    Job,
    JobAccepted,
    JobError,
    JobKind,
    JobResult,
    JobStatus,
)
from .selector import Choice, Selector
from .storage import StorageError, Workspace, new_id, now
from .validate import validate_and_repair

log = logging.getLogger("ngensprite")
SUBJECT_TYPES = {AssetType.sprite, AssetType.character, AssetType.object, AssetType.item, AssetType.icon}


class ServiceError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


class InlineWorker:
    """In-process worker (``workers=inline``) used by tests and single-process embeddings."""

    def __init__(self, device: str, registry: Registry) -> None:
        self.device = device
        self.registry = registry
        self.adapters: dict[str, EngineAdapter] = {}
        self._cancel = threading.Event()
        self._lock = threading.Lock()
        self.loaded: str | None = None
        self.busy_job: str | None = None
        self.restarts = 0

    def cancel(self) -> None:
        self._cancel.set()

    def run(self, job_id: str, engine_id: str, variant: str | None, model_dir: str | None, task: EngineTask,
            on_progress: Callable[[float, str], None]) -> WorkerResult:
        from pathlib import Path

        with self._lock:
            self._cancel.clear()
            self.busy_job = job_id
            try:
                if self.loaded and self.loaded != engine_id:
                    self.adapters.pop(self.loaded).unload()
                ad = self.adapters.get(engine_id) or create_adapter(self.registry.get(engine_id))
                self.adapters[engine_id] = ad
                ctx = EngineContext(self.device, Path(model_dir) if model_dir else None, variant, on_progress,
                                    self._cancel.is_set)
                t0 = time.perf_counter()
                was = ad.loaded_key == (self.device, variant)
                ad.load(ctx)
                self.loaded = engine_id
                load_s = 0.0 if was else time.perf_counter() - t0
                t1 = time.perf_counter()
                out = ad.generate(task, ctx)
                return WorkerResult(out.images, out.native, out.info, out.peak_memory_bytes, load_s,
                                    time.perf_counter() - t1)
            finally:
                self.busy_job = None

    def unload(self) -> None:
        for a in self.adapters.values():
            a.unload()
        self.adapters.clear()
        self.loaded = None

    def maybe_idle_unload(self) -> bool:
        return False

    def shutdown(self) -> None:
        self.unload()

    def kill(self) -> None:
        pass

    def status(self) -> dict[str, Any]:
        return {"device": self.device, "alive": True, "pid": None, "loaded": self.loaded,
                "busy_job": self.busy_job, "restarts": 0, "mode": "inline"}


class Preferences:
    DEFAULTS = {"profile": None, "default_palette": None, "theme": "dark"}

    def __init__(self, path: Any) -> None:
        self.path = path
        self.data = dict(self.DEFAULTS)
        if path.exists():
            with contextlib.suppress(ValueError, OSError):
                self.data.update({k: v for k, v in json.loads(path.read_text()).items() if k in self.DEFAULTS})

    def update(self, changes: dict[str, Any]) -> dict[str, Any]:
        for k, v in changes.items():
            if k not in self.DEFAULTS:
                raise ServiceError("invalid_preference", f"unknown preference {k}")
            self.data[k] = v
        self.path.write_text(json.dumps(self.data, indent=2))
        return self.data


class EngineService:
    def __init__(self, settings: Settings) -> None:
        settings.ensure_dirs()
        self.settings = settings
        self.registry = Registry.load()
        self.packages = PackageManager(settings.models, settings.hf_endpoint, settings.offline)
        self.workspace = Workspace(settings.workspace)
        self.hardware = HardwareService(settings.state_dir, {"models": settings.models,
                                                             "workspace": settings.workspace})
        self.quals = QualificationStore(settings.state_dir / "qualifications.json")
        self.selector = Selector(self.registry, self.quals)
        self.jobs = JobStore(settings.state_dir / "jobs.sqlite", settings.job_retention)
        self.prefs = Preferences(settings.state_dir / "preferences.json")
        self.manifests_json = {m.id: m.model_dump_json() for m in self.registry.all()}
        self.workers: dict[str, Any] = {}
        self._translators: dict[str, EngineAdapter] = {}
        self._lanes: dict[str, asyncio.Queue[str]] = {}
        self._lane_tasks: list[asyncio.Task[None]] = []
        self._cancel: dict[str, threading.Event] = {}
        self._job_lane: dict[str, str] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="ngensprite")
        self._loop: asyncio.AbstractEventLoop | None = None
        self._bg: list[asyncio.Task[Any]] = []
        self.started_at = time.time()

    # =============================================================== lifecycle
    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        for lane in ("procedural", "install"):
            self._ensure_lane(lane)
        # crash/restart recovery: restore queued jobs, re-queue or fail interrupted ones
        for job in self.jobs.unfinished():
            if job.status == JobStatus.running:
                if job.attempts <= self.settings.job_retries and job.kind != JobKind.install:
                    job.status = JobStatus.queued
                    job.fallbacks.append("re-queued after service restart")
                else:
                    self._finish(job, JobStatus.failed, error=JobError(
                        code="interrupted", message="interrupted by a service restart", retryable=True))
                    continue
            self.jobs.put(job)
            self._enqueue(job)
        self._bg.append(asyncio.create_task(self._housekeeping()))
        if not self.quals.for_engine("procedural"):
            self._bg.append(asyncio.create_task(self._qualify_procedural()))

    async def stop(self) -> None:
        for t in self._lane_tasks + self._bg:
            t.cancel()
        for ev in self._cancel.values():
            ev.set()
        for w in self.workers.values():
            await asyncio.to_thread(w.shutdown)
        self._pool.shutdown(wait=False, cancel_futures=True)
        self.jobs.close()
        self.workspace.close()

    async def _housekeeping(self) -> None:
        while True:
            await asyncio.sleep(30)
            for w in list(self.workers.values()):
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(w.maybe_idle_unload)
            self.jobs.prune()

    async def _qualify_procedural(self) -> None:
        with contextlib.suppress(Exception):
            await self.submit_benchmark("procedural", None, quick=True)

    # =============================================================== events
    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=1000)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.discard(q)

    def _publish(self, job: Job) -> None:
        evt = {"type": "job", "job": job.model_dump(mode="json", exclude={"request"})}

        def push() -> None:
            for q in list(self._subscribers):
                with contextlib.suppress(asyncio.QueueFull):
                    q.put_nowait(evt)

        if self._loop is None:
            return
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self._loop:
            push()
        else:
            self._loop.call_soon_threadsafe(push)

    def _update(self, job: Job, **kw: Any) -> None:
        for k, v in kw.items():
            setattr(job, k, v)
        self.jobs.put(job)
        self._publish(job)

    def _finish(self, job: Job, status: JobStatus, result: JobResult | None = None,
                error: JobError | None = None) -> None:
        job.status = status
        job.finished_at = utcnow()
        if result is not None:
            job.result = result
        if error is not None:
            job.error = error
        if status == JobStatus.succeeded:
            job.progress = 1.0
        self._cancel.pop(job.id, None)
        self._job_lane.pop(job.id, None)
        self.jobs.put(job)
        self._publish(job)

    # =============================================================== workers / lanes
    def _ensure_lane(self, lane: str) -> asyncio.Queue[str]:
        if lane not in self._lanes:
            q: asyncio.Queue[str] = asyncio.Queue()
            self._lanes[lane] = q
            self._lane_tasks.append(asyncio.create_task(self._lane_loop(lane, q)))
        return self._lanes[lane]

    def worker(self, device: str) -> Any:
        if device not in self.workers:
            if self.settings.workers == "inline":
                self.workers[device] = InlineWorker(device, self.registry)
            else:
                self.workers[device] = DeviceWorker(device, self.manifests_json)
        return self.workers[device]

    def _queued_count(self) -> int:
        return sum(q.qsize() for q in self._lanes.values())

    def _enqueue(self, job: Job) -> None:
        lane = self._lane_for(job)
        self._job_lane[job.id] = lane
        self._cancel.setdefault(job.id, threading.Event())
        self._ensure_lane(lane).put_nowait(job.id)

    def _lane_for(self, job: Job) -> str:
        if job.kind == JobKind.install:
            return "install"
        if job.kind == JobKind.convert or job.engine in (None, "procedural"):
            return "procedural"
        return f"device:{job.device or 'cpu'}"

    async def _lane_loop(self, lane: str, q: asyncio.Queue[str]) -> None:
        while True:
            job_id = await q.get()
            job = self.jobs.get(job_id)
            if job is None or job.status in TERMINAL:
                continue
            try:
                await self._run_job(job)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # last line of defence: a job must never kill its lane
                log.exception("job %s crashed", job_id)
                self._finish(job, JobStatus.failed, error=JobError(code="internal_error", message=str(e)[:500]))

    # =============================================================== submission
    def _idempotent(self, kind: JobKind, payload: dict[str, Any], key: str | None) -> JobAccepted | None:
        if not key:
            return None
        found = self.jobs.by_idempotency(key)
        if not found:
            return None
        job, h = found
        if h and h != request_hash(kind.value, payload):
            raise ServiceError("idempotency_conflict",
                               "idempotency key was already used with a different request", 409)
        return JobAccepted(job_id=job.id, status=job.status, deduplicated=True)

    def _new_job(self, kind: JobKind, payload: dict[str, Any], key: str | None) -> Job:
        if self._queued_count() >= self.settings.max_queue:
            raise ServiceError("queue_full", "the job queue is full; retry later", 429)
        return Job(id=new_id(), kind=kind, status=JobStatus.queued, created_at=utcnow(), idempotency_key=key,
                   request=payload)

    async def submit_generate(self, req: GenerateRequest) -> JobAccepted:
        s = self.settings
        if req.variants > s.max_variants:
            raise ServiceError("limit", f"at most {s.max_variants} variants per request")
        if max(req.width, req.height) > s.max_dimension:
            raise ServiceError("limit", f"maximum dimension is {s.max_dimension}px")
        if req.asset_type == AssetType.animation and req.frames < 2:
            req = req.model_copy(update={"frames": 4})
        payload = req.model_dump(mode="json")
        dup = self._idempotent(JobKind.generate, payload, req.idempotency_key)
        if dup:
            return dup
        # validate references and route now so errors surface synchronously
        for r in req.reference_images:
            self._resolve_ref(r)
        choice = await self._choose(req)
        job = self._new_job(JobKind.generate, payload, req.idempotency_key)
        job.engine = choice.manifest.id
        job.device = choice.device
        job.fallbacks = list(choice.notes)
        self.jobs.put(job, request_hash(JobKind.generate.value, payload))
        self._enqueue(job)
        self._publish(job)
        return JobAccepted(job_id=job.id, status=job.status)

    async def submit_convert(self, req: ConvertRequest) -> JobAccepted:
        payload = req.model_dump(mode="json")
        dup = self._idempotent(JobKind.convert, payload, req.idempotency_key)
        if dup:
            return dup
        self._resolve_ref(req.image)
        job = self._new_job(JobKind.convert, payload, req.idempotency_key)
        job.engine = "pixel-pipeline"
        self.jobs.put(job, request_hash(JobKind.convert.value, payload))
        self._enqueue(job)
        self._publish(job)
        return JobAccepted(job_id=job.id, status=job.status)

    async def submit_install(self, engine_id: str, variant: str | None = None, benchmark: bool = True) -> JobAccepted:
        m = self._manifest(engine_id)
        if not m.needs_download:
            raise ServiceError("nothing_to_install", f"{engine_id} has no downloadable files")
        if m.status != "active":
            raise ServiceError("engine_unavailable", f"{engine_id} is {m.status}")
        if self.settings.offline:
            raise ServiceError("offline", "offline mode: downloads are disabled", 409)
        for j in self.jobs.list(limit=200):
            if j.kind == JobKind.install and j.engine == engine_id and j.status not in TERMINAL:
                return JobAccepted(job_id=j.id, status=j.status, deduplicated=True)
        payload = {"engine_id": engine_id, "variant": variant, "benchmark": benchmark}
        job = self._new_job(JobKind.install, payload, None)
        job.engine = engine_id
        self.jobs.put(job)
        self._enqueue(job)
        self._publish(job)
        return JobAccepted(job_id=job.id, status=job.status)

    async def submit_benchmark(self, engine_id: str, variant: str | None = None, quick: bool = True,
                               device: str | None = None) -> JobAccepted:
        m = self._manifest(engine_id)
        if not self.packages.is_installed(m):
            raise ServiceError("not_installed", f"{engine_id} is not installed", 409)
        if m.adapter == "procedural":
            variant, dev = "cpu", "cpu"
        else:
            hw = await asyncio.to_thread(self.hardware.report)
            c = compatibility(m, hw, None, True, device or self.settings.device)
            if not c.device:
                raise ServiceError("incompatible", "; ".join(c.reasons) or "incompatible", 409)
            variant = variant or c.variant
            dev = c.device
        payload = {"engine_id": engine_id, "variant": variant, "quick": quick, "device": dev}
        job = self._new_job(JobKind.benchmark, payload, None)
        job.engine, job.device = engine_id, dev
        self.jobs.put(job)
        self._enqueue(job)
        self._publish(job)
        return JobAccepted(job_id=job.id, status=job.status)

    def cancel(self, job_id: str) -> Job:
        job = self.jobs.get(job_id)
        if job is None:
            raise ServiceError("not_found", "job not found", 404)
        if job.status in TERMINAL:
            return job
        ev = self._cancel.setdefault(job_id, threading.Event())
        ev.set()
        if job.status == JobStatus.queued:
            self._finish(job, JobStatus.cancelled)
        else:
            lane = self._job_lane.get(job_id, "")
            if lane.startswith("device:"):
                w = self.workers.get(lane.split(":", 1)[1])
                if w is not None and w.busy_job == job_id:
                    w.cancel()
            self._update(job, stage="cancelling")
        return job

    # =============================================================== helpers
    def _manifest(self, engine_id: str) -> Any:
        try:
            return self.registry.get(engine_id)
        except KeyError as e:
            raise ServiceError("unknown_engine", f"unknown engine {engine_id}", 404) from e

    def installed_ids(self) -> set[str]:
        return {m.id for m in self.registry.all() if self.packages.is_installed(m)}

    async def _choose(self, req: GenerateRequest) -> Choice:
        hw = await asyncio.to_thread(self.hardware.report)
        profile = self.prefs.data.get("profile") or "max"
        try:
            # engines are chosen for the art size (output size / pixel_scale)
            return self.selector.choose(req.art_request(), hw, self.installed_ids(), profile, self.settings.device)
        except EngineError as e:
            raise ServiceError(e.code, e.message + (f" (alternatives: {', '.join(e.alternatives)})"
                                                    if e.alternatives else ""), 422) from e

    def _resolve_ref(self, ref: ImageRef) -> np.ndarray:
        try:
            if ref.asset_id:
                return self.workspace.read_image(ref.asset_id)
            return load_rgba(decode_b64(ref.data or "", self.settings.max_upload_bytes))
        except StorageError as e:
            raise ServiceError(e.code, e.message, 404 if e.code == "not_found" else 400) from e
        except ImageDecodeError as e:
            raise ServiceError("invalid_image", str(e)) from e

    def _translator(self, engine_id: str) -> EngineAdapter:
        if engine_id not in self._translators:
            self._translators[engine_id] = create_adapter(self.registry.get(engine_id))
        return self._translators[engine_id]

    def _progress_cb(self, job: Job, lo: float = 0.0, hi: float = 1.0) -> Callable[[float, str], None]:
        last = [0.0]

        def cb(p: float, stage: str) -> None:
            t = time.monotonic()
            if t - last[0] < 0.15 and p < 1.0:
                return
            last[0] = t
            job.progress = round(lo + (hi - lo) * max(0.0, min(1.0, p)), 4)
            job.stage = stage
            self.jobs.put(job)
            self._publish(job)

        return cb

    # =============================================================== execution
    async def _run_job(self, job: Job) -> None:
        cancel = self._cancel.setdefault(job.id, threading.Event())
        if cancel.is_set():
            self._finish(job, JobStatus.cancelled)
            return
        job.attempts += 1
        self._update(job, status=JobStatus.running, started_at=job.started_at or utcnow(), stage="starting")
        try:
            if job.kind == JobKind.generate:
                result = await self._run_generate(job, cancel)
            elif job.kind == JobKind.convert:
                result = await self._run_convert(job, cancel)
            elif job.kind == JobKind.install:
                result = await self._run_install(job, cancel)
            else:
                result = await self._run_benchmark(job, cancel)
            self._finish(job, JobStatus.succeeded, result=result)
        except (EngineError, PackageError) as e:
            if e.code == "cancelled" or cancel.is_set():
                self._finish(job, JobStatus.cancelled)
                return
            if await self._recover(job, e):
                return
            alts = getattr(e, "alternatives", []) or []
            self._finish(job, JobStatus.failed, error=JobError(code=e.code, message=e.message,
                                                               retryable=e.retryable, alternatives=alts))
        except PkgCancelled:
            self._finish(job, JobStatus.cancelled)
        except ServiceError as e:
            self._finish(job, JobStatus.failed, error=JobError(code=e.code, message=e.message))
        except (StorageError, ImageDecodeError, ValueError) as e:
            code = getattr(e, "code", "invalid_request")
            self._finish(job, JobStatus.failed, error=JobError(code=code, message=str(e)[:500]))

    async def _recover(self, job: Job, e: Exception) -> bool:
        """Apply the recovery table (spec §16). Returns True when the job was re-queued."""
        code = getattr(e, "code", "")
        if job.attempts > 1 + self.settings.job_retries + 1:
            return False
        if code == "out_of_memory" and job.kind == JobKind.generate and job.engine:
            m = self.registry.get(job.engine)
            cur = m.variant(job.request.get("_variant"))
            cur_mem = cur.est_memory_mb if cur else 10**9
            backend = (job.device or "cpu").split(":")[0]
            backend = "cuda" if backend == "cuda" else backend
            lower = [v for v in m.variants if v.est_memory_mb < cur_mem and any(
                b == backend or (b == "cuda" and backend == "cuda") for b in v.backends)]
            if lower:
                v = min(lower, key=lambda v: -v.est_memory_mb)
                job.request["_variant"] = v.id
                job.fallbacks.append(f"out of memory: retrying with lower-memory configuration {v.id}")
                self._requeue(job)
                return True
            return False
        if code == "worker_crash" and job.attempts <= self.settings.job_retries:
            job.fallbacks.append("inference worker crashed and was restarted; retrying job")
            self._requeue(job)
            return True
        if code == "inference_failed" and job.kind == JobKind.generate and job.device not in (None, "cpu") \
                and job.stage.startswith("loading") and job.engine:
            m = self.registry.get(job.engine)
            if "cpu" in m.platforms.get("backends", []):
                job.fallbacks.append(f"{job.device} backend failed to initialise ({getattr(e, 'message', e)}); "
                                     "falling back to CPU")
                job.device = "cpu"
                job.request["_variant"] = next((v.id for v in m.variants if "cpu" in v.backends), None)
                self._requeue(job)
                return True
        if code in ("download_interrupted",) and job.attempts <= self.settings.job_retries + 2:
            job.fallbacks.append("download interrupted; resuming")
            self._requeue(job)
            return True
        return False

    def _requeue(self, job: Job) -> None:
        job.status = JobStatus.queued
        job.stage = "re-queued"
        self.jobs.put(job)
        self._publish(job)
        self._enqueue(job)

    async def _infer(self, job: Job, engine_id: str, variant: str | None, device: str, task: EngineTask,
                     progress: Callable[[float, str], None]) -> WorkerResult:
        m = self.registry.get(engine_id)
        if m.adapter == "procedural":
            ad = self._translator(engine_id)
            cancel = self._cancel[job.id]

            def run() -> WorkerResult:
                t0 = time.perf_counter()
                out = ad.generate(task, EngineContext("cpu", None, "cpu", progress, cancel.is_set))
                return WorkerResult(out.images, out.native, out.info, None, 0.0, time.perf_counter() - t0)

            return await asyncio.get_running_loop().run_in_executor(self._pool, run)
        model_dir = str(self.packages.install_dir(m)) if m.needs_download else None
        w = self.worker(device)
        return await asyncio.get_running_loop().run_in_executor(
            self._pool, lambda: w.run(job.id, engine_id, variant, model_dir, task, progress))

    async def _run_generate(self, job: Job, cancel: threading.Event) -> JobResult:
        payload = {k: v for k, v in job.request.items() if not k.startswith("_")}
        req = GenerateRequest.model_validate(payload)
        refs = [self._resolve_ref(r) for r in req.reference_images]
        engine_id = job.engine or "procedural"
        m = self.registry.get(engine_id)
        device = job.device or "cpu"
        variant = job.request.get("_variant")
        if variant is None:
            if m.adapter == "procedural":
                variant = "cpu"
            else:
                q = self.quals.best(m.id, m.version)
                if q and q.device == device:
                    variant = q.variant
                else:
                    hw = await asyncio.to_thread(self.hardware.report)
                    variant = compatibility(m, hw, None, True, device).variant
        v = m.variant(variant)
        if refs and v is not None and v.runtime == "mlx":
            # Reference images run on PyTorch (the MLX runtime covers text-to-image only)
            torch_v = next((x for x in m.variants if x.runtime == "torch" and device.split(":")[0] in x.backends), None)
            if torch_v is not None:
                job.fallbacks.append(f"reference images use the PyTorch runtime ({torch_v.id} instead of {variant})")
                variant = torch_v.id
        base_seed = req.seed if req.seed is not None else secrets.randbits(31)
        seeds = [(base_seed + i) & 0xFFFFFFFF for i in range(req.variants)]
        ad = self._translator(engine_id)
        try:
            task = ad.translate(req.art_request(), seeds, refs, variant=variant)
        except EngineError as e:
            raise ServiceError(e.code, e.message) from e
        progress = self._progress_cb(job, 0.0, 0.9)
        t0 = time.perf_counter()
        out = await self._infer(job, engine_id, variant, device, task, progress)
        infer_s = time.perf_counter() - t0
        if cancel.is_set():
            raise EngineError("cancelled", "job cancelled")
        self._update(job, stage="post-processing", progress=0.92)
        return await asyncio.to_thread(self._postprocess_generated, job, req, m, variant, device, seeds, out,
                                       infer_s)

    def _postprocess_generated(self, job: Job, req: GenerateRequest, m: Any, variant: str | None, device: str,
                               seeds: list[int], out: WorkerResult, infer_s: float) -> JobResult:
        ids, warnings = [], list(job.fallbacks)
        info = out.info
        warnings.extend(str(n) for n in info.get("notes", []))
        frames = int(info.get("frames", 1))
        cols = int(info.get("columns", frames))
        for i, img in enumerate(out.images):
            c = OutputContract.from_request(req)
            c.frames, c.columns = frames, cols
            if req.asset_type in (AssetType.tile, AssetType.environment, AssetType.tileset):
                c.transparent = False  # tiles and backgrounds are opaque by definition
            c.fit_subject = req.asset_type in SUBJECT_TYPES and not out.native
            t0 = time.perf_counter()
            res = process(img, c, seed=seeds[i], native=out.native)
            fixed, report = validate_and_repair(res.image, c, req.asset_type.value, req.processing.repair, seeds[i])
            proc_s = time.perf_counter() - t0
            pal = res.palette_rgb if res.palette_rgb is not None else None
            if pal is None:
                op = fixed[fixed[..., 3] > 0][:, :3]
                pal = np.unique(op, axis=0) if len(op) and len(np.unique(op, axis=0)) <= 256 else None
            meta = AssetMeta(
                id=new_id(), name=(req.name or (req.prompt[:40] or req.asset_type.value)).strip() or "asset",
                project=req.project, file="", width=fixed.shape[1], height=fixed.shape[0],
                asset_type=req.asset_type, source="procedural" if m.id == "procedural" else "generated",
                created_at=now(), prompt=req.prompt, seed=seeds[i],
                engine=EngineInfo(engine_id=m.id, version=m.version, revision=_revision(m)),
                pipeline_version=PIPELINE_VERSION, request={**req.model_dump(mode="json"), "variant": variant,
                                                            "device": device},
                validation=report, palette=rgb_to_hex(pal) if pal is not None else [],
                frames=frames, frame_width=c.width if frames > 1 else None,
                frame_height=c.height if frames > 1 else None, job_id=job.id,
                timings={"inference_seconds": round(infer_s / max(1, len(out.images)), 4),
                         "processing_seconds": round(proc_s, 4), "load_seconds": round(out.load_seconds, 3)},
                tags=[req.asset_type.value],
            )
            meta.request["pipeline_stages"] = res.stages  # type: ignore[index]
            meta.request["engine_info"] = info  # type: ignore[index]
            self.workspace.save_asset(fixed, meta)
            ids.append(meta.id)
            if not report.compliant:
                warnings.append(f"{meta.id}: failed technical validation: " + "; ".join(report.warnings))
            elif report.warnings:
                warnings.extend(f"{meta.id}: {w}" for w in report.warnings)
            warnings.extend(f"{meta.id}: {n}" for n in res.notes)
        return JobResult(asset_ids=ids, warnings=warnings, data={
            "engine": m.id, "variant": variant, "device": device, "seeds": seeds,
            "inference_seconds": round(infer_s, 3), "peak_memory_bytes": out.peak_memory_bytes})

    async def _run_convert(self, job: Job, cancel: threading.Event) -> JobResult:
        payload = {k: v for k, v in job.request.items() if not k.startswith("_")}
        req = ConvertRequest.model_validate(payload)
        src = self._resolve_ref(req.image)

        def work() -> JobResult:
            from .pixel.palette import resolve_palette

            c = OutputContract(width=req.width or src.shape[1], height=req.height or src.shape[0],
                               palette_rgb=resolve_palette(req.palette, req.palette_preset), max_colors=req.max_colors,
                               transparent=req.transparent_background,
                               alpha_mode=req.processing.alpha_mode.value, outline=req.processing.outline,
                               outline_color=req.processing.outline_color, dither=req.processing.dither.value,
                               seamless=req.processing.seamless, remove_background=req.processing.remove_background)
            auto = req.width is None and req.height is None
            if req.width and not req.height:
                c.height = max(1, round(src.shape[0] * req.width / src.shape[1]))
            if req.height and not req.width:
                c.width = max(1, round(src.shape[1] * req.height / src.shape[0]))
            if req.validate_only:
                from .validate import validate

                c.width, c.height = src.shape[1], src.shape[0]
                # validate the file as it is: transparency is a property of the image, not a demand
                c.transparent = req.transparent_background or bool((src[..., 3] < 255).any())
                rep = validate(src, c, "tile" if c.seamless else None)
                return JobResult(data={"validation": rep.model_dump(mode="json")})
            res = process(src, c, seed=0, native=False, auto_size=auto)
            fixed, report = validate_and_repair(res.image, c, "tile" if c.seamless else None, req.processing.repair)
            src_id = req.image.asset_id
            meta = AssetMeta(id=new_id(), name=req.name or "converted", project=req.project, file="",
                             width=fixed.shape[1], height=fixed.shape[0], source="converted", created_at=now(),
                             pipeline_version=PIPELINE_VERSION, request={**req.model_dump(mode="json", exclude={"image"}),
                                                                         "pipeline_stages": res.stages},
                             validation=report, parent_id=src_id,
                             palette=rgb_to_hex(res.palette_rgb) if res.palette_rgb is not None else [],
                             job_id=job.id, tags=["converted"])
            self.workspace.save_asset(fixed, meta)
            warns = list(report.warnings) + res.notes
            return JobResult(asset_ids=[meta.id], warnings=warns,
                             data={"stages": res.stages,
                                   "grid": res.grid.__dict__ if res.grid else None})

        self._update(job, stage="processing", progress=0.2)
        return await asyncio.to_thread(work)

    async def _run_install(self, job: Job, cancel: threading.Event) -> JobResult:
        m = self.registry.get(job.request["engine_id"])
        loop = asyncio.get_running_loop()
        last = [0.0]

        def prog(done: int, total: int, name: str) -> None:
            t = time.monotonic()
            if t - last[0] < 0.5:
                return
            last[0] = t
            job.progress = round(0.95 * done / max(1, total), 4)
            job.stage = f"downloading {name} ({done / 1e9:.2f}/{total / 1e9:.2f} GB)"
            self.jobs.put(job)
            self._publish(job)

        self._update(job, stage="checking storage")
        st = await loop.run_in_executor(self._pool, lambda: self.packages.install(m, prog, cancel.is_set))
        self._update(job, stage="verifying", progress=0.97)
        problems = await asyncio.to_thread(self.packages.verify, m)
        if problems:
            raise PackageError("corrupt_package", "; ".join(problems))
        data: dict[str, Any] = {"path": str(st.path), "size": st.size}
        if job.request.get("benchmark"):
            try:
                acc = await self.submit_benchmark(m.id, job.request.get("variant"))
                data["benchmark_job_id"] = acc.job_id
            except ServiceError as e:
                data["benchmark_error"] = e.message
        return JobResult(data=data)

    async def _run_benchmark(self, job: Job, cancel: threading.Event) -> JobResult:
        """Representative generation benchmark -> qualification record (spec §2 steps 6-8)."""
        from .benchmark import QUICK_SUITE, STANDARD_SUITE

        m = self.registry.get(job.request["engine_id"])
        variant, device = job.request.get("variant"), job.request.get("device") or "cpu"
        suite = QUICK_SUITE if job.request.get("quick", True) else STANDARD_SUITE
        cases = [c for c in suite if c["asset_type"] in m.asset_types]
        if m.id == "lilipixel-v1":
            cases = [c for c in cases if max(c["width"], c["height"]) <= 64]
        rows, errors = [], []
        peak = 0
        load_s = None
        for i, case in enumerate(cases):
            if cancel.is_set():
                raise EngineError("cancelled", "job cancelled")
            req = GenerateRequest.model_validate({**case, "seed": 1234 + i, "variants": 1, "project": "benchmarks",
                                                  "engine": m.id, "allow_unverified": True})
            ad = self._translator(m.id)
            task = ad.translate(req, [1234 + i], variant=variant)
            prog = self._progress_cb(job, i / len(cases), (i + 1) / len(cases))
            try:
                out = await self._infer(job, m.id, variant, device, task, prog)
            except EngineError as e:
                if e.code == "cancelled":
                    raise
                errors.append(f"{case['prompt']}: {e.code}: {e.message}")
                continue
            if load_s is None:
                load_s = out.load_seconds
            peak = max(peak, out.peak_memory_bytes or 0)
            c = OutputContract.from_request(req)
            c.frames = int(out.info.get("frames", 1))
            c.columns = int(out.info.get("columns", c.frames))
            c.fit_subject = req.asset_type in SUBJECT_TYPES and not out.native
            if req.asset_type in (AssetType.tile, AssetType.environment, AssetType.tileset):
                c.transparent = False
            res = process(out.images[0], c, seed=1234 + i, native=out.native)
            _, rep = validate_and_repair(res.image, c, req.asset_type.value, True)
            rows.append({"prompt": case["prompt"], "asset_type": case["asset_type"], "size": [case["width"], case["height"]],
                         "seconds": round(out.generate_seconds, 3), "compliant": rep.compliant,
                         "repaired": rep.repaired, "colors": rep.metrics.get("color_count")})
        spi = float(np.median([r["seconds"] for r in rows])) if rows else None
        pass_rate = (sum(r["compliant"] for r in rows) / len(rows)) if rows else 0.0
        err = "; ".join(errors)[:800] if errors and not rows else None
        status = classify(spi, bool(rows) and pass_rate >= 0.5, err)
        q = Qualification(engine_id=m.id, engine_version=m.version, variant=variant, device=device, status=status,
                          measured_at=utcnow(), seconds_per_image=spi, load_seconds=load_s,
                          peak_memory_bytes=peak or None, technical_pass_rate=pass_rate, error=err,
                          benchmark={"cases": rows, "errors": errors, "suite": "quick" if job.request.get("quick", True)
                                     else "standard", "app_version": __version__})
        self.quals.put(q)
        return JobResult(warnings=errors, data=q.model_dump(mode="json"))

    # =============================================================== queries
    async def capabilities(self) -> dict[str, Any]:
        hw = await asyncio.to_thread(self.hardware.report)
        installed = self.installed_ids()
        free = hw.get("storage", {}).get("models", {}).get("free_bytes")
        from .registry import PROFILES

        def order(m: Any) -> tuple:
            return (m.status != "active", m.qualification == "experimental",
                    PROFILES.index(m.profiles[0]) if m.profiles else 99, m.download_size)

        engines = []
        for m in sorted(self.registry.all(), key=order):
            q = self.quals.best(m.id, m.version)
            comp = compatibility(m, hw, free, m.id in installed, self.settings.device)
            engines.append({
                "id": m.id, "name": m.name, "version": m.version, "role": m.role,
                "qualification_class": m.qualification, "status": m.status,
                "installed": m.id in installed, "download_size": m.download_size,
                "profiles": m.profiles, "asset_types": m.asset_types, "resolutions": m.resolutions,
                "features": m.features, "defaults": m.defaults,
                "variants": [v.model_dump() for v in m.variants], "licenses": [lic.model_dump() for lic in m.licenses],
                "known_limitations": m.known_limitations, "compatibility": comp.model_dump(),
                "qualification": q.model_dump(mode="json") if q else None,
            })
        return {
            "version": __version__, "pipeline_version": PIPELINE_VERSION, "deployment": self.settings.deployment,
            "runtime": "native", "engines": engines,
            "profiles": assign_profiles(self.registry, self.quals, installed),
            "preferences": self.prefs.data,
            "limits": {"max_variants": self.settings.max_variants, "max_dimension": self.settings.max_dimension,
                       "max_upload_bytes": self.settings.max_upload_bytes, "max_queue": self.settings.max_queue},
            "asset_types": [a.value for a in AssetType], "modes": ["auto", "fast", "quality", "precision",
                                                                   "consistency", "custom"],
            "palettes": PRESETS, "offline": self.settings.offline,
            "workers": [w.status() for w in self.workers.values()],
        }


def _revision(m: Any) -> str | None:
    revs = sorted({f"{f.repo}@{f.revision[:12]}" for f in m.files if f.repo and f.revision})
    return ", ".join(revs) or None

// Browser job scheduler/executor (runs inside the dedicated Web Worker). Same Job JSON shape,
// statuses, idempotency semantics and metadata as the native engine service.
import type { ValidationReport } from '../../api/types.gen';
import type { AssetMeta, ConvertRequest, GenerateRequest, Job, JobAccepted } from '../types';
import { decodeImage } from './decode';
import { candidateVariants, type LiliTask, LiliError, LiliOnnx, type LiliVariant, pickVariant, translate as liliTranslate } from './lili';
import { BROWSER_ENGINES, LILIPIXEL_ONNX, PROCEDURAL } from './manifest';
import { DownloadError, ModelStore } from './modelstore';
import { type Img, uniqueOpaqueColors as uniqueColors } from './pixel/image';
import { packedToHex } from './pixel/palette';
import { contractFromRequest, processImage } from './pixel/pipeline';
import { validate, validateAndRepair } from './pixel/validate';
import { GENERATOR_VERSION, generate as procGenerate } from './procedural/generators';
import { type Qual, Store, StoreError, blankMeta } from './store';
import { b64ToBytes, newId, nowIso, round } from './util';

export const PIPELINE_VERSION = '1.0.0';
export const SLOW_SECONDS_PER_IMAGE = 60;
export const LIMITS = { max_variants: 16, max_dimension: 512, max_upload_bytes: 20 * 1024 * 1024, max_queue: 64 };
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export class JobError extends Error {
  constructor(public code: string, message: string, public status = 400, public alternatives: string[] = []) {
    super(message);
  }
}

export const QUICK_SUITE: Partial<GenerateRequest>[] = [
  { prompt: 'red health potion', asset_type: 'item', width: 32, height: 32, max_colors: 16 },
  { prompt: 'green slime monster', asset_type: 'sprite', width: 32, height: 32, max_colors: 16 },
  { prompt: 'knight with a sword', asset_type: 'character', width: 64, height: 64, max_colors: 24 },
  { prompt: 'grass', asset_type: 'tile', width: 32, height: 32, max_colors: 8, transparent_background: false },
];

type Req = Required<Pick<GenerateRequest, 'prompt' | 'asset_type' | 'width' | 'height' | 'transparent_background' | 'variants' | 'mode' | 'frames' | 'project' | 'reference_strength' | 'allow_unverified'>> & GenerateRequest;

/** The request at art resolution (what engines generate) when processing.pixel_scale > 1. */
export function artRequest<T extends { width: number; height: number; processing?: unknown }>(req: T): T {
  const ps = (req.processing as { pixel_scale?: number } | undefined)?.pixel_scale ?? 1;
  return ps > 1 ? { ...req, width: Math.floor(req.width / ps), height: Math.floor(req.height / ps) } : req;
}

/** Apply the same defaults and limits as the pydantic GenerateRequest. */
export function normalizeGenerate(r: Partial<GenerateRequest>): Req {
  const req = {
    prompt: '', asset_type: 'sprite', style: null, width: 32, height: 32, palette: null, palette_preset: null,
    max_colors: null, transparent_background: true, seed: null, variants: 1, reference_images: [], reference_strength: 0.6,
    mode: 'auto', engine: null, engine_options: {}, processing: {}, frames: 1, project: 'default', name: null,
    idempotency_key: null, allow_unverified: false, ...r,
  } as Req;
  const bad = (m: string) => {
    throw new JobError('validation_error', m, 422);
  };
  if (typeof req.prompt !== 'string') bad('prompt must be a string');
  if (!['sprite', 'character', 'object', 'item', 'icon', 'tile', 'tileset', 'environment', 'animation'].includes(req.asset_type)) bad('invalid asset_type');
  for (const k of ['width', 'height'] as const) if (!Number.isInteger(req[k]) || req[k] < 4 || req[k] > LIMITS.max_dimension) bad(`${k} must be 4..${LIMITS.max_dimension}`);
  if (!Number.isInteger(req.variants) || req.variants < 1 || req.variants > LIMITS.max_variants) bad(`variants must be 1..${LIMITS.max_variants}`);
  if (req.seed != null && (!Number.isInteger(req.seed) || req.seed < 0 || req.seed > 2 ** 32 - 1)) bad('seed must be 0..2^32-1');
  if (req.max_colors != null && (req.max_colors < 2 || req.max_colors > 256)) bad('max_colors must be 2..256');
  if (req.palette) for (const c of req.palette) if (!/^#?[0-9a-fA-F]{6}$/.test(c)) bad(`invalid colour ${c}`);
  if (!['auto', 'fast', 'quality', 'precision', 'consistency', 'custom'].includes(req.mode)) bad('invalid mode');
  if (!Number.isInteger(req.frames) || req.frames < 1 || req.frames > 32) bad('frames must be 1..32');
  const ps = (req.processing as { pixel_scale?: number } | undefined)?.pixel_scale ?? 1;
  if (!Number.isInteger(ps) || ps < 1 || ps > 16) bad('pixel_scale must be 1..16');
  if (ps > 1 && (req.width % ps || req.height % ps)) bad(`width and height must be multiples of the pixel size (${ps})`);
  Store.checkProject(req.project);
  if (req.asset_type === 'animation' && req.frames < 2) req.frames = 4;
  if (req.palette) req.palette = req.palette.map((c) => '#' + c.replace('#', '').toLowerCase());
  return req;
}

async function sha(obj: unknown): Promise<string> {
  const { idempotency_key: _k, ...rest } = obj as Record<string, unknown>;
  void _k;
  const sorted = JSON.stringify(rest, Object.keys(rest).sort());
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sorted));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

function newJob(kind: Job['kind'], request: Record<string, unknown>, key: string | null): Job {
  return {
    id: newId(), kind, status: 'queued', progress: 0, stage: '', created_at: nowIso(), started_at: null, finished_at: null,
    engine: null, device: null, attempts: 0, idempotency_key: key, request, result: null, error: null, fallbacks: [],
  };
}

export class JobRunner {
  private jobs = new Map<string, Job>();
  private cancelFlags = new Set<string>();
  private lanes: Record<string, string[]> = { inference: [], install: [] };
  private running: Record<string, boolean> = { inference: false, install: false };
  private lili: LiliOnnx | null = null;
  private crashReject: ((e: unknown) => void) | null = null;
  private liliStore: ModelStore | null = null;

  constructor(private store: Store, private post: (job: Job) => void) {}

  /**
   * Restore unfinished jobs after a page reload (worker restart): re-queue once, else fail.
   * Only the first open tab recovers: its jobs are still running in that tab's worker, and a second
   * tab must not fail or re-run them. The Web Lock is held for the worker's lifetime.
   */
  async recover(): Promise<void> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    if (locks) {
      const owner = await new Promise<boolean>((resolve) => {
        void locks.request('ngensprite-runtime-owner', { ifAvailable: true }, (lock) => {
          resolve(lock !== null);
          return lock ? new Promise<void>(() => {}) : undefined;
        });
      });
      if (!owner) return;
    }
    for (const j of await this.store.listJobs(500)) {
      if (j.status === 'queued' || j.status === 'running') {
        if (j.status === 'running' && (j.attempts > 1 || j.kind === 'install')) {
          await this.finish(j, 'failed', null, { code: 'interrupted', message: 'interrupted by a page reload', retryable: true, alternatives: [] });
          continue;
        }
        j.status = 'queued';
        j.fallbacks.push('re-queued after the browser runtime restarted');
        await this.save(j);
        this.enqueue(j);
      }
    }
    await this.store.pruneJobs();
  }

  private async save(job: Job, hash?: string): Promise<void> {
    this.jobs.set(job.id, job);
    this.post(structuredClone(job)); // tell the page first; persisting must not delay progress
    await this.store.putJob(job, hash);
  }

  private queued(): number {
    return this.lanes.inference.length + this.lanes.install.length;
  }

  async getJob(id: string): Promise<Job> {
    const j = this.jobs.get(id) ?? (await this.store.getJob(id));
    if (!j) throw new JobError('not_found', 'job not found', 404);
    return j;
  }

  private async idempotent(req: { idempotency_key?: string | null }, hash: string): Promise<JobAccepted | null> {
    if (!req.idempotency_key) return null;
    const found = await this.store.jobByIdempotency(req.idempotency_key);
    if (!found) return null;
    if (found.hash && found.hash !== hash) throw new JobError('idempotency_conflict', 'idempotency key was already used with a different request', 409);
    return { job_id: found.job.id, status: found.job.status, deduplicated: true };
  }

  private enqueue(job: Job): void {
    const lane = job.kind === 'install' ? 'install' : 'inference';
    this.lanes[lane].push(job.id);
    void this.pump(lane);
  }

  private async pump(lane: string): Promise<void> {
    if (this.running[lane]) return;
    this.running[lane] = true;
    try {
      while (this.lanes[lane].length) {
        const id = this.lanes[lane].shift() as string;
        const job = await this.getJob(id).catch(() => null);
        if (!job || TERMINAL.has(job.status)) continue;
        await this.run(job);
      }
    } finally {
      this.running[lane] = false;
    }
  }

  // ---------------------------------------------------------------- submission
  async submitGenerate(raw: Partial<GenerateRequest>): Promise<JobAccepted> {
    const req = normalizeGenerate(raw);
    const hash = await sha(req);
    const dup = await this.idempotent(req, hash);
    if (dup) return dup;
    if (this.queued() >= LIMITS.max_queue) throw new JobError('queue_full', 'the job queue is full; retry later', 429);
    const choice = await this.choose(artRequest(req)); // engines are chosen for the art size
    const job = newJob('generate', req as unknown as Record<string, unknown>, req.idempotency_key ?? null);
    job.engine = choice.engine;
    job.device = choice.device;
    job.fallbacks = choice.notes;
    await this.save(job, hash);
    this.enqueue(job);
    return { job_id: job.id, status: job.status, deduplicated: false };
  }

  async submitConvert(raw: Partial<ConvertRequest>): Promise<JobAccepted> {
    if (!raw.image || (raw.image.asset_id == null) === (raw.image.data == null)) throw new JobError('validation_error', 'image needs exactly one of asset_id or data', 422);
    const req = { width: null, height: null, palette: null, palette_preset: null, max_colors: 16, processing: {}, transparent_background: false,
      validate_only: false, project: 'default', name: null, idempotency_key: null, ...raw } as ConvertRequest & { project: string };
    Store.checkProject(req.project);
    const hash = await sha(req);
    const dup = await this.idempotent(req, hash);
    if (dup) return dup;
    await this.resolveRef(req.image); // validate synchronously
    const job = newJob('convert', req as unknown as Record<string, unknown>, req.idempotency_key ?? null);
    job.engine = 'pixel-pipeline';
    job.device = 'cpu';
    await this.save(job, hash);
    this.enqueue(job);
    return { job_id: job.id, status: job.status, deduplicated: false };
  }

  async submitInstall(engineId: string, benchmark = true): Promise<JobAccepted> {
    if (engineId !== LILIPIXEL_ONNX.id) throw new JobError('nothing_to_install', `${engineId} has no downloadable files`);
    for (const j of this.jobs.values()) {
      if (j.kind === 'install' && j.engine === engineId && !TERMINAL.has(j.status)) return { job_id: j.id, status: j.status, deduplicated: true };
    }
    const job = newJob('install', { engine_id: engineId, benchmark }, null);
    job.engine = engineId;
    await this.save(job);
    this.enqueue(job);
    return { job_id: job.id, status: job.status, deduplicated: false };
  }

  async submitBenchmark(engineId: string): Promise<JobAccepted> {
    const m = BROWSER_ENGINES.find((e) => e.id === engineId);
    if (!m) throw new JobError('unknown_engine', `unknown engine ${engineId}`, 404);
    let device = 'cpu';
    let variant: string | null = 'cpu';
    if (m.id === LILIPIXEL_ONNX.id) {
      if (!(await (await this.modelStore()).isInstalled())) throw new JobError('not_installed', `${engineId} is not installed`, 409);
      variant = 'auto'; // the benchmark measures every candidate backend and keeps the fastest
      device = 'auto';
    }
    const job = newJob('benchmark', { engine_id: engineId, variant, quick: true, device }, null);
    job.engine = engineId;
    job.device = device;
    await this.save(job);
    this.enqueue(job);
    return { job_id: job.id, status: job.status, deduplicated: false };
  }

  async cancel(id: string): Promise<Job> {
    const job = await this.getJob(id);
    if (TERMINAL.has(job.status)) return job;
    this.cancelFlags.add(id);
    if (job.status === 'queued') {
      for (const lane of Object.values(this.lanes)) {
        const i = lane.indexOf(id);
        if (i >= 0) lane.splice(i, 1);
      }
      await this.finish(job, 'cancelled');
    } else {
      job.stage = 'cancelling';
      await this.save(job);
    }
    return job;
  }

  // ---------------------------------------------------------------- engine selection (mirrors selector.py)
  async modelStore(): Promise<ModelStore> {
    if (!this.liliStore) this.liliStore = await ModelStore.open(LILIPIXEL_ONNX);
    return this.liliStore;
  }

  private async liliState(): Promise<{ installed: boolean; qual: Qual | undefined }> {
    const installed = await (await this.modelStore()).isInstalled().catch(() => false);
    const quals = (await this.store.quals()).filter((q) => q.engine_id === LILIPIXEL_ONNX.id && q.engine_version === LILIPIXEL_ONNX.version);
    const order = { verified: 0, slow: 1, untested: 2, failed: 3 };
    quals.sort((a, b) => order[a.status] - order[b.status]);
    return { installed, qual: quals[0] };
  }

  async choose(req: Req): Promise<{ engine: string; device: string; notes: string[] }> {
    const at = req.asset_type;
    const side = Math.max(req.width, req.height);
    const liliSupports = side <= 64 && LILIPIXEL_ONNX.asset_types.includes(at) && !req.reference_images?.length;
    if (req.engine) {
      if (req.engine === PROCEDURAL.id) {
        if (req.reference_images?.length) throw new JobError('unsupported', 'procedural engine does not support reference images', 422);
        return { engine: 'procedural', device: 'cpu', notes: [] };
      }
      if (req.engine !== LILIPIXEL_ONNX.id) {
        throw new JobError('unknown_engine', `engine ${req.engine} is not available in the browser runtime (available: procedural, ${LILIPIXEL_ONNX.id})`, 422, ['procedural']);
      }
      const st = await this.liliState();
      if (!st.installed) throw new JobError('not_installed', `${req.engine} is not installed`, 422, ['procedural']);
      if (!liliSupports) throw new JobError('unsupported', `${req.engine} supports ${LILIPIXEL_ONNX.asset_types.join('/')} up to 64 px without references`, 422, ['procedural']);
      const status = st.qual?.status ?? 'untested';
      const device = st.qual?.device ?? ((await pickVariant()).startsWith('webgpu') ? 'webgpu' : 'wasm');
      const notes: string[] = [];
      if (status === 'untested' || status === 'failed') {
        if (!req.allow_unverified) throw new JobError('unverified', `${req.engine} qualification is '${status}' on ${device}; benchmark it or set allow_unverified`, 422);
        notes.push(`${req.engine} ran before it was benchmarked on ${device} (${status} configuration)`);
      } else if (status === 'slow') notes.push(`${req.engine} is qualified as Slow on ${device}`);
      return { engine: req.engine, device, notes };
    }
    if (req.mode === 'custom') throw new JobError('engine_required', 'Custom mode requires an explicit engine', 422);
    if (req.mode === 'consistency' || req.reference_images?.length) {
      throw new JobError('unsupported', 'no browser engine supports reference-based generation; use the Local Engine', 422, ['sd15-pixel', 'sdxl-pixel', 'flux2-klein-4b-pixel']);
    }
    const st = await this.liliState();
    const ok = st.installed && liliSupports && (st.qual?.status === 'verified' || st.qual?.status === 'slow' || (req.allow_unverified && st.qual?.status !== 'failed'));
    const notes: string[] = [];
    let useLili = false;
    if (ok) {
      if (req.mode === 'fast') useLili = false;
      else if (['tileset', 'animation', 'tile'].includes(at)) useLili = false;
      else useLili = req.mode === 'quality' || req.mode === 'precision' || st.qual?.status === 'verified';
    }
    if (useLili) {
      const device = st.qual?.device ?? ((await pickVariant()).startsWith('webgpu') ? 'webgpu' : 'wasm');
      if (st.qual?.status === 'slow') notes.push(`${LILIPIXEL_ONNX.id} is qualified as Slow on ${device}`);
      if (!st.qual) notes.push(`${LILIPIXEL_ONNX.id} has not been benchmarked on ${device} (unverified configuration)`);
      return { engine: LILIPIXEL_ONNX.id, device, notes };
    }
    if (!st.installed && !['tileset', 'animation'].includes(at)) notes.push('no qualified AI engine installed for this request; used procedural generator');
    else if (st.installed && !useLili) {
      const why = !liliSupports ? `it supports ${LILIPIXEL_ONNX.asset_types.join('/')} up to 64 px without references`
        : req.mode === 'fast' ? 'Fast mode prefers the instant generator'
          : ['tile', 'tileset', 'animation'].includes(at) ? `the procedural generator handles ${at}s`
            : st.qual?.status === 'failed' ? 'its benchmark failed on this device'
              : `it is rated ${st.qual?.status ?? 'untested'} on this device`;
      notes.push(`${LILIPIXEL_ONNX.id} is installed but Auto used the procedural generator because ${why}; choose the AI engine to use it`);
    }
    return { engine: 'procedural', device: 'cpu', notes };
  }

  // ---------------------------------------------------------------- execution
  private cancelled(id: string): () => boolean {
    return () => this.cancelFlags.has(id);
  }

  private async finish(job: Job, status: Job['status'], result: Job['result'] = null, error: Job['error'] = null): Promise<void> {
    job.status = status;
    job.finished_at = nowIso();
    if (result) job.result = result;
    if (error) job.error = error;
    if (status === 'succeeded') job.progress = 1;
    this.cancelFlags.delete(job.id);
    await this.save(job);
  }

  private progressCb(job: Job, lo = 0, hi = 1) {
    let last = 0;
    return (p: number, stage: string) => {
      const t = performance.now();
      if (t - last < 150 && p < 1) return;
      last = t;
      job.progress = round(lo + (hi - lo) * Math.max(0, Math.min(1, p)), 4);
      job.stage = stage;
      void this.save(job);
    };
  }

  private async run(job: Job): Promise<void> {
    if (this.cancelFlags.has(job.id)) return this.finish(job, 'cancelled');
    job.attempts += 1;
    job.status = 'running';
    job.started_at = job.started_at ?? nowIso();
    job.stage = 'starting';
    await this.save(job);
    try {
      // An uncaught error inside ONNX Runtime can leave its promises pending forever; failRunning()
      // (called from the worker's error/unhandledrejection handlers) rejects this race instead.
      const crash = new Promise<never>((_, reject) => {
        if (job.kind !== 'install') this.crashReject = reject;
      });
      const work = job.kind === 'generate' ? this.runGenerate(job)
        : job.kind === 'convert' ? this.runConvert(job)
          : job.kind === 'install' ? this.runInstall(job) : this.runBenchmark(job);
      crash.catch(() => {}); // never surfaces as an unhandled rejection once the race has settled
      const result = await Promise.race([work, crash]);
      this.crashReject = null;
      await this.finish(job, 'succeeded', result);
    } catch (e) {
      this.crashReject = null;
      const err = e as { code?: string; message?: string; retryable?: boolean; alternatives?: string[] };
      if (err.code === 'cancelled' || this.cancelFlags.has(job.id)) return this.finish(job, 'cancelled');
      if (err.code === 'download_interrupted' && job.attempts <= 3) {
        job.fallbacks.push('download interrupted; resuming');
        job.status = 'queued';
        await this.save(job);
        this.enqueue(job);
        return;
      }
      if (err.code === 'worker_crash') {
        await this.lili?.unload().catch(() => {});
        this.lili = null; // engine state is unknown after a runtime crash; reload on next use
      }
      const code = err.code ?? (e instanceof StoreError ? e.code : 'inference_failed');
      await this.finish(job, 'failed', null, { code, message: String(err.message ?? e).slice(0, 500), retryable: !!err.retryable, alternatives: err.alternatives ?? [] });
    }
  }

  private async ensureLili(job: Job, variantHint?: string | null): Promise<{ engine: LiliOnnx; variant: LiliVariant; load: number }> {
    const store = await this.modelStore();
    if (!(await store.isInstalled())) throw new LiliError('not_installed', 'LiliPixel ONNX is not installed (browser storage may have been evicted); reinstall it', ['procedural']);
    if (!this.lili) this.lili = new LiliOnnx(store);
    const preferred = await this.store.getKv<LiliVariant | null>('lili_variant', null);
    let variant = (variantHint && variantHint !== 'auto' ? variantHint as LiliVariant : null) || preferred || (await pickVariant());
    job.device = variant.startsWith('webgpu') ? 'webgpu' : 'wasm';
    const stage = this.progressCb(job, 0, 0.05);
    let load = 0;
    try {
      load = await this.lili.load(variant, (s) => stage(0, s));
    } catch (e) {
      if (variant.startsWith('webgpu')) {
        // unsupported acceleration backend: explicit CPU (WASM) fallback
        job.fallbacks.push(`WebGPU initialisation failed (${(e as Error).message}); falling back to WASM`);
        variant = 'wasm-f32';
        job.device = 'wasm';
        load = await this.lili.load(variant, (s) => stage(0, s));
      } else throw e;
    }
    return { engine: this.lili, variant, load };
  }

  /** Time one CFG sampling step at 16 px on each candidate backend; persist and return the fastest. */
  private async measureBackends(job: Job): Promise<{ best: LiliVariant; timings: Record<string, number | string> }> {
    const store = await this.modelStore();
    if (!this.lili) this.lili = new LiliOnnx(store);
    const timings: Record<string, number | string> = {};
    let best: LiliVariant | null = null;
    const variants = await candidateVariants();
    const stage = this.progressCb(job, 0, 0.1);
    for (const [i, v] of variants.entries()) {
      if (this.cancelFlags.has(job.id)) throw new LiliError('cancelled', 'job cancelled');
      stage(i / variants.length, `testing ${v.startsWith('webgpu') ? 'GPU (WebGPU)' : 'CPU (WASM)'} ${v.endsWith('f16') ? 'half precision' : ''}`.trim());
      try {
        await this.lili.load(v);
        const task = liliTranslate(normalizeGenerate({ prompt: 'red potion', asset_type: 'item', width: 16, height: 16 }), [1]);
        // Warm up first: the first run on WebGPU compiles its shaders, a one-off cost that made the GPU
        // look no faster than the CPU. Then time sampling steps only (not prompt encoding).
        task.steps = 1;
        await this.lili.generate(task, this.cancelled(job.id), () => {});
        task.steps = 4;
        const marks: number[] = [];
        await this.lili.generate(task, this.cancelled(job.id), () => marks.push(performance.now()));
        timings[v] = Math.round((marks[marks.length - 1] - marks[0]) / (marks.length - 1)) / 1000;
        if (best === null || (timings[v] as number) < (timings[best] as number)) best = v;
      } catch (e) {
        timings[v] = `failed: ${(e as Error).message.slice(0, 120)}`;
      }
    }
    if (!best) throw new LiliError('inference_failed', `no browser backend could run LiliPixel: ${JSON.stringify(timings)}`);
    await this.store.setKv('lili_variant', best);
    job.fallbacks.push(`backend step timings (16px, per CFG step after warm-up): ${Object.entries(timings).map(([k, t]) => `${k}=${t}${typeof t === 'number' ? 's' : ''}`).join(', ')}; using ${best}`);
    return { best, timings };
  }

  private async infer(job: Job, engine: string, req: Req, seeds: number[], lo: number, hi: number, variant?: string | null):
    Promise<{ images: Img[]; native: boolean; info: Record<string, unknown>; seconds: number; load: number; variant: string }> {
    if (engine === 'procedural') {
      const t0 = performance.now();
      const images: Img[] = [];
      let info: Record<string, unknown> = {};
      for (let i = 0; i < seeds.length; i++) {
        if (this.cancelFlags.has(job.id)) throw new LiliError('cancelled', 'job cancelled');
        const r = procGenerate(req.asset_type, req.prompt, req.width, req.height, seeds[i], req.frames);
        images.push({ w: r.width, h: r.height, d: r.rgba });
        info = { ...r.info };
        this.progressCb(job, lo, hi)((i + 1) / seeds.length, `generated ${i + 1}/${seeds.length}`);
        await new Promise((res) => setTimeout(res, 0)); // let cancel messages through
      }
      return { images, native: true, info, seconds: (performance.now() - t0) / 1000, load: 0, variant: 'cpu' };
    }
    let task: LiliTask;
    try {
      task = liliTranslate(req, seeds);
    } catch (e) {
      throw new JobError((e as LiliError).code ?? 'unsupported', (e as Error).message, 422, (e as LiliError).alternatives);
    }
    let { engine: lili, variant: v, load } = await this.ensureLili(job, variant);
    const t0 = performance.now();
    let images: Img[];
    try {
      images = await lili.generate(task, this.cancelled(job.id), this.progressCb(job, lo + (hi - lo) * 0.05, hi));
    } catch (e) {
      if (v !== 'webgpu-f16' || (e as { code?: string }).code === 'cancelled') throw e;
      // f16 kernels can fail at run time on adapters without usable shader-f16: retry in f32 (reported)
      job.fallbacks.push(`WebGPU f16 inference failed (${(e as Error).message.slice(0, 120)}); retrying with the f32 graph`);
      ({ engine: lili, variant: v, load } = await this.ensureLili(job, 'webgpu-f32'));
      images = await lili.generate(task, this.cancelled(job.id), this.progressCb(job, lo + (hi - lo) * 0.05, hi));
    }
    return { images, native: task.genSize === req.width && req.width === req.height, seconds: (performance.now() - t0) / 1000, load, variant: v,
      info: { steps: task.steps, guidance: task.guidance, gen_size: task.genSize, prompt_used: task.prompt, backend: v, notes: lili.truncationNotes(task.prompt) } };
  }

  private async runGenerate(job: Job): Promise<Job['result']> {
    const req = normalizeGenerate(job.request as Partial<GenerateRequest>);
    const engine = job.engine ?? 'procedural';
    const base = req.seed != null ? req.seed : crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
    const seeds = Array.from({ length: req.variants }, (_, i) => (base + i) >>> 0);
    const out = await this.infer(job, engine, artRequest(req), seeds, 0, 0.9); // generate at the art size
    job.stage = 'post-processing';
    job.progress = 0.92;
    await this.save(job);
    const ids: string[] = [];
    const warnings = [...job.fallbacks, ...((out.info.notes as string[] | undefined) ?? [])];
    const frames = Number(out.info.frames ?? 1);
    const cols = Number(out.info.columns ?? frames);
    const m = engine === 'procedural' ? PROCEDURAL : LILIPIXEL_ONNX;
    for (let i = 0; i < out.images.length; i++) {
      const c = contractFromRequest(req);
      c.frames = frames;
      c.columns = cols;
      if (['tile', 'environment', 'tileset'].includes(req.asset_type)) c.transparent = false;
      const t0 = performance.now();
      const res = processImage(out.images[i], c, seeds[i], out.native);
      const [fixed, report] = validateAndRepair(res.image, c, req.asset_type, req.processing?.repair ?? true, seeds[i]);
      const procS = (performance.now() - t0) / 1000;
      const pal = res.palette ?? (() => {
        const u = uniqueColors(fixed);
        return u.length <= 256 ? u : null;
      })();
      const id = newId();
      const meta: AssetMeta = {
        ...blankMeta(id, req.project, fixed.w, fixed.h, engine === 'procedural' ? 'procedural' : 'generated'),
        name: (req.name || req.prompt.slice(0, 40) || req.asset_type).trim() || 'asset',
        asset_type: req.asset_type, prompt: req.prompt, seed: seeds[i],
        engine: { engine_id: m.id, version: m.version, revision: m.revision ? `${m.repo}@${m.revision.slice(0, 12)}` : null },
        pipeline_version: PIPELINE_VERSION,
        request: { ...(req as unknown as Record<string, unknown>), variant: out.variant, device: job.device, runtime: 'browser',
          pipeline_stages: res.stages, engine_info: { ...out.info, generator_version: engine === 'procedural' ? GENERATOR_VERSION : undefined } },
        validation: report,
        palette: pal ? pal.map(packedToHex) : [],
        frames, frame_width: frames > 1 ? c.width : null, frame_height: frames > 1 ? c.height : null,
        job_id: job.id, tags: [req.asset_type],
        timings: { inference_seconds: round(out.seconds / Math.max(1, out.images.length), 4), processing_seconds: round(procS, 4), load_seconds: round(out.load, 3) },
      };
      await this.store.saveAsset(fixed, meta);
      ids.push(id);
      if (!report.compliant) warnings.push(`${id}: failed technical validation: ${report.warnings.join('; ')}`);
      else warnings.push(...report.warnings.map((w) => `${id}: ${w}`));
      warnings.push(...res.notes.map((n) => `${id}: ${n}`));
    }
    return { asset_ids: ids, warnings, data: { engine, variant: out.variant, device: job.device, seeds, inference_seconds: round(out.seconds, 3), peak_memory_bytes: null } };
  }

  private async resolveRef(ref: { asset_id?: string | null; data?: string | null }): Promise<Img> {
    try {
      if (ref.asset_id) return await this.store.readImage(ref.asset_id);
      return await decodeImage(b64ToBytes(ref.data ?? ''), LIMITS.max_upload_bytes);
    } catch (e) {
      if (e instanceof StoreError) throw new JobError(e.code, e.message, e.code === 'not_found' ? 404 : 400);
      throw new JobError('invalid_image', (e as Error).message);
    }
  }

  private async runConvert(job: Job): Promise<Job['result']> {
    const req = job.request as unknown as ConvertRequest & { project: string };
    const src = await this.resolveRef(req.image);
    job.stage = 'processing';
    job.progress = 0.2;
    await this.save(job);
    const c = contractFromRequest({ width: req.width ?? src.w, height: req.height ?? src.h, palette: req.palette, palette_preset: req.palette_preset,
      max_colors: req.max_colors, transparent_background: req.transparent_background, processing: req.processing ?? {} });
    const auto = req.width == null && req.height == null;
    if (req.width && !req.height) c.height = Math.max(1, Math.round((src.h * req.width) / src.w));
    if (req.height && !req.width) c.width = Math.max(1, Math.round((src.w * req.height) / src.h));
    if (req.validate_only) {
      c.width = src.w;
      c.height = src.h;
      return { asset_ids: [], warnings: [], data: { validation: validate(src, c, c.seamless ? 'tile' : null) as unknown as ValidationReport } };
    }
    const res = processImage(src, c, 0, false, auto);
    const [fixed, report] = validateAndRepair(res.image, c, c.seamless ? 'tile' : null, req.processing?.repair ?? true);
    const id = newId();
    const { image: _img, ...reqRest } = req;
    void _img;
    const meta: AssetMeta = {
      ...blankMeta(id, req.project, fixed.w, fixed.h, 'converted'), name: req.name || 'converted', pipeline_version: PIPELINE_VERSION,
      request: { ...(reqRest as Record<string, unknown>), pipeline_stages: res.stages, runtime: 'browser' }, validation: report,
      parent_id: req.image.asset_id ?? null, palette: res.palette ? res.palette.map(packedToHex) : [], job_id: job.id, tags: ['converted'],
    };
    await this.store.saveAsset(fixed, meta);
    return { asset_ids: [id], warnings: [...report.warnings, ...res.notes], data: { stages: res.stages, grid: res.grid } };
  }

  private async runInstall(job: Job): Promise<Job['result']> {
    const store = await this.modelStore();
    job.stage = 'checking storage';
    await this.save(job);
    let last = 0;
    const endpoint = await this.store.getKv<string>('hf_endpoint', 'https://huggingface.co');
    try {
      await store.install(({ done, total, file }) => {
        const t = performance.now();
        if (t - last < 500) return;
        last = t;
        job.progress = round((0.95 * done) / Math.max(1, total), 4);
        job.stage = `downloading model (${(done / 1e9).toFixed(2)} of ${(total / 1e9).toFixed(2)} GB)`;
        void file;
        void this.save(job);
      }, this.cancelled(job.id), endpoint);
    } catch (e) {
      if (e instanceof DownloadError) throw e;
      throw new DownloadError('download_failed', (e as Error).message, true);
    }
    job.stage = 'verifying';
    job.progress = 0.97;
    await this.save(job);
    const problems = await store.verify(false);
    if (problems.length) throw new DownloadError('corrupt_package', problems.join('; '));
    const data: Record<string, unknown> = { backend: store.backend, size: LILIPIXEL_ONNX.files.reduce((a, f) => a + f.size, 0) };
    if ((job.request as { benchmark?: boolean }).benchmark) {
      try {
        data.benchmark_job_id = (await this.submitBenchmark(LILIPIXEL_ONNX.id)).job_id;
      } catch (e) {
        data.benchmark_error = (e as Error).message;
      }
    }
    return { asset_ids: [], warnings: [], data };
  }

  private async runBenchmark(job: Job): Promise<Job['result']> {
    const rq = job.request as { engine_id: string; variant: string | null; device: string };
    const m = BROWSER_ENGINES.find((e) => e.id === rq.engine_id) ?? PROCEDURAL;
    let cases = QUICK_SUITE.filter((c) => m.asset_types.includes(c.asset_type as string));
    if (m.id === LILIPIXEL_ONNX.id) cases = cases.filter((c) => Math.max(c.width ?? 32, c.height ?? 32) <= 64);
    const rows: Record<string, unknown>[] = [];
    const errors: string[] = [];
    let load: number | null = null;
    let variant = rq.variant;
    if (m.id === LILIPIXEL_ONNX.id && (variant === 'auto' || !variant)) {
      variant = (await this.measureBackends(job)).best;
      job.device = variant.startsWith('webgpu') ? 'webgpu' : 'wasm';
    }
    for (let i = 0; i < cases.length; i++) {
      if (this.cancelFlags.has(job.id)) throw new LiliError('cancelled', 'job cancelled');
      const req = normalizeGenerate({ ...cases[i], seed: 1234 + i, variants: 1, project: 'benchmarks', engine: m.id, allow_unverified: true });
      try {
        const out = await this.infer(job, m.id, req, [1234 + i], i / cases.length, (i + 1) / cases.length, variant);
        variant = out.variant;
        if (job.device !== 'cpu') job.device = out.variant.startsWith('webgpu') ? 'webgpu' : 'wasm';
        if (load === null) load = out.load;
        const c = contractFromRequest(req);
        c.frames = Number(out.info.frames ?? 1);
        c.columns = Number(out.info.columns ?? c.frames);
        if (['tile', 'environment', 'tileset'].includes(req.asset_type)) c.transparent = false;
        const res = processImage(out.images[0], c, 1234 + i, out.native);
        const [, rep] = validateAndRepair(res.image, c, req.asset_type, true);
        rows.push({ prompt: req.prompt, asset_type: req.asset_type, size: [req.width, req.height], seconds: round(out.seconds, 3),
          compliant: rep.compliant, repaired: rep.repaired, colors: rep.metrics.color_count });
      } catch (e) {
        if ((e as { code?: string }).code === 'cancelled') throw e;
        errors.push(`${req.prompt}: ${(e as { code?: string }).code ?? 'error'}: ${(e as Error).message}`);
      }
    }
    const secs = rows.map((r) => r.seconds as number).sort((a, b) => a - b);
    const spi = secs.length ? (secs.length % 2 ? secs[(secs.length - 1) / 2] : (secs[secs.length / 2 - 1] + secs[secs.length / 2]) / 2) : null;
    const pass = rows.length ? rows.filter((r) => r.compliant).length / rows.length : 0;
    const err = errors.length && !rows.length ? errors.join('; ').slice(0, 800) : null;
    const status: Qual['status'] = err || !rows.length || pass < 0.5 ? 'failed' : spi !== null && spi > SLOW_SECONDS_PER_IMAGE ? 'slow' : 'verified';
    const q: Qual = {
      engine_id: m.id, engine_version: m.version, variant, device: job.device ?? 'cpu', status, measured_at: nowIso(),
      seconds_per_image: spi, load_seconds: load, peak_memory_bytes: null, technical_pass_rate: pass, error: err,
      benchmark: { cases: rows, errors, suite: 'quick', runtime: 'browser' },
    };
    await this.store.putQual(q);
    return { asset_ids: [], warnings: errors, data: q as unknown as Record<string, unknown> };
  }

  /** Fail the running inference job after an uncaught runtime error in the worker. */
  failRunning(message: string): void {
    const reject = this.crashReject;
    this.crashReject = null;
    reject?.(Object.assign(new Error(`inference runtime error: ${message}`), { code: 'worker_crash', retryable: true,
      alternatives: ['procedural'] }));
  }

  async removeEngine(engineId: string): Promise<void> {
    if (engineId !== LILIPIXEL_ONNX.id) throw new JobError('nothing_to_remove', `${engineId} has no downloaded files`);
    await this.lili?.unload();
    this.lili = null;
    await (await this.modelStore()).remove();
    await this.store.removeQuals(engineId);
  }

  async verifyEngine(engineId: string, deep: boolean): Promise<{ ok: boolean; problems: string[] }> {
    if (engineId !== LILIPIXEL_ONNX.id) return { ok: true, problems: [] };
    const problems = await (await this.modelStore()).verify(deep);
    return { ok: !problems.length, problems };
  }
}

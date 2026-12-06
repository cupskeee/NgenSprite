// BrowserRuntime: the "No Local Engine" deployment. Generation, processing, storage and
// qualification run entirely in the page (Web Worker + IndexedDB + OPFS); no server is involved.
import type {
  AssetMeta, AssetQuery, AssetSave, Capabilities, ConvertRequest, EngineSummary, ExportFormat, GenerateRequest,
  HardwareReport, Job, JobAccepted, ProfileState, ProjectInfo, Runtime, StorageInfo,
} from '../types';
import { decodeImage, toImageData } from './decode';
import { exportAsset } from './exports';
import { type BrowserHardware, probeBrowser } from './hardware';
import { LIMITS, PIPELINE_VERSION } from './jobs';
import { BROWSER_ENGINES, type BrowserEngineManifest, LILIPIXEL_ONNX, downloadSize } from './manifest';
import { ModelStore } from './modelstore';
import { encodePng } from './pixel/png';
import { PRESETS } from './pixel/palette';
import { upscale } from './pixel/image';
import { type Qual, Store, blankMeta } from './store';
import { b64ToBytes, newId, nowIso } from './util';
import type { WorkerMessage, WorkerRequest } from './worker';

import pkg from '../../../package.json';

/** Single source of truth: web/package.json (kept equal to pyproject.toml by the release workflow). */
export const VERSION: string = pkg.version;
const PROFILES = ['low', 'medium', 'high', 'extra-high', 'max'] as const;

export class RuntimeError extends Error {
  constructor(public code: string, message: string, public status = 400, public alternatives: string[] = []) {
    super(message);
  }
}

export class BrowserRuntime implements Runtime {
  readonly kind = 'browser' as const;
  private worker!: Worker;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private listeners = new Set<(job: Job) => void>();
  private hw: BrowserHardware | null = null;
  private restarts = 0;
  private busyJob: string | null = null;
  private urls = new Map<string, string>();

  private constructor(private store: Store, private models: ModelStore) {
    this.startWorker();
  }

  static async create(): Promise<BrowserRuntime> {
    const store = await Store.open();
    await store.ensureProject('default');
    try {
      await navigator.storage?.persist?.();
    } catch {
      // best effort
    }
    return new BrowserRuntime(store, await ModelStore.open(LILIPIXEL_ONNX));
  }

  // ------------------------------------------------------------------ worker plumbing
  private startWorker(): void {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'ngensprite-inference' });
    this.worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
      const m = ev.data;
      if (m.type === 'job') {
        const job = m.job as Job;
        this.busyJob = job.status === 'running' ? job.id : this.busyJob === job.id ? null : this.busyJob;
        for (const l of this.listeners) l(job);
      } else if (m.type === 'reply') {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.ok) p.resolve(m.result);
        else p.reject(new RuntimeError(m.error.code, m.error.message, m.error.status ?? 400, m.error.alternatives ?? []));
      }
    };
    this.worker.onerror = (ev) => {
      // worker crash: fail pending calls, restart; the new worker re-queues/fails interrupted jobs
      ev.preventDefault?.();
      for (const p of this.pending.values()) p.reject(new RuntimeError('worker_crash', `inference worker crashed: ${ev.message}`, 500));
      this.pending.clear();
      this.worker.terminate();
      this.restarts++;
      this.startWorker();
    };
  }

  private call<T>(op: WorkerRequest['op'], ...args: unknown[]): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, op, args } satisfies WorkerRequest);
    });
  }

  // ------------------------------------------------------------------ capabilities
  async hardware(refresh = false): Promise<HardwareReport> {
    if (!this.hw || refresh) this.hw = await probeBrowser();
    return this.hw as unknown as HardwareReport;
  }

  private async engineSummary(m: BrowserEngineManifest, quals: Qual[], hw: BrowserHardware): Promise<EngineSummary> {
    const installed = m.files.length ? await this.models.isInstalled() : true;
    const order = { verified: 0, slow: 1, untested: 2, failed: 3 };
    const q = quals.filter((x) => x.engine_id === m.id && x.engine_version === m.version).sort((a, b) => order[a.status] - order[b.status])[0];
    const size = downloadSize(m);
    const free = hw.storage.quota_bytes !== null ? hw.storage.quota_bytes - (hw.storage.usage_bytes ?? 0) : null;
    const reasons: string[] = [];
    const warnings: string[] = [];
    let device = 'cpu';
    let variant: string | null = 'cpu';
    if (m.files.length) {
      device = hw.webgpu.available ? 'webgpu' : 'wasm';
      variant = hw.webgpu.available ? (hw.webgpu.shader_f16 ? 'webgpu-f16' : 'webgpu-f32') : 'wasm-f32';
      if (!hw.wasm.supported) reasons.push('WebAssembly unavailable');
      if (!installed && free !== null && free < size * 1.05) reasons.push(`needs ${(size / 1e9).toFixed(2)} GB browser storage, ${(free / 1e9).toFixed(2)} GB available`);
      if (!hw.webgpu.available) warnings.push(`WebGPU unavailable (${hw.webgpu.error ?? 'unknown'}): WASM inference is very slow`);
    }
    const v = m.variants.find((x) => x.id === variant) ?? m.variants[0];
    return {
      id: m.id, name: m.name, version: m.version, role: m.role, qualification_class: m.qualification_class, status: 'active',
      installed, download_size: size, profiles: m.profiles, asset_types: m.asset_types, resolutions: m.resolutions,
      features: m.features, defaults: m.defaults, variants: m.variants, licenses: m.licenses, known_limitations: m.known_limitations,
      compatibility: {
        compatible: reasons.length === 0, reasons, warnings, device, variant, required_memory_mb: v?.est_memory_mb ?? 0,
        available_memory_mb: hw.device_memory_gb ? hw.device_memory_gb * 1024 : null, download_bytes: installed ? 0 : size,
        free_storage_bytes: free,
      },
      qualification: q ? { status: q.status, device: q.device, variant: q.variant, seconds_per_image: q.seconds_per_image,
        load_seconds: q.load_seconds, peak_memory_bytes: q.peak_memory_bytes, technical_pass_rate: q.technical_pass_rate,
        measured_at: q.measured_at, error: q.error } : null,
    };
  }

  async capabilities(): Promise<Capabilities> {
    const hw = (await this.hardware()) as unknown as BrowserHardware;
    const quals = await this.store.quals();
    const engines = await Promise.all(BROWSER_ENGINES.map((m) => this.engineSummary(m, quals, hw)));
    const status = await this.call<{ busy_job: string | null }>('status').catch(() => ({ busy_job: this.busyJob }));
    return {
      version: VERSION, pipeline_version: PIPELINE_VERSION, deployment: 'browser', runtime: 'browser', engines,
      profiles: assignProfiles(engines), preferences: await this.getPreferences(), limits: LIMITS,
      asset_types: ['sprite', 'character', 'object', 'item', 'icon', 'tile', 'tileset', 'environment', 'animation'],
      modes: ['auto', 'fast', 'quality', 'precision', 'consistency', 'custom'], palettes: PRESETS, offline: !navigator.onLine,
      workers: [{ device: hw.webgpu.available ? 'webgpu' : 'wasm', alive: true, loaded: null, busy_job: status.busy_job, restarts: this.restarts }],
    };
  }

  // ------------------------------------------------------------------ jobs
  generate(req: Partial<GenerateRequest>): Promise<JobAccepted> {
    return this.call('generate', req);
  }

  convert(req: Partial<ConvertRequest>): Promise<JobAccepted> {
    return this.call('convert', req);
  }

  getJob(id: string): Promise<Job> {
    return this.call('getJob', id);
  }

  listJobs(limit = 50): Promise<Job[]> {
    return this.store.listJobs(limit);
  }

  cancelJob(id: string): Promise<Job> {
    return this.call('cancel', id);
  }

  subscribe(cb: (job: Job) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  installEngine(engineId: string, opts: { benchmark?: boolean } = {}): Promise<JobAccepted> {
    return this.call('install', engineId, opts.benchmark ?? true);
  }

  benchmarkEngine(engineId: string): Promise<JobAccepted> {
    return this.call('benchmark', engineId);
  }

  async removeEngine(engineId: string): Promise<void> {
    await this.call('removeEngine', engineId);
  }

  verifyEngine(engineId: string, deep = false): Promise<{ ok: boolean; problems: string[] }> {
    return this.call('verifyEngine', engineId, deep);
  }

  // ------------------------------------------------------------------ assets
  listAssets(q: AssetQuery = {}): Promise<{ total: number; items: AssetMeta[] }> {
    return this.store.find(q);
  }

  async getAsset(id: string): Promise<AssetMeta> {
    return (await this.store.get(id)).meta;
  }

  async assetImageUrl(id: string, scale: number | 'auto' = 1): Promise<string> {
    const a = await this.store.get(id);
    const key = `${id}:${scale}:${a.meta.updated_at ?? a.meta.created_at}`;
    const cached = this.urls.get(key);
    if (cached) return cached;
    let png = a.png;
    if (scale !== 1) {
      const im = await this.store.readImage(id);
      const s = scale === 'auto' ? Math.max(1, Math.floor(256 / Math.max(im.w, im.h))) : Math.max(1, Math.min(32, scale));
      png = encodePng(upscale(im, s));
    }
    const url = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
    this.urls.set(key, url);
    return url;
  }

  async assetImageData(id: string): Promise<ImageData> {
    return toImageData(await this.store.readImage(id));
  }

  async saveAsset(body: AssetSave): Promise<AssetMeta> {
    const img = await decodeImage(b64ToBytes(body.data), LIMITS.max_upload_bytes);
    if (Math.max(img.w, img.h) > 4096) throw new RuntimeError('limit', 'image too large');
    const project = body.project ?? 'default';
    if (body.overwrite && body.parent_id) {
      const prev = (await this.store.get(body.parent_id)).meta;
      const meta: AssetMeta = { ...prev, updated_at: nowIso(), name: body.name || prev.name, frames: body.frames ?? 1,
        frame_width: body.frame_width ?? null, frame_height: body.frame_height ?? null, validation: null, source: 'edited' };
      return this.store.saveAsset(img, meta, true);
    }
    const parent = body.parent_id ? (await this.store.get(body.parent_id)).meta : null;
    const id = newId();
    const meta: AssetMeta = {
      ...blankMeta(id, project, img.w, img.h, parent ? 'edited' : 'imported'),
      name: body.name || (parent ? `${parent.name} (edit)` : 'untitled'),
      asset_type: body.asset_type ?? parent?.asset_type ?? null, parent_id: body.parent_id ?? null,
      frames: body.frames ?? 1, frame_width: body.frame_width ?? null, frame_height: body.frame_height ?? null,
      tags: body.tags ?? [], prompt: parent?.prompt ?? null, palette: parent?.palette ?? [],
    };
    return this.store.saveAsset(img, meta);
  }

  updateAsset(id: string, patch: { name?: string; tags?: string[] }): Promise<AssetMeta> {
    if (patch.name !== undefined && patch.name.length > 64) throw new RuntimeError('validation_error', 'name too long', 422);
    return this.store.updateMeta(id, patch);
  }

  deleteAsset(id: string): Promise<void> {
    return this.store.deleteAsset(id);
  }

  async exportAsset(id: string, format: ExportFormat, scale = 1): Promise<{ blob: Blob; filename: string }> {
    const a = await this.store.get(id);
    const out = exportAsset(await this.store.readImage(id), a.meta, format, scale);
    return { blob: new Blob([out.bytes as BlobPart], { type: out.type }), filename: out.filename };
  }

  // ------------------------------------------------------------------ projects / storage
  projects(): Promise<ProjectInfo[]> {
    return this.store.projects();
  }

  createProject(name: string): Promise<void> {
    return this.store.ensureProject(name);
  }

  async exportProject(name: string): Promise<Blob> {
    return new Blob([(await this.store.exportProject(name)) as BlobPart], { type: 'application/zip' });
  }

  async importProject(file: File, name?: string) {
    if (file.size > LIMITS.max_upload_bytes * 10) throw new RuntimeError('payload_too_large', 'archive too large', 413);
    return this.store.importProject(new Uint8Array(await file.arrayBuffer()), name);
  }

  async getPreferences(): Promise<Record<string, unknown>> {
    return this.store.getKv('preferences', { profile: null, default_palette: null, theme: 'dark', hf_endpoint: 'https://huggingface.co' });
  }

  async setPreferences(p: Record<string, unknown>): Promise<Record<string, unknown>> {
    const allowed = ['profile', 'default_palette', 'theme', 'hf_endpoint'];
    for (const k of Object.keys(p)) if (!allowed.includes(k)) throw new RuntimeError('invalid_preference', `unknown preference ${k}`);
    if (p.profile != null && !PROFILES.includes(p.profile as (typeof PROFILES)[number])) throw new RuntimeError('invalid_preference', 'unknown profile');
    if (p.hf_endpoint != null && !/^https:\/\/[^\s/]+/.test(String(p.hf_endpoint))) throw new RuntimeError('invalid_preference', 'model source must be an https URL');
    const next = { ...(await this.getPreferences()), ...p };
    await this.store.setKv('preferences', next);
    if (p.hf_endpoint) await this.store.setKv('hf_endpoint', p.hf_endpoint);
    return next;
  }

  async storage(): Promise<StorageInfo> {
    const est = await navigator.storage?.estimate?.();
    const projects = Object.fromEntries((await this.store.projects()).map((p) => [p.name, p.size_bytes]));
    const installed = (await this.models.isInstalled()) ? [{ engine_id: LILIPIXEL_ONNX.id, version: LILIPIXEL_ONNX.version, size: downloadSize(LILIPIXEL_ONNX) }] : [];
    return {
      workspace: 'browser (IndexedDB)', projects,
      models: { quota_bytes: est?.quota, usage_bytes: est?.usage, persisted: (await navigator.storage?.persisted?.()) ?? false,
        free_bytes: est?.quota !== undefined ? est.quota - (est.usage ?? 0) : undefined },
      installed,
    };
  }

  rebuildIndex(): Promise<number> {
    return this.store.rebuildIndex();
  }
}

/** Mirrors hardware.assign_profiles: states come from measured qualifications only. */
export function assignProfiles(engines: EngineSummary[]): ProfileState[] {
  const out: ProfileState[] = PROFILES.map((p) => {
    const serving = engines.filter((e) => e.status === 'active' && e.profiles.includes(p));
    const list = serving.map((e) => ({ engine_id: e.id, installed: e.installed, status: e.qualification?.status ?? 'untested',
      seconds_per_image: e.qualification?.seconds_per_image ?? null }));
    // In the browser a profile is only offered when an engine natively targets it; higher profiles
    // need the Local Engine, so there is no fallback to lower engines here.
    const pool = list.filter((e) => engines.find((x) => x.id === e.engine_id)?.profiles[0] === p);
    const statuses = new Set(pool.filter((e) => e.installed).map((e) => e.status));
    const state: ProfileState['state'] = statuses.has('verified') ? 'recommended' : statuses.has('slow') ? 'slow' : pool.length ? 'unverified' : 'unavailable';
    return { profile: p, state, default: false, engines: list };
  });
  const rec = out.filter((o) => o.state === 'recommended');
  const top = rec.length ? rec[rec.length - 1].profile : 'low';
  for (const o of out) o.default = o.profile === top;
  return out;
}

export async function createBrowserRuntime(): Promise<BrowserRuntime> {
  return BrowserRuntime.create();
}

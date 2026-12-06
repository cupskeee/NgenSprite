// Native runtime: the studio served by a local or self-hosted engine. Same-origin requests carry the
// HttpOnly session cookie set by /api/v1/auth/session (token from the URL fragment printed by
// `ngensprite serve`). Job updates stream over SSE.
import type {
  AssetMeta,
  AssetQuery,
  AssetSave,
  Capabilities,
  ConvertRequest,
  ExportFormat,
  GenerateRequest,
  HardwareReport,
  Job,
  JobAccepted,
  ProjectInfo,
  Runtime,
  StorageInfo,
} from '../types';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

const API = './api/v1';

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${API}${path}`, { credentials: 'same-origin', ...init, headers: { ...(init.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) } });
  if (!r.ok) {
    let code = String(r.status);
    let msg = r.statusText;
    let details: unknown;
    try {
      const j = await r.json();
      code = j.error?.code ?? code;
      msg = j.error?.message ?? msg;
      details = j.error?.details;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(r.status, code, msg, details);
  }
  const ct = r.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? r.json() : r.blob()) as Promise<T>;
}

export async function engineHealth(): Promise<boolean> {
  try {
    const r = await fetch(`${API}/health`, { credentials: 'same-origin' });
    if (!r.ok) return false;
    const j = await r.json();
    return j.status === 'ok' && j.runtime === 'native';
  } catch {
    return false;
  }
}

/** Exchange a token (from the URL fragment) for the session cookie. */
export async function login(token: string): Promise<boolean> {
  const r = await fetch(`${API}/auth/session`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  return r.ok;
}

export async function isAuthenticated(): Promise<boolean> {
  const r = await fetch(`${API}/preferences`, { credentials: 'same-origin' });
  return r.ok;
}

export async function logout(): Promise<void> {
  await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'same-origin' });
}

export class NativeRuntime implements Runtime {
  readonly kind = 'native' as const;
  private listeners = new Set<(j: Job) => void>();
  private es: EventSource | null = null;

  capabilities(): Promise<Capabilities> {
    return call('/capabilities');
  }
  hardware(refresh = false): Promise<HardwareReport> {
    return call(`/hardware${refresh ? '?refresh=true' : ''}`);
  }
  generate(req: Partial<GenerateRequest>): Promise<JobAccepted> {
    return call('/generate', { method: 'POST', body: JSON.stringify(req) });
  }
  convert(req: Partial<ConvertRequest>): Promise<JobAccepted> {
    return call('/convert', { method: 'POST', body: JSON.stringify(req) });
  }
  getJob(id: string): Promise<Job> {
    return call(`/jobs/${encodeURIComponent(id)}`);
  }
  listJobs(limit = 50): Promise<Job[]> {
    return call(`/jobs?limit=${limit}`);
  }
  cancelJob(id: string): Promise<Job> {
    return call(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  }
  subscribe(cb: (job: Job) => void): () => void {
    this.listeners.add(cb);
    if (!this.es) this.openStream();
    return () => {
      this.listeners.delete(cb);
      if (this.listeners.size === 0 && this.es) {
        this.es.close();
        this.es = null;
      }
    };
  }
  private openStream(): void {
    const es = new EventSource(`${API}/events`, { withCredentials: true });
    es.addEventListener('job', (e) => {
      const job = JSON.parse((e as MessageEvent).data) as Job;
      this.listeners.forEach((l) => l(job));
    });
    es.onerror = () => {
      // EventSource reconnects automatically; if the engine went away close and retry later.
      if (es.readyState === EventSource.CLOSED) {
        this.es = null;
        setTimeout(() => this.listeners.size && !this.es && this.openStream(), 3000);
      }
    };
    this.es = es;
  }

  installEngine(id: string, opts: { benchmark?: boolean } = {}): Promise<JobAccepted> {
    return call(`/engines/${id}/install`, { method: 'POST', body: JSON.stringify({ engine_id: id, benchmark: opts.benchmark ?? true }) });
  }
  benchmarkEngine(id: string): Promise<JobAccepted> {
    return call(`/engines/${id}/benchmark`, { method: 'POST', body: JSON.stringify({ engine_id: id, quick: true }) });
  }
  async removeEngine(id: string): Promise<void> {
    await call(`/engines/${id}`, { method: 'DELETE' });
  }
  verifyEngine(id: string, deep = false): Promise<{ ok: boolean; problems: string[] }> {
    return call(`/engines/${id}/verify?deep=${deep}`, { method: 'POST' });
  }

  listAssets(q: AssetQuery = {}): Promise<{ total: number; items: AssetMeta[] }> {
    const p = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => v !== undefined && v !== '' && p.set(k, String(v)));
    return call(`/assets?${p}`);
  }
  getAsset(id: string): Promise<AssetMeta> {
    return call(`/assets/${id}`);
  }
  async assetImageUrl(id: string, scale: number | 'auto' = 1): Promise<string> {
    return `${API}/assets/${id}/image?scale=${scale}`;
  }
  async assetImageData(id: string): Promise<ImageData> {
    const blob = await call<Blob>(`/assets/${id}/image`);
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return ctx.getImageData(0, 0, bmp.width, bmp.height);
  }
  saveAsset(body: AssetSave): Promise<AssetMeta> {
    return call('/assets', { method: 'POST', body: JSON.stringify(body) });
  }
  updateAsset(id: string, patch: { name?: string; tags?: string[] }): Promise<AssetMeta> {
    return call(`/assets/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  }
  async deleteAsset(id: string): Promise<void> {
    await call(`/assets/${id}`, { method: 'DELETE' });
  }
  async exportAsset(id: string, format: ExportFormat, scale = 1): Promise<{ blob: Blob; filename: string }> {
    const r = await fetch(`${API}/assets/${id}/export?format=${format}&scale=${scale}`, { credentials: 'same-origin' });
    if (!r.ok) throw new ApiError(r.status, 'export_failed', await r.text());
    const cd = r.headers.get('content-disposition') ?? '';
    const filename = /filename="([^"]+)"/.exec(cd)?.[1] ?? `${id}.${format}`;
    return { blob: await r.blob(), filename };
  }

  projects(): Promise<ProjectInfo[]> {
    return call('/projects');
  }
  async createProject(name: string): Promise<void> {
    await call('/projects', { method: 'POST', body: JSON.stringify({ name }) });
  }
  exportProject(name: string): Promise<Blob> {
    return call(`/projects/${encodeURIComponent(name)}/export`);
  }
  importProject(file: File, name?: string): Promise<{ project: string; imported: number; skipped: number }> {
    const fd = new FormData();
    fd.append('file', file);
    return call(`/projects/import${name ? `?name=${encodeURIComponent(name)}` : ''}`, { method: 'POST', body: fd });
  }

  getPreferences(): Promise<Record<string, unknown>> {
    return call('/preferences');
  }
  setPreferences(p: Record<string, unknown>): Promise<Record<string, unknown>> {
    return call('/preferences', { method: 'PUT', body: JSON.stringify(p) });
  }
  storage(): Promise<StorageInfo> {
    return call('/storage');
  }
  async rebuildIndex(): Promise<number> {
    return (await call<{ indexed: number }>('/storage/index/rebuild', { method: 'POST' })).indexed;
  }
  async backup(): Promise<{ backup: string; size: number }> {
    return call('/storage/backup', { method: 'POST' });
  }
  async gcModels(): Promise<{ freed_bytes: number }> {
    return call('/storage/models/gc', { method: 'POST' });
  }
}

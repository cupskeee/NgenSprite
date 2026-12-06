// Runtime abstraction shared by the studio UI.
// NativeRuntime talks to the local/self-hosted engine (REST + SSE); BrowserRuntime runs entirely in
// the page (No Local Engine). Both use the same generated contracts (src/api/types.gen.ts).
import type {
  AssetMeta,
  AssetSave,
  ConvertRequest,
  GenerateRequest,
  Job,
  JobAccepted,
} from '../api/types.gen';

export type { AssetMeta, AssetSave, ConvertRequest, GenerateRequest, Job, JobAccepted };

export type RuntimeKind = 'native' | 'browser';
export type QualStatus = 'verified' | 'slow' | 'untested' | 'failed';

export interface EngineSummary {
  id: string;
  name: string;
  version: string;
  role: string;
  qualification_class: 'baseline' | 'benchmark' | 'experimental' | 'deferred';
  status: 'active' | 'deferred';
  installed: boolean;
  download_size: number;
  profiles: string[];
  asset_types: string[];
  resolutions: { native?: boolean; min?: number; max?: number; sizes?: number[]; working?: number };
  features: Record<string, unknown>;
  defaults: Record<string, unknown>;
  variants: { id: string; precision: string; backends: string[]; est_memory_mb: number; offload?: boolean }[];
  licenses: { component: string; license: string; open_source: boolean; url?: string | null; restrictions?: string | null }[];
  known_limitations: string[];
  compatibility: {
    compatible: boolean;
    reasons: string[];
    warnings: string[];
    device: string | null;
    variant: string | null;
    required_memory_mb: number;
    available_memory_mb: number | null;
    download_bytes: number;
    free_storage_bytes: number | null;
  };
  qualification: null | {
    status: QualStatus;
    device: string;
    variant: string | null;
    seconds_per_image: number | null;
    load_seconds: number | null;
    peak_memory_bytes: number | null;
    technical_pass_rate: number | null;
    measured_at: string;
    error: string | null;
  };
}

export interface ProfileState {
  profile: 'low' | 'medium' | 'high' | 'extra-high' | 'max';
  state: 'recommended' | 'slow' | 'unverified' | 'unavailable';
  default: boolean;
  engines: { engine_id: string; installed: boolean; status: QualStatus; seconds_per_image: number | null }[];
}

export interface Capabilities {
  version: string;
  pipeline_version: string;
  deployment: 'local' | 'self-hosted' | 'browser';
  runtime: RuntimeKind;
  engines: EngineSummary[];
  profiles: ProfileState[];
  preferences: Record<string, unknown>;
  limits: { max_variants: number; max_dimension: number; max_upload_bytes: number; max_queue: number };
  asset_types: string[];
  modes: string[];
  palettes: Record<string, string[]>;
  offline: boolean;
  workers: { device: string; alive: boolean; loaded: string | null; busy_job: string | null; restarts: number }[];
}

/** Hardware/capability report. Native: measured by the engine probe. Browser: measured via browser APIs. */
export type HardwareReport = Record<string, unknown>;

export interface ProjectInfo {
  name: string;
  created_at?: string | null;
  size_bytes?: number;
}

export interface AssetQuery {
  project?: string;
  q?: string;
  asset_type?: string;
  limit?: number;
  offset?: number;
}

export interface StorageInfo {
  workspace: string;
  projects: Record<string, number>;
  models: { blobs_bytes?: number; partial_bytes?: number; free_bytes?: number; quota_bytes?: number; usage_bytes?: number; persisted?: boolean };
  installed: { engine_id: string; version: string; size: number }[];
}

export type ExportFormat = 'png' | 'sheet' | 'gif' | 'gpl' | 'hex' | 'zip';

export interface Runtime {
  readonly kind: RuntimeKind;
  capabilities(): Promise<Capabilities>;
  hardware(refresh?: boolean): Promise<HardwareReport>;

  generate(req: Partial<GenerateRequest>): Promise<JobAccepted>;
  convert(req: Partial<ConvertRequest>): Promise<JobAccepted>;
  getJob(id: string): Promise<Job>;
  listJobs(limit?: number): Promise<Job[]>;
  cancelJob(id: string): Promise<Job>;
  /** Subscribe to job updates; returns an unsubscribe function. */
  subscribe(cb: (job: Job) => void): () => void;

  /** benchmark (default true): qualify the engine automatically after the download. */
  installEngine(engineId: string, opts?: { benchmark?: boolean }): Promise<JobAccepted>;
  benchmarkEngine(engineId: string): Promise<JobAccepted>;
  removeEngine(engineId: string): Promise<void>;
  verifyEngine(engineId: string, deep?: boolean): Promise<{ ok: boolean; problems: string[] }>;

  listAssets(q?: AssetQuery): Promise<{ total: number; items: AssetMeta[] }>;
  getAsset(id: string): Promise<AssetMeta>;
  /** URL usable in <img> (object URL for the browser runtime). */
  assetImageUrl(id: string, scale?: number | 'auto'): Promise<string>;
  /** Native-resolution RGBA pixels (for the editor). */
  assetImageData(id: string): Promise<ImageData>;
  saveAsset(body: AssetSave): Promise<AssetMeta>;
  updateAsset(id: string, patch: { name?: string; tags?: string[] }): Promise<AssetMeta>;
  deleteAsset(id: string): Promise<void>;
  exportAsset(id: string, format: ExportFormat, scale?: number): Promise<{ blob: Blob; filename: string }>;

  projects(): Promise<ProjectInfo[]>;
  createProject(name: string): Promise<void>;
  exportProject(name: string): Promise<Blob>;
  importProject(file: File, name?: string): Promise<{ project: string; imported: number; skipped: number }>;

  getPreferences(): Promise<Record<string, unknown>>;
  setPreferences(p: Record<string, unknown>): Promise<Record<string, unknown>>;
  storage(): Promise<StorageInfo>;
  rebuildIndex(): Promise<number>;
}

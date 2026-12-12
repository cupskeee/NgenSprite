/* Generated from the Python pydantic contracts (scripts/gen_schema.py). Do not edit. */

/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "AlphaMode".
 */
export type AlphaMode = "binary" | "graded";
export type FormatVersion = number;
export type Id = string;
export type Name = string;
export type Project = string;
export type File = string;
export type Width = number;
export type Height = number;
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "AssetType".
 */
export type AssetType =
  "sprite" | "character" | "object" | "item" | "icon" | "tile" | "tileset" | "environment" | "animation";
export type Source = "generated" | "converted" | "imported" | "edited" | "procedural";
export type CreatedAt = string;
export type UpdatedAt = string | null;
export type Prompt = string | null;
export type Seed = number | null;
export type EngineId = string;
export type Version = string;
export type Revision = string | null;
export type PipelineVersion = string | null;
export type Request = {
  [k: string]: unknown;
} | null;
export type Compliant = boolean;
export type Name1 = string;
export type Passed = boolean;
export type Severity = "error" | "warning" | "info";
export type Detail = string;
export type Checks = ValidationCheck[];
export type Repaired = boolean;
export type Warnings = string[];
export type Palette = string[];
export type Frames = number;
export type FrameWidth = number | null;
export type FrameHeight = number | null;
export type ParentId = string | null;
export type Tags = string[];
export type JobId = string | null;
export type Data = string;
export type Project1 = string;
export type Name2 = string | null;
export type ParentId1 = string | null;
export type Overwrite = boolean;
export type Frames1 = number;
export type FrameWidth1 = number | null;
export type FrameHeight1 = number | null;
/**
 * @maxItems 32
 */
export type Tags1 = string[];
export type Name3 = string | null;
export type Tags2 = string[] | null;
export type EngineId1 = string;
export type Variant = string | null;
export type Quick = boolean;
export type AssetId = string | null;
/**
 * Base64 data, optionally a data: URI
 */
export type Data1 = string | null;
export type Width1 = number | null;
export type Height1 = number | null;
export type Palette1 = string[] | null;
export type PalettePreset = string | null;
export type MaxColors = number | null;
export type Outline = boolean;
export type OutlineColor = string | null;
export type DitherMode = "none" | "ordered" | "floyd-steinberg";
export type Seamless = boolean;
export type RemoveBackground = boolean | null;
export type AlphaMode1 = "binary" | "graded";
export type Repair = boolean;
export type PixelScale = number;
export type TransparentBackground = boolean;
export type ValidateOnly = boolean;
export type Project2 = string;
export type Name4 = string | null;
export type IdempotencyKey = string | null;
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "DitherMode".
 */
export type DitherMode1 = "none" | "ordered" | "floyd-steinberg";
export type Steps = number | null;
export type Guidance = number | null;
export type NegativePrompt = string | null;
export type Precision = ("auto" | "fp32" | "fp16" | "bf16") | null;
export type LoraScale = number | null;
export type NativeSize = number | null;
export type Prompt1 = string;
export type AssetType1 =
  "sprite" | "character" | "object" | "item" | "icon" | "tile" | "tileset" | "environment" | "animation";
export type Style = string | null;
export type Width2 = number;
export type Height2 = number;
export type Palette2 = string[] | null;
export type PalettePreset1 = string | null;
export type MaxColors1 = number | null;
export type TransparentBackground1 = boolean;
export type Seed1 = number | null;
export type Variants = number;
/**
 * @maxItems 4
 */
export type ReferenceImages =
  [] | [ImageRef] | [ImageRef, ImageRef] | [ImageRef, ImageRef, ImageRef] | [ImageRef, ImageRef, ImageRef, ImageRef];
export type ReferenceStrength = number;
export type GenerationMode = "auto" | "fast" | "quality" | "precision" | "consistency" | "custom";
/**
 * Optional engine override
 */
export type Engine = string | null;
/**
 * Animation frame count (animation assets)
 */
export type Frames2 = number;
export type Project3 = string;
export type Name5 = string | null;
export type IdempotencyKey1 = string | null;
export type AllowUnverified = boolean;
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "GenerationMode".
 */
export type GenerationMode1 = "auto" | "fast" | "quality" | "precision" | "consistency" | "custom";
export type EngineId2 = string;
export type Variant1 = string | null;
export type Benchmark = boolean;
export type Id1 = string;
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "JobKind".
 */
export type JobKind = "generate" | "convert" | "install" | "benchmark";
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "JobStatus".
 */
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type Progress = number;
export type Stage = string;
export type CreatedAt1 = string;
export type StartedAt = string | null;
export type FinishedAt = string | null;
export type Engine1 = string | null;
export type Device = string | null;
export type Attempts = number;
export type IdempotencyKey2 = string | null;
export type AssetIds = string[];
export type Warnings1 = string[];
export type Code = string;
export type Message = string;
export type Retryable = boolean;
export type Alternatives = string[];
export type Fallbacks = string[];
export type JobId1 = string;
export type Deduplicated = boolean;
export type Name6 = string;

export interface Contracts {
  AlphaMode?: AlphaMode;
  AssetMeta?: AssetMeta;
  AssetSave?: AssetSave;
  AssetType?: AssetType;
  AssetUpdate?: AssetUpdate;
  BenchmarkRequest?: BenchmarkRequest;
  ConvertRequest?: ConvertRequest;
  DitherMode?: DitherMode1;
  EngineInfo?: EngineInfo;
  EngineOptions?: EngineOptions;
  GenerateRequest?: GenerateRequest;
  GenerationMode?: GenerationMode1;
  ImageRef?: ImageRef;
  InstallRequest?: InstallRequest;
  Job?: Job;
  JobAccepted?: JobAccepted;
  JobError?: JobError;
  JobKind?: JobKind;
  JobResult?: JobResult;
  JobStatus?: JobStatus;
  ProcessingOptions?: ProcessingOptions;
  ProjectCreate?: ProjectCreate;
  ValidationCheck?: ValidationCheck;
  ValidationReport?: ValidationReport;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "AssetMeta".
 */
export interface AssetMeta {
  format_version: FormatVersion;
  id: Id;
  name: Name;
  project: Project;
  file: File;
  width: Width;
  height: Height;
  asset_type: AssetType | null;
  source: Source;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  prompt: Prompt;
  seed: Seed;
  engine: EngineInfo | null;
  pipeline_version: PipelineVersion;
  request: Request;
  validation: ValidationReport | null;
  palette: Palette;
  frames: Frames;
  frame_width: FrameWidth;
  frame_height: FrameHeight;
  parent_id: ParentId;
  tags: Tags;
  job_id: JobId;
  timings: Timings;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "EngineInfo".
 */
export interface EngineInfo {
  engine_id: EngineId;
  version: Version;
  revision: Revision;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ValidationReport".
 */
export interface ValidationReport {
  compliant: Compliant;
  checks: Checks;
  metrics: Metrics;
  repaired: Repaired;
  warnings: Warnings;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ValidationCheck".
 */
export interface ValidationCheck {
  name: Name1;
  passed: Passed;
  severity: Severity;
  detail: Detail;
  value: Value;
}
export interface Value {
  [k: string]: unknown;
}
export interface Metrics {
  [k: string]: number;
}
export interface Timings {
  [k: string]: number;
}
/**
 * Save an edited image (from the studio editor) as a new asset or new revision.
 *
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "AssetSave".
 */
export interface AssetSave {
  data: Data;
  project?: Project1;
  name?: Name2;
  parent_id?: ParentId1;
  overwrite?: Overwrite;
  frames?: Frames1;
  frame_width?: FrameWidth1;
  frame_height?: FrameHeight1;
  asset_type?: AssetType | null;
  tags?: Tags1;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "AssetUpdate".
 */
export interface AssetUpdate {
  name?: Name3;
  tags?: Tags2;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "BenchmarkRequest".
 */
export interface BenchmarkRequest {
  engine_id: EngineId1;
  variant?: Variant;
  quick?: Quick;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ConvertRequest".
 */
export interface ConvertRequest {
  image: ImageRef;
  width?: Width1;
  height?: Height1;
  palette?: Palette1;
  palette_preset?: PalettePreset;
  max_colors?: MaxColors;
  processing?: ProcessingOptions;
  transparent_background?: TransparentBackground;
  validate_only?: ValidateOnly;
  project?: Project2;
  name?: Name4;
  idempotency_key?: IdempotencyKey;
}
/**
 * An input image: either an existing workspace asset or inline base64 PNG/JPEG/WebP data.
 *
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ImageRef".
 */
export interface ImageRef {
  asset_id?: AssetId;
  data?: Data1;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ProcessingOptions".
 */
export interface ProcessingOptions {
  outline?: Outline;
  outline_color?: OutlineColor;
  dither?: DitherMode;
  seamless?: Seamless;
  remove_background?: RemoveBackground;
  alpha_mode?: AlphaMode1;
  repair?: Repair;
  pixel_scale?: PixelScale;
}
/**
 * Engine-specific controls. Each engine advertises which of these it supports.
 *
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "EngineOptions".
 */
export interface EngineOptions {
  steps?: Steps;
  guidance?: Guidance;
  negative_prompt?: NegativePrompt;
  precision?: Precision;
  lora_scale?: LoraScale;
  native_size?: NativeSize;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "GenerateRequest".
 */
export interface GenerateRequest {
  prompt?: Prompt1;
  asset_type?: AssetType1;
  style?: Style;
  width?: Width2;
  height?: Height2;
  palette?: Palette2;
  palette_preset?: PalettePreset1;
  max_colors?: MaxColors1;
  transparent_background?: TransparentBackground1;
  seed?: Seed1;
  variants?: Variants;
  reference_images?: ReferenceImages;
  reference_strength?: ReferenceStrength;
  mode?: GenerationMode;
  engine?: Engine;
  engine_options?: EngineOptions;
  processing?: ProcessingOptions;
  frames?: Frames2;
  project?: Project3;
  name?: Name5;
  idempotency_key?: IdempotencyKey1;
  allow_unverified?: AllowUnverified;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "InstallRequest".
 */
export interface InstallRequest {
  engine_id: EngineId2;
  variant?: Variant1;
  benchmark?: Benchmark;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "Job".
 */
export interface Job {
  id: Id1;
  kind: JobKind;
  status: JobStatus;
  progress: Progress;
  stage: Stage;
  created_at: CreatedAt1;
  started_at: StartedAt;
  finished_at: FinishedAt;
  engine: Engine1;
  device: Device;
  attempts: Attempts;
  idempotency_key: IdempotencyKey2;
  request: Request1;
  result: JobResult | null;
  error: JobError | null;
  fallbacks: Fallbacks;
}
export interface Request1 {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "JobResult".
 */
export interface JobResult {
  asset_ids: AssetIds;
  warnings: Warnings1;
  data: Data2;
}
export interface Data2 {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "JobError".
 */
export interface JobError {
  code: Code;
  message: Message;
  retryable: Retryable;
  alternatives: Alternatives;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "JobAccepted".
 */
export interface JobAccepted {
  job_id: JobId1;
  status: JobStatus;
  deduplicated: Deduplicated;
}
/**
 * This interface was referenced by `Contracts`'s JSON-Schema
 * via the `definition` "ProjectCreate".
 */
export interface ProjectCreate {
  name: Name6;
}

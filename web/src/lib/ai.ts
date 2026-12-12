// Helpers for presenting engines, time estimates and job errors in plain language.
// Estimates come only from measurements on this device: finished generation jobs first,
// then the engine's benchmark. Nothing is guessed from hardware names.
import type { Capabilities, EngineSummary, Job } from '../runtime/types';
import { formatSeconds } from './util';

/** Engines that generate with a model (anything but the built-in procedural generator). */
export function aiEngines(caps: Capabilities | null): EngineSummary[] {
  return (caps?.engines ?? []).filter((e) => e.status === 'active' && e.id !== 'procedural');
}

/** The AI engine offered by default: installed and best qualified first, else the smallest download. */
export function defaultAiEngine(caps: Capabilities | null): EngineSummary | undefined {
  const order = { verified: 0, slow: 1, untested: 2, failed: 3 } as const;
  const rank = (e: EngineSummary) => (e.installed ? 0 : 10) + order[e.qualification?.status ?? 'untested'] + (e.compatibility.compatible ? 0 : 20);
  return [...aiEngines(caps)].sort((a, b) => rank(a) - rank(b) || a.download_size - b.download_size)[0];
}

export function jobSeconds(job: Job): number | null {
  if (!job.started_at || !job.finished_at) return null;
  return (Date.parse(job.finished_at) - Date.parse(job.started_at)) / 1000;
}

/**
 * Expected seconds per image for an engine at a size, measured on this device:
 * the most recent finished generation with that engine (closest size), else the benchmark.
 */
export function secondsPerImage(engine: EngineSummary | undefined, jobs: Record<string, Job>, size: number): number | null {
  return measurement(engine, jobs, size)?.seconds ?? null;
}

/** The measurement behind secondsPerImage, with the image size it was taken at (null = benchmark suite). */
export function measurement(engine: EngineSummary | undefined, jobs: Record<string, Job>, size: number): { seconds: number; side: number | null } | null {
  if (!engine) return null;
  if (engine.id === 'procedural') return { seconds: 0, side: null };
  // A job that was interrupted and re-queued keeps its first start time, so its duration
  // includes the interruption: only single uninterrupted attempts count as measurements.
  const done = Object.values(jobs)
    .filter((j) => j.kind === 'generate' && j.status === 'succeeded' && j.engine === engine.id && jobSeconds(j)
      && j.attempts <= 1 && !(j.fallbacks ?? []).some((f) => /re-queued|resuming/.test(f)))
    .map((j) => {
      const r = (j.request ?? {}) as { width?: number; height?: number; variants?: number; processing?: { pixel_scale?: number } };
      const rps = Math.max(1, r.processing?.pixel_scale ?? 1); // measured at the art size the engine generated
      return { side: Math.max(r.width ?? 32, r.height ?? 32) / rps, per: (jobSeconds(j) as number) / Math.max(1, r.variants ?? 1), at: j.finished_at ?? '' };
    })
    // Time grows steeply with size (larger renders), so only nearby sizes count as an estimate.
    .filter((m) => m.side * 1.5 >= size && m.side <= size * 1.5)
    .sort((a, b) => Math.abs(a.side - size) - Math.abs(b.side - size) || b.at.localeCompare(a.at));
  // The benchmark suite uses 32-64 px sprites; it says nothing about much larger outputs.
  if (size > 128 && !done.length) return null;
  const q = engine.qualification;
  const bench = q?.seconds_per_image == null ? null : { seconds: q.seconds_per_image, side: null, at: q.measured_at };
  // Prefer whichever measurement is newer: a fresh benchmark (e.g. now on the GPU) beats an older job.
  if (done.length && (!bench || done[0].at > bench.at)) return { seconds: done[0].per, side: done[0].side };
  return bench ? { seconds: bench.seconds, side: null } : null;
}

/** "~1 min", "~20 s", "instant", or null when nothing has been measured yet. */
export function estimateLabel(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 1.5) return 'instant';
  if (seconds < 60) return `~${Math.max(5, Math.round(seconds / 5) * 5)} s`;
  return `~${Math.round(seconds / 60)} min`;
}

/** Remaining time of a running job, from its progress so far. */
export function timeLeft(job: Job, now = Date.now()): string | null {
  const p = job.progress ?? 0;
  if (job.status !== 'running' || !job.started_at || p < 0.04 || p >= 1) return null;
  const elapsed = (now - Date.parse(job.started_at)) / 1000;
  if (elapsed < 3) return null;
  return `${formatSeconds((elapsed * (1 - p)) / p)} left`;
}

/** Device label a person understands. */
export function deviceLabel(device: string | null | undefined): string {
  if (!device) return '';
  if (device === 'wasm' || device === 'cpu') return 'CPU';
  if (device === 'webgpu') return 'GPU';
  if (device === 'mps') return 'Apple GPU';
  if (device.startsWith('cuda')) return 'NVIDIA GPU';
  return device.toUpperCase();
}

const ERROR_COPY: Record<string, string> = {
  not_installed: 'The AI model is no longer in this browser’s storage (browsers can clear it). Download it again from Engines.',
  unverified: 'This engine has not been benchmarked on this device yet. Measure its speed on Engines, or allow untested engines under More options.',
  unsupported: 'This engine can’t make that request.',
  insufficient_storage: 'There isn’t enough browser storage for the model. Free some space (Settings shows what is stored) and try again.',
  download_failed: 'The model download failed. Check your connection and try again; finished files are kept.',
  download_interrupted: 'The model download was interrupted. Try again; it resumes where it stopped.',
  corrupt_package: 'A downloaded file did not match its checksum, so it was not used. Try the download again.',
  inference_failed: 'The AI engine stopped with an error.',
  worker_crash: 'The AI engine stopped with an error and was restarted.',
  interrupted: 'This was interrupted when the page reloaded.',
  queue_full: 'Too many jobs are waiting. Try again when some have finished.',
  engine_required: 'Choose an engine for Custom mode.',
  validation_error: 'Some settings are out of range.',
};

/** Plain-language summary of a job error; the raw code and message stay available as detail. */
export function errorCopy(code: string): string | null {
  return ERROR_COPY[code] ?? null;
}

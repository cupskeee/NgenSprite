// LiliPixel V1 (ONNX) inference with onnxruntime-web (webgpu bundle = asyncify build; its wasm must match): WebGPU (f16 graph when the adapter supports
// shader-f16, else f32) or WASM (f32). Follows the export's README: tokenizer -> fp16 embedding
// lookup -> text encoder graph -> patch-in (JS) -> DiT graph with RoPE tables (JS) -> patch-out (JS),
// rectified-flow Euler sampling with classifier-free guidance.
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { Tokenizer } from '@huggingface/tokenizers';
import { downsampleBlocks } from './pixel/grid';
import { type Img, crop } from './pixel/image';
import type { ModelStore } from './modelstore';
import { Rng } from './procedural/core';

export const NATIVE = [16, 32, 64] as const;
export const TEXT_LEN = 96;
export const PAD_ID = 151643;
const DIM = 768;
const HEAD_DIM = 48;
const ENC_HIDDEN = 1024;
const ENC_DIM = 2048;
const CH = 4;
export const TRANSPARENT_SUFFIX = ', transparent background';

export type LiliVariant = 'webgpu-f16' | 'webgpu-f32' | 'wasm-f32';

export class LiliError extends Error {
  constructor(public code: string, message: string, public alternatives: string[] = []) {
    super(message);
  }
}

export interface LiliTask {
  prompt: string;
  width: number;
  height: number;
  genSize: number;
  seeds: number[];
  steps: number;
  guidance: number;
}

/** Same request translation as the Python LiliPixelAdapter.translate. */
export function translate(req: {
  prompt?: string; width?: number; height?: number; asset_type?: string; transparent_background?: boolean;
  mode?: string; engine_options?: { steps?: number | null; guidance?: number | null; negative_prompt?: string | null; lora_scale?: number | null };
  reference_images?: unknown[];
}, seeds: number[]): LiliTask {
  const w = req.width ?? 32;
  const h = req.height ?? 32;
  const side = Math.max(w, h);
  if (side > 64) throw new LiliError('unsupported', 'LiliPixel generates at most 64x64 px', ['procedural']);
  const at = req.asset_type ?? 'sprite';
  if (['tile', 'tileset', 'animation'].includes(at)) throw new LiliError('unsupported', `LiliPixel does not generate ${at} assets`, ['procedural']);
  if (req.reference_images && req.reference_images.length) throw new LiliError('unsupported', 'LiliPixel does not support reference images');
  const eo = req.engine_options ?? {};
  if (eo.negative_prompt || eo.lora_scale != null) throw new LiliError('unsupported', 'LiliPixel does not support: negative_prompt, lora_scale');
  const gen = NATIVE.find((s) => s >= side) as number;
  let prompt = (req.prompt ?? '').trim();
  const transparent = (req.transparent_background ?? true) && gen <= 32;
  if (transparent && !prompt.toLowerCase().endsWith('transparent background')) prompt += TRANSPARENT_SUFFIX;
  let steps = eo.steps ?? (gen === 64 ? 50 : 30);
  if (req.mode === 'fast' && eo.steps == null) steps = Math.max(12, Math.floor(steps / 2));
  return { prompt, width: w, height: h, genSize: gen, seeds, steps, guidance: eo.guidance ?? 3.0 };
}

/** float16 bits -> float32 */
export function f16ToF32(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

/** RoPE tables exactly like build_rope in the Python model: [S, HEAD_DIM]. */
export function buildRope(n: number, p: number): { cos: Float32Array; sin: Float32Array; S: number } {
  const nFreq = HEAD_DIM / 4;
  const S = TEXT_LEN + n * n;
  const cos = new Float32Array(S * HEAD_DIM);
  const sin = new Float32Array(S * HEAD_DIM);
  const inv = Array.from({ length: nFreq }, (_, i) => 1 / 10000 ** (i / nFreq));
  for (let s = 0; s < S; s++) {
    let py: number;
    let px: number;
    if (s < TEXT_LEN) {
      py = -(s + 1);
      px = 0;
    } else {
      const k = s - TEXT_LEN;
      py = Math.floor(k / n) * p + (p - 1) / 2;
      px = (k % n) * p + (p - 1) / 2;
    }
    const ang = [...inv.map((f) => py * f), ...inv.map((f) => px * f)]; // 2*nFreq = 24
    for (let j = 0; j < 2 * nFreq; j++) {
      cos[s * HEAD_DIM + j] = cos[s * HEAD_DIM + j + 2 * nFreq] = Math.cos(ang[j]);
      sin[s * HEAD_DIM + j] = sin[s * HEAD_DIM + j + 2 * nFreq] = Math.sin(ang[j]);
    }
  }
  return { cos, sin, S };
}

/** Gaussian noise from mulberry32 + Box-Muller (deterministic per seed within the browser runtime). */
export function gaussian(seed: number, n: number): Float32Array {
  const rng = new Rng(seed >>> 0);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(rng.random(), 1e-12);
    const u2 = rng.random();
    const r = Math.sqrt(-2 * Math.log(u1));
    out[i] = r * Math.cos(2 * Math.PI * u2);
    if (i + 1 < n) out[i + 1] = r * Math.sin(2 * Math.PI * u2);
  }
  return out;
}

interface PatchIO {
  x1: Float32Array; // [768, 4]
  x2: Float32Array; // [768, 16]
  o1w: Float32Array; // [4, 768]
  o1b: Float32Array;
  o2w: Float32Array; // [16, 768]
  o2b: Float32Array;
}

let ortConfigured: Promise<void> | null = null;

/**
 * Where onnxruntime gets its wasm binary. A static host may publish a large binary as numbered
 * parts (scripts/split-assets.mjs writes <file>.part1..N and <file>.parts.json). When the parts
 * index exists, fetch the parts, join them, check size and SHA-256, and pass the bytes in;
 * otherwise let onnxruntime fetch the single file.
 */
async function loadOrtWasm(): Promise<void> {
  let index: { size: number; sha256: string; parts: number } | null = null;
  try {
    const r = await fetch(`${wasmUrl}.parts.json`);
    // SPA hosts answer unknown paths with index.html, so require JSON.
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) index = await r.json();
  } catch {
    index = null;
  }
  if (!index) {
    ort.env.wasm.wasmPaths = { mjs: mjsUrl, wasm: wasmUrl };
    return;
  }
  const buf = new Uint8Array(index.size);
  let at = 0;
  for (let n = 1; n <= index.parts; n++) {
    const r = await fetch(`${wasmUrl}.part${n}`);
    if (!r.ok) throw new Error(`could not download the inference runtime (part ${n}: HTTP ${r.status})`);
    const part = new Uint8Array(await r.arrayBuffer());
    if (at + part.length > index.size) throw new Error('the inference runtime download is larger than expected');
    buf.set(part, at);
    at += part.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (at !== index.size || hex !== index.sha256) throw new Error('the inference runtime download did not match its checksum');
  ort.env.wasm.wasmPaths = { mjs: mjsUrl };
  ort.env.wasm.wasmBinary = buf.buffer;
}

function configureOrt(): Promise<void> {
  if (!ortConfigured) {
    // Serve ORT's Emscripten glue as its own file. The bundled glue spawns its pthread workers from
    // import.meta.url, which after bundling is our jobs-worker chunk: the threads ran our worker code,
    // never reported ready, and multithreaded inference hung at 0% CPU.
    const iso = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
    ort.env.wasm.numThreads = iso ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
    ort.env.logLevel = 'error';
    ortConfigured = loadOrtWasm().catch((e) => {
      ortConfigured = null;
      throw e;
    });
  }
  return ortConfigured;
}

declare const __ORT_FLAVOR__: 'webgpu' | 'wasm' | undefined;
/** Builds made with NGS_ORT=wasm ship only the WASM runtime (no WebGPU execution provider). */
export const WEBGPU_BUILD = typeof __ORT_FLAVOR__ === 'undefined' || __ORT_FLAVOR__ === 'webgpu';

/** Candidate backends available in this browser, best guess first. */
export async function candidateVariants(): Promise<LiliVariant[]> {
  const out: LiliVariant[] = [];
  if (!WEBGPU_BUILD) return ['wasm-f32'];
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  if (gpu) {
    try {
      const a = await gpu.requestAdapter();
      // Measure both GPU precisions when f16 is available: f16 is usually faster, but the benchmark
      // decides, and f32 is the fallback if half precision misbehaves on this adapter.
      if (a) {
        if (a.features.has('shader-f16')) out.push('webgpu-f16');
        out.push('webgpu-f32');
      }
    } catch {
      // no usable adapter
    }
  }
  out.push('wasm-f32');
  return out;
}

export async function pickVariant(): Promise<LiliVariant> {
  if (!WEBGPU_BUILD) return 'wasm-f32';
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  if (gpu) {
    try {
      const a = await gpu.requestAdapter();
      if (a) return a.features.has('shader-f16') ? 'webgpu-f16' : 'webgpu-f32';
    } catch {
      // fall through to wasm
    }
  }
  return 'wasm-f32';
}

export class LiliOnnx {
  private dit: ort.InferenceSession | null = null;
  private enc: ort.InferenceSession | null = null;
  private tok: Tokenizer | null = null;
  private patch: PatchIO | null = null;
  private embed: Blob | null = null;
  variant: LiliVariant | null = null;

  constructor(private store: ModelStore) {}

  get loaded(): boolean {
    return this.dit !== null;
  }

  async load(variant: LiliVariant, onStage: (s: string) => void = () => {}): Promise<number> {
    if (this.dit && this.variant === variant) return 0;
    await this.unload();
    await configureOrt();
    const t0 = performance.now();
    const bytes = async (p: string) => new Uint8Array(await (await this.store.getFile(p)).arrayBuffer());
    const prec = variant.endsWith('f16') ? 'f16' : 'f32';
    const opts: ort.InferenceSession.SessionOptions = {
      executionProviders: [variant.startsWith('webgpu') ? 'webgpu' : 'wasm'],
      graphOptimizationLevel: 'all',
    };
    onStage('loading tokenizer');
    const tj = JSON.parse(await (await this.store.getFile('tokenizer.json')).text());
    const tc = JSON.parse(await (await this.store.getFile('tokenizer_config.json')).text());
    this.tok = new Tokenizer(tj, tc);
    const pj = JSON.parse(await (await this.store.getFile('patch_io.json')).text()) as { tensors: Record<string, { offset: number; shape: number[] }> };
    const pb = new Float32Array(await (await this.store.getFile('patch_io.bin')).arrayBuffer());
    const t = (k: string) => {
      const e = pj.tensors[k];
      return pb.slice(e.offset, e.offset + e.shape.reduce((a, b) => a * b, 1));
    };
    this.patch = { x1: t('x_projs.1.weight'), x2: t('x_projs.2.weight'), o1w: t('outs.1.weight'), o1b: t('outs.1.bias'), o2w: t('outs.2.weight'), o2b: t('outs.2.bias') };
    this.embed = await this.store.getFile('onnx/embed_tokens.f16');
    onStage('loading text encoder');
    this.enc = await ort.InferenceSession.create(await bytes(`onnx/text_encoder_${prec}.onnx`), {
      ...opts, externalData: [
        { path: 'text_encoder.data0', data: await bytes('onnx/text_encoder.data0') },
        { path: 'text_encoder.data1', data: await bytes('onnx/text_encoder.data1') },
      ],
    });
    onStage('loading diffusion transformer');
    this.dit = await ort.InferenceSession.create(await bytes(`onnx/dit_${prec}.onnx`), {
      ...opts, externalData: [
        { path: 'dit.data0', data: await bytes('onnx/dit.data0') },
        { path: 'dit.data1', data: await bytes('onnx/dit.data1') },
      ],
    });
    this.variant = variant;
    return (performance.now() - t0) / 1000;
  }

  async unload(): Promise<void> {
    await this.dit?.release();
    await this.enc?.release();
    this.dit = this.enc = null;
    this.variant = null;
  }

  /** Notes for the job when the prompt is longer than the text encoder reads (it truncates). */
  truncationNotes(prompt: string): string[] {
    if (!this.tok) return [];
    const n = this.tok.encode(prompt.trim() ? prompt : '.', { add_special_tokens: false }).ids.length;
    return n > TEXT_LEN ? [`the prompt is ${n} tokens; LiliPixel reads only the first ${TEXT_LEN}, so the rest was ignored`] : [];
  }

  /** Token ids + mask exactly as the export expects (no special tokens, pad 151643, truncate 96). */
  tokenize(prompt: string): { ids: number[]; mask: number[] } {
    if (!this.tok) throw new LiliError('not_loaded', 'engine not loaded');
    const text = prompt.trim() ? prompt : '.';
    const ids = this.tok.encode(text, { add_special_tokens: false }).ids.slice(0, TEXT_LEN);
    const mask = ids.map(() => 1);
    while (ids.length < TEXT_LEN) {
      ids.push(PAD_ID);
      mask.push(0);
    }
    return { ids, mask };
  }

  private async encode(prompt: string): Promise<{ feats: Float32Array; mask: Float32Array }> {
    const { ids, mask } = this.tokenize(prompt);
    const emb = new Float32Array(TEXT_LEN * ENC_HIDDEN);
    const rows = new Map<number, Float32Array>();
    for (const id of new Set(ids)) {
      const buf = new Uint16Array(await (this.embed as Blob).slice(id * ENC_HIDDEN * 2, (id + 1) * ENC_HIDDEN * 2).arrayBuffer());
      const r = new Float32Array(ENC_HIDDEN);
      for (let i = 0; i < ENC_HIDDEN; i++) r[i] = f16ToF32(buf[i]);
      rows.set(id, r);
    }
    ids.forEach((id, i) => emb.set(rows.get(id) as Float32Array, i * ENC_HIDDEN));
    const out = await (this.enc as ort.InferenceSession).run({
      inputs_embeds: new ort.Tensor('float32', emb, [1, TEXT_LEN, ENC_HIDDEN]),
      attention_mask: new ort.Tensor('int64', BigInt64Array.from(mask.map(BigInt)), [1, TEXT_LEN]),
    });
    const feats = out.feats.data as Float32Array;
    out.feats.dispose?.();
    return { feats: feats.slice(), mask: Float32Array.from(mask) };
  }

  async generate(task: LiliTask, cancelled: () => boolean, progress: (p: number, s: string) => void): Promise<Img[]> {
    if (!this.dit || !this.patch) throw new LiliError('not_loaded', 'engine not loaded');
    const size = task.genSize;
    const p = size >= 64 ? 2 : 1;
    const n = size / p;
    const N = n * n;
    const pin = CH * p * p;
    const resIdx = NATIVE.indexOf(size as 16 | 32 | 64);
    const xW = p === 1 ? this.patch.x1 : this.patch.x2;
    const oW = p === 1 ? this.patch.o1w : this.patch.o2w;
    const oB = p === 1 ? this.patch.o1b : this.patch.o2b;
    const { cos, sin, S } = buildRope(n, p);
    const { feats, mask } = await this.encode(task.prompt);
    const nb = task.seeds.length;
    const useCfg = task.guidance !== 1.0;
    const B = useCfg ? nb * 2 : nb;
    const txt = new Float32Array(B * TEXT_LEN * ENC_DIM);
    const tmask = new Float32Array(B * TEXT_LEN);
    const drop = new Float32Array(B);
    for (let b = 0; b < B; b++) {
      txt.set(feats, b * TEXT_LEN * ENC_DIM);
      tmask.set(mask, b * TEXT_LEN);
      drop[b] = useCfg && b >= nb ? 1 : 0;
    }
    const per = CH * size * size;
    const x = new Float32Array(nb * per);
    task.seeds.forEach((s, i) => x.set(gaussian(s, per), i * per));
    const sig: number[] = [];
    for (let i = 0; i < task.steps; i++) sig.push(task.steps === 1 ? 1 : 1 + ((1e-3 - 1) * i) / (task.steps - 1));
    sig.push(0);
    const feedsConst = {
      txt_feats: new ort.Tensor('float32', txt, [B, TEXT_LEN, ENC_DIM]),
      txt_mask: new ort.Tensor('float32', tmask, [B, TEXT_LEN]),
      drop: new ort.Tensor('float32', drop, [B]),
      res_idx: new ort.Tensor('int64', BigInt64Array.from([BigInt(resIdx)]), [1]),
      rope_cos: new ort.Tensor('float32', cos, [S, HEAD_DIM]),
      rope_sin: new ort.Tensor('float32', sin, [S, HEAD_DIM]),
    };
    const emb = new Float32Array(B * N * DIM);
    const patchVec = new Float32Array(pin);
    for (let step = 0; step < task.steps; step++) {
      // onnxruntime's wasm run resolves without yielding to the event loop, so without this macrotask
      // break the worker could not receive cancel/submit messages or deliver progress until the job ended.
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled()) throw new LiliError('cancelled', 'job cancelled');
      // patch-in (no bias): img_emb[b, i*n+j, :] = W @ patch
      for (let bb = 0; bb < B; bb++) {
        const src = bb % nb;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
          for (let c = 0; c < CH; c++) for (let py = 0; py < p; py++) for (let px = 0; px < p; px++) {
            patchVec[c * p * p + py * p + px] = x[src * per + c * size * size + (i * p + py) * size + (j * p + px)];
          }
          const base = (bb * N + i * n + j) * DIM;
          for (let o = 0; o < DIM; o++) {
            let s = 0;
            for (let k = 0; k < pin; k++) s += xW[o * pin + k] * patchVec[k];
            emb[base + o] = s;
          }
        }
      }
      const out = await this.dit.run({
        ...feedsConst,
        img_emb: new ort.Tensor('float32', emb, [B, N, DIM]),
        t: new ort.Tensor('float32', new Float32Array(B).fill(sig[step]), [B]),
      });
      const hh = out.h.data as Float32Array;
      const dt = sig[step + 1] - sig[step];
      // patch-out + CFG + Euler update
      for (let b = 0; b < nb; b++) {
        for (let tkn = 0; tkn < N; tkn++) {
          const i = Math.floor(tkn / n);
          const j = tkn % n;
          const hc = (b * N + tkn) * DIM;
          const hu = ((b + nb) * N + tkn) * DIM;
          for (let q = 0; q < pin; q++) {
            let vc = oB[q];
            let vu = oB[q];
            for (let k = 0; k < DIM; k++) {
              const wq = oW[q * DIM + k];
              vc += wq * hh[hc + k];
              if (useCfg) vu += wq * hh[hu + k];
            }
            const v = useCfg ? vu + task.guidance * (vc - vu) : vc;
            const c = Math.floor(q / (p * p));
            const py = Math.floor((q % (p * p)) / p);
            const px = q % p;
            x[b * per + c * size * size + (i * p + py) * size + (j * p + px)] += dt * v;
          }
        }
      }
      out.h.dispose?.();
      progress((step + 1) / task.steps, `sampling step ${step + 1}/${task.steps}`);
    }
    const images: Img[] = [];
    for (let b = 0; b < nb; b++) {
      let im: Img = { w: size, h: size, d: new Uint8Array(size * size * 4) };
      for (let y = 0; y < size; y++) for (let xx = 0; xx < size; xx++) for (let c = 0; c < CH; c++) {
        const v = Math.max(-1, Math.min(1, x[b * per + c * size * size + y * size + xx]));
        im.d[(y * size + xx) * 4 + c] = Math.round((v + 1) * 127.5);
      }
      if (size === 64) for (let i = 0; i < size * size; i++) im.d[i * 4 + 3] = 255; // 64 px is RGB only
      im = fit(im, task.width, task.height);
      images.push(im);
    }
    return images;
  }
}

/** Same size fitting as LiliPixelAdapter._fit. */
export function fit(im: Img, w: number, h: number): Img {
  const side = Math.max(w, h);
  if (im.w !== side) im = downsampleBlocks(im, side, side, { maxColors: 64 });
  if (w !== h) im = crop(im, Math.floor((side - w) / 2), Math.floor((side - h) / 2), w, h);
  return im;
}

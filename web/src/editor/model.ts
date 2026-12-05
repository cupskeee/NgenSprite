// Pixel document model: frames × layers of RGBA buffers, with snapshot undo/redo.

export interface Layer {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..1, applied at composite/flatten time
}

export interface Doc {
  w: number;
  h: number;
  layers: Layer[];
  /** pixels[frame][layerIndex] */
  pixels: Uint8ClampedArray[][];
}

export interface Rect { x: number; y: number; w: number; h: number }

let nextLayerId = 1;

export function newLayer(name: string): Layer {
  return { id: nextLayerId++, name, visible: true, opacity: 1 };
}

export function blank(w: number, h: number): Uint8ClampedArray {
  return new Uint8ClampedArray(w * h * 4);
}

export function newDoc(w: number, h: number, frames: Uint8ClampedArray[] = [blank(w, h)]): Doc {
  return { w, h, layers: [newLayer('Layer 1')], pixels: frames.map((f) => [f]) };
}

export function cloneDoc(d: Doc): Doc {
  return { w: d.w, h: d.h, layers: d.layers.map((l) => ({ ...l })), pixels: d.pixels.map((fr) => fr.map((b) => b.slice())) };
}

export function getPx(buf: Uint8ClampedArray, w: number, x: number, y: number): [number, number, number, number] {
  const i = (y * w + x) * 4;
  return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]];
}

export function setPx(buf: Uint8ClampedArray, w: number, h: number, x: number, y: number, c: readonly number[]): void {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const i = (y * w + x) * 4;
  buf[i] = c[0];
  buf[i + 1] = c[1];
  buf[i + 2] = c[2];
  buf[i + 3] = c[3];
}

/** Composite visible layers of one frame (source-over with layer opacity). */
export function composite(d: Doc, frame: number): Uint8ClampedArray {
  const out = blank(d.w, d.h);
  d.layers.forEach((layer, li) => {
    if (!layer.visible) return;
    const src = d.pixels[frame][li];
    for (let i = 0; i < out.length; i += 4) {
      const sa = (src[i + 3] / 255) * layer.opacity;
      if (sa <= 0) continue;
      const da = out[i + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let k = 0; k < 3; k++) out[i + k] = Math.round((src[i + k] * sa + out[i + k] * da * (1 - sa)) / oa);
      out[i + 3] = Math.round(oa * 255);
    }
  });
  return out;
}

export function floodFill(buf: Uint8ClampedArray, w: number, h: number, x: number, y: number, c: readonly number[], contiguous = true): void {
  const target = getPx(buf, w, x, y);
  const same = (i: number) => buf[i] === target[0] && buf[i + 1] === target[1] && buf[i + 2] === target[2] && buf[i + 3] === target[3];
  if (target.every((v, k) => v === c[k])) return;
  if (!contiguous) {
    for (let i = 0; i < buf.length; i += 4) if (same(i)) { buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = c[3]; }
    return;
  }
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    const px = stack.pop()!;
    if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const i = (py * w + px) * 4;
    if (!same(i)) continue;
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = c[3];
    stack.push(px + 1, py, px - 1, py, px, py + 1, px, py - 1);
  }
}

export function line(x0: number, y0: number, x1: number, y1: number, plot: (x: number, y: number) => void): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    plot(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

export function normRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0) + 1, h: Math.abs(y1 - y0) + 1 };
}

export function extract(buf: Uint8ClampedArray, w: number, r: Rect): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const si = ((r.y + y) * w + (r.x + x)) * 4;
    out.set(buf.subarray(si, si + 4), (y * r.w + x) * 4);
  }
  return out;
}

export function clearRect(buf: Uint8ClampedArray, w: number, r: Rect): void {
  for (let y = 0; y < r.h; y++) buf.fill(0, ((r.y + y) * w + r.x) * 4, ((r.y + y) * w + r.x + r.w) * 4);
}

export function paste(buf: Uint8ClampedArray, w: number, h: number, src: Uint8ClampedArray, sw: number, sh: number, ox: number, oy: number): void {
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const tx = ox + x;
    const ty = oy + y;
    if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
    const si = (y * sw + x) * 4;
    if (src[si + 3] === 0) continue;
    buf.set(src.subarray(si, si + 4), (ty * w + tx) * 4);
  }
}

export function flip(src: Uint8ClampedArray, w: number, h: number, horizontal: boolean): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = horizontal ? w - 1 - x : x;
    const sy = horizontal ? y : h - 1 - y;
    out.set(src.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * w + x) * 4);
  }
  return out;
}

/** Rotate 90° clockwise; returns [buffer, newW, newH]. */
export function rotate90(src: Uint8ClampedArray, w: number, h: number): [Uint8ClampedArray, number, number] {
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = h - 1 - y;
    const ny = x;
    out.set(src.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (ny * h + nx) * 4);
  }
  return [out, h, w];
}

export function replaceColor(d: Doc, from: readonly number[], to: readonly number[]): number {
  let n = 0;
  for (const fr of d.pixels) for (const buf of fr) for (let i = 0; i < buf.length; i += 4) {
    if (buf[i] === from[0] && buf[i + 1] === from[1] && buf[i + 2] === from[2] && buf[i + 3] === from[3] && buf[i + 3] > 0) {
      buf[i] = to[0]; buf[i + 1] = to[1]; buf[i + 2] = to[2]; buf[i + 3] = to[3];
      n++;
    }
  }
  return n;
}

export function usedColors(d: Doc): string[] {
  const set = new Set<string>();
  for (const fr of d.pixels) for (const buf of fr) for (let i = 0; i < buf.length; i += 4) {
    if (buf[i + 3] > 0) set.add(`#${[buf[i], buf[i + 1], buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
    if (set.size > 512) return [...set];
  }
  return [...set];
}

// OKLab nearest colour (same maths as the Python/TS pipelines) for palette remapping.
function lin(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
export function oklab(r: number, g: number, b: number): [number, number, number] {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

export function remapToPalette(d: Doc, palette: [number, number, number][]): void {
  const pl = palette.map((p) => oklab(...p));
  const cache = new Map<number, number>();
  for (const fr of d.pixels) for (const buf of fr) for (let i = 0; i < buf.length; i += 4) {
    if (buf[i + 3] === 0) continue;
    const key = (buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2];
    let k = cache.get(key);
    if (k === undefined) {
      const c = oklab(buf[i], buf[i + 1], buf[i + 2]);
      let best = Infinity;
      k = 0;
      pl.forEach((p, j) => {
        const dd = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (dd < best) { best = dd; k = j; }
      });
      cache.set(key, k);
    }
    const p = palette[k];
    buf[i] = p[0]; buf[i + 1] = p[1]; buf[i + 2] = p[2];
    buf[i + 3] = 255;
  }
}

/** Flatten every frame and lay them out horizontally (the native sheet format for animations). */
export function flattenSheet(d: Doc): ImageData {
  const n = d.pixels.length;
  const out = new ImageData(d.w * n, d.h);
  for (let f = 0; f < n; f++) {
    const c = composite(d, f);
    for (let y = 0; y < d.h; y++) out.data.set(c.subarray(y * d.w * 4, (y + 1) * d.w * 4), (y * d.w * n + f * d.w) * 4);
  }
  return out;
}

export function splitSheet(img: ImageData, frameW: number, frameH: number, count: number): Uint8ClampedArray[] {
  const cols = Math.max(1, Math.floor(img.width / frameW));
  const frames: Uint8ClampedArray[] = [];
  for (let i = 0; i < count; i++) {
    const fx = (i % cols) * frameW;
    const fy = Math.floor(i / cols) * frameH;
    frames.push(extract(img.data, img.width, { x: fx, y: fy, w: frameW, h: frameH }));
  }
  return frames;
}

export class History {
  private undoStack: Doc[] = [];
  private redoStack: Doc[] = [];
  constructor(private limit = 100) {}
  push(before: Doc): void {
    this.undoStack.push(before);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  undo(current: Doc): Doc | null {
    const d = this.undoStack.pop();
    if (!d) return null;
    this.redoStack.push(current);
    return d;
  }
  redo(current: Doc): Doc | null {
    const d = this.redoStack.pop();
    if (!d) return null;
    this.undoStack.push(current);
    return d;
  }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  clear(): void { this.undoStack = []; this.redoStack = []; }
}

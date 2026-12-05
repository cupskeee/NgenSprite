// Pixel grid detection and pixel-aware downsampling (mirrors src/ngensprite/pixel/grid.py).
import { type Img, newImg, packRgb } from './image';
import { type Palette, kmeansPalette, mapToPalette, opaqueColorList, oklabCached } from './palette';

export interface GridEstimate {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  confidence: number;
}

export const isNative = (g: GridEstimate) => g.scaleX <= 1.05 && g.scaleY <= 1.05;

function edgeProfile(im: Img, axis: 0 | 1): Float64Array {
  // axis 0: profile over x (differences between horizontally adjacent pixels, summed over rows)
  const n = axis === 0 ? im.w - 1 : im.h - 1;
  const prof = new Float64Array(Math.max(0, n));
  const feat = (i: number): [number, number, number, number] => {
    const k = i * 4;
    const l = oklabCached(packRgb(im.d[k], im.d[k + 1], im.d[k + 2]));
    return [l[0] * 4, l[1] * 4, l[2] * 4, im.d[k + 3] / 255];
  };
  for (let y = 0; y < im.h; y++) {
    for (let x = 0; x < im.w; x++) {
      if (axis === 0 && x < im.w - 1) {
        const a = feat(y * im.w + x);
        const b = feat(y * im.w + x + 1);
        prof[x] += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3]);
      } else if (axis === 1 && y < im.h - 1) {
        const a = feat(y * im.w + x);
        const b = feat((y + 1) * im.w + x);
        prof[y] += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3]);
      }
    }
  }
  return prof;
}

function scorePeriod(profile: Float64Array, period: number): [number, number] {
  // score = fraction of edge energy on the lattice, normalised against chance (window / period)
  const n = profile.length;
  let total = 1e-9;
  for (const v of profile) total += v;
  const win = period < 6 ? 1 : 3;
  const base = Math.min(0.95, win / period);
  let best: [number, number] = [0, 0];
  const steps = Math.max(1, Math.ceil(period));
  const mask = new Uint8Array(n);
  for (let k = 0; k < steps; k++) {
    const off = (period * k) / steps;
    mask.fill(0);
    let count = 0;
    for (let p = off; p < n; p += period) {
      const pos = Math.round(p - 1); // diff index i = edge between i and i+1
      if (pos < 0 || pos >= n) continue;
      count++;
      for (let j = -Math.floor(win / 2); j <= Math.floor(win / 2); j++) mask[Math.min(n - 1, Math.max(0, pos + j))] = 1;
    }
    if (count < 2) continue;
    let on = 0;
    for (let i = 0; i < n; i++) if (mask[i]) on += profile[i];
    const score = (on / total - base) / (1 - base);
    if (score > best[0]) best = [score, off];
  }
  return best;
}

/** Estimate the logical pixel size of an up-scaled image: the LARGEST period that still explains
 * nearly all edge energy wins (divisors of the true period also explain every edge). */
export function detectGrid(im: Img, minScale = 2, maxScale = 64): GridEstimate {
  if (Math.min(im.w, im.h) < 8) return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0, confidence: 1 };
  const res: [number, number, number][] = [];
  for (const [axis, length] of [[0, im.w], [1, im.h]] as const) {
    const prof = edgeProfile(im, axis);
    let sum = 0;
    for (const v of prof) sum += v;
    if (sum <= 1e-6) {
      res.push([1, 0, 0]);
      continue;
    }
    const hi = Math.min(maxScale, length / 3);
    const scored: [number, number, number][] = [];
    for (let i = 0; minScale + i * 0.25 <= hi + 1e-9; i++) {
      const p = minScale + i * 0.25;
      const [s, off] = scorePeriod(prof, p);
      scored.push([p, s, off]);
    }
    if (!scored.length) {
      res.push([1, 0, 0]);
      continue;
    }
    const top = Math.max(...scored.map((s) => s[1]));
    if (top < 0.45) {
      res.push([1, 0, top]);
      continue;
    }
    const good = scored.filter((s) => s[1] >= top * 0.85 && s[1] >= 0.45);
    const pick = good.reduce((a, b) => (b[0] > a[0] ? b : a));
    res.push([pick[0], pick[2], pick[1]]);
  }
  let [[sx, ox, cx], [sy, oy, cy]] = res;
  if (sx === 1 && sy === 1) return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0, confidence: Math.min(cx, cy) };
  if (sx === 1 || sy === 1) {
    const s = Math.max(sx, sy);
    sx = sy = s;
  }
  if (Math.abs(sx - sy) / Math.max(sx, sy) < 0.1) sx = sy = (sx + sy) / 2;
  return { scaleX: sx, scaleY: sy, offsetX: ox, offsetY: oy, confidence: Math.min(cx, cy) };
}

/** True when the image is an exact integer nearest-neighbour upscale. */
export function isSingleColorPerCell(im: Img, scale: number): boolean {
  if (scale <= 1 || im.h % scale || im.w % scale) return scale <= 1;
  for (let y = 0; y < im.h; y++) {
    const ry = y - (y % scale);
    for (let x = 0; x < im.w; x++) {
      const a = (y * im.w + x) * 4;
      const b = (ry * im.w + (x - (x % scale))) * 4;
      if (im.d[a] !== im.d[b] || im.d[a + 1] !== im.d[b + 1] || im.d[a + 2] !== im.d[b + 2] || im.d[a + 3] !== im.d[b + 3]) return false;
    }
  }
  return true;
}

/** Pixel-aware downsampling: quantize, then pick each cell's centre-weighted dominant colour. */
export function downsampleBlocks(im: Img, outW: number, outH: number, opts: { maxColors?: number | null;
  palette?: Palette | null; seed?: number; centerWeight?: number } = {}): Img {
  const { seed = 0, centerWeight = 2 } = opts;
  if (im.w === outW && im.h === outH) return opts.palette ? mapToPalette(im, opts.palette) : { ...im, d: im.d.slice() };
  const opaque: number[] = [];
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (im.d[k + 3] > 127) opaque.push(packRgb(im.d[k], im.d[k + 1], im.d[k + 2]));
  }
  let palette = opts.palette ?? null;
  if (!palette) {
    let k = opts.maxColors ?? 64;
    k = Math.min(Math.max(k * 2, 16), 256);
    palette = opaque.length ? kmeansPalette(opaque, k, seed) : [0];
  }
  const work = opaque.length ? mapToPalette(im, palette) : im;
  const index = new Map<number, number>();
  palette.forEach((c, i) => index.set(c, i));
  const nlab = palette.length + 1;
  const ids = new Int32Array(im.w * im.h).fill(palette.length);
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (work.d[k + 3] > 127) ids[i] = index.get(packRgb(work.d[k], work.d[k + 1], work.d[k + 2])) ?? 0;
  }
  const out = newImg(outW, outH);
  const votes = new Float64Array(nlab);
  for (let j = 0; j < outH; j++) {
    const ys0 = (j * im.h) / outH;
    const ys1 = ((j + 1) * im.h) / outH;
    const y0 = Math.floor(ys0);
    const y1 = Math.max(Math.ceil(ys1), y0 + 1);
    const cy = (ys0 + ys1) / 2;
    const hy = Math.max((ys1 - ys0) / 2, 0.5);
    for (let i = 0; i < outW; i++) {
      const xs0 = (i * im.w) / outW;
      const xs1 = ((i + 1) * im.w) / outW;
      const x0 = Math.floor(xs0);
      const x1 = Math.max(Math.ceil(xs1), x0 + 1);
      const cx = (xs0 + xs1) / 2;
      const hx = Math.max((xs1 - xs0) / 2, 0.5);
      votes.fill(0);
      for (let y = y0; y < Math.min(y1, im.h); y++) {
        const wy = 1 + centerWeight * Math.min(1, Math.max(0, 1 - Math.abs((y + 0.5 - cy) / hy)));
        for (let x = x0; x < Math.min(x1, im.w); x++) {
          const wx = 1 + centerWeight * Math.min(1, Math.max(0, 1 - Math.abs((x + 0.5 - cx) / hx)));
          votes[ids[y * im.w + x]] += wy * wx;
        }
      }
      let win = 0;
      for (let v = 1; v < nlab; v++) if (votes[v] > votes[win]) win = v;
      const t = (j * outW + i) * 4;
      if (win !== nlab - 1) {
        const c = palette[win];
        out.d[t] = (c >> 16) & 255;
        out.d[t + 1] = (c >> 8) & 255;
        out.d[t + 2] = c & 255;
        out.d[t + 3] = 255;
      }
    }
  }
  return out;
}

export { opaqueColorList };

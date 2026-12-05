// Palette presets, OKLab colour math, extraction and mapping (mirrors src/ngensprite/pixel/palette.py).
import { type Img, cloneImg, packRgb, unpackRgb } from './image';
import { Rng } from '../procedural/core';

export const PRESETS: Record<string, string[]> = {
  'pico-8': ['#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
    '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa'],
  gameboy: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
  'sweetie-16': ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179',
    '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'],
  db16: ['#140c1c', '#442434', '#30346d', '#4e4a4e', '#854c30', '#346524', '#d04648', '#757161',
    '#597dce', '#d27d2c', '#8595a1', '#6daa2c', '#d2aa99', '#6dc2ca', '#dad45e', '#deeed6'],
  'endesga-32': ['#be4a2f', '#d77643', '#ead4aa', '#e4a672', '#b86f50', '#733e39', '#3e2731', '#a22633',
    '#e43b44', '#f77622', '#feae34', '#fee761', '#63c74d', '#3e8948', '#265c42', '#193c3e',
    '#124e89', '#0099db', '#2ce8f5', '#ffffff', '#c0cbdc', '#8b9bb4', '#5a6988', '#3a4466',
    '#262b44', '#181425', '#ff0044', '#68386c', '#b55088', '#f6757a', '#e8b796', '#c28569'],
  'grayscale-4': ['#000000', '#555555', '#aaaaaa', '#ffffff'],
  '1-bit': ['#000000', '#ffffff'],
};

/** Palette as packed 0xRRGGBB integers. */
export type Palette = number[];

export function hexToPacked(c: string): number {
  if (!/^#?[0-9a-fA-F]{6}$/.test(c)) throw new Error(`invalid colour ${c}`);
  return parseInt(c.replace('#', ''), 16);
}

export function packedToHex(c: number): string {
  return '#' + c.toString(16).padStart(6, '0');
}

export function resolvePalette(palette?: string[] | null, preset?: string | null): Palette | null {
  if (palette && palette.length) return palette.map(hexToPacked);
  if (preset) {
    const p = PRESETS[preset.toLowerCase()];
    if (!p) throw new Error(`unknown palette preset ${preset}; available: ${Object.keys(PRESETS).sort().join(', ')}`);
    return p.map(hexToPacked);
  }
  return null;
}

const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

export function oklab(c: number): [number, number, number] {
  const [r8, g8, b8] = unpackRgb(c);
  const r = lin(r8);
  const g = lin(g8);
  const b = lin(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const labCache = new Map<number, [number, number, number]>();
export function oklabCached(c: number): [number, number, number] {
  let v = labCache.get(c);
  if (!v) {
    v = oklab(c);
    if (labCache.size > 200000) labCache.clear();
    labCache.set(c, v);
  }
  return v;
}

export function labDist2(a: [number, number, number], b: [number, number, number]): number {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return x * x + y * y + z * z;
}

export function nearestIndex(color: number, paletteLab: [number, number, number][]): number {
  const l = oklabCached(color);
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < paletteLab.length; i++) {
    const d = labDist2(l, paletteLab[i]);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/** Map every opaque pixel to its perceptually nearest palette colour (alpha preserved). */
export function mapToPalette(im: Img, palette: Palette): Img {
  const out = cloneImg(im);
  if (!palette.length) return out;
  const plab = palette.map(oklabCached);
  const memo = new Map<number, number>();
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (out.d[k + 3] === 0) continue;
    const c = packRgb(out.d[k], out.d[k + 1], out.d[k + 2]);
    let m = memo.get(c);
    if (m === undefined) {
      m = palette[nearestIndex(c, plab)];
      memo.set(c, m);
    }
    out.d[k] = (m >> 16) & 255;
    out.d[k + 1] = (m >> 8) & 255;
    out.d[k + 2] = m & 255;
  }
  return out;
}

/** Weighted k-means in OKLab with k-means++ init; centroids snapped to real input colours. */
export function kmeansPalette(colors: number[], k: number, seed = 0, iters = 24): Palette {
  const counts = new Map<number, number>();
  for (const c of colors) counts.set(c, (counts.get(c) ?? 0) + 1);
  let uniq = [...counts.keys()];
  let w = uniq.map((c) => counts.get(c) as number);
  if (uniq.length <= k) return uniq;
  const rng = new Rng(seed >>> 0);
  if (uniq.length > 40000) {
    // weighted subsample
    const total = w.reduce((a, b) => a + b, 0);
    const cum: number[] = [];
    let acc = 0;
    for (const x of w) cum.push((acc += x));
    const pick = new Set<number>();
    while (pick.size < 40000) {
      const r = rng.random() * total;
      let lo = 0;
      let hi = cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      pick.add(lo);
    }
    uniq = [...pick].map((i) => uniq[i]);
    w = uniq.map(() => 1);
  }
  const pts = uniq.map(oklabCached);
  let first = 0;
  for (let i = 1; i < w.length; i++) if (w[i] > w[first]) first = i;
  const centers: [number, number, number][] = [pts[first]];
  const d2 = pts.map((p) => labDist2(p, pts[first]));
  for (let c = 1; c < k; c++) {
    let tot = 0;
    for (let i = 0; i < pts.length; i++) tot += d2[i] * w[i];
    if (tot <= 0) break;
    let r = rng.random() * tot;
    let sel = 0;
    for (; sel < pts.length - 1; sel++) {
      r -= d2[sel] * w[sel];
      if (r <= 0) break;
    }
    centers.push(pts[sel]);
    for (let i = 0; i < pts.length; i++) d2[i] = Math.min(d2[i], labDist2(pts[i], pts[sel]));
  }
  let cs = centers.map((c) => [...c] as [number, number, number]);
  const lab = new Int32Array(pts.length);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < pts.length; i++) {
      let best = 0;
      let bd = Infinity;
      for (let j = 0; j < cs.length; j++) {
        const d = labDist2(pts[i], cs[j]);
        if (d < bd) {
          bd = d;
          best = j;
        }
      }
      lab[i] = best;
    }
    const sum = cs.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pts.length; i++) {
      const s = sum[lab[i]];
      s[0] += pts[i][0] * w[i];
      s[1] += pts[i][1] * w[i];
      s[2] += pts[i][2] * w[i];
      s[3] += w[i];
    }
    let moved = false;
    const next = cs.map((c, j) => {
      const s = sum[j];
      if (!s[3]) return c;
      const n: [number, number, number] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
      if (labDist2(n, c) > 1e-12) moved = true;
      return n;
    });
    cs = next;
    if (!moved) break;
  }
  const result = new Set<number>();
  for (const c of cs) {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = labDist2(pts[i], c);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    result.add(uniq[best]);
  }
  return [...result];
}

export function opaqueColorList(im: Img): number[] {
  const out: number[] = [];
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (im.d[k + 3] > 0) out.push(packRgb(im.d[k], im.d[k + 1], im.d[k + 2]));
  }
  return out;
}

export function quantize(im: Img, maxColors: number, seed = 0): [Img, Palette] {
  const cols = opaqueColorList(im);
  if (!cols.length) return [cloneImg(im), []];
  const pal = kmeansPalette(cols, maxColors, seed);
  return [mapToPalette(im, pal), pal];
}

export function sortPalette(p: Palette): Palette {
  return [...p].sort((a, b) => oklabCached(a)[0] - oklabCached(b)[0]);
}

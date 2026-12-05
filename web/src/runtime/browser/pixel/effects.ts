// Outline, dithering, seamless tiles, frame alignment and sheet packing
// (mirrors src/ngensprite/pixel/effects.py).
import { bbox } from './background';
import { type Img, blit, cloneImg, crop, newImg, packRgb, uniqueOpaqueColors as uniqueOpaqueColorsOf } from './image';
import { type Palette, hexToPacked, nearestIndex, oklabCached, sortPalette } from './palette';

const BAYER4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];

export function addOutline(im: Img, color?: string | null, palette?: Palette | null): Img {
  const out = cloneImg(im);
  const n = im.w * im.h;
  const op = new Uint8Array(n);
  let any = 0;
  for (let i = 0; i < n; i++) if (im.d[i * 4 + 3] > 0) {
    op[i] = 1;
    any++;
  }
  if (!any || any === n) return out;
  let c: number;
  if (color) c = hexToPacked(color);
  else {
    const src = palette && palette.length ? palette : uniqueOpaqueColorsOf(im);
    c = sortPalette(src)[0];
  }
  for (let y = 0; y < im.h; y++) {
    for (let x = 0; x < im.w; x++) {
      const i = y * im.w + x;
      if (op[i]) continue;
      const nb = (y > 0 && op[i - im.w]) || (y < im.h - 1 && op[i + im.w]) || (x > 0 && op[i - 1]) || (x < im.w - 1 && op[i + 1]);
      if (nb) {
        out.d[i * 4] = (c >> 16) & 255;
        out.d[i * 4 + 1] = (c >> 8) & 255;
        out.d[i * 4 + 2] = c & 255;
        out.d[i * 4 + 3] = 255;
      }
    }
  }
  return out;
}

export function dither(im: Img, palette: Palette, mode: string): Img {
  if (mode === 'none' || !palette.length) return im;
  const out = cloneImg(im);
  const plab = palette.map(oklabCached);
  if (mode === 'ordered') {
    let spread = 0;
    if (palette.length > 1) {
      const mins = palette.map((a, i) => {
        let m = Infinity;
        palette.forEach((b, j) => {
          if (i === j) return;
          const dr = ((a >> 16) & 255) - ((b >> 16) & 255);
          const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
          const db = (a & 255) - (b & 255);
          const d = Math.sqrt(dr * dr + dg * dg + db * db);
          if (d > 0) m = Math.min(m, d);
        });
        return m;
      }).filter(Number.isFinite).sort((a, b) => a - b);
      spread = mins.length ? mins[Math.floor(mins.length / 2)] : 0;
    }
    for (let y = 0; y < im.h; y++) {
      for (let x = 0; x < im.w; x++) {
        const k = (y * im.w + x) * 4;
        if (out.d[k + 3] === 0) continue;
        const t = (BAYER4[y % 4][x % 4] / 16 - 0.5) * spread;
        const cl = (v: number) => Math.max(0, Math.min(255, Math.floor(v + t)));
        const c = palette[nearestIndex(packRgb(cl(out.d[k]), cl(out.d[k + 1]), cl(out.d[k + 2])), plab)];
        out.d[k] = (c >> 16) & 255;
        out.d[k + 1] = (c >> 8) & 255;
        out.d[k + 2] = c & 255;
      }
    }
    return out;
  }
  if (mode === 'floyd-steinberg') {
    const buf = new Float64Array(im.w * im.h * 3);
    for (let i = 0; i < im.w * im.h; i++) for (let c = 0; c < 3; c++) buf[i * 3 + c] = im.d[i * 4 + c];
    const op = (i: number) => im.d[i * 4 + 3] > 0;
    for (let y = 0; y < im.h; y++) {
      for (let x = 0; x < im.w; x++) {
        const i = y * im.w + x;
        if (!op(i)) continue;
        const old = [0, 1, 2].map((c) => Math.max(0, Math.min(255, buf[i * 3 + c])));
        const pc = palette[nearestIndex(packRgb(Math.round(old[0]), Math.round(old[1]), Math.round(old[2])), plab)];
        const nw = [(pc >> 16) & 255, (pc >> 8) & 255, pc & 255];
        for (let c = 0; c < 3; c++) buf[i * 3 + c] = nw[c];
        const err = old.map((v, c) => v - nw[c]);
        const spread: [number, number, number][] = [[0, 1, 7 / 16], [1, -1, 3 / 16], [1, 0, 5 / 16], [1, 1, 1 / 16]];
        for (const [dy, dx, f] of spread) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny < im.h && nx >= 0 && nx < im.w && op(ny * im.w + nx)) {
            for (let c = 0; c < 3; c++) buf[(ny * im.w + nx) * 3 + c] += err[c] * f;
          }
        }
      }
    }
    for (let i = 0; i < im.w * im.h; i++) for (let c = 0; c < 3; c++) out.d[i * 4 + c] = Math.max(0, Math.min(255, Math.round(buf[i * 3 + c])));
    return out;
  }
  throw new Error(`unknown dither mode ${mode}`);
}

/** Cross-fade with the half-offset copy near the borders so the image tiles seamlessly. */
export function makeSeamless(im: Img): Img {
  const { w, h } = im;
  const out = newImg(w, h);
  const hy = Math.max(1, h / 2 - 1);
  const hx = Math.max(1, w / 2 - 1);
  for (let y = 0; y < h; y++) {
    const yy = Math.min(y, h - 1 - y) / hy;
    for (let x = 0; x < w; x++) {
      const xx = Math.min(x, w - 1 - x) / hx;
      const wa = Math.max(0, Math.min(1, Math.min(yy, xx) * 2));
      const by = (((y - Math.floor(h / 2)) % h) + h) % h;
      const bx = (((x - Math.floor(w / 2)) % w) + w) % w;
      const a = (y * w + x) * 4;
      const b = (by * w + bx) * 4;
      for (let c = 0; c < 4; c++) out.d[a + c] = Math.round(im.d[a + c] * wa + im.d[b + c] * (1 - wa));
    }
  }
  return out;
}

/** Wrap seam vs the strongest interior boundary of the same orientation (lower is better; <= ~1 seamless). */
export function tileContinuity(im: Img): number {
  const { w, h } = im;
  const feats = new Float64Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const l = oklabCached(packRgb(im.d[i * 4], im.d[i * 4 + 1], im.d[i * 4 + 2]));
    feats.set([l[0], l[1], l[2], im.d[i * 4 + 3] / 255], i * 4);
  }
  const diff = (a: number, b: number) => {
    let s = 0;
    for (let c = 0; c < 4; c++) s += Math.abs(feats[a * 4 + c] - feats[b * 4 + c]);
    return s;
  };
  let refX = 0;
  for (let x = 0; x < w - 1; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) s += diff(y * w + x, y * w + x + 1);
    refX = Math.max(refX, s / h);
  }
  let refY = 0;
  for (let y = 0; y < h - 1; y++) {
    let s = 0;
    for (let x = 0; x < w; x++) s += diff(y * w + x, (y + 1) * w + x);
    refY = Math.max(refY, s / w);
  }
  let sx = 0;
  for (let y = 0; y < h; y++) sx += diff(y * w, y * w + w - 1);
  let sy = 0;
  for (let x = 0; x < w; x++) sy += diff(x, (h - 1) * w + x);
  const eps = 1e-3;
  return Math.max(sx / h / (refX + eps), sy / w / (refY + eps));
}

export function splitSheet(sheet: Img, fw: number, fh: number, count?: number): Img[] {
  const cols = Math.floor(sheet.w / fw);
  const rows = Math.floor(sheet.h / fh);
  const out: Img[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (count !== undefined && out.length >= count) return out;
    out.push(crop(sheet, c * fw, r * fh, fw, fh));
  }
  return out;
}

export function alignFrames(frames: Img[]): Img[] {
  if (!frames.length) return frames;
  const boxes = frames.map(bbox);
  const valid = boxes.filter((b): b is [number, number, number, number] => !!b);
  if (!valid.length) return frames.map(cloneImg);
  const median = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const refBottom = Math.floor(median(valid.map((b) => b[3])));
  const refCx = median(valid.map((b) => (b[0] + b[2]) / 2));
  return frames.map((f, i) => {
    const b = boxes[i];
    if (!b) return cloneImg(f);
    const dy = refBottom - b[3];
    const dx = Math.round(refCx - (b[0] + b[2]) / 2);
    const g = newImg(f.w, f.h);
    blit(g, f, dx, dy);
    return g;
  });
}

export function frameConsistency(frames: Img[]): Record<string, number> {
  if (!frames.length) return {};
  const dims = frames.every((f) => f.w === frames[0].w && f.h === frames[0].h) ? 1 : 0;
  const valid = frames.map(bbox).filter((b): b is [number, number, number, number] => !!b);
  let drift = 0;
  if (valid.length > 1) {
    const bottoms = valid.map((b) => b[3]);
    const cxs = valid.map((b) => (b[0] + b[2]) / 2);
    drift = Math.max(Math.max(...bottoms) - Math.min(...bottoms), Math.max(...cxs) - Math.min(...cxs));
  }
  const pals = frames.map((f) => new Set(uniqueOpaqueColorsOf(f)));
  const union = new Set<number>();
  pals.forEach((p) => p.forEach((c) => union.add(c)));
  let inter = new Set<number>(pals[0]);
  for (const p of pals.slice(1)) inter = new Set([...inter].filter((c) => p.has(c)));
  const overlap = union.size ? (pals.every((p) => p.size) ? inter.size : 0) / union.size : 1;
  return { dimensions_match: dims, anchor_drift_px: drift, palette_overlap: overlap };
}

export interface Atlas {
  frames: Record<string, unknown>;
  meta: Record<string, unknown>;
}

/** Pack equal-size frames into a grid sheet + Aseprite-compatible JSON (hash) atlas. */
export function packSheet(frames: Img[], columns?: number, names?: string[], imageName = 'sheet.png', durationMs = 100): [Img, Atlas] {
  if (!frames.length) throw new Error('no frames');
  const fw = frames[0].w;
  const fh = frames[0].h;
  const n = frames.length;
  const cols = columns || Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const sheet = newImg(cols * fw, rows * fh);
  const af: Record<string, unknown> = {};
  frames.forEach((f, i) => {
    if (f.w !== fw || f.h !== fh) throw new Error('all frames must share dimensions');
    const r = Math.floor(i / cols);
    const c = i % cols;
    blit(sheet, f, c * fw, r * fh);
    af[names ? names[i] : `frame ${i}`] = {
      frame: { x: c * fw, y: r * fh, w: fw, h: fh }, rotated: false, trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: fw, h: fh }, sourceSize: { w: fw, h: fh }, duration: durationMs,
    };
  });
  return [sheet, {
    frames: af,
    meta: {
      app: 'https://github.com/ngensprite/ngensprite', version: '1', image: imageName, format: 'RGBA8888',
      size: { w: cols * fw, h: rows * fh }, scale: '1', frameTags: [{ name: 'all', from: 0, to: n - 1, direction: 'forward' }],
    },
  }];
}

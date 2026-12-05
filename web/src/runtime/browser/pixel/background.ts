// Background removal and alpha cleanup (mirrors src/ngensprite/pixel/background.py).
import { type Img, cloneImg, packRgb } from './image';
import { labDist2, oklabCached } from './palette';

export function borderColor(im: Img): [number, number] {
  const idx: number[] = [];
  for (let x = 0; x < im.w; x++) {
    idx.push(x, (im.h - 1) * im.w + x);
  }
  for (let y = 1; y < im.h - 1; y++) idx.push(y * im.w, y * im.w + im.w - 1);
  const groups = new Map<string, number[]>();
  let opaque = 0;
  for (const i of idx) {
    const k = i * 4;
    if (im.d[k + 3] <= 127) continue;
    opaque++;
    const c = packRgb(im.d[k], im.d[k + 1], im.d[k + 2]);
    const l = oklabCached(c);
    const key = `${Math.round(l[0] / 0.04)},${Math.round(l[1] / 0.03)},${Math.round(l[2] / 0.03)}`;
    const g = groups.get(key);
    if (g) g.push(c);
    else groups.set(key, [c]);
  }
  if (!opaque) return [0, 0];
  let best: number[] = [];
  for (const g of groups.values()) if (g.length > best.length) best = g;
  const med = (sh: number) => {
    const v = best.map((c) => (c >> sh) & 255).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  return [packRgb(med(16), med(8), med(0)), best.length / idx.length];
}

/** Flood-fill the border-connected dominant background colour to transparent. */
export function removeBackground(im: Img, tolerance = 0.08, minBorderFraction = 0.35): [Img, boolean] {
  const { w, h } = im;
  const out = cloneImg(im);
  let lowAlpha = 0;
  for (let i = 0; i < w * h; i++) if (out.d[i * 4 + 3] < 128) lowAlpha++;
  let topTransparent = true;
  for (let x = 0; x < w; x++) if (out.d[x * 4 + 3] >= 128) topTransparent = false;
  if (lowAlpha / (w * h) > 0.2 && topTransparent) return [out, false];
  const [bg, frac] = borderColor(out);
  if (frac < minBorderFraction) return [out, false];
  const bgLab = oklabCached(bg);
  const tol2 = tolerance * tolerance;
  const close = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    close[i] = out.d[k + 3] < 128 || labDist2(oklabCached(packRgb(out.d[k], out.d[k + 1], out.d[k + 2])), bgLab) < tol2 ? 1 : 0;
  }
  const seen = new Uint8Array(w * h);
  const q: number[] = [];
  const push = (i: number) => {
    if (close[i] && !seen[i]) {
      seen[i] = 1;
      q.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  for (let qi = 0; qi < q.length; qi++) {
    const i = q[qi];
    const x = i % w;
    const y = (i - x) / w;
    if (y + 1 < h) push(i + w);
    if (y > 0) push(i - w);
    if (x + 1 < w) push(i + 1);
    if (x > 0) push(i - 1);
  }
  if (q.length / (w * h) > 0.97) return [cloneImg(im), false];
  for (let i = 0; i < w * h; i++) if (seen[i]) out.d.fill(0, i * 4, i * 4 + 4);
  return [out, true];
}

export function binarizeAlpha(im: Img, threshold = 128): Img {
  const out = cloneImg(im);
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (out.d[k + 3] >= threshold) out.d[k + 3] = 255;
    else out.d.fill(0, k, k + 4);
  }
  return out;
}

export function components(mask: Uint8Array, w: number, h: number): Int32Array {
  const labels = new Int32Array(w * h);
  let cur = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i]) continue;
    cur++;
    labels[i] = cur;
    const stack = [i];
    while (stack.length) {
      const j = stack.pop() as number;
      const x = j % w;
      const y = (j - x) / w;
      const nb = [y + 1 < h ? j + w : -1, y > 0 ? j - w : -1, x + 1 < w ? j + 1 : -1, x > 0 ? j - 1 : -1];
      for (const n of nb) {
        if (n >= 0 && mask[n] && !labels[n]) {
          labels[n] = cur;
          stack.push(n);
        }
      }
    }
  }
  return labels;
}

/** Binary (or graded) alpha, zero RGB under transparency, optional removal of tiny islands. */
export function cleanAlpha(im: Img, binary = true, minIsland = 1): Img {
  const out = binary ? binarizeAlpha(im) : cloneImg(im);
  for (let i = 0; i < im.w * im.h; i++) if (out.d[i * 4 + 3] === 0) out.d.fill(0, i * 4, i * 4 + 4);
  if (minIsland > 0) {
    const mask = new Uint8Array(im.w * im.h);
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (out.d[i * 4 + 3] > 0) {
      mask[i] = 1;
      n++;
    }
    if (n > 4 * (minIsland + 1)) {
      const labels = components(mask, im.w, im.h);
      const counts = new Map<number, number>();
      for (const l of labels) if (l) counts.set(l, (counts.get(l) ?? 0) + 1);
      for (let i = 0; i < labels.length; i++) {
        const l = labels[i];
        if (l && (counts.get(l) as number) <= minIsland) out.d.fill(0, i * 4, i * 4 + 4);
      }
    }
  }
  return out;
}

export function bbox(im: Img): [number, number, number, number] | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < im.h; y++) {
    for (let x = 0; x < im.w; x++) {
      if (im.d[(y * im.w + x) * 4 + 3] > 0) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

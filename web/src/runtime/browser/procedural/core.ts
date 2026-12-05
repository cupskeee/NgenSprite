// Deterministic primitives for procedural pixel art.
//
// CROSS-RUNTIME CONTRACT: line-for-line mirror of src/ngensprite/engines/procedural/core.py.
// Both implementations must produce bit-identical output for the same seed
// (checked by procedural.test.ts against golden hashes produced by scripts/procedural_golden.py).
// Rules: only the PRNG below, fround (round-half-up), Math.floor/ceil, + - * / and sqrt.

export type RGB = readonly [number, number, number];
export type RGBA = readonly [number, number, number, number];

/** mulberry32 — identical to the Python implementation. State is an unsigned 32-bit integer. */
export class Rng {
  s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  nextU32(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ ((t + Math.imul(t ^ (t >>> 7), t | 61)) >>> 0)) >>> 0;
    return (t ^ (t >>> 14)) >>> 0;
  }

  random(): number {
    return this.nextU32() / 4294967296.0;
  }

  /** Inclusive range. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.random() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.random() < p;
  }

  pick<T>(seq: readonly T[]): T {
    return seq[Math.floor(this.random() * seq.length)];
  }
}

export function fround(x: number): number {
  return Math.floor(x + 0.5);
}

/** Python floor division for integers. */
export function fdiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** Python modulo (result has the sign of the divisor). */
export function pmod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/** FNV-1a 32-bit over UTF-8 bytes. */
export function hashStr(s: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function hexRgb(c: string): RGB {
  const s = c.replace(/^#/, '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

export const RAMPS: ReadonlyMap<string, readonly string[]> = new Map([
  ['red', ['#5a1a26', '#9c2a33', '#d64b3c', '#f08a68']],
  ['orange', ['#6b2e14', '#b0521c', '#e8862e', '#f8c26a']],
  ['yellow', ['#6e5414', '#b39024', '#e8c840', '#fff07a']],
  ['green', ['#1e4a2a', '#2f7a35', '#5bb04a', '#a6e07a']],
  ['teal', ['#15434a', '#1f7a78', '#3cb8a8', '#8ae8d0']],
  ['blue', ['#1c2a5e', '#2c4fa0', '#4a88d8', '#92c4f4']],
  ['purple', ['#3a1e5a', '#6a35a0', '#9e5cd0', '#d29af0']],
  ['pink', ['#6a1e4a', '#b03a78', '#e86aa8', '#f8aed2']],
  ['brown', ['#3a2418', '#6a4228', '#9a6a3c', '#c89a60']],
  ['gray', ['#2e3038', '#5a5e6a', '#8e94a0', '#c8ccd4']],
  ['white', ['#7a8494', '#aab4c2', '#d6dce6', '#ffffff']],
  ['black', ['#0e0e14', '#22222e', '#3a3a4a', '#5a5a6e']],
  ['gold', ['#6a4a10', '#b08020', '#e8c040', '#fff0a0']],
  ['silver', ['#4a5060', '#7c8494', '#b4bcc8', '#eef2f8']],
  ['skin', ['#7a4a32', '#b87a58', '#e0a882', '#f8d0b0']],
]);
export const OUTLINE = '#141018';
export const COLOR_WORDS: ReadonlyMap<string, string> = new Map([
  ['red', 'red'], ['crimson', 'red'], ['scarlet', 'red'], ['ruby', 'red'], ['fire', 'orange'], ['orange', 'orange'],
  ['yellow', 'yellow'], ['lemon', 'yellow'], ['green', 'green'], ['emerald', 'green'], ['forest', 'green'],
  ['teal', 'teal'], ['cyan', 'teal'], ['aqua', 'teal'], ['blue', 'blue'], ['azure', 'blue'], ['sapphire', 'blue'],
  ['ice', 'blue'], ['purple', 'purple'], ['violet', 'purple'], ['magic', 'purple'], ['pink', 'pink'],
  ['brown', 'brown'], ['wooden', 'brown'], ['wood', 'brown'], ['gray', 'gray'], ['grey', 'gray'], ['stone', 'gray'],
  ['white', 'white'], ['snow', 'white'], ['black', 'black'], ['dark', 'black'], ['shadow', 'black'],
  ['gold', 'gold'], ['golden', 'gold'], ['silver', 'silver'], ['iron', 'silver'], ['steel', 'silver'],
]);
export const RAMP_NAMES = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown', 'gray'];

export function words(prompt: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of prompt.toLowerCase()) {
    if (ch >= 'a' && ch <= 'z' && ch.length === 1) {
      cur += ch;
    } else {
      if (cur) out.push(cur);
      cur = '';
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function promptColors(prompt: string): string[] {
  const seen: string[] = [];
  for (const w of words(prompt)) {
    const r = COLOR_WORDS.get(w);
    if (r && !seen.includes(r)) seen.push(r);
  }
  return seen;
}

/** RGBA canvas; transparent pixels are (0,0,0,0). */
export class Canvas {
  readonly w: number;
  readonly h: number;
  px: Uint8Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 4);
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && x < this.w && y >= 0 && y < this.h;
  }

  get(x: number, y: number): RGBA {
    if (!this.inside(x, y)) return [0, 0, 0, 0];
    const i = (y * this.w + x) * 4;
    return [this.px[i], this.px[i + 1], this.px[i + 2], this.px[i + 3]];
  }

  pixel(i: number): RGBA {
    const k = i * 4;
    return [this.px[k], this.px[k + 1], this.px[k + 2], this.px[k + 3]];
  }

  setIndex(i: number, c: RGB | RGBA): void {
    const k = i * 4;
    this.px[k] = c[0];
    this.px[k + 1] = c[1];
    this.px[k + 2] = c[2];
    this.px[k + 3] = c.length === 3 ? 255 : (c as RGBA)[3];
  }

  set(x: number, y: number, c: RGB | RGBA): void {
    if (this.inside(x, y)) this.setIndex(y * this.w + x, c);
  }

  alpha(i: number): number {
    return this.px[i * 4 + 3];
  }

  opaque(x: number, y: number): boolean {
    return this.inside(x, y) && this.px[(y * this.w + x) * 4 + 3] > 0;
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    for (let y = Math.max(0, y0); y < Math.min(this.h, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(this.w, x1); x++) this.set(x, y, c);
    }
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB): void {
    if (rx <= 0 || ry <= 0) return;
    const yEnd = Math.min(this.h, Math.ceil(cy + ry) + 1);
    const xEnd = Math.min(this.w, Math.ceil(cx + rx) + 1);
    for (let y = Math.max(0, Math.floor(cy - ry)); y < yEnd; y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x < xEnd; x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1.0) this.set(x, y, c);
      }
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, c: RGB, thick = 1): void {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      for (let oy = 0; oy < thick; oy++) for (let ox = 0; ox < thick; ox++) this.set(x0 + ox, y0 + oy, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  /** Even-odd scanline fill sampling pixel centres. */
  fillPoly(pts: readonly (readonly [number, number])[], c: RGB): void {
    const n = pts.length;
    for (let y = 0; y < this.h; y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < n; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % n];
        if ((ay <= yc && yc < by) || (by <= yc && yc < ay)) xs.push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k < xs.length - 1; k += 2) {
        const end = Math.min(this.w, Math.floor(xs[k + 1] - 0.5) + 1);
        for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x < end; x++) this.set(x, y, c);
      }
    }
  }

  /** Re-colour pixels that use ramp[baseIndex]: highlight top-left edges, shadow bottom-right. */
  shade(ramp: readonly RGB[], baseIndex = 2): void {
    const base = ramp[baseIndex];
    const src = this.px.slice();
    const a = (i: number) => src[i * 4 + 3];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const i = y * this.w + x;
        const k = i * 4;
        if (src[k + 3] === 0 || src[k] !== base[0] || src[k + 1] !== base[1] || src[k + 2] !== base[2]) continue;
        const up = y > 0 && a((y - 1) * this.w + x) > 0;
        const left = x > 0 && a(i - 1) > 0;
        const down = y < this.h - 1 && a((y + 1) * this.w + x) > 0;
        const right = x < this.w - 1 && a(i + 1) > 0;
        if (!up || !left) this.set(x, y, ramp[Math.min(ramp.length - 1, baseIndex + 1)]);
        else if (!down || !right) this.set(x, y, ramp[Math.max(0, baseIndex - 1)]);
      }
    }
  }

  outline(c: RGB): void {
    const src = new Uint8Array(this.w * this.h);
    for (let i = 0; i < this.w * this.h; i++) src[i] = this.px[i * 4 + 3] > 0 ? 1 : 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (src[y * this.w + x]) continue;
        for (const [dx, dy] of dirs) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < this.w && ny >= 0 && ny < this.h && src[ny * this.w + nx]) {
            this.set(x, y, c);
            break;
          }
        }
      }
    }
  }

  blit(other: Canvas, ox: number, oy: number): void {
    for (let y = 0; y < other.h; y++) {
      for (let x = 0; x < other.w; x++) {
        const p = other.pixel(y * other.w + x);
        if (p[3] > 0) this.set(x + ox, y + oy, p);
      }
    }
  }

  toBytes(): Uint8Array {
    return this.px.slice();
  }
}

export function rampRgb(name: string): RGB[] {
  const r = RAMPS.get(name);
  if (!r) throw new Error(`unknown ramp ${name}`);
  return r.map(hexRgb);
}

/** Seamless value noise: lattice values wrap around, smoothstep interpolation, range [0,1). */
export function valueNoisePeriodic(rng: Rng, w: number, h: number, cell: number): Float64Array {
  const gw = Math.max(1, fdiv(w, cell));
  const gh = Math.max(1, fdiv(h, cell));
  const lat = new Float64Array(gw * gh);
  for (let i = 0; i < gw * gh; i++) lat[i] = rng.random();
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = (y * gh) / h;
    const y0 = Math.floor(fy);
    let ty = fy - y0;
    ty = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < w; x++) {
      const fx = (x * gw) / w;
      const x0 = Math.floor(fx);
      let tx = fx - x0;
      tx = tx * tx * (3 - 2 * tx);
      const a = lat[pmod(y0, gh) * gw + pmod(x0, gw)];
      const b = lat[pmod(y0, gh) * gw + pmod(x0 + 1, gw)];
      const c = lat[pmod(y0 + 1, gh) * gw + pmod(x0, gw)];
      const d = lat[pmod(y0 + 1, gh) * gw + pmod(x0 + 1, gw)];
      const top = a + (b - a) * tx;
      const bot = c + (d - c) * tx;
      out[y * w + x] = top + (bot - top) * ty;
    }
  }
  return out;
}

export function fbmPeriodic(rng: Rng, w: number, h: number, baseCell: number, octaves = 3): Float64Array {
  const total = new Float64Array(w * h);
  let amp = 1.0;
  let norm = 0.0;
  let cell = baseCell;
  for (let o = 0; o < octaves; o++) {
    const n = valueNoisePeriodic(rng, w, h, Math.max(1, cell));
    for (let i = 0; i < w * h; i++) total[i] += n[i] * amp;
    norm += amp;
    amp *= 0.5;
    cell = Math.max(1, fdiv(cell, 2));
  }
  for (let i = 0; i < w * h; i++) total[i] = total[i] / norm;
  return total;
}

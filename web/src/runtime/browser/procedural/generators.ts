// Procedural pixel-art generators: line-for-line mirror of
// src/ngensprite/engines/procedural/generators.py (see core.ts for the determinism rules).
import {
  Canvas,
  OUTLINE,
  RAMP_NAMES,
  Rng,
  fbmPeriodic,
  fdiv,
  fround,
  hashStr,
  hexRgb,
  promptColors,
  rampRgb,
  valueNoisePeriodic,
  words,
  type RGB,
} from './core';

export const GENERATOR_VERSION = '1.0.0';

function pickRamp(rng: Rng, prompt: string, index = 0, exclude: string | null = null): string {
  const cols = promptColors(prompt).filter((c) => c !== exclude);
  if (cols.length > index) return cols[index];
  const choices = RAMP_NAMES.filter((c) => c !== exclude);
  return rng.pick(choices);
}

function keepLargest(cv: Canvas): void {
  const { w, h } = cv;
  const label = new Int32Array(w * h);
  let best = 0;
  let bestN = 0;
  let cur = 0;
  for (let i = 0; i < w * h; i++) {
    if (cv.alpha(i) === 0 || label[i]) continue;
    cur += 1;
    label[i] = cur;
    const stack = [i];
    let n = 0;
    while (stack.length) {
      const j = stack.pop() as number;
      n += 1;
      const x = j % w;
      const y = fdiv(j, w);
      const nbrs: [number, number][] = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
      for (const [nx, ny] of nbrs) {
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          const k = ny * w + nx;
          if (cv.alpha(k) > 0 && !label[k]) {
            label[k] = cur;
            stack.push(k);
          }
        }
      }
    }
    if (n > bestN) {
      best = cur;
      bestN = n;
    }
  }
  for (let i = 0; i < w * h; i++) if (cv.alpha(i) > 0 && label[i] !== best) cv.setIndex(i, [0, 0, 0, 0]);
}

// ------------------------------------------------------------------------------------------------
// Creatures / generic sprites
// ------------------------------------------------------------------------------------------------
export function creature(prompt: string, w: number, h: number, rng: Rng, phase = 0): Canvas {
  const cv = new Canvas(w, h);
  const bw = w - 2;
  const bh = h - 2;
  if (bw < 3 || bh < 3) {
    cv.fillRect(0, 0, w, h, rampRgb('gray')[2]);
    return cv;
  }
  const main = pickRamp(rng, prompt, 0);
  const accent = pickRamp(rng, prompt, 1, main);
  const m = rampRgb(main);
  const a = rampRgb(accent);
  const cell = Math.max(2, fdiv(Math.min(bw, bh), 5));
  const noise = valueNoisePeriodic(rng, bw, bh, cell);
  const spots = valueNoisePeriodic(rng, bw, bh, Math.max(2, fdiv(cell, 2)));
  const squash = phase % 4 === 1 || phase % 4 === 2 ? 1 : 0;
  const half = fdiv(bw + 1, 2);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < half; x++) {
      const nx = (half - x - 0.5) / half;
      const ny = ((y + 0.5) / bh) * 2 - 1;
      const d = nx * nx * 0.85 + ny * ny;
      const v = noise[y * bw + x] * 0.65 + (1 - d) * 0.75;
      if (v > 0.62) {
        let col = m[2];
        if (spots[y * bw + x] > 0.68) col = a[2];
        else if (ny > 0.35 && nx < 0.45) col = m[3];
        const yy = y + 1 + (y < fdiv(bh, 2) ? squash : 0);
        cv.set(x + 1, yy, col);
        cv.set(w - 2 - x, yy, col);
      }
    }
  }
  keepLargest(cv);
  const ey = 1 + fdiv(bh * 35, 100);
  for (let x = 0; x < half; x++) {
    const xl = 1 + half - 1 - x - Math.max(1, fdiv(half, 3));
    if (xl < 1) break;
    if (cv.opaque(xl, ey) && cv.opaque(xl, ey + 1) && cv.opaque(xl - 1, ey)) {
      const white = hexRgb('#f4f4f4');
      const dark = hexRgb(OUTLINE);
      for (const px of [xl, w - 1 - xl]) {
        cv.set(px, ey, white);
        if (bh >= 10) cv.set(px, ey + 1, dark);
      }
      break;
    }
  }
  cv.shade(m, 2);
  cv.shade(a, 2);
  cv.outline(hexRgb(OUTLINE));
  return cv;
}

// ------------------------------------------------------------------------------------------------
// Characters
// ------------------------------------------------------------------------------------------------
export const ROLES: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['knight', ['silver', 'helmet']], ['warrior', ['red', 'none']], ['soldier', ['green', 'helmet']],
  ['wizard', ['purple', 'hat']], ['mage', ['blue', 'hat']], ['witch', ['black', 'hat']],
  ['rogue', ['black', 'hood']], ['ninja', ['black', 'hood']], ['thief', ['gray', 'hood']],
  ['archer', ['green', 'hood']], ['ranger', ['green', 'hood']], ['king', ['red', 'crown']],
  ['queen', ['purple', 'crown']], ['robot', ['gray', 'antenna']], ['zombie', ['brown', 'none']],
  ['skeleton', ['white', 'none']], ['villager', ['brown', 'none']], ['farmer', ['yellow', 'none']],
  ['pirate', ['red', 'bandana']], ['princess', ['pink', 'crown']], ['priest', ['white', 'none']],
]);

export function character(prompt: string, w: number, h: number, rng: Rng, phase = 0): Canvas {
  const cv = new Canvas(w, h);
  const ws = words(prompt);
  let outfit: string | null = null;
  let gear = 'none';
  for (const wd of ws) {
    const r = ROLES.get(wd);
    if (r) {
      [outfit, gear] = r;
      break;
    }
  }
  const cols = promptColors(prompt);
  if (cols.length) outfit = cols[0];
  if (outfit === null) outfit = rng.pick(RAMP_NAMES);
  let skinName = ws.includes('zombie') ? 'green' : ws.includes('skeleton') ? 'white' : 'skin';
  if (ws.includes('robot')) skinName = 'silver';
  const o = rampRgb(outfit);
  const s = rampRgb(skinName);
  const hair = rampRgb(rng.pick(['brown', 'black', 'yellow', 'orange', 'gray']));
  const pants = rampRgb(outfit !== 'brown' ? 'brown' : 'black');
  const bw = w - 2;
  const bh = h - 2;
  const cx = w / 2;
  const headH = Math.max(3, fround(bh * 0.32));
  const headW = Math.max(3, fround(bw * 0.46));
  const torsoH = Math.max(2, fround(bh * 0.33));
  const torsoW = Math.max(3, fround(bw * 0.42));
  const legH = Math.max(1, bh - headH - torsoH);
  const top = 1;
  const lw = Math.max(1, fdiv(torsoW, 2) - (torsoW >= 6 ? 1 : 0));
  const lx0 = fround(cx - torsoW / 2);
  const lx1 = fround(cx + torsoW / 2) - lw;
  const step = phase % 4;
  const lOff = step === 1 ? 1 : 0;
  const rOff = step === 3 ? 1 : 0;
  const ly = top + headH + torsoH;
  cv.fillRect(lx0, ly, lx0 + lw, ly + legH - lOff, pants[2]);
  cv.fillRect(lx1, ly, lx1 + lw, ly + legH - rOff, pants[2]);
  const tx0 = fround(cx - torsoW / 2);
  const ty = top + headH;
  cv.fillRect(tx0, ty, tx0 + torsoW, ty + torsoH, o[2]);
  if (gear === 'hat' && bh >= 12) cv.fillRect(tx0, ty + torsoH, tx0 + torsoW, ty + torsoH + Math.max(1, fdiv(legH, 2)), o[2]);
  const belt = ty + torsoH - Math.max(1, fdiv(torsoH, 4));
  cv.fillRect(tx0, belt, tx0 + torsoW, belt + 1, pants[1]);
  const aw = Math.max(1, fdiv(bw, 10));
  const armH = Math.max(2, torsoH - 1);
  const swing = step === 1 || step === 3 ? 1 : 0;
  cv.fillRect(tx0 - aw, ty + swing, tx0, ty + armH + swing, o[1]);
  cv.fillRect(tx0 + torsoW, ty + 1 - swing, tx0 + torsoW + aw, ty + armH + 1 - swing, o[1]);
  cv.set(tx0 - aw, ty + armH + swing, s[2]);
  cv.set(tx0 + torsoW + aw - 1, ty + armH + 1 - swing, s[2]);
  const hx0 = fround(cx - headW / 2);
  cv.fillRect(hx0, top, hx0 + headW, top + headH, s[2]);
  if (gear === 'helmet') {
    cv.fillRect(hx0, top, hx0 + headW, top + Math.max(1, fdiv(headH, 2)), o[3]);
    cv.fillRect(hx0, top + fdiv(headH, 2), hx0 + 1, top + headH, o[3]);
    cv.fillRect(hx0 + headW - 1, top + fdiv(headH, 2), hx0 + headW, top + headH, o[3]);
  } else if (gear === 'hood') {
    cv.fillRect(hx0, top, hx0 + headW, top + Math.max(1, fdiv(headH, 3)), o[1]);
    cv.fillRect(hx0, top, hx0 + 1, top + headH, o[1]);
    cv.fillRect(hx0 + headW - 1, top, hx0 + headW, top + headH, o[1]);
  } else if (gear === 'hat') {
    const hh = Math.max(2, fdiv(headH, 2));
    for (let i = 0; i < hh; i++) {
      const half = ((headW + 2) * (i + 1)) / (2 * hh);
      cv.fillRect(fround(cx - half), top + i - hh + 1, fround(cx + half), top + i - hh + 2, o[2]);
    }
    cv.fillRect(hx0 - 1, top, hx0 + headW + 1, top + 1, o[1]);
  } else if (gear === 'crown') {
    const g = rampRgb('gold');
    cv.fillRect(hx0, top, hx0 + headW, top + 1, g[2]);
    for (let x = hx0; x < hx0 + headW; x += 2) cv.set(x, top > 0 ? top - 1 : top, g[3]);
  } else if (gear === 'bandana') {
    cv.fillRect(hx0, top, hx0 + headW, top + Math.max(1, fdiv(headH, 3)), o[2]);
  } else if (gear === 'antenna') {
    cv.set(fround(cx), top > 0 ? top - 1 : top, rampRgb('red')[2]);
  } else {
    cv.fillRect(hx0, top, hx0 + headW, top + Math.max(1, fdiv(headH, 3)), hair[1]);
    cv.fillRect(hx0, top, hx0 + 1, top + fdiv(headH * 2, 3), hair[1]);
  }
  const ey = top + fdiv(headH, 2) + (headH >= 6 ? 1 : 0);
  const ex = Math.max(1, fdiv(headW, 4));
  const dark = hexRgb(OUTLINE);
  cv.set(fround(cx) - ex - (headW % 2 === 0 ? 1 : 0), ey, dark);
  cv.set(fround(cx) + ex - 1 + (headW % 2 === 1 ? 1 : 0), ey, dark);
  cv.shade(o, 2);
  cv.shade(s, 2);
  cv.shade(pants, 2);
  cv.outline(dark);
  return cv;
}

// ------------------------------------------------------------------------------------------------
// Items and icons
// ------------------------------------------------------------------------------------------------
export const ITEM_WORDS: ReadonlyMap<string, string> = new Map([
  ['sword', 'sword'], ['blade', 'sword'], ['dagger', 'sword'], ['katana', 'sword'], ['axe', 'axe'],
  ['hammer', 'axe'], ['staff', 'staff'], ['wand', 'staff'], ['rod', 'staff'], ['potion', 'potion'],
  ['flask', 'potion'], ['bottle', 'potion'], ['elixir', 'potion'], ['gem', 'gem'], ['crystal', 'gem'],
  ['diamond', 'gem'], ['jewel', 'gem'], ['ruby', 'gem'], ['emerald', 'gem'], ['sapphire', 'gem'],
  ['coin', 'coin'], ['money', 'coin'], ['gold', 'coin'], ['shield', 'shield'], ['key', 'key'], ['heart', 'heart'],
  ['health', 'heart'], ['life', 'heart'], ['star', 'star'], ['apple', 'apple'], ['fruit', 'apple'],
  ['berry', 'apple'], ['cherry', 'apple'], ['mushroom', 'mushroom'], ['chest', 'chest'], ['treasure', 'chest'],
  ['bomb', 'bomb'], ['book', 'book'], ['tome', 'book'], ['spellbook', 'book'], ['scroll', 'book'],
]);
export const ITEM_DEFAULT_RAMP: ReadonlyMap<string, string> = new Map([
  ['sword', 'silver'], ['axe', 'silver'], ['staff', 'purple'], ['potion', 'red'], ['gem', 'blue'], ['coin', 'gold'],
  ['shield', 'blue'], ['key', 'gold'], ['heart', 'red'], ['star', 'yellow'], ['apple', 'red'], ['mushroom', 'red'],
  ['chest', 'brown'], ['bomb', 'black'], ['book', 'purple'],
]);
const ITEMS = [...ITEM_DEFAULT_RAMP.keys()];
const WEAK_ITEM_WORDS = new Set(['health', 'life', 'gold', 'money', 'treasure', 'ruby', 'emerald', 'sapphire', 'fruit']);

export function itemKind(prompt: string): string | null {
  let weak: string | null = null;
  for (const wd of words(prompt)) {
    const k = ITEM_WORDS.get(wd);
    if (k) {
      if (!WEAK_ITEM_WORDS.has(wd)) return k;
      weak = weak || k;
    }
  }
  return weak;
}

function clearColor(cv: Canvas, c: RGB): void {
  for (let i = 0; i < cv.w * cv.h; i++) {
    const p = cv.pixel(i);
    if (p[3] > 0 && p[0] === c[0] && p[1] === c[1] && p[2] === c[2]) cv.setIndex(i, [0, 0, 0, 0]);
  }
}

const STAR_CS: readonly (readonly [number, number])[] = [
  [0.0, -1.0], [0.588, -0.809], [0.951, -0.309], [0.951, 0.309], [0.588, 0.809],
  [0.0, 1.0], [-0.588, 0.809], [-0.951, 0.309], [-0.951, -0.309], [-0.588, -0.809],
];

export function item(prompt: string, w: number, h: number, rng: Rng): Canvas {
  let kind = itemKind(prompt);
  if (kind === null) kind = rng.pick(ITEMS);
  const cols = promptColors(prompt);
  let rampName = cols.length ? cols[0] : (ITEM_DEFAULT_RAMP.get(kind) as string);
  if (kind === 'coin' && cols.length && !['gold', 'silver', 'yellow'].includes(cols[0])) rampName = 'gold';
  const r = rampRgb(rampName);
  const wood = rampRgb('brown');
  const gold = rampRgb('gold');
  const cv = new Canvas(w, h);
  const S = Math.min(w, h) - 2;
  const ox = (w - S) / 2;
  const oy = (h - S) / 2;
  const P = (u: number, v: number): [number, number] => [ox + u * S, oy + v * S];
  const poly = (pts: [number, number][], c: RGB) => cv.fillPoly(pts.map(([u, v]) => P(u, v)), c);
  const ell = (u: number, v: number, ru: number, rv: number, c: RGB) => {
    const [cx, cy] = P(u, v);
    cv.fillEllipse(cx, cy, ru * S, rv * S, c);
  };
  const rect = (u0: number, v0: number, u1: number, v1: number, c: RGB) => {
    const [a, b] = P(u0, v0);
    const [c2, d] = P(u1, v1);
    cv.fillRect(fround(a), fround(b), Math.max(fround(a) + 1, fround(c2)), Math.max(fround(b) + 1, fround(d)), c);
  };
  switch (kind) {
    case 'sword':
      poly([[0.82, 0.08], [0.92, 0.18], [0.42, 0.68], [0.32, 0.58]], r[2]);
      poly([[0.22, 0.56], [0.3, 0.48], [0.52, 0.7], [0.44, 0.78]], gold[2]);
      poly([[0.3, 0.66], [0.36, 0.72], [0.18, 0.9], [0.12, 0.84]], wood[2]);
      ell(0.12, 0.9, 0.06, 0.06, gold[2]);
      break;
    case 'axe':
      poly([[0.62, 0.1], [0.7, 0.14], [0.24, 0.92], [0.16, 0.88]], wood[2]);
      poly([[0.5, 0.12], [0.88, 0.06], [0.92, 0.4], [0.58, 0.34]], r[2]);
      break;
    case 'staff':
      poly([[0.6, 0.26], [0.68, 0.3], [0.26, 0.94], [0.18, 0.9]], wood[2]);
      ell(0.7, 0.22, 0.17, 0.17, r[2]);
      ell(0.65, 0.17, 0.05, 0.05, r[3]);
      break;
    case 'potion':
      ell(0.5, 0.64, 0.32, 0.3, r[2]);
      rect(0.4, 0.18, 0.6, 0.4, hexRgb('#d6dce6'));
      rect(0.37, 0.1, 0.63, 0.2, wood[2]);
      ell(0.4, 0.56, 0.06, 0.08, hexRgb('#ffffff'));
      break;
    case 'gem':
      poly([[0.5, 0.08], [0.88, 0.38], [0.5, 0.94], [0.12, 0.38]], r[2]);
      poly([[0.5, 0.08], [0.68, 0.38], [0.5, 0.94], [0.32, 0.38]], r[3]);
      poly([[0.12, 0.38], [0.88, 0.38], [0.76, 0.28], [0.24, 0.28]], r[1]);
      break;
    case 'coin':
      ell(0.5, 0.5, 0.42, 0.42, r[2]);
      ell(0.5, 0.5, 0.28, 0.28, r[1]);
      rect(0.46, 0.32, 0.56, 0.68, r[3]);
      break;
    case 'shield':
      poly([[0.14, 0.1], [0.86, 0.1], [0.86, 0.5], [0.5, 0.92], [0.14, 0.5]], r[2]);
      rect(0.44, 0.14, 0.56, 0.8, gold[2]);
      rect(0.18, 0.36, 0.82, 0.46, gold[2]);
      break;
    case 'key':
      ell(0.3, 0.3, 0.2, 0.2, r[2]);
      ell(0.3, 0.3, 0.08, 0.08, [0, 0, 0]);
      poly([[0.4, 0.36], [0.48, 0.3], [0.9, 0.8], [0.82, 0.86]], r[2]);
      poly([[0.7, 0.66], [0.78, 0.6], [0.86, 0.68], [0.78, 0.74]], r[2]);
      clearColor(cv, [0, 0, 0]);
      break;
    case 'heart':
      ell(0.32, 0.36, 0.22, 0.22, r[2]);
      ell(0.68, 0.36, 0.22, 0.22, r[2]);
      poly([[0.11, 0.42], [0.89, 0.42], [0.5, 0.9]], r[2]);
      ell(0.28, 0.3, 0.06, 0.06, r[3]);
      break;
    case 'star': {
      const pts: [number, number][] = [];
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? 0.46 : 0.2;
        const cs = STAR_CS[i];
        pts.push([0.5 + cs[0] * rad, 0.54 + cs[1] * rad]);
      }
      poly(pts, r[2]);
      break;
    }
    case 'apple':
      ell(0.5, 0.58, 0.38, 0.34, r[2]);
      rect(0.47, 0.12, 0.55, 0.3, wood[1]);
      ell(0.66, 0.2, 0.12, 0.06, rampRgb('green')[2]);
      break;
    case 'mushroom':
      rect(0.38, 0.5, 0.62, 0.9, hexRgb('#e8dcc8'));
      ell(0.5, 0.42, 0.42, 0.26, r[2]);
      rect(0.08, 0.42, 0.92, 0.52, [0, 0, 0]);
      clearColor(cv, [0, 0, 0]);
      rect(0.38, 0.5, 0.62, 0.9, hexRgb('#e8dcc8'));
      ell(0.36, 0.32, 0.06, 0.05, hexRgb('#ffffff'));
      ell(0.62, 0.38, 0.05, 0.04, hexRgb('#ffffff'));
      break;
    case 'chest':
      rect(0.1, 0.34, 0.9, 0.86, r[2]);
      rect(0.1, 0.22, 0.9, 0.4, r[1]);
      rect(0.1, 0.46, 0.9, 0.52, gold[2]);
      rect(0.44, 0.42, 0.56, 0.62, gold[3]);
      break;
    case 'bomb':
      ell(0.46, 0.6, 0.34, 0.34, r[2]);
      rect(0.56, 0.2, 0.7, 0.32, rampRgb('gray')[1]);
      poly([[0.66, 0.2], [0.72, 0.16], [0.84, 0.06], [0.8, 0.14]], rampRgb('orange')[2]);
      ell(0.36, 0.5, 0.06, 0.06, r[3]);
      break;
    case 'book':
      rect(0.16, 0.12, 0.84, 0.9, r[2]);
      rect(0.22, 0.8, 0.84, 0.88, hexRgb('#e8dcc8'));
      rect(0.16, 0.12, 0.26, 0.9, r[1]);
      rect(0.44, 0.36, 0.66, 0.5, gold[2]);
      break;
  }
  for (const ramp of [r, wood, gold]) cv.shade(ramp, 2);
  cv.outline(hexRgb(OUTLINE));
  return cv;
}

// ------------------------------------------------------------------------------------------------
// Seamless tiles and textures
// ------------------------------------------------------------------------------------------------
export const TILE_WORDS: ReadonlyMap<string, string> = new Map([
  ['grass', 'grass'], ['meadow', 'grass'], ['lawn', 'grass'], ['dirt', 'dirt'], ['soil', 'dirt'], ['mud', 'dirt'],
  ['stone', 'stone'], ['rock', 'stone'], ['cobble', 'cobble'], ['cobblestone', 'cobble'], ['brick', 'brick'],
  ['bricks', 'brick'], ['wall', 'brick'], ['wood', 'planks'], ['wooden', 'planks'], ['plank', 'planks'],
  ['planks', 'planks'], ['floor', 'planks'], ['water', 'water'], ['ocean', 'water'], ['sea', 'water'],
  ['lake', 'water'], ['river', 'water'], ['sand', 'sand'], ['desert', 'sand'], ['beach', 'sand'], ['lava', 'lava'],
  ['magma', 'lava'], ['snow', 'snow'], ['ice', 'ice'], ['frozen', 'ice'],
]);
export const TILE_RAMPS: ReadonlyMap<string, string> = new Map([
  ['grass', 'green'], ['dirt', 'brown'], ['stone', 'gray'], ['cobble', 'gray'], ['brick', 'red'], ['planks', 'brown'],
  ['water', 'blue'], ['sand', 'yellow'], ['lava', 'orange'], ['snow', 'white'], ['ice', 'teal'],
]);

export function tileMaterial(prompt: string, index = 0, def = 'grass'): string {
  const found: string[] = [];
  for (const wd of words(prompt)) {
    const m = TILE_WORDS.get(wd);
    if (m && !found.includes(m)) found.push(m);
  }
  return found.length > index ? found[index] : def;
}

export function texture(material: string, w: number, h: number, rng: Rng): Canvas {
  const r = rampRgb(TILE_RAMPS.get(material) as string);
  const cv = new Canvas(w, h);
  const base = Math.max(2, fdiv(Math.min(w, h), 4));
  const n = fbmPeriodic(rng, w, h, base, 3);
  const fine = valueNoisePeriodic(rng, w, h, Math.max(1, fdiv(Math.min(w, h), 8)));
  const smooth = ['grass', 'dirt', 'sand', 'snow', 'stone', 'ice'];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = n[y * w + x];
      const f = fine[y * w + x];
      let idx: number;
      if (smooth.includes(material)) {
        idx = v < 0.36 ? 0 : v < 0.48 ? 1 : v < 0.62 ? 2 : 3;
        if (material === 'grass' && f > 0.72) idx = 3;
        if ((material === 'stone' || material === 'ice') && f < 0.22) idx = 0;
        if (material === 'sand') idx = Math.max(1, idx);
        if (material === 'snow') idx = Math.max(2, idx);
      } else if (material === 'water') {
        const band = (y + fround((v * h) / 3)) % Math.max(4, fdiv(h, 4));
        idx = band === 0 && f > 0.5 ? 3 : v > 0.45 ? 2 : 1;
      } else if (material === 'lava') {
        idx = v > 0.62 ? 3 : v > 0.48 ? 2 : v > 0.38 ? 1 : 0;
      } else {
        idx = 2;
      }
      cv.set(x, y, r[idx]);
    }
  }
  if (material === 'brick' || material === 'cobble' || material === 'planks') pattern(cv, material, r, rng, n);
  return cv;
}

function pattern(cv: Canvas, material: string, r: RGB[], rng: Rng, n: Float64Array): void {
  const { w, h } = cv;
  const mortar = material !== 'planks' ? rampRgb('gray')[1] : r[0];
  if (material === 'brick') {
    const bh = Math.max(2, fdiv(h, 4));
    const bw = Math.max(4, fdiv(w, 2));
    for (let y = 0; y < h; y++) {
      const row = fdiv(y, bh);
      const off = row % 2 ? fdiv(bw, 2) : 0;
      for (let x = 0; x < w; x++) {
        const ly = y % bh;
        const lx = (x + off) % bw;
        if (ly === bh - 1 || lx === bw - 1) cv.set(x, y, mortar);
        else {
          const v = n[y * w + x];
          cv.set(x, y, ly === 0 ? r[3] : v < 0.4 ? r[1] : r[2]);
        }
      }
    }
  } else if (material === 'planks') {
    const ph = Math.max(3, fdiv(h, 4));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ly = y % ph;
        const row = fdiv(y, ph);
        const seam = (x + fdiv(row * w, 3)) % w === 0;
        if (ly === ph - 1 || seam) cv.set(x, y, r[0]);
        else if (ly === 0) cv.set(x, y, r[3]);
        else cv.set(x, y, n[y * w + x] < 0.42 ? r[1] : r[2]);
      }
    }
  } else if (material === 'cobble') {
    const k = Math.max(3, fdiv(w * h, 48));
    const pts: [number, number][] = [];
    for (let i = 0; i < k; i++) {
      const px = rng.random() * w;
      const py = rng.random() * h;
      pts.push([px, py]);
    }
    const gapCol = rampRgb('black')[2];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let d1 = 1e9;
        let d2 = 1e9;
        for (const [px, py] of pts) {
          let dx = Math.abs(x + 0.5 - px);
          let dy = Math.abs(y + 0.5 - py);
          dx = Math.min(dx, w - dx);
          dy = Math.min(dy, h - dy);
          const d = dx * dx + dy * dy;
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
        const gap = Math.sqrt(d2) - Math.sqrt(d1);
        if (gap < 0.9) cv.set(x, y, gapCol);
        else cv.set(x, y, n[y * w + x] < 0.45 ? r[1] : r[2]);
      }
    }
  }
}

export function tile(prompt: string, w: number, h: number, rng: Rng): Canvas {
  return texture(tileMaterial(prompt), w, h, rng);
}

export function tileset(prompt: string, w: number, h: number, rng: Rng): [Canvas, string[]] {
  const upper = tileMaterial(prompt, 0, 'grass');
  const lower = tileMaterial(prompt, 1, upper !== 'dirt' ? 'dirt' : 'stone');
  const tu = texture(upper, w, h, rng);
  const tl = texture(lower, w, h, rng);
  const edge = rampRgb(TILE_RAMPS.get(upper) as string)[0];
  const noise = valueNoisePeriodic(rng, w, h, Math.max(2, fdiv(Math.min(w, h), 4)));
  const sheet = new Canvas(w * 4, h * 4);
  const names: string[] = [];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let idx = 0; idx < 16; idx++) {
    const nw = idx & 1;
    const ne = (idx >> 1) & 1;
    const sw = (idx >> 2) & 1;
    const se = (idx >> 3) & 1;
    names.push(`wang_${String(idx).padStart(2, '0')}`);
    const ox = (idx % 4) * w;
    const oy = fdiv(idx, 4) * h;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w;
        const topv = nw + (ne - nw) * u;
        const bot = sw + (se - sw) * u;
        let val = topv + (bot - topv) * v;
        val += (noise[y * w + x] - 0.5) * 0.35;
        mask[y * w + x] = val > 0.5 ? 1 : 0;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (mask[i]) {
          let boundary = false;
          for (const [dx, dy] of dirs) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < w && ny >= 0 && ny < h && !mask[ny * w + nx]) boundary = true;
          }
          sheet.set(ox + x, oy + y, boundary ? edge : tu.pixel(i));
        } else {
          sheet.set(ox + x, oy + y, tl.pixel(i));
        }
      }
    }
  }
  return [sheet, names];
}

// ------------------------------------------------------------------------------------------------
// Environments
// ------------------------------------------------------------------------------------------------
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
const BIOMES: [string, string[]][] = [
  ['forest', ['forest', 'woods', 'jungle', 'trees']], ['desert', ['desert', 'dunes']],
  ['snow', ['snow', 'snowy', 'winter', 'arctic', 'tundra']], ['ocean', ['ocean', 'sea', 'beach', 'coast']],
  ['cave', ['cave', 'dungeon', 'cavern', 'underground']],
];
const LAYER_COLS: Record<string, [[string, string], [string, string]]> = {
  plains: [['#4a5a8a', '#3a4a72'], ['#3e8948', '#2f7a35']],
  forest: [['#3a5a5a', '#2e4a4a'], ['#1e4a2a', '#163a20']],
  desert: [['#c88a50', '#a86a3a'], ['#e8c070', '#d8a858']],
  snow: [['#8a9ab8', '#6a7a98'], ['#dce6f0', '#c0cede']],
  ocean: [['#4a6a9a', '#3a5a8a'], ['#2c5aa0', '#24498a']],
  cave: [['#3a3448', '#2c2838'], ['#4a4258', '#3a3448']],
};

export function environment(prompt: string, w: number, h: number, rng: Rng): Canvas {
  const ws = words(prompt);
  const cv = new Canvas(w, h);
  const has = (keys: string[]) => keys.some((k) => ws.includes(k));
  const night = has(['night', 'moon', 'midnight', 'stars', 'starry']);
  const sunset = has(['sunset', 'dusk', 'dawn', 'sunrise', 'evening']);
  let biome = 'plains';
  for (const [b, keys] of BIOMES) {
    if (has(keys)) {
      biome = b;
      break;
    }
  }
  let sky: RGB[];
  if (night) sky = ['#0b0e24', '#141a3a', '#1f2a52', '#2c3c6a'].map(hexRgb);
  else if (sunset) sky = ['#3a1e5a', '#9c3a5a', '#e8704a', '#f8b85a'].map(hexRgb);
  else sky = ['#2c5aa0', '#3f78c8', '#62a0e0', '#9ccff4'].map(hexRgb);
  if (biome === 'cave') sky = ['#0e0c14', '#1a1622', '#262232', '#322e42'].map(hexRgb);
  const bands = sky.length;
  for (let y = 0; y < h; y++) {
    const t = (y / Math.max(1, h * 0.7)) * (bands - 1);
    for (let x = 0; x < w; x++) {
      const bayer = BAYER[y % 4][x % 4] / 16;
      const i = Math.floor(t + bayer - 0.5 + 0.5);
      cv.set(x, y, sky[Math.max(0, Math.min(bands - 1, i))]);
    }
  }
  if (night && biome !== 'cave') {
    const nStars = Math.max(4, fdiv(w * h, 300));
    for (let s = 0; s < nStars; s++) {
      const sx = rng.int(0, w - 1);
      const sy = rng.int(0, fdiv(h, 2));
      cv.set(sx, sy, hexRgb('#f4f4f4'));
    }
    cv.fillEllipse(w * 0.78, h * 0.2, Math.max(2, h * 0.08), Math.max(2, h * 0.08), hexRgb('#f0ecd0'));
  } else if (biome !== 'cave') {
    const sun = !sunset ? hexRgb('#fff0a0') : hexRgb('#ffd070');
    cv.fillEllipse(w * 0.8, h * (sunset ? 0.42 : 0.2), Math.max(2, h * 0.09), Math.max(2, h * 0.09), sun);
    const nClouds = Math.max(1, fdiv(w, 48));
    for (let c = 0; c < nClouds; c++) {
      const cx = rng.random() * w;
      const cy = h * (0.1 + rng.random() * 0.25);
      for (let k = 0; k < 3; k++) {
        cv.fillEllipse(cx + k * h * 0.06, cy - (k % 2) * h * 0.02, h * 0.07, h * 0.04, hexRgb('#f4f8ff'));
      }
    }
  }
  let layerCols = LAYER_COLS[biome];
  if (night) {
    layerCols = biome !== 'snow'
      ? [['#1a2038', '#141a2e'], ['#16301e', '#102618']]
      : [['#3a4660', '#2e3a52'], ['#7a88a8', '#6a7898']];
  }
  const layers: [number, number, number][] = [[0.55, 0.22, Math.max(4, fdiv(w, 6))], [0.72, 0.1, Math.max(4, fdiv(w, 10))]];
  layers.forEach(([baseY, amp, cell], li) => {
    const line = valueNoisePeriodic(rng, w, 1, cell);
    const topC = hexRgb(layerCols[li][0]);
    const bodyC = hexRgb(layerCols[li][1]);
    for (let x = 0; x < w; x++) {
      const ytop = fround(h * baseY - line[x] * h * amp);
      for (let y = Math.max(0, ytop); y < h; y++) cv.set(x, y, y - ytop < 1 + li ? topC : bodyC);
    }
  });
  if (biome === 'forest') {
    const tree = rampRgb('green');
    const nTrees = Math.max(2, fdiv(w, 12));
    for (let t = 0; t < nTrees; t++) {
      const tx = rng.int(0, w - 1);
      const th = Math.max(4, fround(h * (0.12 + rng.random() * 0.1)));
      const base = fround(h * 0.8);
      for (let i = 0; i < th; i++) {
        const half = (((i + 1) * th) / (2 * th)) * 0.8 + 0.5;
        cv.fillRect(fround(tx - half), base - th + i, fround(tx + half), base - th + i + 1, night ? tree[0] : tree[1]);
      }
      cv.fillRect(tx, base, tx + 1, base + Math.max(1, fdiv(th, 4)), rampRgb('brown')[1]);
    }
  }
  if (biome === 'cave') {
    const n = Math.max(2, fdiv(w, 16));
    for (let s = 0; s < n; s++) {
      const sx = rng.int(0, w - 1);
      const ln = rng.int(2, Math.max(3, fdiv(h, 5)));
      for (let i = 0; i < ln; i++) {
        const hw = ((ln - i) / ln) * 2;
        cv.fillRect(fround(sx - hw), i, fround(sx + hw) + 1, i + 1, hexRgb('#4a4258'));
      }
    }
  }
  return cv;
}

// ------------------------------------------------------------------------------------------------
// Dispatcher
// ------------------------------------------------------------------------------------------------
const CHAR_WORDS = new Set([...ROLES.keys(), 'character', 'person', 'hero', 'human', 'man', 'woman', 'boy', 'girl',
  'npc', 'adventurer', 'player']);

export function isCharacterPrompt(prompt: string): boolean {
  return words(prompt).some((w) => CHAR_WORDS.has(w));
}

export function isItemPrompt(prompt: string): boolean {
  return words(prompt).some((w) => ITEM_WORDS.has(w));
}

export interface GenInfo {
  generator: string;
  generator_version: string;
  frames?: number;
  columns?: number;
  frame_names?: string[];
  layout?: string;
  animation?: string;
}

export interface GenResult {
  rgba: Uint8Array;
  width: number;
  height: number;
  info: GenInfo;
}

/** Python ``str.strip`` (ASCII/Unicode whitespace) then lower-case. */
function normPrompt(p: string): string {
  return p.trim().toLowerCase();
}

export function generate(assetType: string, prompt: string, width: number, height: number, seed: number, frames = 1): GenResult {
  const rng = new Rng((seed ^ hashStr(assetType + '|' + normPrompt(prompt))) >>> 0);
  const info: GenInfo = { generator: assetType, generator_version: GENERATOR_VERSION };
  if (assetType === 'tileset') {
    const [sheet, names] = tileset(prompt, width, height, rng);
    Object.assign(info, { frames: 16, columns: 4, frame_names: names, layout: 'wang-corner-4x4' });
    return { rgba: sheet.toBytes(), width: sheet.w, height: sheet.h, info };
  }
  if (assetType === 'animation') {
    const isChar = isCharacterPrompt(prompt);
    const fn = isChar ? character : creature;
    const n = Math.max(1, frames);
    const sheet = new Canvas(width * n, height);
    const baseState = rng.s;
    for (let i = 0; i < n; i++) {
      rng.s = baseState;
      const fr = fn(prompt, width, height, rng, i);
      sheet.blit(fr, i * width, 0);
    }
    Object.assign(info, { frames: n, columns: n, animation: isChar ? 'walk' : 'idle' });
    return { rgba: sheet.toBytes(), width: sheet.w, height: sheet.h, info };
  }
  let cv: Canvas;
  if (assetType === 'tile') cv = tile(prompt, width, height, rng);
  else if (assetType === 'environment') cv = environment(prompt, width, height, rng);
  else if (assetType === 'item' || assetType === 'icon') cv = item(prompt, width, height, rng);
  else if (assetType === 'character') cv = character(prompt, width, height, rng);
  else if (assetType === 'object') cv = isItemPrompt(prompt) ? item(prompt, width, height, rng) : creature(prompt, width, height, rng);
  else if (isCharacterPrompt(prompt)) cv = character(prompt, width, height, rng);
  else if (isItemPrompt(prompt)) cv = item(prompt, width, height, rng);
  else cv = creature(prompt, width, height, rng);
  return { rgba: cv.toBytes(), width: cv.w, height: cv.h, info };
}

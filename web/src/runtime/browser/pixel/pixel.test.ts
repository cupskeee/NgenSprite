import { describe, expect, it } from 'vitest';
import { generate } from '../procedural/generators';
import { removeBackground } from './background';
import { addOutline, makeSeamless, packSheet, splitSheet, tileContinuity } from './effects';
import { detectGrid } from './grid';
import { type Img, newImg, uniqueOpaqueColors, upscale } from './image';
import { PRESETS, hexToPacked, kmeansPalette, mapToPalette } from './palette';
import { contractFromRequest, processImage } from './pipeline';
import { decodePng, encodePng } from './png';
import { validate, validateAndRepair } from './validate';

function proc(type: string, prompt: string, w: number, h: number, seed = 1, frames = 1): Img {
  const r = generate(type, prompt, w, h, seed, frames);
  return { w: r.width, h: r.height, d: r.rgba };
}

/** A synthetic "diffusion-like" image: logical sprite upscaled 8x with a flat background and mild noise. */
function fakeDiffusion(): Img {
  const s = proc('item', 'red potion', 32, 32, 3);
  const big = upscale(s, 8);
  let seed = 7;
  for (let i = 0; i < big.w * big.h; i++) {
    const k = i * 4;
    if (big.d[k + 3] === 0) {
      big.d[k] = 240;
      big.d[k + 1] = 240;
      big.d[k + 2] = 235;
    }
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = (seed % 7) - 3;
    for (let c = 0; c < 3; c++) big.d[k + c] = Math.max(0, Math.min(255, big.d[k + c] + n));
    big.d[k + 3] = 255;
  }
  return big;
}

describe('png', () => {
  it('round-trips RGBA losslessly including graded alpha', () => {
    const im = newImg(7, 5);
    for (let i = 0; i < im.d.length; i++) im.d[i] = (i * 37) & 255;
    const back = decodePng(encodePng(im, { 'ngensprite:asset': 'x' }));
    expect(back.w).toBe(7);
    expect(Array.from(back.d)).toEqual(Array.from(im.d));
  });
});

describe('palette', () => {
  it('maps to a supplied palette exactly', () => {
    const im = proc('sprite', 'green slime', 32, 32);
    const pal = PRESETS['pico-8'].map(hexToPacked);
    const out = mapToPalette(im, pal);
    expect(uniqueOpaqueColors(out).every((c) => pal.includes(c))).toBe(true);
  });
  it('k-means returns at most k real colours', () => {
    const im = proc('environment', 'forest at sunset', 64, 36);
    const cols: number[] = [];
    for (let i = 0; i < im.w * im.h; i++) cols.push((im.d[i * 4] << 16) | (im.d[i * 4 + 1] << 8) | im.d[i * 4 + 2]);
    const pal = kmeansPalette(cols, 6, 1);
    expect(pal.length).toBeLessThanOrEqual(6);
    for (const c of pal) expect(cols.includes(c)).toBe(true);
  });
});

describe('grid', () => {
  it('detects an 8x upscale', () => {
    const g = detectGrid(fakeDiffusion());
    expect(g.scaleX).toBeGreaterThan(7.5);
    expect(g.scaleX).toBeLessThan(8.5);
  });
  it('treats native pixel art as native', () => {
    // same estimate as the Python detector; low confidence keeps the validator from flagging it
    const g = detectGrid(proc('character', 'knight', 32, 32));
    expect(g.scaleX < 2 || g.confidence < 0.8).toBe(true);
  });
});

describe('pipeline + validator', () => {
  it('reconstructs a diffusion-style image to exact size, palette and binary alpha', () => {
    const c = contractFromRequest({ width: 32, height: 32, max_colors: 12, transparent_background: true });
    const res = processImage(fakeDiffusion(), c, 1, false);
    expect(res.stages).toContain('background-removal');
    const [img, rep] = validateAndRepair(res.image, c, 'item');
    expect([img.w, img.h]).toEqual([32, 32]);
    expect(rep.compliant).toBe(true);
    expect(uniqueOpaqueColors(img).length).toBeLessThanOrEqual(12);
    for (let i = 0; i < img.w * img.h; i++) expect([0, 255]).toContain(img.d[i * 4 + 3]);
  });

  it('applies palette presets, outline and dithering', () => {
    const c = contractFromRequest({ width: 32, height: 32, palette_preset: 'gameboy', processing: { outline: true, dither: 'ordered' } });
    const res = processImage(proc('sprite', 'purple bat', 32, 32), c, 1, true);
    const rep = validate(res.image, c, 'sprite');
    expect(rep.compliant).toBe(true);
    expect(res.stages).toEqual(expect.arrayContaining(['native-resolution', 'palette-map', 'outline']));
  });

  it('floyd-steinberg keeps palette compliance', () => {
    const c = contractFromRequest({ width: 64, height: 36, max_colors: 6, transparent_background: false, processing: { dither: 'floyd-steinberg' } });
    const res = processImage(proc('environment', 'forest at sunset', 64, 36), c, 1, true);
    expect(validate(res.image, c, 'environment').compliant).toBe(true);
  });

  it('repairs a non-compliant image', () => {
    const c = contractFromRequest({ width: 16, height: 16, max_colors: 4 });
    const noisy = newImg(16, 16);
    for (let i = 0; i < noisy.d.length; i++) noisy.d[i] = (i * 97) & 255;
    const [fixed, rep] = validateAndRepair(noisy, c, 'sprite');
    expect(rep.repaired).toBe(true);
    expect(rep.compliant).toBe(true);
    expect(uniqueOpaqueColors(fixed).length).toBeLessThanOrEqual(4);
  });

  it('flags fake pixels (pixel_grid) on an un-reconstructed upscale', () => {
    const big = upscale(proc('item', 'gold coin', 32, 32), 4);
    const c = contractFromRequest({ width: 128, height: 128 });
    const rep = validate(big, c, 'item');
    expect(rep.checks.find((x) => x.name === 'pixel_grid')?.passed).toBe(false);
  });

  it('makes tiles seamless and measures continuity', () => {
    const t = proc('environment', 'plains', 32, 32);
    const before = tileContinuity(t);
    const after = tileContinuity(makeSeamless(t));
    expect(after).toBeLessThan(before);
    expect(tileContinuity(proc('tile', 'grass', 32, 32))).toBeLessThan(1.6);
  });
});

describe('frames, outline, background', () => {
  it('packs and splits sheets', () => {
    const anim = proc('animation', 'slime', 24, 24, 3, 4);
    const frames = splitSheet(anim, 24, 24, 4);
    const [sheet, atlas] = packSheet(frames, 4);
    expect([sheet.w, sheet.h]).toEqual([96, 24]);
    expect(Object.keys(atlas.frames).length).toBe(4);
    const c = contractFromRequest({ width: 24, height: 24, frames: 4 });
    expect(validate(sheet, c, 'animation').checks.find((x) => x.name === 'frame_consistency')).toBeDefined();
  });
  it('outlines only transparent neighbours', () => {
    const im = proc('item', 'gem', 16, 16);
    const out = addOutline(im, '#ff0000');
    expect(uniqueOpaqueColors(out)).toContain(0xff0000);
  });
  it('does not remove backgrounds that do not dominate the border', () => {
    const noisy = newImg(32, 32);
    for (let i = 0; i < noisy.d.length; i++) noisy.d[i] = i % 4 === 3 ? 255 : (i * 131 + (i >> 5) * 71) & 255;
    const [, removed] = removeBackground(noisy);
    expect(removed).toBe(false);
    const [, removed2] = removeBackground(fakeDiffusion());
    expect(removed2).toBe(true);
  });
});

describe('pixel size (processing.pixel_scale)', () => {
  // 'diffusion-like' render: 8x8 colour blocks with softened block edges, no exact grid
  const softRender = (side: number, cell: number): Img => {
    const im = newImg(side, side);
    let s = 7;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) % 256);
    const n = side / cell;
    const art = Array.from({ length: n * n }, () => [rnd(), rnd(), rnd()]);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const [r, g, b] = art[Math.floor(y / cell) * n + Math.floor(x / cell)];
      const edge = x % cell === 0 || y % cell === 0 ? 0.85 : 1;
      im.d.set([r * edge, g * edge, b * edge, 255], (y * side + x) * 4);
    }
    return im;
  };

  it('snaps at the art grid and scales each art pixel exactly', () => {
    const c = contractFromRequest({ width: 512, height: 512, max_colors: 16, transparent_background: false, processing: { pixel_scale: 4 } });
    const res = processImage(softRender(1024, 8), c, 1);
    expect([res.image.w, res.image.h]).toEqual([512, 512]);
    expect(res.stages).toContain('pixel-scale:x4');
    const rep = validate(res.image, c);
    expect(rep.compliant).toBe(true);
    expect(rep.checks[0]).toMatchObject({ name: 'pixel_scale', passed: true });
    const plain = contractFromRequest({ width: 512, height: 512, max_colors: 16, transparent_background: false });
    expect(validate(res.image, plain).compliant).toBe(false); // undeclared up-scale stays an error
  });
});

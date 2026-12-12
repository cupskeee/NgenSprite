// Output quality contract: technical validation and repair (mirrors src/ngensprite/validate.py).
import type { ValidationCheck, ValidationReport } from '../../../api/types.gen';
import { cleanAlpha } from './background';
import { frameConsistency, splitSheet, tileContinuity } from './effects';
import { detectGrid, downsampleBlocks, isNative, isSingleColorPerCell } from './grid';
import { type Img, cloneImg, uniqueOpaqueColors, upscale } from './image';
import { mapToPalette, quantize } from './palette';
import { decodePng, encodePng } from './png';
import { type OutputContract, colorLimit, totalH, totalW } from './pipeline';

export const TILE_SEAM_RATIO_WARN = 1.25;
export const FRAME_DRIFT_WARN_PX = 2.0;

type Check = ValidationCheck;
/** The generated contract types `value` (pydantic Any) as an object; it carries any JSON value. */
const v = (x: unknown) => x as ValidationCheck['value'];

/** Every ps-th pixel: the art grid of an exact ps x ps scale-up. */
function sampleEvery(im: Img, ps: number): Img {
  const w = Math.floor(im.w / ps);
  const h = Math.floor(im.h / ps);
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(im.d.subarray(((y * ps) * im.w + x * ps) * 4, ((y * ps) * im.w + x * ps) * 4 + 4), (y * w + x) * 4);
  return { w, h, d };
}

/** For pixelScale > 1: the art-resolution image and contract, plus the check that the scale-up is exact. */
function artView(img: Img, c: OutputContract): [Img, OutputContract, Check] | null {
  const ps = Math.max(1, c.pixelScale ?? 1);
  if (ps <= 1) return null;
  const exact = img.h % ps === 0 && img.w % ps === 0 && isSingleColorPerCell(img, ps);
  const check: Check = { name: 'pixel_scale', passed: exact, severity: 'error', value: v(ps),
    detail: exact ? `each art pixel is exactly ${ps}x${ps}` : `not an exact ${ps}x scale-up of the art grid` };
  return [sampleEvery(img, ps), { ...c, width: Math.floor(c.width / ps), height: Math.floor(c.height / ps), pixelScale: 1 }, check];
}

export function validate(img: Img, c: OutputContract, assetType?: string | null): ValidationReport {
  const art = artView(img, c);
  if (art) {
    const rep = validate(art[0], art[1], assetType);
    rep.checks.unshift(art[2]);
    rep.compliant = rep.compliant && art[2].passed;
    return rep;
  }
  const checks: Check[] = [];
  const metrics: Record<string, number> = {};
  const { w, h } = img;
  const tw = totalW(c);
  const th = totalH(c);
  checks.push({ name: 'dimensions', passed: w === tw && h === th && img.d.length === w * h * 4, severity: 'error',
    value: v([w, h]), detail: `expected ${tw}x${th}, got ${w}x${h}` });
  const colors = uniqueOpaqueColors(img);
  let opaque = 0;
  for (let i = 0; i < w * h; i++) if (img.d[i * 4 + 3] > 0) opaque++;
  metrics.color_count = colors.length;
  metrics.coverage = opaque / (w * h);
  if (c.palette) {
    const pal = new Set(c.palette);
    const outside = colors.filter((x) => !pal.has(x)).length;
    checks.push({ name: 'palette', passed: outside === 0, severity: 'error', value: v(outside),
      detail: `${outside} colours outside the supplied palette` });
  } else if (c.maxColors) {
    checks.push({ name: 'palette', passed: colors.length <= c.maxColors, severity: 'error', value: v(colors.length),
      detail: `${colors.length} colours (limit ${c.maxColors})` });
  }
  // exact integer up-scale => logical resolution lower than declared (error); a softer lattice found
  // by the heuristic detector is only a warning.
  let exact = 0;
  if (colors.length >= 3) {
    for (let sc = 2; sc <= 8; sc++) if (h % sc === 0 && w % sc === 0 && isSingleColorPerCell(img, sc)) exact = sc;
  }
  checks.push({ name: 'pixel_grid', passed: exact === 0, severity: 'error', value: v(exact || 1),
    detail: exact ? `image is an exact ${exact}x up-scale of a smaller grid` : 'one colour per logical pixel' });
  if (Math.min(w, h) >= 16 && !exact) {
    const est = detectGrid(img);
    metrics.grid_scale = est.scaleX;
    if (!isNative(est) && est.confidence > 0.8 && est.scaleX >= 3 && est.scaleY >= 3) {
      checks.push({ name: 'pixel_grid_heuristic', passed: false, severity: 'warning',
        value: v(Math.round(est.scaleX * 100) / 100), detail: `pixel clusters look like a ${est.scaleX.toFixed(1)}x grid` });
    }
  }
  const alphas = new Set<number>();
  for (let i = 0; i < w * h; i++) alphas.add(img.d[i * 4 + 3]);
  if (c.alphaMode === 'binary') {
    const bad = [...alphas].filter((a) => a !== 0 && a !== 255).length;
    checks.push({ name: 'alpha_binary', passed: bad === 0, severity: 'error', value: v(bad),
      detail: bad === 0 ? 'alpha is 0/255' : `${bad} graded alpha levels` });
  }
  if (c.transparent) {
    const hasT = alphas.has(0);
    checks.push({ name: 'transparency', passed: hasT, severity: 'warning', value: v(null),
      detail: hasT ? 'transparent background present' : 'no transparent pixels although transparency was requested' });
    let bo = 0;
    let bn = 0;
    const a = (x: number, y: number) => img.d[(y * w + x) * 4 + 3];
    for (let x = 0; x < w; x++) {
      bo += (a(x, 0) > 0 ? 1 : 0) + (a(x, h - 1) > 0 ? 1 : 0);
      bn += 2;
    }
    for (let y = 0; y < h; y++) {
      bo += (a(0, y) > 0 ? 1 : 0) + (a(w - 1, y) > 0 ? 1 : 0);
      bn += 2;
    }
    metrics.border_opaque = bo / bn;
  } else {
    const all = alphas.size === 1 && alphas.has(255);
    checks.push({ name: 'opaque', passed: all, severity: 'error', value: v(null), detail: all ? 'fully opaque' : 'contains transparency' });
  }
  checks.push({ name: 'non_empty', passed: metrics.coverage > 0.01, severity: 'error', value: v(null),
    detail: `${(metrics.coverage * 100).toFixed(1)}% of pixels opaque` });
  let rt = false;
  try {
    const back = decodePng(encodePng(img));
    rt = back.w === w && back.h === h && back.d.every((v, i) => v === img.d[i]);
  } catch {
    rt = false;
  }
  checks.push({ name: 'format_png', passed: rt, severity: 'error', value: v(null), detail: 'lossless PNG round-trip' });
  if (opaque && Math.min(w, h) >= 3) {
    const key = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return -2;
      const k = (y * w + x) * 4;
      return img.d[k + 3] > 0 ? (img.d[k] << 16) | (img.d[k + 1] << 8) | img.d[k + 2] : -1;
    };
    let iso = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = key(x, y);
      if (k < 0) continue;
      if (key(x - 1, y) !== k && key(x + 1, y) !== k && key(x, y - 1) !== k && key(x, y + 1) !== k) iso++;
    }
    metrics.isolated_pixel_ratio = iso / Math.max(1, opaque);
  }
  if ((c.seamless || assetType === 'tile') && c.frames <= 1) {
    const ratio = tileContinuity(img);
    metrics.tile_seam_ratio = ratio;
    checks.push({ name: 'tile_continuity', passed: ratio <= TILE_SEAM_RATIO_WARN, severity: 'warning',
      value: v(Math.round(ratio * 1000) / 1000),
      detail: `wrap seam/interior ratio ${ratio.toFixed(2)} (provisional limit ${TILE_SEAM_RATIO_WARN})` });
  }
  if (c.frames > 1 && w === tw && assetType === 'animation') {
    const fc = frameConsistency(splitSheet(img, c.width, c.height, c.frames));
    for (const [k, v] of Object.entries(fc)) metrics[`frames_${k}`] = v;
    const drift = fc.anchor_drift_px ?? 0;
    checks.push({ name: 'frame_consistency', passed: drift <= FRAME_DRIFT_WARN_PX, severity: 'warning', value: v(drift),
      detail: `anchor drift ${drift.toFixed(1)}px, palette overlap ${(fc.palette_overlap ?? 1).toFixed(2)}` });
  }
  const compliant = checks.every((ch) => ch.passed || ch.severity !== 'error');
  const warnings = checks.filter((ch) => !ch.passed).map((ch) => `${ch.name}: ${ch.detail}`);
  return { compliant, checks, metrics, repaired: false, warnings };
}

export function repair(img: Img, c: OutputContract, report: ValidationReport, seed = 0): Img {
  const failed = new Set(report.checks.filter((ch) => !ch.passed && ch.severity === 'error').map((ch) => ch.name));
  let out = img;
  if (failed.has('dimensions') || failed.has('pixel_grid')) {
    out = downsampleBlocks(out, totalW(c), totalH(c), { maxColors: colorLimit(c), palette: c.palette, seed });
  }
  if (failed.has('palette') || failed.has('pixel_grid') || failed.has('dimensions')) {
    if (c.palette) out = mapToPalette(out, c.palette);
    else if (c.maxColors) out = quantize(out, c.maxColors, seed)[0];
  }
  if (failed.has('alpha_binary')) out = cleanAlpha(out, true, 0);
  if (failed.has('opaque')) {
    out = cloneImg(out);
    for (let i = 0; i < out.w * out.h; i++) out.d[i * 4 + 3] = 255;
  }
  return out;
}

export function validateAndRepair(img: Img, c: OutputContract, assetType?: string | null, allowRepair = true,
  seed = 0): [Img, ValidationReport] {
  const art = artView(img, c);
  if (art) {
    const ps = c.pixelScale;
    const [fixedArt, rep] = validateAndRepair(art[0], art[1], assetType, allowRepair, seed);
    if (!rep.repaired) return [img, validate(img, c, assetType)];
    const fixed = upscale(fixedArt, ps);
    const out = validate(fixed, c, assetType);
    out.repaired = true;
    out.warnings = [...(rep.warnings ?? []), ...(out.warnings ?? [])];
    return [fixed, out];
  }
  const report = validate(img, c, assetType);
  if (report.compliant || !allowRepair) return [img, report];
  const fixed = repair(img, c, report, seed);
  const rep2 = validate(fixed, c, assetType);
  rep2.repaired = true;
  rep2.warnings = [
    'repair pass applied: ' + report.checks.filter((ch) => !ch.passed && ch.severity === 'error').map((ch) => ch.name).join(', '),
    ...(rep2.warnings ?? []),
  ];
  if (!rep2.compliant) rep2.warnings.push('output still fails technical validation after repair');
  return [fixed, rep2];
}

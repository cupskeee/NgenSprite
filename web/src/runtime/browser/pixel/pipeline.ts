// Shared pixel processing pipeline for the browser runtime (mirrors src/ngensprite/pixel/pipeline.py).
import { cleanAlpha, removeBackground } from './background';
import { addOutline, dither, makeSeamless } from './effects';
import { type GridEstimate, detectGrid, downsampleBlocks, isNative } from './grid';
import { type Img, cloneImg, crop, upscale } from './image';
import { type Palette, mapToPalette, opaqueColorList, quantize, resolvePalette } from './palette';

export interface OutputContract {
  width: number;
  height: number;
  palette: Palette | null;
  maxColors: number | null;
  transparent: boolean;
  alphaMode: 'binary' | 'graded';
  outline: boolean;
  outlineColor: string | null;
  dither: string;
  seamless: boolean;
  removeBackground: boolean | null;
  frames: number;
  columns: number;
  /** Each art pixel becomes pixelScale x pixelScale output pixels (final nearest-neighbour upscale). */
  pixelScale: number;
}

export const cols = (c: OutputContract) => c.columns || c.frames;
export const totalW = (c: OutputContract) => c.width * (c.frames > 1 ? cols(c) : 1);
export const totalH = (c: OutputContract) => (c.frames <= 1 ? c.height : c.height * Math.ceil(c.frames / cols(c)));
export const colorLimit = (c: OutputContract) => (c.palette ? c.palette.length : c.maxColors);

interface ReqLike {
  width?: number;
  height?: number;
  palette?: string[] | null;
  palette_preset?: string | null;
  max_colors?: number | null;
  transparent_background?: boolean;
  frames?: number;
  processing?: {
    alpha_mode?: string;
    outline?: boolean;
    outline_color?: string | null;
    dither?: string;
    seamless?: boolean;
    remove_background?: boolean | null;
    pixel_scale?: number;
  };
}

export function contractFromRequest(req: ReqLike): OutputContract {
  const p = req.processing ?? {};
  return {
    width: req.width ?? 32,
    height: req.height ?? 32,
    palette: resolvePalette(req.palette, req.palette_preset),
    maxColors: req.max_colors ?? null,
    transparent: req.transparent_background ?? true,
    alphaMode: p.alpha_mode === 'graded' ? 'graded' : 'binary',
    outline: !!p.outline,
    outlineColor: p.outline_color ?? null,
    dither: p.dither ?? 'none',
    seamless: !!p.seamless,
    removeBackground: p.remove_background ?? null,
    frames: req.frames ?? 1,
    columns: 0,
    pixelScale: Math.max(1, p.pixel_scale ?? 1),
  };
}

export interface ProcessResult {
  image: Img;
  stages: string[];
  grid: GridEstimate | null;
  palette: Palette | null;
  notes: string[];
}

function quantizeStage(img: Img, c: OutputContract, seed: number, res: ProcessResult): Img {
  if (c.palette) {
    if (c.dither !== 'none') {
      img = dither(img, c.palette, c.dither);
      res.stages.push(`dither:${c.dither}`);
    }
    img = mapToPalette(img, c.palette);
    res.palette = c.palette;
    res.stages.push('palette-map');
  } else if (c.maxColors) {
    const n = new Set(opaqueColorList(img)).size;
    if (n > c.maxColors) {
      let [q, pal] = quantize(img, c.maxColors, seed);
      if (c.dither !== 'none') {
        q = mapToPalette(dither(img, pal, c.dither), pal);
        res.stages.push(`dither:${c.dither}`);
      }
      img = q;
      res.palette = pal;
      res.stages.push(`quantize:${c.maxColors}`);
    }
  }
  return img;
}

export function processImage(src: Img, c: OutputContract, seed = 0, native = false, autoSize = false): ProcessResult {
  const ps = Math.max(1, c.pixelScale ?? 1);
  if (ps > 1) {
    // Snap, quantize and clean at the true art grid, then scale each art pixel to ps x ps (mirrors pipeline.py).
    const art: OutputContract = { ...c, width: Math.max(1, Math.floor(c.width / ps)), height: Math.max(1, Math.floor(c.height / ps)), pixelScale: 1 };
    const r = processImage(src, art, seed, native, autoSize);
    if (autoSize) {
      c.width = art.width * ps;
      c.height = art.height * ps;
    }
    r.image = upscale(r.image, ps);
    r.stages.push(`pixel-scale:x${ps}`);
    return r;
  }
  const res: ProcessResult = { image: src, stages: [], grid: null, palette: null, notes: [] };
  let img = cloneImg(src);
  let { w, h } = img;
  if (autoSize) {
    const est = detectGrid(img);
    res.grid = est;
    if (!isNative(est) && est.confidence > 0.3) {
      c.width = Math.max(1, Math.round(w / est.scaleX));
      c.height = Math.max(1, Math.round(h / est.scaleY));
      res.stages.push(`grid-detect:${est.scaleX.toFixed(2)}x${est.scaleY.toFixed(2)}`);
    } else {
      c.width = w;
      c.height = h;
      res.stages.push('grid-detect:native');
    }
  }
  const wantBg = c.removeBackground ?? c.transparent;
  let lowA = 0;
  for (let i = 0; i < w * h; i++) if (img.d[i * 4 + 3] < 255) lowA++;
  const hasAlpha = lowA / (w * h) > 0.01;
  const tw = totalW(c);
  const th = totalH(c);
  if (w !== tw || h !== th) {
    if (native) res.notes.push('native source resized to match the requested dimensions');
    if (w < tw || h < th) {
      img = upscale(img, Math.max(1, Math.ceil(tw / w)), Math.max(1, Math.ceil(th / h)));
      w = img.w;
      h = img.h;
    }
    if (!native && !autoSize) {
      const est = detectGrid(img);
      res.grid = est;
      const expect = w / tw;
      if (!isNative(est) && est.confidence > 0.3 && Math.abs(est.scaleX - expect) < 0.25 * expect) {
        const ox = Math.round(est.offsetX) % Math.max(1, Math.round(est.scaleX));
        const oy = Math.round(est.offsetY) % Math.max(1, Math.round(est.scaleY));
        if (ox || oy) {
          img = crop(img, ox, oy, w - ox, h - oy);
          res.stages.push(`grid-align:${ox},${oy}`);
        }
      }
    }
    img = downsampleBlocks(img, tw, th, { maxColors: colorLimit(c), palette: c.palette, seed });
    res.stages.push(`pixel-downsample:${w}x${h}->${tw}x${th}`);
  } else {
    res.stages.push('native-resolution');
  }
  if (c.transparent && wantBg && !hasAlpha) {
    const [out, removed] = removeBackground(img);
    img = out;
    res.stages.push(removed ? 'background-removal' : 'background-removal:skipped');
    if (!removed) res.notes.push('no uniform background found to remove; output left opaque');
  } else if (!c.transparent) {
    let any = false;
    for (let i = 0; i < img.w * img.h; i++) if (img.d[i * 4 + 3] < 255) any = true;
    if (any) {
      const ch = [0, 1, 2].map((k) => {
        const v: number[] = [];
        for (let i = 0; i < img.w * img.h; i++) if (img.d[i * 4 + 3] > 0) v.push(img.d[i * 4 + k]);
        v.sort((a, b) => a - b);
        return v.length ? v[Math.floor(v.length / 2)] : 0;
      });
      for (let i = 0; i < img.w * img.h; i++) {
        const a = img.d[i * 4 + 3] / 255;
        for (let k = 0; k < 3; k++) img.d[i * 4 + k] = Math.floor(img.d[i * 4 + k] * a + ch[k] * (1 - a));
        img.d[i * 4 + 3] = 255;
      }
      res.stages.push('flatten-alpha');
    }
  }
  if (c.seamless && c.frames <= 1) {
    img = makeSeamless(img);
    res.stages.push('seamless');
  }
  img = quantizeStage(img, c, seed, res);
  img = cleanAlpha(img, c.alphaMode === 'binary', 0);
  res.stages.push(`alpha:${c.alphaMode}`);
  if (c.outline && c.transparent) {
    img = addOutline(img, c.outlineColor, res.palette);
    res.stages.push('outline');
  }
  res.image = img;
  return res;
}

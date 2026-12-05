// Minimal RGBA image type used by the browser pixel pipeline.
export interface Img {
  w: number;
  h: number;
  /** RGBA bytes, row-major, length w*h*4. */
  d: Uint8Array;
}

export function newImg(w: number, h: number): Img {
  return { w, h, d: new Uint8Array(w * h * 4) };
}

export function cloneImg(im: Img): Img {
  return { w: im.w, h: im.h, d: im.d.slice() };
}

export function crop(im: Img, x0: number, y0: number, w: number, h: number): Img {
  const out = newImg(w, h);
  for (let y = 0; y < h; y++) {
    const sy = y + y0;
    if (sy < 0 || sy >= im.h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + x0;
      if (sx < 0 || sx >= im.w) continue;
      const s = (sy * im.w + sx) * 4;
      const t = (y * w + x) * 4;
      out.d[t] = im.d[s];
      out.d[t + 1] = im.d[s + 1];
      out.d[t + 2] = im.d[s + 2];
      out.d[t + 3] = im.d[s + 3];
    }
  }
  return out;
}

/** Nearest-neighbour integer upscale. */
export function upscale(im: Img, fx: number, fy = fx): Img {
  const out = newImg(im.w * fx, im.h * fy);
  for (let y = 0; y < out.h; y++) {
    const sy = Math.floor(y / fy);
    for (let x = 0; x < out.w; x++) {
      const s = (sy * im.w + Math.floor(x / fx)) * 4;
      const t = (y * out.w + x) * 4;
      out.d[t] = im.d[s];
      out.d[t + 1] = im.d[s + 1];
      out.d[t + 2] = im.d[s + 2];
      out.d[t + 3] = im.d[s + 3];
    }
  }
  return out;
}

export function blit(dst: Img, src: Img, ox: number, oy: number): void {
  for (let y = 0; y < src.h; y++) {
    const ty = y + oy;
    if (ty < 0 || ty >= dst.h) continue;
    for (let x = 0; x < src.w; x++) {
      const tx = x + ox;
      if (tx < 0 || tx >= dst.w) continue;
      const s = (y * src.w + x) * 4;
      const t = (ty * dst.w + tx) * 4;
      dst.d.set(src.d.subarray(s, s + 4), t);
    }
  }
}

export function uniqueOpaqueColors(im: Img): number[] {
  const set = new Set<number>();
  for (let i = 0; i < im.w * im.h; i++) {
    const k = i * 4;
    if (im.d[k + 3] > 0) set.add((im.d[k] << 16) | (im.d[k + 1] << 8) | im.d[k + 2]);
  }
  return [...set];
}

export function packRgb(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b;
}

export function unpackRgb(c: number): [number, number, number] {
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
}

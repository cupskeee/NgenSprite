// Image decoding for the browser runtime. PNG is decoded losslessly in JS (no premultiplication);
// other formats use the browser decoder via createImageBitmap + OffscreenCanvas.
import type { Img } from './pixel/image';
import { PngUnsupported, decodePng, isPng } from './pixel/png';

export const MAX_PIXELS = 4096 * 4096;

export async function decodeImage(bytes: Uint8Array, maxBytes = 20 * 1024 * 1024): Promise<Img> {
  if (bytes.length > maxBytes) throw new Error(`image exceeds ${maxBytes} bytes`);
  if (isPng(bytes)) {
    try {
      return decodePng(bytes, MAX_PIXELS);
    } catch (e) {
      if (!(e instanceof PngUnsupported)) throw new Error(`cannot decode image: ${(e as Error).message}`);
    }
  }
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('this image format needs a browser decoder (createImageBitmap/OffscreenCanvas unavailable)');
  }
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    if (bmp.width * bmp.height > MAX_PIXELS) throw new Error('image too large');
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = cv.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { w: bmp.width, h: bmp.height, d: new Uint8Array(data.data.buffer.slice(0)) };
  } finally {
    bmp.close();
  }
}

export function toImageData(im: Img): ImageData {
  return new ImageData(new Uint8ClampedArray(im.d), im.w, im.h);
}

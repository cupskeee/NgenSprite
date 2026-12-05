// Export formats (mirrors src/ngensprite/storage/exports.py): png, sheet (PNG + Aseprite JSON), gif, gpl, hex, zip.
import { strToU8, zipSync } from 'fflate';
import type { AssetMeta } from '../types';
import { encodeGif } from './gif';
import { packSheet, splitSheet } from './pixel/effects';
import { type Img, upscale, uniqueOpaqueColors } from './pixel/image';
import { packedToHex, sortPalette } from './pixel/palette';
import { encodePng } from './pixel/png';

export const FORMATS = ['png', 'sheet', 'gif', 'gpl', 'hex', 'zip'] as const;
export type Format = (typeof FORMATS)[number];

export const scaled = (im: Img, s: number) => (s > 1 ? upscale(im, Math.min(64, Math.floor(s))) : im);

export function framesOf(im: Img, meta: AssetMeta): Img[] {
  if (meta.frames > 1 && meta.frame_width && meta.frame_height) return splitSheet(im, meta.frame_width, meta.frame_height, meta.frames);
  return [im];
}

export function paletteOf(im: Img, meta: AssetMeta): string[] {
  if (meta.palette.length) return meta.palette;
  return sortPalette(uniqueOpaqueColors(im)).map(packedToHex);
}

export function toGpl(colors: string[], name: string): string {
  const lines = ['GIMP Palette', `Name: ${name}`, 'Columns: 8', '#'];
  for (const c of colors) {
    const r = parseInt(c.slice(1, 3), 16);
    const g = parseInt(c.slice(3, 5), 16);
    const b = parseInt(c.slice(5, 7), 16);
    lines.push(`${String(r).padStart(3)} ${String(g).padStart(3)} ${String(b).padStart(3)}\t${c.slice(1)}`);
  }
  return lines.join('\n') + '\n';
}

export function exportAsset(im: Img, meta: AssetMeta, fmt: string, scale = 1): { bytes: Uint8Array; type: string; filename: string } {
  const base = meta.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || meta.id;
  switch (fmt) {
    case 'png':
      return { bytes: encodePng(scaled(im, scale)), type: 'image/png', filename: `${base}${scale > 1 ? `@${scale}x` : ''}.png` };
    case 'gif':
      return { bytes: encodeGif(framesOf(im, meta).map((f) => scaled(f, scale))), type: 'image/gif', filename: `${base}.gif` };
    case 'gpl':
      return { bytes: strToU8(toGpl(paletteOf(im, meta), meta.name)), type: 'text/plain', filename: `${base}.gpl` };
    case 'hex':
      return { bytes: strToU8(paletteOf(im, meta).map((c) => c.slice(1)).join('\n') + '\n'), type: 'text/plain', filename: `${base}.hex` };
    case 'sheet': {
      const frames = framesOf(im, meta);
      const [sheet, atlas] = packSheet(frames.map((f) => scaled(f, scale)), frames.length <= 16 ? frames.length : undefined, undefined, `${base}.png`);
      const zip = zipSync({ [`${base}.png`]: encodePng(sheet), [`${base}.json`]: strToU8(JSON.stringify(atlas, null, 2)) });
      return { bytes: zip, type: 'application/zip', filename: `${base}_sheet.zip` };
    }
    case 'zip': {
      const zip = zipSync({ [`${base}.png`]: encodePng(im), [`${base}.json`]: strToU8(JSON.stringify(meta, null, 2)) });
      return { bytes: zip, type: 'application/zip', filename: `${base}.zip` };
    }
    default:
      throw new Error(`unknown export format ${fmt}; choose from ${FORMATS.join(', ')}`);
  }
}

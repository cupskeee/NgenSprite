// Lossless PNG encode/decode for RGBA8 (no canvas premultiplication, works in workers and Node).
// Decoder supports colour types 0/2/3/4/6, bit depths 1-8 (and 16, reduced to 8), non-interlaced.
// Other inputs (interlaced PNG, JPEG, WebP, GIF) fall back to the browser decoder (decode.ts).
import { unzlibSync, zlibSync } from 'fflate';
import type { Img } from './image';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array, start = 0, end = data.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

export function encodePng(im: Img, text: Record<string, string> = {}): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, im.w);
  dv.setUint32(4, im.h);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = im.w * 4;
  const raw = new Uint8Array((stride + 1) * im.h);
  // filter: Sub on every row (good for flat pixel art), computed losslessly
  for (let y = 0; y < im.h; y++) {
    const o = y * (stride + 1);
    raw[o] = 1;
    for (let x = 0; x < stride; x++) {
      const cur = im.d[y * stride + x];
      const left = x >= 4 ? im.d[y * stride + x - 4] : 0;
      raw[o + 1 + x] = (cur - left) & 0xff;
    }
  }
  const parts = [new Uint8Array(SIG), chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(text)) {
    const enc = new TextEncoder();
    const kb = enc.encode(k);
    const vb = enc.encode(v);
    const body = new Uint8Array(kb.length + 1 + vb.length);
    body.set(kb, 0);
    body.set(vb, kb.length + 1);
    parts.push(chunk('tEXt', body));
  }
  parts.push(chunk('IDAT', zlibSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0)));
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export class PngUnsupported extends Error {}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function isPng(b: Uint8Array): boolean {
  return b.length > 8 && SIG.every((v, i) => b[i] === v);
}

export function decodePng(bytes: Uint8Array, maxPixels = 4096 * 4096): Img {
  if (!isPng(bytes)) throw new PngUnsupported('not a PNG');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let ctype = 0;
  let interlace = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (off + 12 + len > bytes.length) throw new Error('truncated PNG');
    if (type === 'IHDR') {
      w = dv.getUint32(off + 8);
      h = dv.getUint32(off + 12);
      depth = data[8];
      ctype = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!w || !h) throw new Error('PNG missing IHDR');
  if (w * h > maxPixels) throw new Error('image too large');
  if (interlace) throw new PngUnsupported('interlaced PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw new PngUnsupported(`colour type ${ctype}`);
  const total = idat.reduce((a, p) => a + p.length, 0);
  const z = new Uint8Array(total);
  let p = 0;
  for (const d of idat) {
    z.set(d, p);
    p += d.length;
  }
  const raw = unzlibSync(z);
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((w * channels * depth) / 8);
  const cur = new Uint8Array(stride);
  let prev = new Uint8Array(stride);
  const out: Img = { w, h, d: new Uint8Array(w * h * 4) };
  const sample = (row: Uint8Array, idx: number): number => {
    if (depth === 8) return row[idx];
    if (depth === 16) return row[idx * 2];
    const perByte = 8 / depth;
    const byte = row[Math.floor(idx / perByte)];
    const shift = (perByte - 1 - (idx % perByte)) * depth;
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const scale = depth < 8 && ctype !== 3 ? 255 / ((1 << depth) - 1) : 1;
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    const f = raw[o];
    for (let x = 0; x < stride; x++) {
      const v = raw[o + 1 + x];
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      cur[x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff;
    }
    for (let x = 0; x < w; x++) {
      const t = (y * w + x) * 4;
      if (ctype === 6 || ctype === 2) {
        const r = sample(cur, x * channels);
        const g = sample(cur, x * channels + 1);
        const bl = sample(cur, x * channels + 2);
        out.d[t] = r;
        out.d[t + 1] = g;
        out.d[t + 2] = bl;
        let al = ctype === 6 ? sample(cur, x * 4 + 3) : 255;
        if (ctype === 2 && trns && trns.length >= 6 && depth === 8 && trns[1] === r && trns[3] === g && trns[5] === bl) al = 0;
        out.d[t + 3] = al;
      } else if (ctype === 0 || ctype === 4) {
        const g = Math.round(sample(cur, x * channels) * scale);
        out.d[t] = out.d[t + 1] = out.d[t + 2] = g;
        out.d[t + 3] = ctype === 4 ? sample(cur, x * 2 + 1) : 255;
      } else {
        const i = sample(cur, x);
        if (!plte || i * 3 + 2 >= plte.length) throw new Error('bad palette index');
        out.d[t] = plte[i * 3];
        out.d[t + 1] = plte[i * 3 + 1];
        out.d[t + 2] = plte[i * 3 + 2];
        out.d[t + 3] = trns && i < trns.length ? trns[i] : 255;
      }
    }
    prev = cur.slice();
  }
  return out;
}

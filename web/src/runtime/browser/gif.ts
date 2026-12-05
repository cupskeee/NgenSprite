// Minimal GIF89a encoder (LZW, global-or-local 256-colour palette, binary transparency, looping animation).
import type { Img } from './pixel/image';
import { kmeansPalette, mapToPalette } from './pixel/palette';

class ByteWriter {
  bytes: number[] = [];
  u8(v: number) {
    this.bytes.push(v & 255);
  }
  u16(v: number) {
    this.u8(v);
    this.u8(v >> 8);
  }
  str(s: string) {
    for (const c of s) this.u8(c.charCodeAt(0));
  }
}

function lzw(indices: Uint8Array, minCode: number, out: ByteWriter): void {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let codeSize = minCode + 1;
  let next = eoi + 1;
  let dict = new Map<string, number>();
  const sub: number[] = [];
  let cur = 0;
  let curBits = 0;
  const emit = (code: number) => {
    cur |= code << curBits;
    curBits += codeSize;
    while (curBits >= 8) {
      sub.push(cur & 255);
      cur >>>= 8;
      curBits -= 8;
    }
  };
  emit(clear);
  let prefix = String(indices[0]);
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix + ',' + k;
    if (dict.has(key)) {
      prefix = key;
      continue;
    }
    emit(prefix.includes(',') ? (dict.get(prefix) as number) : Number(prefix));
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      codeSize = minCode + 1;
    }
    prefix = String(k);
  }
  emit(prefix.includes(',') ? (dict.get(prefix) as number) : Number(prefix));
  emit(eoi);
  if (curBits > 0) sub.push(cur & 255);
  out.u8(minCode);
  for (let i = 0; i < sub.length; i += 255) {
    const chunk = sub.slice(i, i + 255);
    out.u8(chunk.length);
    for (const b of chunk) out.u8(b);
  }
  out.u8(0);
}

/** Encode frames (same size) as an animated GIF. Pixels with alpha < 128 become transparent. */
export function encodeGif(frames: Img[], delayMs = 120): Uint8Array {
  const { w, h } = frames[0];
  const colors: number[] = [];
  for (const f of frames) {
    for (let i = 0; i < w * h; i++) if (f.d[i * 4 + 3] >= 128) colors.push((f.d[i * 4] << 16) | (f.d[i * 4 + 1] << 8) | f.d[i * 4 + 2]);
  }
  let palette = [...new Set(colors)];
  if (palette.length > 255) palette = kmeansPalette(colors, 255, 0);
  const index = new Map<number, number>();
  palette.forEach((c, i) => index.set(c, i));
  const transparentIdx = 255;
  const out = new ByteWriter();
  out.str('GIF89a');
  out.u16(w);
  out.u16(h);
  out.u8(0xf7); // global colour table, 8 bits, 256 entries
  out.u8(transparentIdx);
  out.u8(0);
  for (let i = 0; i < 256; i++) {
    const c = palette[i] ?? 0;
    out.u8(c >> 16);
    out.u8(c >> 8);
    out.u8(c);
  }
  if (frames.length > 1) {
    out.u8(0x21);
    out.u8(0xff);
    out.u8(11);
    out.str('NETSCAPE2.0');
    out.u8(3);
    out.u8(1);
    out.u16(0);
    out.u8(0);
  }
  for (const f0 of frames) {
    const f = palette.length > 255 || colors.length === 0 ? f0 : mapToPalette(f0, palette);
    out.u8(0x21);
    out.u8(0xf9);
    out.u8(4);
    out.u8(0b00001001); // disposal 2 (restore to background), transparency flag
    out.u16(Math.round(delayMs / 10));
    out.u8(transparentIdx);
    out.u8(0);
    out.u8(0x2c);
    out.u16(0);
    out.u16(0);
    out.u16(w);
    out.u16(h);
    out.u8(0);
    const idx = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (f.d[i * 4 + 3] < 128) idx[i] = transparentIdx;
      else idx[i] = index.get((f.d[i * 4] << 16) | (f.d[i * 4 + 1] << 8) | f.d[i * 4 + 2]) ?? 0;
    }
    lzw(idx, 8, out);
  }
  out.u8(0x3b);
  return new Uint8Array(out.bytes);
}

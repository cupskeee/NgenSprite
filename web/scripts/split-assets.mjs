// Split built assets that are too large for a static host into numbered parts.
//
// Cloudflare Workers static assets serve no single file over 25 MiB, and the WebGPU-capable
// onnxruntime wasm is ~29 MB. Every file in the build output over PART_BYTES is replaced by
// <name>.part1, <name>.part2, ... plus <name>.parts.json ({ size, sha256, parts }). The browser
// runtime (src/runtime/browser/lili.ts, loadOrtWasm) fetches the parts, joins them and checks
// size and SHA-256 before handing the bytes to onnxruntime.
//
// Usage: node scripts/split-assets.mjs [dir]   (default: dist)
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PART_BYTES = 20 * 1024 * 1024;
const root = process.argv[2] ?? 'dist';

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

let split = 0;
for (const path of [...files(root)]) {
  const { size } = statSync(path);
  if (size <= PART_BYTES || /\.part\d+$/.test(path)) continue;
  const buf = readFileSync(path);
  const parts = Math.ceil(size / PART_BYTES);
  for (let n = 0; n < parts; n++) writeFileSync(`${path}.part${n + 1}`, buf.subarray(n * PART_BYTES, (n + 1) * PART_BYTES));
  const sha256 = createHash('sha256').update(buf).digest('hex');
  writeFileSync(`${path}.parts.json`, JSON.stringify({ size, sha256, parts }) + '\n');
  unlinkSync(path);
  console.log(`split ${path} (${(size / 1048576).toFixed(1)} MiB) into ${parts} parts`);
  split++;
}
if (!split) console.log('no assets over 20 MiB');

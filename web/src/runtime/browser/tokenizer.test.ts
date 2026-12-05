/// <reference types="node" />
// Tokenizer parity: @huggingface/tokenizers (browser) vs the Python `tokenizers` library (golden ids).
// Needs the voyage-4-nano tokenizer.json (same file as in the ONNX export, sha256 pinned in the
// fixture); set LILI_TOKENIZER_DIR or install the native lilipixel-v1 engine. Skipped otherwise.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import { describe, expect, it } from 'vitest';

const fixture = JSON.parse(readFileSync(new URL('../../../tests/fixtures/lilipixel_tokens.json', import.meta.url), 'utf8')) as {
  tokenizer_sha256: string; cases: { prompt: string; ids: number[] }[];
};
const candidates = [
  process.env.LILI_TOKENIZER_DIR,
  join(homedir(), 'Library/Caches/ngensprite/models/lilipixel-v1/1.0.0/text_encoder'),
  join(homedir(), '.cache/ngensprite/models/lilipixel-v1/1.0.0/text_encoder'),
].filter((d): d is string => !!d && existsSync(join(d, 'tokenizer.json')));
const dir = candidates[0];

describe.skipIf(!dir)('LiliPixel tokenizer parity', () => {
  it('matches the Python tokenizer for every golden prompt', () => {
    const raw = readFileSync(join(dir as string, 'tokenizer.json'));
    expect(createHash('sha256').update(raw).digest('hex')).toBe(fixture.tokenizer_sha256);
    const tok = new Tokenizer(JSON.parse(raw.toString('utf8')), JSON.parse(readFileSync(join(dir as string, 'tokenizer_config.json'), 'utf8')));
    for (const c of fixture.cases) {
      expect(tok.encode(c.prompt, { add_special_tokens: false }).ids.slice(0, 96)).toEqual(c.ids);
    }
  });
});

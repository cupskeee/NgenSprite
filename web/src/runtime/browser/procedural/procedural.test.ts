/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Rng, hashStr } from './core';
import { generate, GENERATOR_VERSION } from './generators';

interface GoldenCase {
  asset_type: string;
  prompt: string;
  width: number;
  height: number;
  seed: number;
  frames: number;
  out_width: number;
  out_height: number;
  sha256: string;
  info: Record<string, unknown>;
}

const golden = JSON.parse(
  readFileSync(new URL('../../../../tests/fixtures/procedural_golden.json', import.meta.url), 'utf8'),
) as { generator_version: string; cases: GoldenCase[] };

describe('procedural parity with the Python engine', () => {
  it('uses the same generator version', () => {
    expect(GENERATOR_VERSION).toBe(golden.generator_version);
  });

  it('mulberry32 and FNV-1a match known values', () => {
    const r = new Rng(1);
    // first output of mulberry32(1) — same value the Python Rng produces
    expect(r.nextU32()).toBe(2693262067);
    expect(hashStr('')).toBe(0x811c9dc5);
    expect(hashStr('a')).toBe(0xe40c292c);
  });

  for (const c of golden.cases) {
    it(`${c.asset_type} "${c.prompt}" ${c.width}x${c.height} seed=${c.seed} frames=${c.frames}`, () => {
      const out = generate(c.asset_type, c.prompt, c.width, c.height, c.seed, c.frames);
      expect([out.width, out.height]).toEqual([c.out_width, c.out_height]);
      const sha = createHash('sha256').update(out.rgba).digest('hex');
      expect(sha).toBe(c.sha256);
      expect(out.info).toEqual(c.info);
    });
  }
});

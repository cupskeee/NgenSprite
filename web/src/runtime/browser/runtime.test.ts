/// <reference types="node" />
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Job } from '../types';
import { encodeGif } from './gif';
import { exportAsset } from './exports';
import { JobRunner, normalizeGenerate } from './jobs';
import { f16ToF32, buildRope, gaussian, translate } from './lili';
import { decodePng } from './pixel/png';
import { Store } from './store';
import { ID_RE, Sha256, bytesToB64, newId } from './util';
import { generate } from './procedural/generators';
import { encodePng } from './pixel/png';

let dbn = 0;
const openStore = () => Store.open(`test-${++dbn}-${Date.now()}`);

async function waitFor(runner: JobRunner, id: string, timeoutMs = 20000): Promise<Job> {
  const t0 = Date.now();
  for (;;) {
    const j = await runner.getJob(id);
    if (['succeeded', 'failed', 'cancelled'].includes(j.status)) return j;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${j.status}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('util', () => {
  it('sha256 matches node crypto incl. incremental updates', () => {
    const data = new Uint8Array(200_003);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 255;
    const h = new Sha256();
    for (let o = 0; o < data.length; o += 4099) h.update(data.subarray(o, o + 4099));
    expect(h.hex()).toBe(createHash('sha256').update(data).digest('hex'));
    expect(new Sha256().hex()).toBe(createHash('sha256').update(new Uint8Array()).digest('hex'));
  });
  it('ids match the native id scheme', () => {
    const id = newId();
    expect(id).toMatch(ID_RE);
    expect(id.length).toBe(24);
  });
});

describe('lili helpers', () => {
  it('converts float16', () => {
    expect(f16ToF32(0x3c00)).toBe(1);
    expect(f16ToF32(0xc000)).toBe(-2);
    expect(f16ToF32(0x0001)).toBeCloseTo(5.96e-8, 9);
  });
  it('builds rope tables like build_rope', () => {
    const { cos, sin, S } = buildRope(16, 2);
    expect(S).toBe(96 + 256);
    // text token 0: y=-1, x=0 -> first freq angle -1
    expect(cos[0]).toBeCloseTo(Math.cos(-1), 6);
    expect(sin[0]).toBeCloseTo(Math.sin(-1), 6);
    expect(cos[12]).toBe(1); // x-part angle 0
    // image token 1 at (y=0.5, x=2.5) for p=2
    const s = 97;
    expect(sin[s * 48 + 12]).toBeCloseTo(Math.sin(2.5), 6);
    expect(cos[s * 48 + 24]).toBeCloseTo(Math.cos(0.5), 6);
  });
  it('gaussian noise has unit variance', () => {
    const g = gaussian(5, 40000);
    const mean = g.reduce((a, b) => a + b, 0) / g.length;
    const v = g.reduce((a, b) => a + (b - mean) ** 2, 0) / g.length;
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(Math.abs(v - 1)).toBeLessThan(0.05);
  });
  it('translates requests like the native adapter', () => {
    expect(translate({ prompt: 'red potion', width: 32, height: 32 }, [1]).prompt).toBe('red potion, transparent background');
    expect(translate({ prompt: 'scene', width: 48, height: 40 }, [1]).genSize).toBe(64);
    expect(translate({ prompt: 'x', width: 16, height: 16, mode: 'fast' }, [1]).steps).toBe(15);
    expect(() => translate({ width: 128, height: 128 }, [1])).toThrow(/at most 64/);
    expect(() => translate({ asset_type: 'tile' }, [1])).toThrow(/tile/);
  });
});

describe('gif + exports', () => {
  it('writes a valid animated GIF', () => {
    const r = generate('animation', 'slime', 24, 24, 3, 4);
    const frames = [0, 1, 2, 3].map((i) => {
      const d = new Uint8Array(24 * 24 * 4);
      for (let y = 0; y < 24; y++) d.set(r.rgba.subarray((y * 96 + i * 24) * 4, (y * 96 + i * 24 + 24) * 4), y * 24 * 4);
      return { w: 24, h: 24, d };
    });
    const gif = encodeGif(frames);
    expect(String.fromCharCode(...gif.subarray(0, 6))).toBe('GIF89a');
    expect(gif[gif.length - 1]).toBe(0x3b);
    if (process.env.GIF_OUT) writeFileSync(process.env.GIF_OUT, gif);
  });
});

describe('store + job runner (fake IndexedDB)', () => {
  it('generates procedurally, validates, stores and exports', async () => {
    const store = await openStore();
    const events: Job[] = [];
    const runner = new JobRunner(store, (j) => events.push(j));
    const acc = await runner.submitGenerate({ prompt: 'red health potion', asset_type: 'item', width: 32, height: 32, max_colors: 12, variants: 2, seed: 5 });
    const job = await waitFor(runner, acc.job_id);
    expect(job.status).toBe('succeeded');
    expect(job.engine).toBe('procedural');
    expect(job.result?.asset_ids.length).toBe(2);
    expect(events.some((e) => e.status === 'running')).toBe(true);
    const a = await store.get(job.result!.asset_ids[0]);
    expect(a.meta.seed).toBe(5);
    expect(a.meta.validation?.compliant).toBe(true);
    expect(a.meta.engine?.engine_id).toBe('procedural');
    expect(a.meta.palette.length).toBeLessThanOrEqual(12);
    // native-compatible PNG
    const img = decodePng(a.png);
    expect([img.w, img.h]).toEqual([32, 32]);
    const second = await store.get(job.result!.asset_ids[1]);
    expect(second.meta.seed).toBe(6);
    for (const f of ['png', 'sheet', 'gif', 'gpl', 'hex', 'zip']) {
      const out = exportAsset(img, a.meta, f, 2);
      expect(out.bytes.length).toBeGreaterThan(10);
    }
    expect((await store.find({ q: 'potion' })).total).toBe(2);
  });

  it('dedups idempotent requests and rejects key reuse with a different body', async () => {
    const store = await openStore();
    const runner = new JobRunner(store, () => {});
    const a = await runner.submitGenerate({ prompt: 'gold coin', asset_type: 'item', width: 16, height: 16, idempotency_key: 'k1' });
    const b = await runner.submitGenerate({ prompt: 'gold coin', asset_type: 'item', width: 16, height: 16, idempotency_key: 'k1' });
    expect(b.deduplicated).toBe(true);
    expect(b.job_id).toBe(a.job_id);
    await expect(runner.submitGenerate({ prompt: 'silver coin', idempotency_key: 'k1' })).rejects.toMatchObject({ code: 'idempotency_conflict' });
  });

  it('cancels queued jobs and validates requests', async () => {
    const store = await openStore();
    const runner = new JobRunner(store, () => {});
    const first = await runner.submitGenerate({ prompt: 'forest', asset_type: 'environment', width: 256, height: 144, variants: 8, seed: 1 });
    const second = await runner.submitGenerate({ prompt: 'forest', asset_type: 'environment', width: 64, height: 36 });
    const c = await runner.cancel(second.job_id);
    expect(c.status).toBe('cancelled');
    const c1 = await runner.cancel(first.job_id);
    const done = await waitFor(runner, first.job_id, 60000);
    expect(['cancelled', 'succeeded']).toContain(done.status);
    expect(c1.status === 'cancelled' || c1.stage === 'cancelling' || c1.status === 'running').toBe(true);
    expect(() => normalizeGenerate({ width: 2 })).toThrow();
    await expect(runner.submitGenerate({ engine: 'sdxl-pixel' })).rejects.toMatchObject({ code: 'unknown_engine' });
    await expect(runner.submitGenerate({ mode: 'consistency' })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('converts images (grid detection) and validates only', async () => {
    const store = await openStore();
    const runner = new JobRunner(store, () => {});
    const r = generate('item', 'blue gem', 16, 16, 2);
    const big = { w: 128, h: 128, d: new Uint8Array(128 * 128 * 4) };
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) big.d.set(r.rgba.subarray(((y >> 3) * 16 + (x >> 3)) * 4, ((y >> 3) * 16 + (x >> 3)) * 4 + 4), (y * 128 + x) * 4);
    const data = bytesToB64(encodePng(big));
    const acc = await runner.submitConvert({ image: { data }, max_colors: 8, transparent_background: true });
    const job = await waitFor(runner, acc.job_id);
    expect(job.status).toBe('succeeded');
    const meta = (await store.get(job.result!.asset_ids[0])).meta;
    expect([meta.width, meta.height]).toEqual([16, 16]);
    const v = await runner.submitConvert({ image: { data }, validate_only: true });
    const vj = await waitFor(runner, v.job_id);
    const rep = vj.result!.data.validation as { checks: { name: string; passed: boolean }[] };
    expect(rep.checks.find((c) => c.name === 'pixel_grid')?.passed).toBe(false);
  });

  it('round-trips projects in the native zip layout and rejects unsafe archives', async () => {
    const store = await openStore();
    const runner = new JobRunner(store, () => {});
    const acc = await runner.submitGenerate({ prompt: 'knight', asset_type: 'character', width: 32, height: 32, project: 'heroes' });
    await waitFor(runner, acc.job_id);
    const zip = await store.exportProject('heroes');
    const names = Object.keys(unzipSync(zip)).sort();
    expect(names[names.length - 1]).toBe('heroes/project.json');
    expect(names.some((n) => /^heroes\/assets\/[a-z0-9]+\.png$/.test(n))).toBe(true);
    const meta = JSON.parse(strFromU8(unzipSync(zip)[names.find((n) => n.endsWith('.json') && n.includes('assets'))!]));
    expect(meta.project).toBe('heroes');
    const store2 = await openStore();
    const res = await store2.importProject(zip, 'copy');
    expect(res.imported).toBe(1);
    await expect(store2.importProject(zip, 'copy')).rejects.toMatchObject({ code: 'exists' });
    const { zipSync } = await import('fflate');
    const evil = zipSync({ 'p/../../x.png': new Uint8Array([1]) });
    await expect(store2.importProject(evil, 'evil')).rejects.toMatchObject({ code: 'invalid_archive' });
  });

  it('records a procedural qualification via the benchmark job', async () => {
    const store = await openStore();
    const runner = new JobRunner(store, () => {});
    const acc = await runner.submitBenchmark('procedural');
    const job = await waitFor(runner, acc.job_id);
    expect(job.status).toBe('succeeded');
    const q = (await store.quals())[0];
    expect(q.status).toBe('verified');
    expect(q.technical_pass_rate).toBe(1);
  });
});

// Browser workspace storage (IndexedDB). Assets are stored as PNG bytes + AssetMeta in exactly the
// native sidecar format, so project zips are interchangeable with the native engine.
// Browser storage may be evicted: users export projects explicitly (exportProject) for recovery.
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { AssetMeta, Job } from '../types';
import { decodePng, encodePng } from './pixel/png';
import { ID_RE, SAFE_NAME, newId, nowIso } from './util';

export const FORMAT_VERSION = 1;
const MAX_IMPORT_FILES = 20000;
const MAX_IMPORT_BYTES = 2 * 1024 ** 3;

export interface StoredAsset {
  id: string;
  project: string;
  created_at: string;
  meta: AssetMeta;
  png: Uint8Array;
}

export interface Qual {
  engine_id: string;
  engine_version: string;
  variant: string | null;
  device: string;
  status: 'verified' | 'slow' | 'untested' | 'failed';
  measured_at: string;
  seconds_per_image: number | null;
  load_seconds: number | null;
  peak_memory_bytes: number | null;
  technical_pass_rate: number | null;
  error: string | null;
  benchmark: Record<string, unknown>;
}

interface Schema extends DBSchema {
  assets: { key: string; value: StoredAsset; indexes: { project: string; created_at: string } };
  projects: { key: string; value: { name: string; created_at: string; format_version: number } };
  jobs: { key: string; value: Job & { _hash?: string }; indexes: { created_at: string; idem: string } };
  kv: { key: string; value: unknown };
}

export class StoreError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export class Store {
  private constructor(private db: IDBPDatabase<Schema>) {}

  static async open(name = 'ngensprite'): Promise<Store> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(d) {
        const a = d.createObjectStore('assets', { keyPath: 'id' });
        a.createIndex('project', 'project');
        a.createIndex('created_at', 'created_at');
        d.createObjectStore('projects', { keyPath: 'name' });
        const j = d.createObjectStore('jobs', { keyPath: 'id' });
        j.createIndex('created_at', 'created_at');
        j.createIndex('idem', 'idempotency_key');
        d.createObjectStore('kv');
      },
    });
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  // ------------------------------------------------------------------ projects
  static checkProject(name: string): string {
    if (!SAFE_NAME.test(name) || name.startsWith('.')) throw new StoreError('invalid_project', 'invalid project name');
    return name;
  }

  async ensureProject(name: string): Promise<void> {
    Store.checkProject(name);
    if (!(await this.db.get('projects', name))) {
      await this.db.put('projects', { name, created_at: nowIso(), format_version: FORMAT_VERSION });
    }
  }

  async projects(): Promise<{ name: string; created_at: string; size_bytes: number }[]> {
    const ps = await this.db.getAll('projects');
    const sizes = new Map<string, number>();
    let cursor = await this.db.transaction('assets').store.openCursor();
    while (cursor) {
      sizes.set(cursor.value.project, (sizes.get(cursor.value.project) ?? 0) + cursor.value.png.length);
      cursor = await cursor.continue();
    }
    return ps.sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ ...p, size_bytes: sizes.get(p.name) ?? 0 }));
  }

  // ------------------------------------------------------------------ assets
  async saveAsset(img: { w: number; h: number; d: Uint8Array }, meta: AssetMeta, overwrite = false): Promise<AssetMeta> {
    if (!ID_RE.test(meta.id)) throw new StoreError('invalid_id', 'invalid asset id');
    await this.ensureProject(meta.project);
    if (!overwrite && (await this.db.get('assets', meta.id))) throw new StoreError('exists', 'asset already exists');
    const m: AssetMeta = { ...meta, file: `assets/${meta.id}.png`, width: img.w, height: img.h };
    const png = encodePng(img, { 'ngensprite:asset': meta.id });
    await this.db.put('assets', { id: m.id, project: m.project, created_at: m.created_at, meta: m, png });
    return m;
  }

  async get(id: string): Promise<StoredAsset> {
    if (!ID_RE.test(id)) throw new StoreError('invalid_id', 'invalid asset id');
    const a = await this.db.get('assets', id);
    if (!a) throw new StoreError('not_found', `asset ${id} not found`);
    return a;
  }

  async readImage(id: string) {
    return decodePng((await this.get(id)).png);
  }

  async updateMeta(id: string, changes: Partial<AssetMeta>): Promise<AssetMeta> {
    const a = await this.get(id);
    const meta = { ...a.meta, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined && v !== null)), updated_at: nowIso() } as AssetMeta;
    await this.db.put('assets', { ...a, meta });
    return meta;
  }

  async deleteAsset(id: string): Promise<void> {
    await this.get(id);
    await this.db.delete('assets', id);
  }

  async find(q: { project?: string; q?: string; asset_type?: string; source?: string; limit?: number; offset?: number } = {}) {
    const all = q.project ? await this.db.getAllFromIndex('assets', 'project', q.project) : await this.db.getAll('assets');
    const terms = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const items = all
      .map((a) => a.meta)
      .filter((m) => (!q.asset_type || m.asset_type === q.asset_type) && (!q.source || m.source === q.source))
      .filter((m) => terms.every((t) => [m.name, m.prompt ?? '', m.tags.join(' '), m.id].some((f) => f.toLowerCase().includes(t))))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1));
    const off = Math.max(0, q.offset ?? 0);
    const lim = Math.max(1, Math.min(q.limit ?? 50, 500));
    return { total: items.length, items: items.slice(off, off + lim) };
  }

  /** Index rebuild: re-derives listing fields from each asset's PNG + metadata (repairs drift). */
  async rebuildIndex(): Promise<number> {
    const all = await this.db.getAll('assets');
    let n = 0;
    for (const a of all) {
      try {
        const img = decodePng(a.png);
        const meta = { ...a.meta, width: img.w, height: img.h, project: a.project };
        await this.db.put('assets', { ...a, meta, created_at: meta.created_at });
        await this.ensureProject(a.project);
        n++;
      } catch {
        // unreadable asset: leave it for the user to export/inspect
      }
    }
    return n;
  }

  // ------------------------------------------------------------------ jobs
  async putJob(job: Job, hash?: string): Promise<void> {
    const prev = await this.db.get('jobs', job.id);
    await this.db.put('jobs', { ...job, _hash: hash ?? prev?._hash });
  }

  async getJob(id: string): Promise<Job | undefined> {
    const j = await this.db.get('jobs', id);
    if (!j) return undefined;
    const { _hash, ...rest } = j;
    void _hash;
    return rest as Job;
  }

  async jobByIdempotency(key: string): Promise<{ job: Job; hash?: string } | undefined> {
    const j = await this.db.getFromIndex('jobs', 'idem', key);
    if (!j) return undefined;
    const { _hash, ...rest } = j;
    return { job: rest as Job, hash: _hash };
  }

  async listJobs(limit = 50): Promise<Job[]> {
    const all = await this.db.getAll('jobs');
    return all
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit)
      .map(({ _hash, ...j }) => {
        void _hash;
        return j as Job;
      });
  }

  async pruneJobs(keep = 500): Promise<void> {
    const all = await this.db.getAll('jobs');
    const done = all.filter((j) => ['succeeded', 'failed', 'cancelled'].includes(j.status)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    for (const j of done.slice(keep)) await this.db.delete('jobs', j.id);
  }

  // ------------------------------------------------------------------ kv
  async getKv<T>(key: string, def: T): Promise<T> {
    return ((await this.db.get('kv', key)) as T | undefined) ?? def;
  }

  async setKv(key: string, value: unknown): Promise<void> {
    await this.db.put('kv', value, key);
  }

  async quals(): Promise<Qual[]> {
    return this.getKv<Qual[]>('qualifications', []);
  }

  async putQual(q: Qual): Promise<void> {
    const all = (await this.quals()).filter((x) => !(x.engine_id === q.engine_id && x.variant === q.variant && x.device === q.device));
    all.push(q);
    await this.setKv('qualifications', all);
  }

  async removeQuals(engineId: string): Promise<void> {
    await this.setKv('qualifications', (await this.quals()).filter((q) => q.engine_id !== engineId));
  }

  async usageBytes(): Promise<number> {
    let total = 0;
    let cursor = await this.db.transaction('assets').store.openCursor();
    while (cursor) {
      total += cursor.value.png.length;
      cursor = await cursor.continue();
    }
    return total;
  }

  // ------------------------------------------------------------------ portable projects
  /** Same layout as the native engine: <project>/project.json and <project>/assets/<id>.png|.json */
  async exportProject(name: string): Promise<Uint8Array> {
    Store.checkProject(name);
    const proj = await this.db.get('projects', name);
    if (!proj) throw new StoreError('not_found', 'project not found');
    const files: Record<string, Uint8Array> = {
      [`${name}/project.json`]: strToU8(JSON.stringify({ format_version: FORMAT_VERSION, name, created_at: proj.created_at, generator: 'ngensprite' }, null, 2)),
    };
    for (const a of await this.db.getAllFromIndex('assets', 'project', name)) {
      files[`${name}/assets/${a.id}.png`] = a.png;
      files[`${name}/assets/${a.id}.json`] = strToU8(JSON.stringify(a.meta, null, 2));
    }
    return zipSync(files, { level: 6 });
  }

  async importProject(data: Uint8Array, renameTo?: string): Promise<{ project: string; imported: number; skipped: number }> {
    let entries: Record<string, Uint8Array>;
    let count = 0;
    let bytes = 0;
    try {
      entries = unzipSync(data, {
        filter: (f) => {
          count++;
          bytes += f.originalSize;
          if (count > MAX_IMPORT_FILES || bytes > MAX_IMPORT_BYTES) throw new StoreError('archive_too_large', 'archive exceeds import limits');
          return true;
        },
      });
    } catch (e) {
      if (e instanceof StoreError) throw e;
      throw new StoreError('invalid_archive', 'not a zip archive');
    }
    const names = Object.keys(entries).filter((n) => !n.endsWith('/'));
    const tops = new Set(names.map((n) => n.split('/')[0]));
    if (tops.size !== 1) throw new StoreError('invalid_archive', 'archive must contain exactly one project directory');
    const src = [...tops][0];
    const name = Store.checkProject(renameTo || src);
    if ((await this.db.getAllFromIndex('assets', 'project', name)).length) {
      throw new StoreError('exists', `project ${name} already exists; import with a different name`);
    }
    let skipped = 0;
    const staged = new Map<string, { png?: Uint8Array; meta?: AssetMeta }>();
    for (const n of names) {
      const parts = n.split('/');
      if (n.startsWith('/') || n.includes('\\') || parts.includes('..') || parts.includes('.')) {
        throw new StoreError('invalid_archive', `unsafe path in archive: ${n}`);
      }
      const ext = n.slice(n.lastIndexOf('.'));
      if (ext !== '.png' && ext !== '.json') {
        skipped++;
        continue;
      }
      const rest = parts.slice(1);
      if (rest.length === 1 && rest[0] === 'project.json') continue;
      if (rest.length !== 2 || rest[0] !== 'assets') {
        skipped++;
        continue;
      }
      const stem = rest[1].slice(0, rest[1].lastIndexOf('.'));
      if (!ID_RE.test(stem)) {
        skipped++;
        continue;
      }
      const s = staged.get(stem) ?? {};
      if (ext === '.png') s.png = entries[n];
      else {
        try {
          s.meta = JSON.parse(strFromU8(entries[n])) as AssetMeta;
        } catch {
          throw new StoreError('invalid_archive', `invalid metadata ${n}`);
        }
      }
      staged.set(stem, s);
    }
    let imported = 0;
    for (const [id, s] of staged) {
      if (!s.png) {
        skipped++;
        continue;
      }
      const img = decodePng(s.png); // validates the image
      let meta = s.meta;
      if (!meta || meta.id !== id || typeof meta.created_at !== 'string') {
        meta = blankMeta(id, name, img.w, img.h, 'imported');
      }
      meta = { ...blankMeta(id, name, img.w, img.h, meta.source ?? 'imported'), ...meta, project: name };
      await this.saveAsset(img, meta, true);
      imported++;
    }
    await this.ensureProject(name);
    return { project: name, imported, skipped };
  }
}

export function blankMeta(id: string, project: string, w: number, h: number, source: AssetMeta['source']): AssetMeta {
  return {
    format_version: FORMAT_VERSION, id, name: id, project, file: `assets/${id}.png`, width: w, height: h,
    asset_type: null, source, created_at: nowIso(), updated_at: null, prompt: null, seed: null, engine: null,
    pipeline_version: null, request: null as unknown as AssetMeta['request'], validation: null, palette: [], frames: 1,
    frame_width: null, frame_height: null, parent_id: null, tags: [], job_id: null, timings: {},
  };
}

export { newId };

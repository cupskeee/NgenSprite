// Browser model cache: OPFS (preferred) or Cache API, resumable HTTP Range downloads, SHA-256
// verification, storage preflight and corrupt-file rejection. Downloads happen only on an explicit
// user request (installEngine).
import type { BrowserEngineManifest, BrowserModelFile } from './manifest';
import { Sha256 } from './util';

export type Backend = 'opfs' | 'cache';
const CHUNK = 32 * 1024 * 1024; // Cache API chunk size
const CACHE_NAME = 'ngensprite-models-v1';

export class DownloadError extends Error {
  constructor(public code: string, message: string, public retryable = false) {
    super(message);
  }
}

export interface Progress {
  done: number;
  total: number;
  file: string;
}

async function opfsAvailable(): Promise<boolean> {
  // Unique probe name per call: the page and the jobs worker open the store concurrently, and a
  // shared probe directory let one context delete it under the other, which then wrongly picked
  // the Cache API backend and reported installed files as missing.
  const probe = `.probe-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  let root: FileSystemDirectoryHandle | null = null;
  try {
    if (!navigator.storage?.getDirectory) return false;
    root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle(probe, { create: true });
    const f = await d.getFileHandle('x', { create: true });
    const w = await (f as FileSystemFileHandle & { createWritable?: () => Promise<FileSystemWritableFileStream> }).createWritable?.();
    if (!w) return false;
    await w.close();
    return true;
  } catch {
    return false;
  } finally {
    await root?.removeEntry(probe, { recursive: true }).catch(() => undefined);
  }
}

async function opfsMarkerExists(key: string): Promise<boolean> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle('models')).getDirectoryHandle(key);
    await dir.getFileHandle('installed.json');
    return true;
  } catch {
    return false;
  }
}

async function cacheMarkerExists(url: string): Promise<boolean> {
  try {
    return typeof caches !== 'undefined' && !!(await (await caches.open(CACHE_NAME)).match(url));
  } catch {
    return false;
  }
}

export class ModelStore {
  private constructor(readonly m: BrowserEngineManifest, readonly backend: Backend) {}

  /** Use the backend an existing install lives in; probe only when nothing is installed yet. */
  static async open(m: BrowserEngineManifest): Promise<ModelStore> {
    const key = `${m.id}-${m.version}`;
    if (typeof navigator !== 'undefined' && 'storage' in navigator && (await opfsMarkerExists(key))) {
      return new ModelStore(m, 'opfs');
    }
    if (await cacheMarkerExists(`https://ngensprite.local/models/${key}/installed.json#0`)) {
      return new ModelStore(m, 'cache');
    }
    return new ModelStore(m, (await opfsAvailable()) ? 'opfs' : 'cache');
  }

  private get key(): string {
    return `${this.m.id}-${this.m.version}`;
  }

  url(f: BrowserModelFile, endpoint = 'https://huggingface.co'): string {
    return `${endpoint.replace(/\/$/, '')}/${this.m.repo}/resolve/${this.m.revision}/${f.path}`;
  }

  // ------------------------------------------------------------------ OPFS helpers
  private async dir(create = true): Promise<FileSystemDirectoryHandle> {
    const root = await navigator.storage.getDirectory();
    const models = await root.getDirectoryHandle('models', { create });
    return models.getDirectoryHandle(this.key, { create });
  }

  private static fname(path: string): string {
    return path.replace(/\//g, '__');
  }

  private async opfsFile(path: string): Promise<File | null> {
    try {
      const h = await (await this.dir(false)).getFileHandle(ModelStore.fname(path));
      return await h.getFile();
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ state
  async marker(): Promise<{ installed_at: string; files: string[] } | null> {
    try {
      if (this.backend === 'opfs') {
        const f = await this.opfsFile('installed.json');
        return f ? JSON.parse(await f.text()) : null;
      }
      const r = await (await caches.open(CACHE_NAME)).match(this.cacheUrl('installed.json', 0));
      return r ? await r.json() : null;
    } catch {
      return null;
    }
  }

  async isInstalled(): Promise<boolean> {
    const mk = await this.marker();
    return !!mk && this.m.files.every((f) => mk.files.includes(f.sha256));
  }

  async bytesPresent(f: BrowserModelFile): Promise<number> {
    if (this.backend === 'opfs') return (await this.opfsFile(f.path))?.size ?? 0;
    const cache = await caches.open(CACHE_NAME);
    let n = 0;
    for (let i = 0; i * CHUNK < f.size; i++) {
      const r = await cache.match(this.cacheUrl(f.path, i));
      if (!r) break;
      n += Number(r.headers.get('content-length') ?? (await r.clone().arrayBuffer()).byteLength);
    }
    return n;
  }

  private cacheUrl(path: string, i: number): string {
    return `https://ngensprite.local/models/${this.key}/${path}#${i}`;
  }

  /** Read a verified model file as a Blob (OPFS File, or concatenated cache chunks). */
  async getFile(path: string): Promise<Blob> {
    const f = this.m.files.find((x) => x.path === path);
    if (!f) throw new Error(`unknown model file ${path}`);
    if (this.backend === 'opfs') {
      const file = await this.opfsFile(path);
      if (!file || file.size !== f.size) throw new DownloadError('not_installed', `${path} missing; reinstall the engine`);
      return file;
    }
    const cache = await caches.open(CACHE_NAME);
    const parts: Blob[] = [];
    for (let i = 0; i * CHUNK < f.size; i++) {
      const r = await cache.match(this.cacheUrl(path, i));
      if (!r) throw new DownloadError('not_installed', `${path} missing (browser cache evicted?); reinstall the engine`);
      parts.push(await r.blob());
    }
    return new Blob(parts);
  }

  // ------------------------------------------------------------------ install
  async preflight(): Promise<{ needed: number; available: number | null }> {
    let needed = 0;
    for (const f of this.m.files) needed += f.size - Math.min(f.size, await this.bytesPresent(f));
    const est = await navigator.storage?.estimate?.();
    const available = est && est.quota !== undefined ? est.quota - (est.usage ?? 0) : null;
    if (available !== null && available < needed * 1.05) {
      throw new DownloadError('insufficient_storage',
        `needs ${(needed / 1e9).toFixed(2)} GB of browser storage, ${(available / 1e9).toFixed(2)} GB available`);
    }
    return { needed, available };
  }

  async install(onProgress: (p: Progress) => void, cancelled: () => boolean, endpoint?: string): Promise<void> {
    await this.preflight();
    try {
      await navigator.storage?.persist?.();
    } catch {
      // persistence is best-effort
    }
    const total = this.m.files.reduce((a, f) => a + f.size, 0);
    let before = 0;
    const verified: string[] = [];
    for (const f of this.m.files) {
      for (let attempt = 0; ; attempt++) {
        await this.download(f, (n) => onProgress({ done: before + n, total, file: f.path }), cancelled, endpoint);
        const sha = await this.hashFile(f);
        if (sha === f.sha256) break;
        await this.deleteFile(f.path); // corrupt: reject and redownload once
        if (attempt >= 1) throw new DownloadError('corrupt_package', `integrity check failed for ${f.path} (sha256 mismatch)`);
      }
      verified.push(f.sha256);
      before += f.size;
      onProgress({ done: before, total, file: f.path });
    }
    await this.writeMarker({ installed_at: new Date().toISOString(), files: verified });
  }

  private async download(f: BrowserModelFile, onBytes: (n: number) => void, cancelled: () => boolean, endpoint?: string): Promise<void> {
    let have = await this.bytesPresent(f);
    if (have > f.size) {
      await this.deleteFile(f.path);
      have = 0;
    }
    onBytes(have);
    if (have === f.size) return;
    const ctrl = new AbortController();
    const timer = setInterval(() => cancelled() && ctrl.abort(), 250);
    try {
      let resp: Response;
      try {
        resp = await fetch(this.url(f, endpoint), { headers: have ? { Range: `bytes=${have}-` } : {}, signal: ctrl.signal, cache: 'no-store' });
      } catch (e) {
        if (cancelled()) throw new DownloadError('cancelled', 'cancelled');
        throw new DownloadError('download_interrupted', `${f.path}: ${(e as Error).message} (partial download kept)`, true);
      }
      if (have && resp.status === 200) {
        await this.deleteFile(f.path); // server ignored Range
        have = 0;
      } else if (!resp.ok) {
        throw new DownloadError('download_failed', `HTTP ${resp.status} for ${f.path}`, resp.status >= 500 || resp.status === 429);
      }
      if (!resp.body) throw new DownloadError('download_failed', 'empty response body');
      const reader = resp.body.getReader();
      if (this.backend === 'opfs') {
        const h = await (await this.dir()).getFileHandle(ModelStore.fname(f.path), { create: true });
        const w = await h.createWritable({ keepExistingData: true });
        await w.seek(have);
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (have + value.length > f.size) throw new DownloadError('corrupt_package', `${f.path} larger than manifest size`);
            await w.write(value as BufferSource);
            have += value.length;
            onBytes(have);
          }
        } finally {
          await w.close(); // commits what was written so far (resume point)
        }
      } else {
        const cache = await caches.open(CACHE_NAME);
        let idx = Math.floor(have / CHUNK);
        let buf = new Uint8Array(CHUNK);
        let fill = 0;
        const flush = async () => {
          if (!fill) return;
          await cache.put(this.cacheUrl(f.path, idx), new Response(buf.slice(0, fill), { headers: { 'content-length': String(fill) } }));
          idx++;
          fill = 0;
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          let off = 0;
          while (off < value.length) {
            const take = Math.min(CHUNK - fill, value.length - off);
            buf.set(value.subarray(off, off + take), fill);
            fill += take;
            off += take;
            have += take;
            if (fill === CHUNK) await flush();
          }
          onBytes(have);
        }
        await flush();
        buf = new Uint8Array(0);
      }
    } catch (e) {
      if (cancelled()) throw new DownloadError('cancelled', 'cancelled');
      if (e instanceof DownloadError) throw e;
      throw new DownloadError('download_interrupted', `${f.path}: ${(e as Error).message} (partial download kept)`, true);
    } finally {
      clearInterval(timer);
    }
    if (have !== f.size) throw new DownloadError('download_interrupted', `${f.path}: incomplete (${have}/${f.size} bytes)`, true);
  }

  async hashFile(f: BrowserModelFile): Promise<string> {
    const blob = await this.getFile(f.path).catch(() => null);
    if (!blob) return '';
    const h = new Sha256();
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      h.update(value);
    }
    return h.hex();
  }

  private async deleteFile(path: string): Promise<void> {
    if (this.backend === 'opfs') {
      try {
        await (await this.dir()).removeEntry(ModelStore.fname(path));
      } catch {
        // absent
      }
      return;
    }
    const cache = await caches.open(CACHE_NAME);
    for (const req of await cache.keys()) if (req.url.startsWith(this.cacheUrl(path, 0).replace(/#0$/, '#'))) await cache.delete(req);
  }

  private async writeMarker(m: object): Promise<void> {
    const body = JSON.stringify(m);
    if (this.backend === 'opfs') {
      const h = await (await this.dir()).getFileHandle(ModelStore.fname('installed.json'), { create: true });
      const w = await h.createWritable();
      await w.write(body);
      await w.close();
    } else {
      await (await caches.open(CACHE_NAME)).put(this.cacheUrl('installed.json', 0), new Response(body));
    }
  }

  async verify(deep: boolean): Promise<string[]> {
    if (!(await this.marker())) return ['not installed'];
    const problems: string[] = [];
    for (const f of this.m.files) {
      const n = await this.bytesPresent(f);
      if (n !== f.size) problems.push(`missing or truncated ${f.path}`);
      else if (deep && (await this.hashFile(f)) !== f.sha256) problems.push(`checksum mismatch ${f.path}`);
    }
    return problems;
  }

  async remove(): Promise<void> {
    if (this.backend === 'opfs') {
      try {
        const root = await navigator.storage.getDirectory();
        await (await root.getDirectoryHandle('models')).removeEntry(this.key, { recursive: true });
      } catch {
        // nothing installed
      }
      return;
    }
    const cache = await caches.open(CACHE_NAME);
    for (const req of await cache.keys()) if (req.url.includes(`/models/${this.key}/`)) await cache.delete(req);
  }
}

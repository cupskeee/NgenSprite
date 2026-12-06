import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Capabilities, GenerateRequest, Job, Runtime } from '../runtime/types';
import { errorMessage } from './util';

interface Toast {
  id: number;
  kind: 'info' | 'error' | 'ok';
  text: string;
}

/** A generation waiting for an engine download to finish; submitted automatically afterwards. */
export interface PendingGenerate {
  installJobId: string;
  engineId: string;
  request: Partial<GenerateRequest>;
}

const SESSION_KEY = 'ngensprite.results';
const PENDING_KEY = 'ngensprite.pending';
function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function persist(key: string, v: unknown): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage full or disabled: state just won't survive a reload */
  }
}

interface Ctx {
  rt: Runtime;
  caps: Capabilities | null;
  refreshCaps: () => Promise<void>;
  jobs: Record<string, Job>;
  trackJob: (j: Job) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  toasts: Toast[];
  dismiss: (id: number) => void;
  /** Bumped whenever assets change so lists refresh. */
  assetVersion: number;
  bumpAssets: () => void;
  openInEditor: (assetId: string | null) => void;
  editorAsset: string | null;
  referenceIds: string[];
  setReferenceIds: (ids: string[]) => void;
  /** Generation jobs shown on the Generate page, newest first; kept across reloads. */
  results: string[];
  addResult: (jobId: string) => void;
  removeResult: (jobId: string) => void;
  pending: PendingGenerate | null;
  setPending: (p: PendingGenerate | null) => void;
}

const C = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error('useApp outside provider');
  return c;
}

export function AppProvider({ rt, children }: { rt: Runtime; children: ReactNode }) {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [assetVersion, setAssetVersion] = useState(0);
  const [editorAsset, setEditorAsset] = useState<string | null>(null);
  const [referenceIds, setReferenceIds] = useState<string[]>([]);
  const nextId = useRef(1);
  const [results, setResults] = useState<string[]>(() => load<string[]>(SESSION_KEY, []));
  const [pending, setPendingState] = useState<PendingGenerate | null>(() => load<PendingGenerate | null>(PENDING_KEY, null));
  const addResult = useCallback((id: string) => setResults((r) => [id, ...r.filter((x) => x !== id)].slice(0, 20)), []);
  const removeResult = useCallback((id: string) => setResults((r) => r.filter((x) => x !== id)), []);
  const setPending = useCallback((p: PendingGenerate | null) => setPendingState(p), []);
  useEffect(() => persist(SESSION_KEY, results), [results]);
  useEffect(() => persist(PENDING_KEY, pending), [pending]);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = nextId.current++;
    setToasts((t) => [...t.slice(-4), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 9000 : 4500);
  }, []);

  const refreshCaps = useCallback(async () => {
    try {
      setCaps(await rt.capabilities());
    } catch (e) {
      toast(`Could not load capabilities: ${errorMessage(e)}`, 'error');
    }
  }, [rt, toast]);

  const trackJob = useCallback((j: Job) => setJobs((m) => ({ ...m, [j.id]: { ...m[j.id], ...j } })), []);

  // Load result jobs that are not among the most recent ones listed at start-up.
  useEffect(() => {
    for (const id of results) {
      if (!jobs[id]) rt.getJob(id).then((j) => setJobs((m) => ({ ...m, [j.id]: { ...j, ...m[j.id] } }))).catch(() => setResults((r) => r.filter((x) => x !== id)));
    }
  }, [rt, results.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  // Submit a generation that was waiting for its engine download.
  const pendingInstall = pending ? jobs[pending.installJobId] : undefined;
  useEffect(() => {
    if (!pending || !pendingInstall) return;
    if (pendingInstall.status === 'succeeded') {
      const req = pending.request;
      setPendingState(null);
      void (async () => {
        try {
          const acc = await rt.generate(req);
          const j = await rt.getJob(acc.job_id);
          setJobs((m) => ({ ...m, [j.id]: { ...m[j.id], ...j } }));
          addResult(acc.job_id);
          void refreshCaps();
        } catch (e) {
          toast(`The download finished, but generating failed: ${errorMessage(e)}`, 'error');
        }
      })();
    } else if (pendingInstall.status === 'failed' || pendingInstall.status === 'cancelled') {
      setPendingState(null);
      if (pendingInstall.status === 'failed') toast('The model download failed, so your AI sprite was not generated. Try the download again from Generate or Engines.', 'error');
    }
  }, [pending, pendingInstall?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void refreshCaps();
    rt.listJobs(30).then((list) => setJobs(Object.fromEntries(list.map((j) => [j.id, j])))).catch(() => undefined);
    const off = rt.subscribe((j) => {
      setJobs((m) => {
        const prev = m[j.id];
        if (prev && prev.status !== 'succeeded' && j.status === 'succeeded') {
          setAssetVersion((v) => v + 1);
          if (j.kind === 'install' || j.kind === 'benchmark') void refreshCaps();
        }
        if (!prev && j.status === 'succeeded') setAssetVersion((v) => v + 1);
        return { ...m, [j.id]: { ...prev, ...j } };
      });
    });
    return off;
  }, [rt, refreshCaps]);

  const value = useMemo<Ctx>(
    () => ({
      rt, caps, refreshCaps, jobs, trackJob, toast, toasts,
      dismiss: (id) => setToasts((t) => t.filter((x) => x.id !== id)),
      assetVersion, bumpAssets: () => setAssetVersion((v) => v + 1),
      openInEditor: (id) => {
        setEditorAsset(id);
        window.location.hash = '#/editor';
      },
      editorAsset, referenceIds, setReferenceIds,
      results, addResult, removeResult, pending, setPending,
    }),
    [rt, caps, refreshCaps, jobs, trackJob, toast, toasts, assetVersion, editorAsset, referenceIds, results, addResult, removeResult, pending, setPending],
  );
  return <C.Provider value={value}>{children}</C.Provider>;
}

export function useHashRoute(): string {
  const [h, setH] = useState(() => window.location.hash.replace(/^#\/?/, '').split('?')[0] || '');
  useEffect(() => {
    const on = () => setH(window.location.hash.replace(/^#\/?/, '').split('?')[0] || '');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return h;
}

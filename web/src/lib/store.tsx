import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Capabilities, Job, Runtime } from '../runtime/types';
import { errorMessage } from './util';

interface Toast {
  id: number;
  kind: 'info' | 'error' | 'ok';
  text: string;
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
    }),
    [rt, caps, refreshCaps, jobs, trackJob, toast, toasts, assetVersion, editorAsset, referenceIds],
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

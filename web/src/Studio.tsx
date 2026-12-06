import { lazy, Suspense, useEffect, useRef } from 'react';
import type { Job } from './runtime/types';
import { formatBytes, formatSeconds } from './lib/util';
import { useApp, useHashRoute } from './lib/store';
import { cx } from './lib/util';
import { GeneratePage } from './pages/Generate';
import { AssetsPage } from './pages/Assets';
import { EnginesPage } from './pages/Engines';
import { JobsPage } from './pages/Jobs';
import { SettingsPage } from './pages/Settings';
import { ConvertPage } from './pages/Convert';

const EditorPage = lazy(() => import('./editor/Editor'));

const NAV = [
  { id: 'generate', label: 'Generate', key: 'G' },
  { id: 'convert', label: 'Convert', key: 'C' },
  { id: 'assets', label: 'Assets', key: 'A' },
  { id: 'editor', label: 'Editor', key: 'E' },
  { id: 'engines', label: 'Engines', key: 'H' },
  { id: 'jobs', label: 'Jobs', key: 'J' },
  { id: 'settings', label: 'Settings', key: 'S' },
];

export function Studio({ onExitBrowser }: { onExitBrowser: () => void }) {
  const route = useHashRoute() || 'generate';
  const { rt, caps, toasts, dismiss, jobs } = useApp();
  const active = Object.values(jobs).filter((j) => j.status === 'running' || j.status === 'queued').length;
  const page = route.split('/')[0];
  const install = Object.values(jobs).find((j) => j.kind === 'install' && (j.status === 'running' || j.status === 'queued'));
  const inBrowserWork = rt.kind === 'browser' && Object.values(jobs).some((j) => (j.status === 'running' || j.status === 'queued') && j.kind !== 'convert');
  // Closing the tab stops in-browser downloads and inference; ask first.
  useEffect(() => {
    if (!inBrowserWork) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [inBrowserWork]);
  return (
    <div className="studio">
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="topbar">
        <div className="brand" aria-label="NgenSprite">
          <span className="brand-mark" aria-hidden />
          <span>NgenSprite</span>
        </div>
        <nav className="nav" aria-label="Studio sections">
          {NAV.map((n) => (
            <a key={n.id} href={`#/${n.id}`} className={cx('nav-item', page === n.id && 'active')} aria-current={page === n.id ? 'page' : undefined}>
              {n.label}
              {n.id === 'jobs' && active > 0 && <span className="pill" aria-label={`${active} active jobs`}>{active}</span>}
            </a>
          ))}
        </nav>
        {install && <DownloadPill job={install} total={caps?.engines.find((e) => e.id === install.engine)?.download_size ?? 0} />}
        <div className="runtime-badge" title={rt.kind === 'native' ? 'Native engine (local or self-hosted)' : 'Running entirely in this browser'}>
          <span className={cx('dot', rt.kind)} aria-hidden />
          {rt.kind === 'native' ? (caps?.deployment === 'self-hosted' ? 'Self-hosted engine' : 'Local engine') : 'Browser (no engine)'}
          {rt.kind === 'browser' && (
            <button className="link small" onClick={onExitBrowser}>switch</button>
          )}
        </div>
      </header>
      <main id="main" className="page" tabIndex={-1}>
        {page === 'generate' && <GeneratePage />}
        {page === 'convert' && <ConvertPage />}
        {page === 'assets' && <AssetsPage />}
        {page === 'editor' && (
          <Suspense fallback={<div className="muted">Loading editor…</div>}>
            <EditorPage />
          </Suspense>
        )}
        {page === 'engines' && <EnginesPage />}
        {page === 'jobs' && <JobsPage />}
        {page === 'settings' && <SettingsPage />}
        {!NAV.some((n) => n.id === page) && <p>Unknown page. <a href="#/generate">Go to Generate</a></p>}
      </main>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx('toast', t.kind)}>
            <span>{t.text}</span>
            <button className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Download progress visible on every page, with speed and time left measured from progress updates. */
function DownloadPill({ job, total }: { job: Job; total: number }) {
  const samples = useRef<{ t: number; p: number }[]>([]);
  const p = job.progress ?? 0;
  const now = Date.now();
  const s = samples.current;
  if (!s.length || s[s.length - 1].p !== p) s.push({ t: now, p });
  while (s.length > 2 && now - s[0].t > 20_000) s.shift();
  const first = s[0];
  const rate = s.length > 1 && now > first.t ? (p - first.p) / ((now - first.t) / 1000) : 0; // fraction per second
  const left = rate > 0 ? (0.95 - Math.min(p, 0.95)) / rate : null;
  const speed = rate > 0 && total ? `${formatBytes((rate * total) / 0.95)}/s` : null;
  return (
    <a className="download-pill" href="#/engines" title="Model download: see Engines">
      <span className="download-bar" style={{ width: `${Math.round(p * 100)}%` }} aria-hidden />
      <span>{job.status === 'queued' ? 'Download waiting' : `AI model ${Math.round(p * 100)}%`}{speed ? ` · ${speed}` : ''}{left !== null && left > 1 ? ` · ${formatSeconds(left)} left` : ''}</span>
    </a>
  );
}

import { lazy, Suspense } from 'react';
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

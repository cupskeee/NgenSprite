import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { AppProvider } from './lib/store';
import { Landing } from './pages/Landing';
import { Connect } from './pages/Connect';
import { Studio } from './Studio';
import { engineHealth, isAuthenticated, login, NativeRuntime } from './runtime/native';
import type { Runtime } from './runtime/types';
import { errorMessage } from './lib/util';

type Boot =
  | { state: 'loading' }
  | { state: 'landing'; engine: boolean }
  | { state: 'connect' }
  | { state: 'studio'; rt: Runtime }
  | { state: 'error'; message: string };

const MODE_KEY = 'ngensprite.mode';

async function startBrowser(): Promise<Runtime> {
  const mod = await import('./runtime/browser');
  return mod.createBrowserRuntime();
}

function Root() {
  const [boot, setBoot] = useState<Boot>({ state: 'loading' });

  const enterBrowser = async () => {
    setBoot({ state: 'loading' });
    try {
      localStorage.setItem(MODE_KEY, 'browser');
      setBoot({ state: 'studio', rt: await startBrowser() });
      if (!window.location.hash || window.location.hash === '#/') window.location.hash = '#/generate';
    } catch (e) {
      setBoot({ state: 'error', message: `Browser runtime failed to start: ${errorMessage(e)}` });
    }
  };

  useEffect(() => {
    (async () => {
      const frag = new URLSearchParams(window.location.hash.replace(/^#\/?/, ''));
      const token = frag.get('token');
      const native = await engineHealth();
      if (native) {
        if (token) {
          const ok = await login(token);
          history.replaceState(null, '', window.location.pathname + '#/generate');
          if (!ok) return setBoot({ state: 'connect' });
        }
        if (await isAuthenticated()) {
          localStorage.removeItem(MODE_KEY);
          if (!window.location.hash || window.location.hash === '#/') window.location.hash = '#/generate';
          return setBoot({ state: 'studio', rt: new NativeRuntime() });
        }
        if (localStorage.getItem(MODE_KEY) === 'browser') return enterBrowser();
        return setBoot({ state: 'connect' });
      }
      if (localStorage.getItem(MODE_KEY) === 'browser') return enterBrowser();
      setBoot({ state: 'landing', engine: false });
    })().catch((e) => setBoot({ state: 'error', message: errorMessage(e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (boot.state === 'loading') return <div className="boot"><div className="boot-sprite" aria-hidden />Loading studio…</div>;
  if (boot.state === 'error') return <div className="boot error" role="alert">{boot.message}</div>;
  if (boot.state === 'landing') return <Landing onBrowser={enterBrowser} />;
  if (boot.state === 'connect') return <Connect onConnected={() => window.location.reload()} onBrowser={enterBrowser} />;
  return (
    <AppProvider rt={boot.rt}>
      <Studio onExitBrowser={() => { localStorage.removeItem(MODE_KEY); window.location.hash = ''; window.location.reload(); }} />
    </AppProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

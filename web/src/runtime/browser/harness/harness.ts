// Exposes the real BrowserRuntime on window for automated end-to-end verification (Playwright).
import { createBrowserRuntime } from '../index';

declare global {
  interface Window {
    ngRuntime?: Awaited<ReturnType<typeof createBrowserRuntime>>;
    ngReady?: Promise<void>;
    ngWait?: (id: string, timeoutMs?: number) => Promise<unknown>;
  }
}

window.ngReady = (async () => {
  const rt = await createBrowserRuntime();
  window.ngRuntime = rt;
  window.ngWait = async (id: string, timeoutMs = 3_600_000) => {
    const t0 = Date.now();
    for (;;) {
      const j = await rt.getJob(id);
      if (['succeeded', 'failed', 'cancelled'].includes(j.status)) return j;
      if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${id}: ${j.status} ${j.stage}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  (document.getElementById('log') as HTMLElement).textContent = 'ready';
})();

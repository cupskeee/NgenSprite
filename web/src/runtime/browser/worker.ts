/// <reference lib="webworker" />
// Dedicated inference worker for the browser runtime: owns the job queue and model sessions
// (one inference worker per device, like the native engine).
import { JobRunner } from './jobs';
import { Store } from './store';

export interface WorkerRequest {
  id: number;
  op: 'generate' | 'convert' | 'install' | 'benchmark' | 'cancel' | 'getJob' | 'removeEngine' | 'verifyEngine' | 'status';
  args: unknown[];
}

export type WorkerMessage =
  | { type: 'reply'; id: number; ok: true; result: unknown }
  | { type: 'reply'; id: number; ok: false; error: { code: string; message: string; status?: number; alternatives?: string[] } }
  | { type: 'job'; job: unknown }
  | { type: 'ready' };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let runnerP: Promise<JobRunner> | null = null;
let busy: string | null = null;

function runner(): Promise<JobRunner> {
  if (!runnerP) {
    runnerP = (async () => {
      const store = await Store.open();
      const r = new JobRunner(store, (job) => {
        busy = job.status === 'running' ? job.id : busy === job.id ? null : busy;
        scope.postMessage({ type: 'job', job } satisfies WorkerMessage);
      });
      await r.recover();
      return r;
    })();
  }
  return runnerP;
}

scope.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { id, op, args } = ev.data;
  try {
    const r = await runner();
    let result: unknown;
    switch (op) {
      case 'generate':
        result = await r.submitGenerate(args[0] as never);
        break;
      case 'convert':
        result = await r.submitConvert(args[0] as never);
        break;
      case 'install':
        result = await r.submitInstall(args[0] as string, args[1] !== false);
        break;
      case 'benchmark':
        result = await r.submitBenchmark(args[0] as string);
        break;
      case 'cancel':
        result = await r.cancel(args[0] as string);
        break;
      case 'getJob':
        result = await r.getJob(args[0] as string);
        break;
      case 'removeEngine':
        result = await r.removeEngine(args[0] as string);
        break;
      case 'verifyEngine':
        result = await r.verifyEngine(args[0] as string, args[1] as boolean);
        break;
      case 'status':
        result = { busy_job: busy };
        break;
    }
    scope.postMessage({ type: 'reply', id, ok: true, result } satisfies WorkerMessage);
  } catch (e) {
    const err = e as { code?: string; message?: string; status?: number; alternatives?: string[] };
    scope.postMessage({ type: 'reply', id, ok: false, error: { code: err.code ?? 'internal_error', message: String(err.message ?? e), status: err.status, alternatives: err.alternatives } } satisfies WorkerMessage);
  }
};

const onCrash = (msg: string) => {
  void runner().then((r) => r.failRunning(msg));
};
scope.addEventListener('error', (ev) => {
  ev.preventDefault();
  onCrash(ev.message || 'uncaught error');
});
scope.addEventListener('unhandledrejection', (ev) => {
  ev.preventDefault();
  onCrash(String((ev.reason as Error)?.message ?? ev.reason));
});

void runner().then(() => scope.postMessage({ type: 'ready' } satisfies WorkerMessage));

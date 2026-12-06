import { useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { errorMessage, formatBytes, formatSeconds } from '../lib/util';
import { JobLine, Modal, StatusBadge } from '../components/common';
import { deviceLabel } from '../lib/ai';
import type { EngineSummary, HardwareReport } from '../runtime/types';

const PROFILE_TEXT: Record<string, string> = {
  low: 'Lightweight sprites and procedural assets',
  medium: 'General sprite generation on constrained hardware',
  high: 'Higher-quality sprites and environments',
  'extra-high': 'Advanced generation and reference editing',
  max: 'Advanced multi-engine workflows',
};

export function EnginesPage() {
  const { rt, caps, refreshCaps, toast, trackJob, jobs } = useApp();
  const [hw, setHw] = useState<HardwareReport | null>(null);
  const [confirm, setConfirm] = useState<EngineSummary | null>(null);
  const [detecting, setDetecting] = useState(false);

  const detect = async (refresh = false) => {
    setDetecting(true);
    try {
      setHw(await rt.hardware(refresh));
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setDetecting(false);
    }
  };
  useEffect(() => { void detect(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<{ job_id: string }>, msg: string) => {
    try {
      const acc = await fn();
      trackJob(await rt.getJob(acc.job_id));
      toast(msg, 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const interrupted = (id: string) => Object.values(jobs).filter((j) => j.engine === id && j.kind === 'install').sort((a, b) => b.created_at.localeCompare(a.created_at)).find((j, i) => i === 0 && j.status === 'failed');
  const activeFor = (id: string) => Object.values(jobs).find((j) => j.engine === id && (j.kind === 'install' || j.kind === 'benchmark') && (j.status === 'running' || j.status === 'queued'));
  const profilePref = (caps?.preferences?.profile as string | null) ?? null;

  return (
    <div className="engines-page">
      <section className="panel">
        <h1>Engines</h1>
        <p className="small muted">{rt.kind === 'browser' ? 'Procedural generation is built in. AI engines download once to this browser, only when you ask.' : 'Engines are qualified by benchmarks on this machine before automatic routing uses them.'}</p>
        <div className="engine-list">
          {(caps?.engines ?? []).map((e) => {
            const q = e.qualification;
            const active = activeFor(e.id);
            return (
              <article key={e.id} className={`engine-card ${e.status}`}>
                <div className="row wrap gap-s">
                  <h3>{e.name}</h3>
                  <span className="badge neutral">{e.qualification_class}</span>
                  {e.status === 'deferred' ? <StatusBadge status="unavailable" /> : !q && e.download_size === 0 ? <span className="badge ok">built in</span> : <StatusBadge status={q?.status ?? 'untested'} />}
                  {e.installed && e.download_size > 0 && <span className="badge ok">installed</span>}
                </div>
                <p className="small">{e.role}</p>
                {e.status === 'active' && (
                  <dl className="kv small">
                    <dt>Download</dt><dd>{e.download_size ? formatBytes(e.download_size) : 'built in'}</dd>
                    <dt>Compatibility</dt><dd>{e.compatibility.compatible ? `compatible${e.compatibility.device ? ` · ${e.compatibility.device} · ${e.compatibility.variant}` : ''}` : e.compatibility.reasons.join('; ')}</dd>
                    {e.compatibility.required_memory_mb > 0 && <><dt>Memory</dt><dd>~{formatBytes(e.compatibility.required_memory_mb * 1024 * 1024)} needed{e.compatibility.available_memory_mb ? ` · ${formatBytes(e.compatibility.available_memory_mb * 1024 * 1024)} usable` : ''}</dd></>}
                    {q && <><dt>Speed</dt><dd>{formatSeconds(q.seconds_per_image)} per image on {deviceLabel(q.device)}{q.variant ? ` (${q.variant})` : ''}{q.load_seconds ? ` · loads in ${formatSeconds(q.load_seconds)}` : ''}{q.peak_memory_bytes ? ` · peak ${formatBytes(q.peak_memory_bytes)}` : ''}{q.technical_pass_rate !== null ? ` · ${Math.round(q.technical_pass_rate * 100)}% valid outputs` : ''}</dd></>}
                    {q?.error && <><dt>Error</dt><dd className="error-text">{q.error}</dd></>}
                    <dt>Sizes</dt><dd>{e.resolutions.sizes?.length ? e.resolutions.sizes.join(', ') : `${e.resolutions.min}–${e.resolutions.max}`} px</dd>
                  </dl>
                )}
                <details className="small"><summary>Licences and limitations</summary>
                  <ul>{e.licenses.map((l) => <li key={l.component}>{l.component}: <strong>{l.license}</strong>{l.open_source ? '' : ' (not OSI open source)'}{l.restrictions ? ` — ${l.restrictions}` : ''}{l.url?.startsWith('http') && <> · <a href={l.url} target="_blank" rel="noopener noreferrer">source</a></>}</li>)}</ul>
                  <ul>{e.known_limitations.map((k, i) => <li key={i}>{k}</li>)}</ul>
                </details>
                {active && <JobLine job={active} onCancel={() => rt.cancelJob(active.id)} title={<strong className="small">{active.kind === 'install' ? 'Downloading' : 'Measuring speed'}</strong>} />}
                {!active && interrupted(e.id) && !e.installed && <JobLine job={interrupted(e.id)!} title={<strong className="small">Download stopped</strong>} />}
                {e.status === 'active' && (
                  <div className="row wrap gap-s">
                    {!e.installed && e.download_size > 0 && !active && <button className="btn small primary" disabled={caps?.offline} onClick={() => setConfirm(e)}>{interrupted(e.id) ? 'Resume download…' : 'Install…'}</button>}
                    {e.installed && <button className="btn small" disabled={!!active} onClick={() => run(() => rt.benchmarkEngine(e.id), `Measuring ${e.name}`)} title="Time a few test sprites on this device">Benchmark</button>}
                    {e.installed && e.download_size > 0 && <button className="btn small ghost" disabled={!!active} onClick={async () => { const r = await rt.verifyEngine(e.id, true); toast(r.ok ? 'Integrity verified (SHA-256)' : r.problems.join('; '), r.ok ? 'ok' : 'error'); }}>Verify</button>}
                    {e.installed && e.download_size > 0 && <button className="btn small danger" disabled={!!active} onClick={async () => { if (!window.confirm(`Remove ${e.name} and free ${formatBytes(e.download_size)}?`)) return; try { await rt.removeEngine(e.id); toast('Removed', 'ok'); void refreshCaps(); } catch (err) { toast(errorMessage(err), 'error'); } }}>Remove</button>}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>
      <section className="panel">
        <div className="row"><h2>Hardware</h2><span className="spacer" /><button className="btn small" disabled={detecting} onClick={() => detect(true)}>{detecting ? 'Detecting…' : 'Re-detect'}</button></div>
        {hw ? <HardwareView hw={hw} /> : <p className="muted">Detecting…</p>}
      </section>
      <details className="panel" open={rt.kind === 'native'}>
        <summary><h2 className="inline">Generation profiles</h2></summary>
        <p className="small muted">Profiles come from engines that were benchmarked on this machine, not from hardware names. You can cap automatic routing at a lower profile.</p>
        <div className="profiles">
          {(caps?.profiles ?? []).map((p) => (
            <div key={p.profile} className={`profile-card ${p.state}${p.default ? ' default' : ''}`}>
              <div className="row"><strong>{p.profile}</strong><span className="spacer" /><StatusBadge status={p.state} /></div>
              <p className="small">{PROFILE_TEXT[p.profile]}</p>
              <p className="small muted">{p.engines.map((e) => `${e.engine_id}${e.installed ? '' : ' (not installed)'}: ${e.status}`).join(' · ') || 'no engines'}</p>
              {p.default && <span className="badge info">recommended for this machine</span>}
              <button className={`btn tiny ${profilePref === p.profile ? 'primary' : 'ghost'}`} onClick={async () => { await rt.setPreferences({ profile: profilePref === p.profile ? null : p.profile }); void refreshCaps(); }}>
                {profilePref === p.profile ? 'Routing capped here' : 'Cap routing here'}
              </button>
            </div>
          ))}
        </div>
      </details>
      {confirm && (
        <Modal title={`Install ${confirm.name}`} onClose={() => setConfirm(null)}>
          <p>This downloads <strong>{formatBytes(confirm.download_size)}</strong> from the upstream model repositories and checks every file against its pinned SHA-256. Finished files are kept if the download stops.</p>
          <p>Afterwards it measures its speed on this {rt.kind === 'browser' ? 'device' : 'machine'} by making a few test sprites{confirm.compatibility.warnings.some((w) => /slow|WebGPU unavailable/i.test(w)) ? ': on a CPU that takes about 5 minutes' : ''}. You can keep working meanwhile.</p>
          {confirm.compatibility.warnings.map((w) => <p key={w} className="small warn-text">{w}</p>)}
          {!confirm.compatibility.compatible && <p className="error-text">Compatibility warning: {confirm.compatibility.reasons.join('; ')}</p>}
          {confirm.compatibility.free_storage_bytes !== null && <p className="small">Storage available: {formatBytes(confirm.compatibility.free_storage_bytes)}{confirm.compatibility.free_storage_bytes < confirm.compatibility.download_bytes * 1.05 ? ` (not enough: needs ${formatBytes(confirm.compatibility.download_bytes * 1.05)})` : ''}</p>}
          <h3>Licences</h3>
          <ul>{confirm.licenses.map((l) => <li key={l.component}>{l.component}: <strong>{l.license}</strong>{!l.open_source && ' — not OSI open source'}{l.restrictions ? ` (${l.restrictions})` : ''}</li>)}</ul>
          <div className="row gap">
            <button className="btn primary" disabled={confirm.compatibility.free_storage_bytes !== null && confirm.compatibility.free_storage_bytes < confirm.compatibility.download_bytes * 1.05} onClick={() => { const id = confirm.id; setConfirm(null); void run(() => rt.installEngine(id), 'Download started'); }}>Accept licences and download</button>
            <button className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function HardwareView({ hw }: { hw: HardwareReport }) {
  const h = hw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (h.torch || h.cpu) {
    return (
      <div className="hw">
        <dl className="kv">
          <dt>System</dt><dd>{h.os?.system} {h.os?.release} · {h.os?.machine}</dd>
          <dt>CPU</dt><dd>{h.cpu?.brand} · {h.cpu?.physical_cores} cores</dd>
          <dt>Memory</dt><dd>{formatBytes(h.memory?.total_bytes)} ({formatBytes(h.memory?.available_bytes)} available)</dd>
          {Object.entries(h.storage ?? {}).map(([k, v]: [string, any]) => <span key={k} style={{ display: 'contents' }}><dt>Storage ({k})</dt><dd>{formatBytes(v.free_bytes)} free</dd></span>)}
          <dt>PyTorch</dt><dd>{h.torch?.installed ? h.torch.version : 'not installed (procedural only)'}</dd>
        </dl>
        {h.torch?.devices?.length > 0 && (
          <table className="table small">
            <thead><tr><th>Device</th><th>Name</th><th>Memory</th><th>Precisions</th><th>Init benchmark</th></tr></thead>
            <tbody>
              {h.torch.devices.map((d: any) => (
                <tr key={d.id}><td className="mono">{d.id}</td><td>{d.name}</td><td>{formatBytes(d.memory_total_bytes)}{d.unified_memory ? ' unified' : ''}</td><td>{d.precisions.join(', ')}</td><td>{d.bench?.ok ? `${d.bench.gflops} GFLOP/s` : <span className="error-text">{d.bench?.error ?? 'failed'}</span>}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
  }
  return (
    <details>
      <summary>Browser capabilities (measured)</summary>
      <pre className="json small">{JSON.stringify(hw, null, 2)}</pre>
    </details>
  );
}

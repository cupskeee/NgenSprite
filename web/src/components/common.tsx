import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useApp } from '../lib/store';
import type { AssetMeta, Job } from '../runtime/types';
import { cx, formatSeconds } from '../lib/util';
import { errorCopy, timeLeft } from '../lib/ai';

/** Native-resolution image shown with nearest-neighbour scaling over a transparency checkerboard. */
export function PixelImage({ assetId, alt, size = 128, scale = 'auto', version }: { assetId: string; alt: string; size?: number; scale?: number | 'auto'; version?: number }) {
  const { rt } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let revoke: string | null = null;
    rt.assetImageUrl(assetId, scale).then((u) => {
      if (!alive) return;
      if (u.startsWith('blob:')) revoke = u;
      setUrl(u);
    }).catch(() => setUrl(null));
    return () => {
      alive = false;
      // defer: an <img> may still be decoding this object URL during re-renders
      if (revoke) { const r = revoke; setTimeout(() => URL.revokeObjectURL(r), 30_000); }
    };
  }, [rt, assetId, scale, version]);
  return (
    <div className="pixel-frame checker" style={{ width: size, height: size }}>
      {url ? <img src={url} alt={alt} className="pixelated" draggable={false} /> : <span className="muted small">…</span>}
    </div>
  );
}

export function ValidationBadge({ meta }: { meta: AssetMeta }) {
  const v = meta.validation;
  if (!v) return <span className="badge neutral" title="Not validated (edited or imported)">unvalidated</span>;
  const warn = v.warnings?.length ?? 0;
  if (!v.compliant) return <span className="badge bad" title={v.warnings.join('\n')}>fails contract</span>;
  if (v.repaired) return <span className="badge warn" title={v.warnings.join('\n')}>repaired</span>;
  if (warn) return <span className="badge warn" title={v.warnings.join('\n')}>{warn} warning{warn > 1 ? 's' : ''}</span>;
  return <span className="badge ok" title="Passes the technical output contract">valid</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const cls = { verified: 'ok', succeeded: 'ok', recommended: 'ok', slow: 'warn', running: 'info', queued: 'neutral', untested: 'neutral', unverified: 'neutral', failed: 'bad', cancelled: 'neutral', unavailable: 'bad' }[status] ?? 'neutral';
  return <span className={cx('badge', cls)}>{status}</span>;
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label ?? 'progress'}>
      <div className="progress-fill" style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </div>
  );
}

/** Re-render every second while active (for elapsed/remaining time). */
export function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function JobError({ error }: { error: NonNullable<Job['error']> }) {
  const copy = errorCopy(error.code);
  if (!copy) return <div className="small error-text">{error.message}</div>;
  return (
    <div className="small error-text">
      {copy}
      <details className="error-detail"><summary>Details</summary><code>{error.code}: {error.message}</code></details>
    </div>
  );
}

export function JobLine({ job, onCancel, title }: { job: Job; onCancel?: () => void; title?: ReactNode }) {
  const active = job.status === 'running' || job.status === 'queued';
  const now = useTick(job.status === 'running');
  const dur = job.started_at && job.finished_at ? (Date.parse(job.finished_at) - Date.parse(job.started_at)) / 1000 : null;
  const left = timeLeft(job, now);
  return (
    <div className={cx('job-line', job.status)}>
      <div className="job-head">
        <StatusBadge status={job.status} />
        {title ?? <>
          <span className="mono small">{job.kind}</span>
          {job.engine && <span className="mono small muted">{job.engine}{job.device ? ` · ${job.device}` : ''}</span>}
        </>}
        <span className="spacer" />
        {dur !== null && <span className="small muted">{formatSeconds(dur)}</span>}
        {active && onCancel && <button className="btn small ghost" onClick={onCancel} disabled={job.stage === 'cancelling'}>{job.stage === 'cancelling' ? 'Cancelling…' : 'Cancel'}</button>}
      </div>
      {active && <ProgressBar value={job.progress ?? 0} label={`${job.kind} progress`} />}
      {active && (job.stage || left) && <div className="small muted">{job.status === 'queued' ? 'waiting for the job ahead to finish' : job.stage}{left ? ` · ${left}` : ''}</div>}
      {job.error && <JobError error={job.error} />}
      {job.fallbacks?.length > 0 && <ul className="notes">{job.fallbacks.map((f, i) => <li key={i}>{f}</li>)}</ul>}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(box.current?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])') ?? []).filter((el) => !el.hasAttribute('disabled'));
    // Focus the first action in the body (not the close button), else the first control.
    const first = focusables();
    (first.find((el) => el.closest('.modal-body')) ?? first[0])?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (!els.length) return;
      const [a, z] = [els[0], els[els.length - 1]];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      opener?.focus?.();
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={cx('modal', wide && 'wide')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

let fieldSeq = 0;

/** Labelled form control. The hint is linked with aria-describedby so it is not part of the
 * control's accessible name. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const [hintId] = useState(() => `field-hint-${++fieldSeq}`);
  const child = hint && isValidElement(children)
    ? cloneElement(children as ReactElement<{ 'aria-describedby'?: string }>, { 'aria-describedby': hintId })
    : children;
  return (
    <div className="field">
      <label className="field">
        <span className="field-label">{label}</span>
        {child}
      </label>
      {hint && <span className="field-hint" id={hintId}>{hint}</span>}
    </div>
  );
}

export function Swatches({ colors, onPick, selected }: { colors: string[]; onPick?: (c: string) => void; selected?: string }) {
  return (
    <div className="swatches" role="list">
      {colors.map((c, i) => (
        <button key={`${c}-${i}`} role="listitem" className={cx('swatch', selected === c && 'selected')} style={{ background: c }} title={c} aria-label={`colour ${c}`} onClick={() => onPick?.(c)} type="button" />
      ))}
    </div>
  );
}

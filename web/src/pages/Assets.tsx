import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { downloadBlob, errorMessage, formatBytes } from '../lib/util';
import { Field, Modal, PixelImage, Swatches, ValidationBadge } from '../components/common';
import type { AssetMeta, ExportFormat, ProjectInfo } from '../runtime/types';

const PAGE = 48;

export function AssetsPage() {
  const { rt, assetVersion, toast, bumpAssets } = useApp();
  const [q, setQ] = useState('');
  const [project, setProject] = useState('');
  const [type, setType] = useState('');
  const [items, setItems] = useState<AssetMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selected, setSelected] = useState<AssetMeta | null>(null);
  const [newProject, setNewProject] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await rt.listAssets({ q: q || undefined, project: project || undefined, asset_type: type || undefined, limit: PAGE, offset });
      setItems(r.items);
      setTotal(r.total);
      setProjects(await rt.projects());
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [rt, q, project, type, offset, toast]);

  useEffect(() => { void load(); }, [load, assetVersion]);

  const importZip = async (f: File | undefined) => {
    if (!f) return;
    try {
      const r = await rt.importProject(f);
      toast(`Imported ${r.imported} assets into ${r.project}`, 'ok');
      bumpAssets();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <div className="assets-page">
      <div className="toolbar panel">
        <h1>Assets</h1>
        <input type="search" placeholder="Search name, prompt, tags…" value={q} onChange={(e) => { setOffset(0); setQ(e.target.value); }} aria-label="Search assets" />
        <select value={project} onChange={(e) => { setOffset(0); setProject(e.target.value); }} aria-label="Project">
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.name} value={p.name}>{p.name}{p.size_bytes ? ` (${formatBytes(p.size_bytes)})` : ''}</option>)}
        </select>
        <select value={type} onChange={(e) => { setOffset(0); setType(e.target.value); }} aria-label="Asset type">
          <option value="">All types</option>
          {['sprite', 'character', 'object', 'item', 'icon', 'tile', 'tileset', 'environment', 'animation'].map((t) => <option key={t}>{t}</option>)}
        </select>
        <span className="spacer" />
        <form className="row gap-s" onSubmit={async (e) => { e.preventDefault(); try { await rt.createProject(newProject); setNewProject(''); void load(); } catch (err) { toast(errorMessage(err), 'error'); } }}>
          <input placeholder="New project" value={newProject} onChange={(e) => setNewProject(e.target.value)} aria-label="New project name" pattern="[A-Za-z0-9][A-Za-z0-9 _.\-]{0,63}" required />
          <button className="btn small" type="submit">Create</button>
        </form>
        {project
          ? <button className="btn small ghost" onClick={async () => downloadBlob(await rt.exportProject(project), `${project}.zip`)}>Export project</button>
          : projects.length > 0 && <button className="btn small ghost" title="One zip per project" onClick={async () => { for (const p of projects) downloadBlob(await rt.exportProject(p.name), `${p.name}.zip`); }}>Export all projects</button>}
        <label className="btn small ghost">Import project<input type="file" accept=".zip,application/zip" hidden onChange={(e) => importZip(e.target.files?.[0])} /></label>
      </div>
      <p className="small muted">{total} asset{total === 1 ? '' : 's'}{rt.kind === 'browser' ? ' · stored in this browser — export projects to keep backups' : ''}</p>
      <div className="asset-grid">
        {items.map((m) => (
          <button key={m.id} className="asset-card" onClick={() => setSelected(m)} aria-label={`Open ${m.name}`}>
            <PixelImage assetId={m.id} alt={m.name} size={112} />
            <span className="asset-name">{m.name}</span>
            <span className="small muted mono">{m.width}×{m.height}{m.frames > 1 ? ` · ${m.frames}f` : ''}</span>
            <ValidationBadge meta={m} />
          </button>
        ))}
      </div>
      {total > PAGE && (
        <div className="row gap center">
          <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
          <span className="small">{offset + 1}–{Math.min(total, offset + PAGE)} of {total}</span>
          <button className="btn small" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</button>
        </div>
      )}
      {selected && <AssetDetail meta={selected} onClose={() => setSelected(null)} onChanged={() => { setSelected(null); void load(); }} />}
    </div>
  );
}

function AssetDetail({ meta, onClose, onChanged }: { meta: AssetMeta; onClose: () => void; onChanged: () => void }) {
  const { rt, toast, openInEditor, setReferenceIds, referenceIds } = useApp();
  const [name, setName] = useState(meta.name);
  const [tags, setTags] = useState(meta.tags.join(', '));
  const [scale, setScale] = useState(4);
  const exp = async (fmt: ExportFormat) => {
    try {
      const { blob, filename } = await rt.exportAsset(meta.id, fmt, scale);
      downloadBlob(blob, filename);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const v = meta.validation;
  const req = (meta.request ?? {}) as Record<string, unknown>;
  return (
    <Modal title={meta.name} onClose={onClose} wide>
      <div className="detail">
        <div>
          <PixelImage assetId={meta.id} alt={meta.name} size={320} />
          {meta.palette.length > 0 && <><h3>Palette ({meta.palette.length})</h3><Swatches colors={meta.palette} /></>}
        </div>
        <div className="detail-meta">
          <dl className="kv">
            <dt>Size</dt><dd className="mono">{meta.width}×{meta.height}{meta.frames > 1 ? ` (${meta.frames} frames of ${meta.frame_width}×${meta.frame_height})` : ''}</dd>
            <dt>Type</dt><dd>{meta.asset_type ?? '—'} · {meta.source}</dd>
            {meta.prompt && <><dt>Prompt</dt><dd>{meta.prompt}</dd></>}
            {meta.seed !== null && meta.seed !== undefined && <><dt>Seed</dt><dd className="mono">{meta.seed}</dd></>}
            {meta.engine && <><dt>Engine</dt><dd className="mono">{meta.engine.engine_id} {meta.engine.version}{req.device ? ` on ${String(req.device)}` : ''}</dd></>}
            {meta.pipeline_version && <><dt>Pipeline</dt><dd className="mono">{meta.pipeline_version}</dd></>}
            <dt>Created</dt><dd>{new Date(meta.created_at).toLocaleString()}</dd>
            {meta.parent_id && <><dt>Derived from</dt><dd className="mono">{meta.parent_id}</dd></>}
            {meta.timings?.inference_seconds !== undefined && <><dt>Timing</dt><dd className="mono">{meta.timings.inference_seconds}s inference · {meta.timings.processing_seconds}s processing</dd></>}
          </dl>
          <h3>Validation <ValidationBadge meta={meta} /></h3>
          {v ? (
            <ul className="checks">
              {v.checks.map((c) => <li key={c.name} className={c.passed ? 'ok' : c.severity === 'warning' ? 'warn' : 'bad'}><strong>{c.name}</strong> — {c.detail}</li>)}
            </ul>
          ) : <p className="small muted">Edited or imported assets are not re-validated automatically.</p>}
          {Array.isArray(req.pipeline_stages) && <p className="small muted">Pipeline: {(req.pipeline_stages as string[]).join(' → ')}</p>}
          <div className="grid2">
            <Field label="Name"><input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Tags (comma separated)"><input value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
          </div>
          <div className="row wrap gap-s">
            <button className="btn small" onClick={async () => { try { await rt.updateAsset(meta.id, { name, tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }); toast('Saved', 'ok'); onChanged(); } catch (e) { toast(errorMessage(e), 'error'); } }}>Save details</button>
            <button className="btn small" onClick={() => openInEditor(meta.id)}>Edit pixels</button>
            <button className="btn small ghost" onClick={() => { setReferenceIds([...new Set([...referenceIds, meta.id])].slice(0, 4)); window.location.hash = '#/generate'; }}>Use as reference</button>
          </div>
          <h3>Export</h3>
          <div className="row wrap gap-s">
            <Field label="Scale"><select value={scale} onChange={(e) => setScale(Number(e.target.value))}>{[1, 2, 4, 8, 16].map((s) => <option key={s} value={s}>{s}×</option>)}</select></Field>
            <button className="btn small" onClick={() => exp('png')}>PNG</button>
            <button className="btn small" onClick={() => exp('sheet')} title="PNG sheet + Aseprite-compatible JSON">Sprite sheet</button>
            <button className="btn small" onClick={() => exp('gif')}>GIF</button>
            <button className="btn small ghost" onClick={() => exp('gpl')} title="GIMP/Aseprite/Pixelorama palette">.gpl</button>
            <button className="btn small ghost" onClick={() => exp('hex')}>.hex</button>
            <button className="btn small ghost" onClick={() => exp('zip')} title="PNG + metadata JSON">PNG + JSON</button>
          </div>
          <div className="danger-zone">
            <button className="btn small danger" onClick={async () => { if (!confirm(`Delete ${meta.name}? This cannot be undone.`)) return; try { await rt.deleteAsset(meta.id); toast('Deleted', 'ok'); onChanged(); } catch (e) { toast(errorMessage(e), 'error'); } }}>Delete asset</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

import { useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { blobToBase64, errorMessage } from '../lib/util';
import { Field, JobLine, PixelImage, ValidationBadge } from '../components/common';
import type { AssetMeta, ConvertRequest } from '../runtime/types';

/** Image-to-pixel-art conversion, repair and validation (spec §8, §10). */
export function ConvertPage() {
  const { rt, caps, jobs, trackJob, toast, openInEditor } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [w, setW] = useState(32);
  const [h, setH] = useState(32);
  const [maxColors, setMaxColors] = useState(16);
  const [preset, setPreset] = useState('');
  const [transparent, setTransparent] = useState(false);
  const [removeBg, setRemoveBg] = useState(false);
  const [outline, setOutline] = useState(false);
  const [dither, setDither] = useState('none');
  const [seamless, setSeamless] = useState(false);
  const [validateOnly, setValidateOnly] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [meta, setMeta] = useState<AssetMeta | null>(null);

  useEffect(() => {
    if (!file) return;
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const job = jobId ? jobs[jobId] : undefined;
  useEffect(() => {
    if (job?.status === 'succeeded' && job.result?.asset_ids?.[0]) rt.getAsset(job.result.asset_ids[0]).then(setMeta).catch(() => undefined);
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setMeta(null);
    try {
      const body: Partial<ConvertRequest> = {
        image: { data: await blobToBase64(file) }, width: auto ? null : w, height: auto ? null : h,
        max_colors: preset ? null : maxColors, palette_preset: preset || null, transparent_background: transparent,
        processing: { remove_background: transparent ? removeBg || null : false, outline, dither: dither as 'none', seamless, alpha_mode: 'binary', repair: true },
        validate_only: validateOnly,
      };
      const acc = await rt.convert(body);
      trackJob(await rt.getJob(acc.job_id));
      setJobId(acc.job_id);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const validation = job?.status === 'succeeded' && validateOnly ? (job.result?.data as { validation?: { compliant: boolean; checks: { name: string; passed: boolean; detail: string; severity: string }[] } })?.validation : undefined;

  return (
    <div className="generate-layout">
      <form className="panel form" onSubmit={submit}>
        <h1>Convert image</h1>
        <p className="small muted">Turn any image, or an AI output with fake pixels, into clean pixel art: the grid is detected, the image is downsampled pixel-aware, colours are quantised or mapped, and the background is cleaned. You can also check an existing sprite against the output contract.</p>
        <label className="dropzone">
          {preview ? <img src={preview} alt="selected source" className="pixelated" /> : <span>Choose an image (PNG, JPEG, WebP)</span>}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label className="check"><input type="checkbox" checked={validateOnly} onChange={(e) => setValidateOnly(e.target.checked)} /> Validate only (no changes)</label>
        {!validateOnly && (
          <>
            <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-detect native size from the pixel grid</label>
            {!auto && (
              <div className="grid2">
                <Field label="Width"><input type="number" min={4} max={512} value={w} onChange={(e) => setW(Number(e.target.value))} /></Field>
                <Field label="Height"><input type="number" min={4} max={512} value={h} onChange={(e) => setH(Number(e.target.value))} /></Field>
              </div>
            )}
            <div className="grid2">
              <Field label="Palette preset"><select value={preset} onChange={(e) => setPreset(e.target.value)}><option value="">— none —</option>{Object.keys(caps?.palettes ?? {}).map((p) => <option key={p}>{p}</option>)}</select></Field>
              {!preset && <Field label="Max colours"><input type="number" min={2} max={256} value={maxColors} onChange={(e) => setMaxColors(Number(e.target.value))} /></Field>}
            </div>
            <label className="check"><input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} /> Transparent output</label>
            {transparent && <label className="check"><input type="checkbox" checked={removeBg} onChange={(e) => setRemoveBg(e.target.checked)} /> Remove a flat background</label>}
            <label className="check"><input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} /> Add outline</label>
            <label className="check"><input type="checkbox" checked={seamless} onChange={(e) => setSeamless(e.target.checked)} /> Make seamless tile</label>
            <Field label="Dithering"><select value={dither} onChange={(e) => setDither(e.target.value)}><option value="none">None</option><option value="ordered">Ordered</option><option value="floyd-steinberg">Floyd–Steinberg</option></select></Field>
          </>
        )}
        <button className="btn primary wide" disabled={!file} type="submit">{validateOnly ? 'Validate' : 'Convert'}</button>
      </form>
      <section className="results">
        {job && <JobLine job={job} />}
        {validation && (
          <div className="panel">
            <h2>{validation.compliant ? 'Passes the technical contract' : 'Fails the technical contract'}</h2>
            <ul className="checks">{validation.checks.map((c) => <li key={c.name} className={c.passed ? 'ok' : c.severity === 'warning' ? 'warn' : 'bad'}><strong>{c.name}</strong> — {c.detail}</li>)}</ul>
          </div>
        )}
        {meta && (
          <div className="panel">
            <div className="row gap"><PixelImage assetId={meta.id} alt="converted" size={256} /><div>
              <p className="mono">{meta.width}×{meta.height} · {meta.palette.length || '?'} colours</p>
              <ValidationBadge meta={meta} />
              {(meta.request as { pipeline_stages?: string[] } | null)?.pipeline_stages && <p className="small muted">Stages: {(meta.request as { pipeline_stages: string[] }).pipeline_stages.join(' → ')}</p>}
              <button className="btn small" onClick={() => openInEditor(meta.id)}>Open in editor</button>
            </div></div>
          </div>
        )}
      </section>
    </div>
  );
}

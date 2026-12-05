import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../lib/store';
import { blobToBase64, errorMessage } from '../lib/util';
import { Field, JobLine, PixelImage, Swatches, ValidationBadge } from '../components/common';
import type { AssetMeta, EngineSummary, GenerateRequest } from '../runtime/types';

const SIZES = [16, 24, 32, 48, 64, 96, 128, 256];
const ASSET_LABELS: Record<string, string> = {
  sprite: 'Sprite', character: 'Character', object: 'Object', item: 'Inventory item', icon: 'Icon', tile: 'Seamless tile',
  tileset: 'Terrain tileset', environment: 'Environment / background', animation: 'Animation strip',
};
const MODE_HELP: Record<string, string> = {
  auto: 'Pick a qualified engine for this asset', fast: 'Fastest qualified engine', quality: 'Most capable qualified engine',
  precision: 'Native-resolution engines for exact pixels and palettes', consistency: 'Follow the reference images', custom: 'Choose an engine and its settings',
};

interface Ref { key: string; label: string; asset_id?: string; data?: string }

export function GeneratePage() {
  const { rt, caps, toast, trackJob, jobs, referenceIds, setReferenceIds, openInEditor } = useApp();
  const [prompt, setPrompt] = useState('');
  const [assetType, setAssetType] = useState('sprite');
  const [w, setW] = useState(32);
  const [h, setH] = useState(32);
  const [paletteMode, setPaletteMode] = useState<'auto' | 'preset' | 'custom'>('auto');
  const [preset, setPreset] = useState('pico-8');
  const [custom, setCustom] = useState('#1a1c2c, #5d275d, #b13e53, #ef7d57, #ffcd75, #a7f070, #38b764, #257179');
  const [maxColors, setMaxColors] = useState<number | ''>(16);
  const [transparent, setTransparent] = useState(true);
  const [seed, setSeed] = useState<number | ''>('');
  const [variants, setVariants] = useState(4);
  const [mode, setMode] = useState('auto');
  const [engine, setEngine] = useState('');
  const [style, setStyle] = useState('');
  const [frames, setFrames] = useState(4);
  const [steps, setSteps] = useState<number | ''>('');
  const [guidance, setGuidance] = useState<number | ''>('');
  const [negative, setNegative] = useState('');
  const [outline, setOutline] = useState(false);
  const [dither, setDither] = useState('none');
  const [seamless, setSeamless] = useState(false);
  const [refStrength, setRefStrength] = useState(0.6);
  const [uploads, setUploads] = useState<Ref[]>([]);
  const [allowUnverified, setAllowUnverified] = useState(false);
  const [project, setProject] = useState('default');
  const [sessionJobs, setSessionJobs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const engines = useMemo(() => (caps?.engines ?? []).filter((e) => e.status === 'active' && e.installed), [caps]);
  const selected: EngineSummary | undefined = engines.find((e) => e.id === engine);
  const f = selected?.features ?? {};
  const showEngineControls = Boolean(selected) && (mode === 'custom' || engine !== '');
  const refs: Ref[] = [...referenceIds.map((id) => ({ key: id, label: id.slice(-6), asset_id: id })), ...uploads];

  useEffect(() => {
    if (assetType === 'tile' || assetType === 'environment' || assetType === 'tileset') setTransparent(false);
    if (assetType === 'environment' && w === h) { setW(160); setH(90); }
    if (assetType === 'tile') setSeamless(true);
  }, [assetType]); // eslint-disable-line react-hooks/exhaustive-deps

  const build = (): Partial<GenerateRequest> => {
    const palette = paletteMode === 'custom' ? custom.split(/[\s,]+/).filter(Boolean).map((c) => (c.startsWith('#') ? c : `#${c}`)) : null;
    return {
      prompt, asset_type: assetType as GenerateRequest['asset_type'], width: w, height: h,
      palette, palette_preset: paletteMode === 'preset' ? preset : null,
      max_colors: paletteMode === 'auto' && maxColors !== '' ? Number(maxColors) : null,
      transparent_background: transparent, seed: seed === '' ? null : Number(seed), variants, mode: mode as GenerateRequest['mode'],
      engine: engine || null, style: style || null, frames: assetType === 'animation' ? frames : 1,
      reference_images: refs.map((r) => (r.asset_id ? { asset_id: r.asset_id } : { data: r.data! })) as GenerateRequest['reference_images'],
      reference_strength: refStrength,
      engine_options: showEngineControls ? {
        steps: steps === '' ? null : Number(steps), guidance: guidance === '' ? null : Number(guidance),
        negative_prompt: f.negative_prompt && negative ? negative : null,
      } : {},
      processing: { outline, dither: dither as 'none', seamless, alpha_mode: 'binary', repair: true },
      project, allow_unverified: allowUnverified,
    };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const acc = await rt.generate(build());
      const job = await rt.getJob(acc.job_id);
      trackJob(job);
      setSessionJobs((s) => [acc.job_id, ...s.filter((x) => x !== acc.job_id)].slice(0, 20));
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const addUpload = async (files: FileList | null) => {
    if (!files) return;
    const next: Ref[] = [];
    for (const file of Array.from(files).slice(0, 4)) next.push({ key: `${file.name}-${file.size}`, label: file.name, data: await blobToBase64(file) });
    setUploads((u) => [...u, ...next].slice(0, 4));
  };

  const paletteColors = paletteMode === 'preset' ? caps?.palettes?.[preset] ?? [] : paletteMode === 'custom' ? custom.split(/[\s,]+/).filter((c) => /^#?[0-9a-f]{6}$/i.test(c)).map((c) => (c.startsWith('#') ? c : `#${c}`)) : [];

  return (
    <div className="generate-layout">
      <form className="panel form" onSubmit={submit} aria-label="Generation settings">
        <h1>Generate</h1>
        <Field label="Prompt" hint={assetType === 'tile' ? 'Material, e.g. "cobblestone", "grass", "lava"' : 'Subject, colours and role, e.g. "red health potion" or "knight with a sword"'}>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={1000} placeholder="green slime monster" />
        </Field>
        <div className="grid2">
          <Field label="Asset type">
            <select value={assetType} onChange={(e) => setAssetType(e.target.value)}>
              {(caps?.asset_types ?? Object.keys(ASSET_LABELS)).map((t) => <option key={t} value={t}>{ASSET_LABELS[t] ?? t}</option>)}
            </select>
          </Field>
          <Field label="Mode" hint={MODE_HELP[mode]}>
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              {(caps?.modes ?? Object.keys(MODE_HELP)).map((m) => <option key={m} value={m}>{m[0].toUpperCase() + m.slice(1)}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid3">
          <Field label="Width">
            <input type="number" min={4} max={caps?.limits.max_dimension ?? 512} value={w} onChange={(e) => setW(Number(e.target.value))} list="sizes" />
          </Field>
          <Field label="Height">
            <input type="number" min={4} max={caps?.limits.max_dimension ?? 512} value={h} onChange={(e) => setH(Number(e.target.value))} list="sizes" />
          </Field>
          <Field label="Variants">
            <input type="number" min={1} max={caps?.limits.max_variants ?? 16} value={variants} onChange={(e) => setVariants(Number(e.target.value))} />
          </Field>
          <datalist id="sizes">{SIZES.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <div className="row wrap gap-s">
          {SIZES.slice(0, 6).map((s) => <button type="button" key={s} className="chip" onClick={() => { setW(s); setH(s); }} aria-label={`Size ${s} by ${s}`}>{s}²</button>)}
        </div>
        {assetType === 'animation' && (
          <Field label="Frames"><input type="number" min={2} max={32} value={frames} onChange={(e) => setFrames(Number(e.target.value))} /></Field>
        )}
        <fieldset className="fieldset">
          <legend>Palette</legend>
          <div className="segmented" role="radiogroup" aria-label="Palette mode">
            {(['auto', 'preset', 'custom'] as const).map((m) => (
              <button type="button" role="radio" aria-checked={paletteMode === m} key={m} className={paletteMode === m ? 'on' : ''} onClick={() => setPaletteMode(m)}>
                {m === 'auto' ? 'Max colours' : m === 'preset' ? 'Preset' : 'Custom'}
              </button>
            ))}
          </div>
          {paletteMode === 'auto' && (
            <Field label="Maximum colours" hint="Leave empty for no limit">
              <input type="number" min={2} max={256} value={maxColors} onChange={(e) => setMaxColors(e.target.value === '' ? '' : Number(e.target.value))} />
            </Field>
          )}
          {paletteMode === 'preset' && (
            <select value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Palette preset">
              {Object.keys(caps?.palettes ?? {}).map((p) => <option key={p}>{p}</option>)}
            </select>
          )}
          {paletteMode === 'custom' && (
            <textarea rows={2} value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Custom palette (hex colours)" />
          )}
          {paletteColors.length > 0 && <Swatches colors={paletteColors} />}
        </fieldset>
        <fieldset className="fieldset">
          <legend>Output</legend>
          <label className="check"><input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} /> Transparent background</label>
          <label className="check"><input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} /> Outline</label>
          <label className="check"><input type="checkbox" checked={seamless} onChange={(e) => setSeamless(e.target.checked)} /> Seamless (tileable)</label>
          <Field label="Dithering">
            <select value={dither} onChange={(e) => setDither(e.target.value)}>
              <option value="none">None</option><option value="ordered">Ordered (Bayer)</option><option value="floyd-steinberg">Floyd–Steinberg</option>
            </select>
          </Field>
        </fieldset>
        <details className="fieldset">
          <summary>Engine, seed and references</summary>
          <div className="grid2">
            <Field label="Engine" hint={engine ? selected?.role : 'Automatic routing by mode'}>
              <select value={engine} onChange={(e) => setEngine(e.target.value)}>
                <option value="">Automatic</option>
                {engines.map((e) => <option key={e.id} value={e.id}>{e.name}{e.qualification ? ` — ${e.qualification.status}` : ' — untested'}</option>)}
              </select>
            </Field>
            <Field label="Seed" hint="Empty = random; variants use seed+i">
              <input type="number" min={0} value={seed} onChange={(e) => setSeed(e.target.value === '' ? '' : Number(e.target.value))} />
            </Field>
          </div>
          <Field label="Style (optional)"><input value={style} onChange={(e) => setStyle(e.target.value)} placeholder="e.g. 16-bit, gameboy" /></Field>
          {showEngineControls && (
            <div className="grid2">
              {Boolean(f.steps) && <Field label="Steps"><input type="number" min={1} max={150} value={steps} placeholder={String(selected?.defaults.steps ?? '')} onChange={(e) => setSteps(e.target.value === '' ? '' : Number(e.target.value))} /></Field>}
              {Boolean(f.guidance) && <Field label="Guidance"><input type="number" step={0.5} min={0} max={30} value={guidance} placeholder={String(selected?.defaults.guidance ?? '')} onChange={(e) => setGuidance(e.target.value === '' ? '' : Number(e.target.value))} /></Field>}
              {Boolean(f.negative_prompt) && <Field label="Negative prompt"><input value={negative} onChange={(e) => setNegative(e.target.value)} /></Field>}
            </div>
          )}
          <div className="refs">
            <span className="field-label">Reference images {refs.length > 0 && `(${refs.length})`}</span>
            <div className="row wrap gap-s">
              {refs.map((r) => (
                <span key={r.key} className="chip">
                  {r.asset_id ? <PixelImage assetId={r.asset_id} alt="reference" size={28} /> : null}{r.label}
                  <button type="button" className="icon-btn" aria-label="Remove reference" onClick={() => { setUploads((u) => u.filter((x) => x.key !== r.key)); setReferenceIds(referenceIds.filter((x) => x !== r.asset_id)); }}>×</button>
                </span>
              ))}
              <label className="btn small ghost">Upload<input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => addUpload(e.target.files)} /></label>
            </div>
            {refs.length > 0 && (
              <Field label={`Reference strength ${refStrength.toFixed(2)}`}><input type="range" min={0} max={1} step={0.05} value={refStrength} onChange={(e) => setRefStrength(Number(e.target.value))} /></Field>
            )}
          </div>
          <Field label="Project"><input value={project} onChange={(e) => setProject(e.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9 _.\-]{0,63}" /></Field>
          <label className="check"><input type="checkbox" checked={allowUnverified} onChange={(e) => setAllowUnverified(e.target.checked)} /> Allow unverified engine configurations (shows a warning)</label>
        </details>
        <button className="btn primary wide" disabled={busy} type="submit">{busy ? 'Submitting…' : `Generate ${variants > 1 ? `${variants} variants` : ''}`}</button>
      </form>
      <section className="results" aria-label="Results">
        {sessionJobs.length === 0 && (
          <div className="empty">
            <div className="empty-art" aria-hidden />
            <p>Results appear here. Every output is checked against the pixel-art contract (exact size, palette, alpha) before it is saved.</p>
          </div>
        )}
        {sessionJobs.map((id) => jobs[id] && <ResultBlock key={id} jobId={id} onEdit={openInEditor} />)}
      </section>
    </div>
  );
}

function ResultBlock({ jobId, onEdit }: { jobId: string; onEdit: (id: string) => void }) {
  const { rt, jobs, setReferenceIds, referenceIds, toast } = useApp();
  const job = jobs[jobId];
  const [metas, setMetas] = useState<AssetMeta[]>([]);
  const ids = job.result?.asset_ids ?? [];
  useEffect(() => {
    if (job.status !== 'succeeded') return;
    Promise.all(ids.map((i) => rt.getAsset(i))).then(setMetas).catch((e) => toast(errorMessage(e), 'error'));
  }, [job.status, ids.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const req = job.request as Record<string, unknown>;
  return (
    <article className="result-block panel">
      <div className="result-head">
        <strong className="prompt-text">{String(req.prompt || req.asset_type || 'generation')}</strong>
        <span className="small muted mono">{String(req.width)}×{String(req.height)}</span>
      </div>
      <JobLine job={job} onCancel={() => rt.cancelJob(job.id)} />
      {job.result?.warnings?.length ? (
        <details className="small"><summary>{job.result.warnings.length} note(s)</summary><ul className="notes">{job.result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>
      ) : null}
      <div className="thumbs">
        {metas.map((m) => (
          <figure key={m.id} className="thumb">
            <PixelImage assetId={m.id} alt={`${m.name} seed ${m.seed}`} size={m.frames > 1 || m.width > m.height * 1.5 ? 220 : 128} />
            <figcaption>
              <ValidationBadge meta={m} />
              <span className="small muted mono">seed {m.seed}</span>
              <div className="row gap-s">
                <button className="btn tiny" onClick={() => onEdit(m.id)}>Edit</button>
                <button className="btn tiny ghost" onClick={() => { setReferenceIds([...new Set([...referenceIds, m.id])].slice(0, 4)); toast('Added as reference', 'ok'); }}>Use as ref</button>
              </div>
            </figcaption>
          </figure>
        ))}
      </div>
    </article>
  );
}

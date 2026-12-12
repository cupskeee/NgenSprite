import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../lib/store';
import { blobToBase64, cx, downloadBlob, errorMessage, formatBytes } from '../lib/util';
import { aiEngines, defaultAiEngine, deviceLabel, estimateLabel, measurement, secondsPerImage } from '../lib/ai';
import { Field, JobLine, PixelImage, Swatches, ValidationBadge } from '../components/common';
import type { AssetMeta, EngineSummary, GenerateRequest, Job } from '../runtime/types';

const SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024];
const ASSET_LABELS: Record<string, string> = {
  sprite: 'Sprite', character: 'Character', object: 'Object', item: 'Inventory item', icon: 'Icon', tile: 'Seamless tile',
  tileset: 'Terrain tileset', environment: 'Environment / background', animation: 'Animation strip',
};
const MODE_HELP: Record<string, string> = {
  auto: 'Pick a qualified engine for this asset', fast: 'Fastest qualified engine', quality: 'Most capable qualified engine',
  precision: 'Native-resolution engines for exact pixels and palettes', consistency: 'Follow the reference images', custom: 'Choose an engine and its settings',
};
type Choice = 'auto' | 'procedural' | 'ai';
const CHOICE_KEY = 'ngensprite.engineChoice';

interface Ref { key: string; label: string; asset_id?: string; data?: string }

/** Engine names without the packaging suffix, e.g. "LiliPixel V1 190M". */
export const shortName = (e: { name: string }) => e.name.replace(/\s*\(.*\)$/, '');

function engineSizes(e: EngineSummary | undefined): number[] | null {
  if (!e) return null;
  if (e.resolutions.sizes?.length) return e.resolutions.sizes;
  return SIZES.filter((s) => s >= (e.resolutions.min ?? 4) && s <= (e.resolutions.max ?? 512));
}

export function GeneratePage() {
  const { rt, caps, toast, trackJob, jobs, referenceIds, setReferenceIds, results, addResult, removeResult, pending, setPending } = useApp();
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
  const [ps, setPsState] = useState(1); // pixel size: each art pixel becomes ps x ps output pixels
  const [mode, setMode] = useState('auto');
  const [choice, setChoiceState] = useState<Choice | null>(() => (localStorage.getItem(CHOICE_KEY) as Choice | null) ?? null);
  const [aiId, setAiId] = useState('');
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
  const [runAnyway, setRunAnyway] = useState(false);
  const [project, setProject] = useState('default');
  const [busy, setBusy] = useState(false);

  const ais = useMemo(() => aiEngines(caps), [caps]);
  const procedural = caps?.engines.find((e) => e.id === 'procedural');
  const ai: EngineSummary | undefined = ais.find((e) => e.id === aiId) ?? defaultAiEngine(caps);
  // Default: the browser studio starts on AI once a model is installed, else on the instant generator;
  // the local engine keeps automatic routing. The person's last choice wins.
  const effChoice: Choice = choice ?? (rt.kind === 'browser' ? (ai?.installed ? 'ai' : 'procedural') : 'auto');
  const setChoice = (c: Choice) => {
    setChoiceState(c);
    localStorage.setItem(CHOICE_KEY, c);
  };
  // One image at a time for AI (each takes a while on most devices), four instant variants otherwise.
  useEffect(() => setVariants(effChoice === 'ai' ? 1 : 4), [effChoice]);

  const target: EngineSummary | undefined = effChoice === 'ai' ? ai : effChoice === 'procedural' ? procedural : undefined;
  const needsDownload = effChoice === 'ai' && !!ai && !ai.installed && ai.download_size > 0;
  const pendingInstall = pending ? jobs[pending.installJobId] : undefined;
  const downloading = !!pending && !!pendingInstall && (pendingInstall.status === 'running' || pendingInstall.status === 'queued');
  const qual = target?.qualification?.status ?? 'untested';
  const untestedAi = effChoice === 'ai' && !!ai?.installed && qual === 'untested';
  const failedAi = effChoice === 'ai' && !!ai?.installed && qual === 'failed';
  const f = target?.features ?? {};
  const refs: Ref[] = [...referenceIds.map((id) => ({ key: id, label: id.slice(-6), asset_id: id })), ...uploads];
  const sizes = effChoice === 'ai' ? engineSizes(ai) : null; // art sizes the AI engine makes
  const types = effChoice === 'ai' && ai ? ai.asset_types : caps?.asset_types ?? Object.keys(ASSET_LABELS);
  const side = Math.max(w, h) / ps; // art size: what the engine actually generates
  const maxDim = caps?.limits.max_dimension ?? 512;
  const chipSizes = (sizes ?? SIZES).map((s) => s * ps).filter((s) => s <= maxDim);
  const setPs = (n: number) => {
    setPsState(n);
    setW((x) => Math.max(n, Math.round(x / n) * n));
    setH((x) => Math.max(n, Math.round(x / n) * n));
  };
  const perImage = secondsPerImage(target, jobs, side);
  const est = effChoice === 'auto' ? null : estimateLabel(perImage === null ? null : perImage * variants * (assetType === 'animation' ? frames : 1));

  // Keep the asset type and size inside what the chosen engine can make.
  useEffect(() => {
    if (effChoice !== 'ai' || !ai) return;
    if (!ai.asset_types.includes(assetType)) setAssetType(ai.asset_types[0]);
    const ok = engineSizes(ai) ?? [];
    if (ok.length && (!ok.includes(w / ps) || !ok.includes(h / ps))) {
      const s = ok.reduce((best, x) => (Math.abs(x - side) < Math.abs(best - side) ? x : best), ok[0]);
      setW(s * ps);
      setH(s * ps);
    }
  }, [effChoice, ai?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (assetType === 'tile' || assetType === 'environment' || assetType === 'tileset') setTransparent(false);
    if (assetType === 'environment' && w === h && effChoice !== 'ai') { setW(160); setH(90); }
    if (assetType === 'tile') setSeamless(true);
  }, [assetType]); // eslint-disable-line react-hooks/exhaustive-deps

  const problems: string[] = [];
  if (!prompt.trim()) problems.push('Describe what to make.');
  if (ps > 1 && (w % ps || h % ps)) problems.push(`With pixel size ${ps}×, width and height must be multiples of ${ps}.`);
  if (effChoice === 'ai' && ai) {
    if (sizes && (!sizes.includes(w / ps) || !sizes.includes(h / ps)) && ai.resolutions.sizes?.length) problems.push(`${shortName(ai)} makes ${sizes.map((s) => s * ps).join(', ')} px squares at pixel size ${ps}×. Pick one of those sizes, or switch to Procedural.`);
    else if (side > (ai.resolutions.max ?? 512)) problems.push(`${shortName(ai)} draws art up to ${ai.resolutions.max} px; this is ${side} px of art. Pick a smaller size or a bigger pixel size.`);
    if (refs.length && !ai.features.reference) problems.push(`${shortName(ai)} can’t follow reference images. Remove them under More options.`);
    if (failedAi && !runAnyway) problems.push(`${shortName(ai)} failed its benchmark on this device. Tick “Run anyway” under More options to try it.`);
  }
  if (effChoice === 'procedural' && refs.length) problems.push('The procedural generator can’t follow reference images. Remove them under More options.');

  const build = (): Partial<GenerateRequest> => {
    const palette = paletteMode === 'custom' ? custom.split(/[\s,]+/).filter(Boolean).map((c) => (c.startsWith('#') ? c : `#${c}`)) : null;
    const engine = effChoice === 'ai' ? ai?.id ?? null : effChoice === 'procedural' ? 'procedural' : null;
    const tuned = effChoice === 'ai' && (f.steps || f.guidance || f.negative_prompt);
    return {
      prompt: prompt.trim(), asset_type: assetType as GenerateRequest['asset_type'], width: w, height: h,
      palette, palette_preset: paletteMode === 'preset' ? preset : null,
      max_colors: paletteMode === 'auto' && maxColors !== '' ? Number(maxColors) : null,
      transparent_background: transparent, seed: seed === '' ? null : Number(seed), variants,
      mode: (effChoice === 'auto' ? mode : 'auto') as GenerateRequest['mode'],
      engine, style: style || null, frames: assetType === 'animation' ? frames : 1,
      reference_images: refs.map((r) => (r.asset_id ? { asset_id: r.asset_id } : { data: r.data! })) as GenerateRequest['reference_images'],
      reference_strength: refStrength,
      engine_options: tuned ? {
        steps: steps === '' ? null : Number(steps), guidance: guidance === '' ? null : Number(guidance),
        negative_prompt: f.negative_prompt && negative ? negative : null,
      } : {},
      processing: { outline, dither: dither as 'none', seamless, alpha_mode: 'binary', repair: true, pixel_scale: ps },
      // Choosing the AI engine explicitly is consent to run it before it has been benchmarked here;
      // the job records that it ran an untested configuration.
      project, allow_unverified: untestedAi || runAnyway,
    };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    try {
      const acc = await rt.generate(build());
      trackJob(await rt.getJob(acc.job_id));
      addResult(acc.job_id);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const downloadAndGenerate = async () => {
    if (!ai) return;
    setBusy(true);
    try {
      const acc = await rt.installEngine(ai.id, { benchmark: false });
      trackJob(await rt.getJob(acc.job_id));
      setPending({ installJobId: acc.job_id, engineId: ai.id, request: { ...build(), allow_unverified: true } });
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
        <div className="field">
          <span className="field-label" id="engine-label">Engine</span>
          <div className="segmented engine-switch" role="radiogroup" aria-labelledby="engine-label">
            {rt.kind === 'native' && (
              <button type="button" role="radio" aria-checked={effChoice === 'auto'} className={cx(effChoice === 'auto' && 'on')} onClick={() => setChoice('auto')}>
                Auto<span className="sub">best qualified</span>
              </button>
            )}
            <button type="button" role="radio" aria-checked={effChoice === 'procedural'} className={cx(effChoice === 'procedural' && 'on')} onClick={() => setChoice('procedural')}>
              Procedural<span className="sub">instant</span>
            </button>
            {ai && (
              <button type="button" role="radio" aria-checked={effChoice === 'ai'} className={cx(effChoice === 'ai' && 'on')} onClick={() => setChoice('ai')}>
                AI<span className="sub">{!ai.installed ? `${formatBytes(ai.download_size)} download` : estimateLabel(secondsPerImage(ai, jobs, side)) ? `${estimateLabel(secondsPerImage(ai, jobs, side))} per image` : shortName(ai)}</span>
              </button>
            )}
          </div>
          {effChoice === 'ai' && ais.length > 1 && (
            <select aria-label="AI engine" value={ai?.id ?? ''} onChange={(e) => setAiId(e.target.value)}>
              {ais.map((e) => <option key={e.id} value={e.id}>{shortName(e)}{e.installed ? '' : ` (${formatBytes(e.download_size)} download)`}</option>)}
            </select>
          )}
          <EngineNote choice={effChoice} ai={ai} untested={untestedAi} jobs={jobs} side={side} />
        </div>
        <Field label="Prompt" hint={assetType === 'tile' ? 'Material, e.g. "cobblestone", "grass", "lava"' : 'Subject, colours and role, e.g. "red health potion" or "knight with a sword"'}>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} placeholder="green slime monster" required />
        </Field>
        <Field label="Asset type">
          <select value={assetType} onChange={(e) => setAssetType(e.target.value)}>
            {types.map((t) => <option key={t} value={t}>{ASSET_LABELS[t] ?? t}</option>)}
          </select>
        </Field>
        <div className="field">
          <span className="field-label">Size</span>
          <div className="row wrap gap-s" role="group" aria-label="Size presets">
            {chipSizes.map((s) => (
              <button type="button" key={s} className={cx('chip', w === s && h === s && 'on')} aria-pressed={w === s && h === s} onClick={() => { setW(s); setH(s); }} aria-label={`Size ${s} by ${s}`}>{s}²</button>
            ))}
          </div>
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
          <datalist id="sizes">{chipSizes.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
        <div className="field">
          <span className="field-label" id="pixel-size-label">Pixel size</span>
          <div className="segmented" role="radiogroup" aria-labelledby="pixel-size-label">
            {[1, 2, 4, 8].map((n) => (
              <button type="button" role="radio" key={n} aria-checked={ps === n} className={cx(ps === n && 'on')} onClick={() => setPs(n)}>{n}×</button>
            ))}
          </div>
          <span className="field-hint">{ps === 1
            ? 'Each output pixel is one art pixel.'
            : `Each art pixel is ${ps}×${ps} output pixels: ${w}×${h} shows ${w / ps}×${h / ps} pixel art, crisp at large sizes and much faster to generate.`}</span>
        </div>
        {assetType === 'animation' && (
          <Field label="Frames"><input type="number" min={2} max={32} value={frames} onChange={(e) => setFrames(Number(e.target.value))} /></Field>
        )}
        <details className="fieldset more">
          <summary>More options</summary>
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
          <fieldset className="fieldset">
            <legend>Engine settings</legend>
            {effChoice === 'auto' && (
              <Field label="Mode" hint={MODE_HELP[mode]}>
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  {(caps?.modes ?? Object.keys(MODE_HELP)).filter((m) => m !== 'custom').map((m) => <option key={m} value={m}>{m[0].toUpperCase() + m.slice(1)}</option>)}
                </select>
              </Field>
            )}
            <Field label="Seed" hint="Empty = random; variants use seed+i">
              <input type="number" min={0} value={seed} onChange={(e) => setSeed(e.target.value === '' ? '' : Number(e.target.value))} />
            </Field>
            <Field label="Style (optional)"><input value={style} onChange={(e) => setStyle(e.target.value)} placeholder="e.g. 16-bit, gameboy" /></Field>
            {effChoice === 'ai' && ai?.installed && (
              <div className="grid2">
                {Boolean(f.steps) && <Field label="Steps"><input type="number" min={1} max={150} value={steps} placeholder={String(ai.defaults.steps ?? '')} onChange={(e) => setSteps(e.target.value === '' ? '' : Number(e.target.value))} /></Field>}
                {Boolean(f.guidance) && <Field label="Guidance"><input type="number" step={0.5} min={0} max={30} value={guidance} placeholder={String(ai.defaults.guidance ?? '')} onChange={(e) => setGuidance(e.target.value === '' ? '' : Number(e.target.value))} /></Field>}
                {Boolean(f.negative_prompt) && <Field label="Negative prompt"><input value={negative} onChange={(e) => setNegative(e.target.value)} /></Field>}
              </div>
            )}
            {failedAi && <label className="check"><input type="checkbox" checked={runAnyway} onChange={(e) => setRunAnyway(e.target.checked)} /> Run anyway (its benchmark failed on this device)</label>}
            <Field label="Project"><input value={project} onChange={(e) => setProject(e.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9 _.\-]{0,63}" /></Field>
          </fieldset>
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
        </details>
        <div className="form-footer">
          {downloading && effChoice === 'ai' && pendingInstall ? (
            <div className="install-inline" role="status">
              <JobLine job={pendingInstall} onCancel={() => { void rt.cancelJob(pendingInstall.id); setPending(null); }} title={<strong className="small">Downloading the AI model</strong>} />
              <p className="small muted">“{String(pending?.request.prompt ?? '')}” starts as soon as the download finishes. Switch to Procedural to keep making sprites meanwhile.</p>
            </div>
          ) : needsDownload && ai ? (
            <InstallPanel engine={ai} busy={busy} blocked={!prompt.trim()} onInstall={downloadAndGenerate} />
          ) : (
            <>
              {problems.length > 0 && prompt.trim() && <ul className="problems small" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
              <button className="btn primary wide" disabled={busy || problems.length > 0} type="submit">
                {busy ? 'Starting…' : `Generate${variants > 1 ? ` ${variants} variants` : ''}${est ? ` · ${est}` : ''}`}
              </button>
            </>
          )}
        </div>
      </form>
      <section className="results" aria-label="Results">
        {results.length > 0 && (
          <div className="row"><span className="small muted">Recent results</span><span className="spacer" /><button className="link small" onClick={() => results.forEach((id) => { const j = jobs[id]; if (!j || !['queued', 'running'].includes(j.status)) removeResult(id); })}>Clear finished</button></div>
        )}
        {results.length === 0 && !downloading && (
          <div className="empty">
            <div className="empty-art" aria-hidden />
            <p>Results appear here. Every output is checked against the pixel-art contract (exact size, palette, alpha) before it is saved.</p>
          </div>
        )}
        {downloading && pending && (
          <article className="result-block panel pending-block">
            <div className="result-head">
              <strong className="prompt-text">{String(pending.request.prompt ?? '')}</strong>
              <span className="small muted mono">{String(pending.request.width)}×{String(pending.request.height)}</span>
            </div>
            <div className="job-head"><span className="badge neutral">waiting</span><span className="small">AI · starts after the model download ({Math.round((pendingInstall?.progress ?? 0) * 100)}%)</span></div>
          </article>
        )}
        {results.map((id) => jobs[id] && <ResultBlock key={id} jobId={id} onRemove={() => removeResult(id)} />)}
      </section>
    </div>
  );
}

/** One line under the engine switch saying what the choice means on this device. */
function EngineNote({ choice, ai, untested, jobs, side }: { choice: Choice; ai: EngineSummary | undefined; untested: boolean; jobs: Record<string, Job>; side: number }) {
  if (choice === 'procedural') return <p className="field-hint">Rule-based pixel art: instant, deterministic, works for every asset type.</p>;
  if (choice === 'auto') return <p className="field-hint">Uses the best engine benchmarked on this machine for each request.</p>;
  if (!ai) return null;
  const m = measurement(ai, jobs, side);
  const spi = m?.seconds ?? null;
  const where = deviceLabel(ai.qualification?.device ?? ai.compatibility.device);
  if (!ai.installed) {
    return <p className="field-hint">{shortName(ai)} generates sprites with a model that runs on this device. It downloads once ({formatBytes(ai.download_size)}).</p>;
  }
  if (untested && spi === null) return <p className="field-hint">{shortName(ai)} hasn’t been timed on this device yet; your first sprite shows how fast it is.</p>;
  return <p className="field-hint">{shortName(ai)}{where ? ` on ${where}` : ''}{m && spi ? `: ${estimateLabel(spi)} per image${m.side ? ` (measured at ${m.side} px)` : ' (benchmark)'}` : ''}. Sizes {ai.resolutions.sizes?.length ? ai.resolutions.sizes.join(', ') : `${ai.resolutions.min}–${ai.resolutions.max}`} px.</p>;
}

function InstallPanel({ engine, busy, blocked, onInstall }: { engine: EngineSummary; busy: boolean; blocked: boolean; onInstall: () => void }) {
  const c = engine.compatibility;
  const short = c.free_storage_bytes !== null && c.free_storage_bytes < c.download_bytes * 1.05;
  const can = c.compatible && !short;
  const slowCpu = c.warnings.find((w) => /slow|WebGPU unavailable/i.test(w));
  return (
    <div className="install-inline">
      <p className="small"><strong>Download {shortName(engine)} ({formatBytes(engine.download_size)})</strong> once to this {engine.compatibility.device === 'webgpu' || engine.compatibility.device === 'wasm' ? 'browser' : 'machine'}. Every file is checked against a pinned SHA-256.</p>
      {c.free_storage_bytes !== null && <p className="small muted">Storage available: {formatBytes(c.free_storage_bytes)}.</p>}
      {slowCpu && <p className="small warn-text">No usable GPU was found, so it will run on the CPU: about 1 minute per 16 px sprite, longer for 32 and 64 px.</p>}
      {!c.compatible && <p className="small error-text">Can’t run here: {c.reasons.join('; ')}</p>}
      {short && <p className="small error-text">Not enough storage: needs {formatBytes(c.download_bytes * 1.05)}, {formatBytes(c.free_storage_bytes)} available.</p>}
      <details className="small"><summary>Licences</summary>
        <ul>{engine.licenses.map((l) => <li key={l.component}>{l.component}: <strong>{l.license}</strong>{l.open_source ? '' : ' (not OSI open source)'}{l.restrictions ? ` (${l.restrictions})` : ''}{l.url?.startsWith('http') && <> · <a href={l.url} target="_blank" rel="noopener noreferrer">source</a></>}</li>)}</ul>
      </details>
      <button type="button" className="btn primary wide" disabled={!can || busy || blocked} onClick={onInstall}>
        {busy ? 'Starting…' : blocked ? 'Describe what to make first' : 'Accept licences, download and generate'}
      </button>
    </div>
  );
}

function engineTitle(job: Job, caps: ReturnType<typeof useApp>['caps']): string {
  if (job.engine === 'procedural') return 'Procedural';
  const e = caps?.engines.find((x) => x.id === job.engine);
  const dev = deviceLabel(job.device);
  return `AI · ${e ? shortName(e) : job.engine ?? 'engine'}${dev ? ` · ${dev}` : ''}`;
}

function ResultBlock({ jobId, onRemove }: { jobId: string; onRemove: () => void }) {
  const { rt, caps, jobs, setReferenceIds, referenceIds, toast, openInEditor } = useApp();
  const job = jobs[jobId];
  const [metas, setMetas] = useState<AssetMeta[]>([]);
  const ids = job.result?.asset_ids ?? [];
  useEffect(() => {
    if (job.status !== 'succeeded') return;
    Promise.all(ids.map((i) => rt.getAsset(i))).then(setMetas).catch((e) => toast(errorMessage(e), 'error'));
  }, [job.status, ids.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  // Live job events from the local engine may omit the request; it arrives with the full job.
  const req = (job.request ?? {}) as Record<string, unknown>;
  // Fallback notes are also copied into the result warnings; show each note once.
  const notes = (job.result?.warnings ?? []).filter((w) => !job.fallbacks?.includes(w));
  const download = async (m: AssetMeta) => {
    try {
      const scale = Math.max(1, Math.min(16, Math.floor(512 / Math.max(m.width, m.height))));
      const { blob, filename } = await rt.exportAsset(m.id, 'png', scale);
      downloadBlob(blob, filename);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <article className="result-block panel">
      <div className="result-head">
        <strong className="prompt-text">{String(req.prompt || req.asset_type || 'generation')}</strong>
        <span className="small muted mono">{String(req.width)}×{String(req.height)}</span>
        <span className="spacer" />
        {!['queued', 'running'].includes(job.status) && <button className="icon-btn" aria-label="Remove from results" title="Remove from results (the assets stay in Assets)" onClick={onRemove}>×</button>}
      </div>
      <JobLine job={job} onCancel={() => rt.cancelJob(job.id)} title={<span className="small">{engineTitle(job, caps)}</span>} />
      {notes.length > 0 && (
        <details className="small"><summary>{notes.length} note{notes.length > 1 ? 's' : ''}</summary><ul className="notes">{notes.map((w, i) => <li key={i}>{w}</li>)}</ul></details>
      )}
      <div className="thumbs">
        {metas.map((m) => (
          <figure key={m.id} className="thumb">
            <PixelImage assetId={m.id} alt={`${m.name} seed ${m.seed}`} size={m.frames > 1 || m.width > m.height * 1.5 ? 220 : 128} />
            <figcaption>
              <ValidationBadge meta={m} />
              <span className="small muted mono">seed {m.seed}</span>
              <div className="row gap-s">
                <button className="btn tiny" onClick={() => download(m)} aria-label={`Download PNG of ${m.name} seed ${m.seed}`}>PNG</button>
                <button className="btn tiny" onClick={() => openInEditor(m.id)}>Edit</button>
                <button className="btn tiny ghost" onClick={() => { setReferenceIds([...new Set([...referenceIds, m.id])].slice(0, 4)); toast('Added as reference', 'ok'); }}>Use as ref</button>
              </div>
            </figcaption>
          </figure>
        ))}
      </div>
    </article>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/store';
import { blobToBase64, cx, downloadBlob, errorMessage, fileToImageData, hexToRgb, imageDataToPngBlob, rgbToHex } from '../lib/util';
import { Swatches } from '../components/common';
import {
  blank, clearRect, cloneDoc, composite, extract, flattenSheet, flip, floodFill, History, line, newDoc, newLayer,
  normRect, paste, remapToPalette, replaceColor, rotate90, setPx, splitSheet, usedColors, type Doc, type Rect,
} from './model';
import type { AssetMeta } from '../runtime/types';

type Tool = 'pencil' | 'eraser' | 'fill' | 'picker' | 'line' | 'rect' | 'select' | 'move';
const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: 'pencil', label: 'Pencil', key: 'b' }, { id: 'eraser', label: 'Eraser', key: 'e' }, { id: 'fill', label: 'Fill', key: 'g' },
  { id: 'picker', label: 'Colour picker', key: 'i' }, { id: 'line', label: 'Line', key: 'l' }, { id: 'rect', label: 'Rectangle', key: 'u' },
  { id: 'select', label: 'Select', key: 'm' }, { id: 'move', label: 'Move selection', key: 'v' },
];
const ICON: Record<Tool, string> = { pencil: '✎', eraser: '⌫', fill: '◧', picker: '◉', line: '╱', rect: '▭', select: '⬚', move: '✥' };

interface Floating { buf: Uint8ClampedArray; w: number; h: number; x: number; y: number }

export default function Editor() {
  const { rt, caps, editorAsset, toast, bumpAssets } = useApp();
  const docRef = useRef<Doc>(newDoc(32, 32));
  const hist = useRef(new History());
  const [, setVer] = useState(0);
  const rerender = () => setVer((v) => v + 1);
  const [meta, setMeta] = useState<AssetMeta | null>(null);
  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState('#1a1c2c');
  const [color2, setColor2] = useState('#f4f4f4');
  const [alpha, setAlpha] = useState(255);
  const [brush, setBrush] = useState(1);
  const [mirror, setMirror] = useState(false);
  const [zoom, setZoom] = useState(12);
  const [grid, setGrid] = useState(true);
  const [frame, setFrame] = useState(0);
  const [layer, setLayer] = useState(0);
  const [onion, setOnion] = useState(true);
  const [tilePreview, setTilePreview] = useState(false);
  const [fps, setFps] = useState(8);
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState<Rect | null>(null);
  const [floating, setFloating] = useState<Floating | null>(null);
  const [preset, setPreset] = useState('');
  const [replaceFrom, setReplaceFrom] = useState<string | null>(null);
  const [newW, setNewW] = useState(32);
  const [newH, setNewH] = useState(32);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x0: number; y0: number; last: [number, number]; button: number; before: Doc } | null>(null);
  const [hover, setHover] = useState<[number, number] | null>(null);

  const d = docRef.current;
  const nFrames = d.pixels.length;

  const commit = (before: Doc) => { hist.current.push(before); rerender(); };
  const resetDoc = (doc: Doc) => { docRef.current = doc; hist.current.clear(); setFrame(0); setLayer(0); setSel(null); setFloating(null); rerender(); };

  // ------------------------------------------------------------------ load asset
  useEffect(() => {
    if (!editorAsset) return;
    (async () => {
      try {
        const m = await rt.getAsset(editorAsset);
        const img = await rt.assetImageData(editorAsset);
        let frames: Uint8ClampedArray[];
        let fw = img.width;
        let fh = img.height;
        if (m.frames > 1 && m.frame_width && m.frame_height) {
          fw = m.frame_width; fh = m.frame_height;
          frames = splitSheet(img, fw, fh, m.frames);
        } else frames = [new Uint8ClampedArray(img.data)];
        resetDoc(newDoc(fw, fh, frames));
        setMeta(m);
        if (m.palette?.length) setColor(m.palette[0]);
      } catch (e) {
        toast(`Could not open asset: ${errorMessage(e)}`, 'error');
      }
    })();
  }, [editorAsset]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------ rendering
  const draw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const doc = docRef.current;
    const reps = tilePreview ? 3 : 1;
    cv.width = doc.w * zoom * reps;
    cv.height = doc.h * zoom * reps;
    const ctx = cv.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    // checkerboard
    const cs = Math.max(4, zoom);
    for (let y = 0; y < cv.height; y += cs) for (let x = 0; x < cv.width; x += cs) {
      ctx.fillStyle = ((x / cs + y / cs) & 1) ? '#2b2d3a' : '#353848';
      ctx.fillRect(x, y, cs, cs);
    }
    const fr = Math.min(frame, doc.pixels.length - 1);
    const off = new OffscreenCanvas(doc.w, doc.h);
    const octx = off.getContext('2d')!;
    if (onion && fr > 0 && !playing) {
      octx.putImageData(new ImageData(composite(doc, fr - 1) as Uint8ClampedArray<ArrayBuffer>, doc.w, doc.h), 0, 0);
      ctx.globalAlpha = 0.25;
      ctx.drawImage(off, (reps === 3 ? doc.w * zoom : 0), (reps === 3 ? doc.h * zoom : 0), doc.w * zoom, doc.h * zoom);
      ctx.globalAlpha = 1;
    }
    const comp = composite(doc, fr);
    if (floating) paste(comp, doc.w, doc.h, floating.buf, floating.w, floating.h, floating.x, floating.y);
    octx.putImageData(new ImageData(comp as Uint8ClampedArray<ArrayBuffer>, doc.w, doc.h), 0, 0);
    for (let ty = 0; ty < reps; ty++) for (let tx = 0; tx < reps; tx++) {
      if (reps === 3 && !(tx === 1 && ty === 1)) ctx.globalAlpha = 0.75;
      ctx.drawImage(off, tx * doc.w * zoom, ty * doc.h * zoom, doc.w * zoom, doc.h * zoom);
      ctx.globalAlpha = 1;
    }
    const ox = reps === 3 ? doc.w * zoom : 0;
    const oy = reps === 3 ? doc.h * zoom : 0;
    if (grid && zoom >= 6) {
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= doc.w; x++) { ctx.moveTo(ox + x * zoom + 0.5, oy); ctx.lineTo(ox + x * zoom + 0.5, oy + doc.h * zoom); }
      for (let y = 0; y <= doc.h; y++) { ctx.moveTo(ox, oy + y * zoom + 0.5); ctx.lineTo(ox + doc.w * zoom, oy + y * zoom + 0.5); }
      ctx.stroke();
    }
    if (reps === 3) { ctx.strokeStyle = 'rgba(255,179,71,0.6)'; ctx.strokeRect(ox + 0.5, oy + 0.5, doc.w * zoom, doc.h * zoom); }
    const r = floating ? { x: floating.x, y: floating.y, w: floating.w, h: floating.h } : sel;
    if (r) {
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = '#ffb347';
      ctx.strokeRect(ox + r.x * zoom + 0.5, oy + r.y * zoom + 0.5, r.w * zoom - 1, r.h * zoom - 1);
      ctx.setLineDash([]);
    }
    if (hover && (tool === 'pencil' || tool === 'eraser')) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.strokeRect(ox + hover[0] * zoom + 0.5, oy + hover[1] * zoom + 0.5, brush * zoom - 1, brush * zoom - 1);
    }
  }, [zoom, grid, frame, onion, tilePreview, sel, floating, hover, tool, brush, playing]);

  useEffect(() => { draw(); });

  // animation preview
  useEffect(() => {
    const cv = previewRef.current;
    if (!cv) return;
    let f = 0;
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      const doc = docRef.current;
      if (t - last >= 1000 / fps) {
        last = t;
        cv.width = doc.w; cv.height = doc.h;
        const idx = playing ? f % doc.pixels.length : Math.min(frame, doc.pixels.length - 1);
        cv.getContext('2d')!.putImageData(new ImageData(composite(doc, idx) as Uint8ClampedArray<ArrayBuffer>, doc.w, doc.h), 0, 0);
        if (playing) setFrame(idx);
        f++;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------ painting
  const cur = () => docRef.current.pixels[Math.min(frame, docRef.current.pixels.length - 1)][Math.min(layer, docRef.current.layers.length - 1)];
  const paintColor = (button: number): number[] => {
    const [r, g, b] = hexToRgb(button === 2 ? color2 : color);
    return [r, g, b, alpha];
  };
  const stamp = (x: number, y: number, c: readonly number[]) => {
    const doc = docRef.current;
    const buf = cur();
    for (let dy = 0; dy < brush; dy++) for (let dx = 0; dx < brush; dx++) {
      setPx(buf, doc.w, doc.h, x + dx, y + dy, c);
      if (mirror) setPx(buf, doc.w, doc.h, doc.w - 1 - (x + dx), y + dy, c);
    }
  };
  const toPixel = (e: React.PointerEvent): [number, number] => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const doc = docRef.current;
    const scale = rect.width / canvasRef.current!.width;
    let x = Math.floor((e.clientX - rect.left) / scale / zoom);
    let y = Math.floor((e.clientY - rect.top) / scale / zoom);
    if (tilePreview) { x -= doc.w; y -= doc.h; }
    return [x, y];
  };

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    const [x, y] = toPixel(e);
    const doc = docRef.current;
    const before = cloneDoc(doc);
    drag.current = { x0: x, y0: y, last: [x, y], button: e.button, before };
    if (tool === 'pencil') { stamp(x, y, paintColor(e.button)); rerender(); }
    else if (tool === 'eraser') { stamp(x, y, [0, 0, 0, 0]); rerender(); }
    else if (tool === 'fill') {
      if (x >= 0 && y >= 0 && x < doc.w && y < doc.h) { floodFill(cur(), doc.w, doc.h, x, y, paintColor(e.button), !e.shiftKey); commit(before); }
      drag.current = null;
    } else if (tool === 'picker') {
      if (x >= 0 && y >= 0 && x < doc.w && y < doc.h) {
        const c = composite(doc, frame);
        const i = (y * doc.w + x) * 4;
        if (c[i + 3] > 0) (e.button === 2 ? setColor2 : setColor)(rgbToHex(c[i], c[i + 1], c[i + 2]));
      }
      drag.current = null;
    } else if (tool === 'select') { dropFloating(); setSel(normRect(x, y, x, y)); }
    else if (tool === 'move') {
      if (!floating && sel) {
        const buf = cur();
        const r = clampRect(sel);
        setFloating({ buf: extract(buf, doc.w, r), w: r.w, h: r.h, x: r.x, y: r.y });
        clearRect(buf, doc.w, r);
      }
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const [x, y] = toPixel(e);
    setHover([x, y]);
    const g = drag.current;
    if (!g) return;
    const [lx, ly] = g.last;
    if (tool === 'pencil' || tool === 'eraser') {
      const c = tool === 'eraser' ? [0, 0, 0, 0] : paintColor(g.button);
      line(lx, ly, x, y, (px, py) => stamp(px, py, c));
      rerender();
    } else if (tool === 'select') setSel(normRect(g.x0, g.y0, x, y));
    else if (tool === 'move' && floating) setFloating({ ...floating, x: floating.x + (x - lx), y: floating.y + (y - ly) });
    else if (tool === 'line' || tool === 'rect') {
      // preview on a restored copy
      docRef.current = cloneDoc(g.before);
      const doc = docRef.current;
      const c = paintColor(g.button);
      if (tool === 'line') line(g.x0, g.y0, x, y, (px, py) => stamp(px, py, c));
      else {
        const r = normRect(g.x0, g.y0, x, y);
        const buf = cur();
        for (let yy = r.y; yy < r.y + r.h; yy++) for (let xx = r.x; xx < r.x + r.w; xx++) {
          if (e.shiftKey || yy === r.y || yy === r.y + r.h - 1 || xx === r.x || xx === r.x + r.w - 1) setPx(buf, doc.w, doc.h, xx, yy, c);
        }
      }
      rerender();
    }
    g.last = [x, y];
  };
  const onUp = () => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    if (['pencil', 'eraser', 'line', 'rect'].includes(tool)) commit(g.before);
    if (tool === 'move' && floating) hist.current.push(g.before);
  };

  const clampRect = (r: Rect): Rect => {
    const doc = docRef.current;
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    return { x, y, w: Math.max(1, Math.min(doc.w, r.x + r.w) - x), h: Math.max(1, Math.min(doc.h, r.y + r.h) - y) };
  };
  const dropFloating = () => {
    if (!floating) return;
    const doc = docRef.current;
    paste(cur(), doc.w, doc.h, floating.buf, floating.w, floating.h, floating.x, floating.y);
    setSel({ x: floating.x, y: floating.y, w: floating.w, h: floating.h });
    setFloating(null);
    rerender();
  };

  // ------------------------------------------------------------------ transforms
  const transform = (kind: 'flipH' | 'flipV' | 'rot') => {
    const doc = docRef.current;
    const before = cloneDoc(doc);
    if (floating) {
      if (kind === 'rot') { const [b, w, h] = rotate90(floating.buf, floating.w, floating.h); setFloating({ ...floating, buf: b, w, h }); }
      else setFloating({ ...floating, buf: flip(floating.buf, floating.w, floating.h, kind === 'flipH') });
      return;
    }
    const r = sel ? clampRect(sel) : { x: 0, y: 0, w: doc.w, h: doc.h };
    const buf = cur();
    const part = extract(buf, doc.w, r);
    if (kind === 'rot') {
      if (!sel && doc.w !== doc.h) { toast('Rotate the whole layer only on square canvases, or select a region', 'error'); return; }
      const [b, w, h] = rotate90(part, r.w, r.h);
      clearRect(buf, doc.w, r);
      paste(buf, doc.w, doc.h, b, w, h, r.x, r.y);
    } else {
      clearRect(buf, doc.w, r);
      paste(buf, doc.w, doc.h, flip(part, r.w, r.h, kind === 'flipH'), r.w, r.h, r.x, r.y);
    }
    commit(before);
  };
  const deleteSelection = () => {
    if (floating) { setFloating(null); return; }
    if (!sel) return;
    const before = cloneDoc(docRef.current);
    clearRect(cur(), docRef.current.w, clampRect(sel));
    commit(before);
  };

  const undo = () => { dropFloating(); const p = hist.current.undo(cloneDoc(docRef.current)); if (p) { docRef.current = p; setFrame((f) => Math.min(f, p.pixels.length - 1)); setLayer((l) => Math.min(l, p.layers.length - 1)); rerender(); } };
  const redo = () => { const p = hist.current.redo(cloneDoc(docRef.current)); if (p) { docRef.current = p; rerender(); } };

  // ------------------------------------------------------------------ keyboard
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (mod) return;
      const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
      if (t) { if (t.id !== 'move') dropFloating(); setTool(t.id); return; }
      if (e.key === 'x') { setColor(color2); setColor2(color); }
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(48, z + 2));
      if (e.key === '-') setZoom((z) => Math.max(2, z - 2));
      if (e.key === '[') setBrush((b) => Math.max(1, b - 1));
      if (e.key === ']') setBrush((b) => Math.min(8, b + 1));
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
      if (e.key === 'Enter' || e.key === 'Escape') { dropFloating(); if (e.key === 'Escape') setSel(null); }
      if (e.key === ',') setFrame((f) => Math.max(0, f - 1));
      if (e.key === '.') setFrame((f) => Math.min(docRef.current.pixels.length - 1, f + 1));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  // ------------------------------------------------------------------ frames & layers
  const mutate = (fn: (doc: Doc) => void) => { const before = cloneDoc(docRef.current); dropFloating(); fn(docRef.current); commit(before); };
  const addFrame = (dup: boolean) => mutate((doc) => { const src = doc.pixels[frame]; doc.pixels.splice(frame + 1, 0, src.map((b) => (dup ? b.slice() : blank(doc.w, doc.h)))); setFrame(frame + 1); });
  const delFrame = () => { if (nFrames <= 1) return; mutate((doc) => { doc.pixels.splice(frame, 1); setFrame(Math.max(0, frame - 1)); }); };
  const moveFrame = (dir: -1 | 1) => { const to = frame + dir; if (to < 0 || to >= nFrames) return; mutate((doc) => { const [f] = doc.pixels.splice(frame, 1); doc.pixels.splice(to, 0, f); setFrame(to); }); };
  const addLayer = () => mutate((doc) => { doc.layers.push(newLayer(`Layer ${doc.layers.length + 1}`)); doc.pixels.forEach((fr) => fr.push(blank(doc.w, doc.h))); setLayer(doc.layers.length - 1); });
  const delLayer = () => { if (d.layers.length <= 1) return; mutate((doc) => { doc.layers.splice(layer, 1); doc.pixels.forEach((fr) => fr.splice(layer, 1)); setLayer(Math.max(0, layer - 1)); }); };
  const moveLayer = (dir: -1 | 1) => { const to = layer + dir; if (to < 0 || to >= d.layers.length) return; mutate((doc) => { const [l] = doc.layers.splice(layer, 1); doc.layers.splice(to, 0, l); doc.pixels.forEach((fr) => { const [b] = fr.splice(layer, 1); fr.splice(to, 0, b); }); setLayer(to); }); };
  const mergeDown = () => { if (layer === 0) return; mutate((doc) => {
    doc.pixels.forEach((fr) => { const top = fr[layer]; const bot = fr[layer - 1]; const op = doc.layers[layer].opacity;
      for (let i = 0; i < bot.length; i += 4) { const sa = (top[i + 3] / 255) * op; if (sa <= 0) continue; const da = bot[i + 3] / 255; const oa = sa + da * (1 - sa); for (let k = 0; k < 3; k++) bot[i + k] = Math.round((top[i + k] * sa + bot[i + k] * da * (1 - sa)) / oa); bot[i + 3] = Math.round(oa * 255); }
      fr.splice(layer, 1); });
    doc.layers.splice(layer, 1); setLayer(layer - 1); }); };

  // ------------------------------------------------------------------ IO
  const sheetData = () => { dropFloating(); return flattenSheet(docRef.current); };
  const save = async (overwrite: boolean) => {
    try {
      const img = sheetData();
      const data = await blobToBase64(await imageDataToPngBlob(img));
      const doc = docRef.current;
      const m = await rt.saveAsset({
        data, project: meta?.project ?? 'default', name: meta?.name ?? 'sketch', parent_id: meta?.id ?? null, overwrite: overwrite && !!meta,
        frames: doc.pixels.length, frame_width: doc.pixels.length > 1 ? doc.w : null, frame_height: doc.pixels.length > 1 ? doc.h : null,
        asset_type: (doc.pixels.length > 1 ? 'animation' : meta?.asset_type ?? 'sprite') as AssetMeta['asset_type'], tags: meta?.tags ?? [],
      });
      setMeta(m);
      bumpAssets();
      toast(overwrite ? 'Saved' : `Saved as new asset ${m.id.slice(-6)}`, 'ok');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const exportPng = async () => downloadBlob(await imageDataToPngBlob(sheetData()), `${meta?.name ?? 'sprite'}.png`);
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const img = await fileToImageData(f);
      if (img.width * img.height > 1024 * 1024) { toast('Image too large for the editor (max 1024×1024). Convert it first.', 'error'); return; }
      resetDoc(newDoc(img.width, img.height, [new Uint8ClampedArray(img.data)]));
      setMeta(null);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const palette = meta?.palette?.length ? meta.palette : usedColors(d).slice(0, 64);
  const presetColors = preset ? caps?.palettes?.[preset] ?? [] : [];

  return (
    <div className="editor">
      <aside className="panel tools" aria-label="Tools">
        <div className="tool-grid" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map((t) => (
            <button key={t.id} className={cx('tool', tool === t.id && 'on')} aria-pressed={tool === t.id} title={`${t.label} (${t.key.toUpperCase()})`} aria-label={t.label} onClick={() => { if (t.id !== 'move') dropFloating(); setTool(t.id); }}>
              <span aria-hidden>{ICON[t.id]}</span>
            </button>
          ))}
        </div>
        <div className="colors">
          <label className="color-well" title="Primary colour (left click)"><input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Primary colour" /></label>
          <label className="color-well small" title="Secondary colour (right click)"><input type="color" value={color2} onChange={(e) => setColor2(e.target.value)} aria-label="Secondary colour" /></label>
          <button className="btn tiny ghost" onClick={() => { setColor(color2); setColor2(color); }} title="Swap (X)">⇄</button>
        </div>
        <label className="small">Alpha {alpha}<input type="range" min={0} max={255} value={alpha} onChange={(e) => setAlpha(Number(e.target.value))} aria-label="Paint alpha" /></label>
        <label className="small">Brush {brush}px<input type="range" min={1} max={8} value={brush} onChange={(e) => setBrush(Number(e.target.value))} aria-label="Brush size" /></label>
        <label className="check small"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> Mirror X</label>
        <div className="row wrap gap-s">
          <button className="btn tiny" onClick={() => transform('flipH')} title="Flip horizontally">Flip H</button>
          <button className="btn tiny" onClick={() => transform('flipV')} title="Flip vertically">Flip V</button>
          <button className="btn tiny" onClick={() => transform('rot')} title="Rotate 90°">Rot 90</button>
          <button className="btn tiny ghost" onClick={deleteSelection} disabled={!sel && !floating}>Clear sel.</button>
        </div>
        <h3>Palette</h3>
        <Swatches colors={palette} selected={color} onPick={(c) => (replaceFrom === '' ? setReplaceFrom(c) : setColor(c))} />
        <div className="row wrap gap-s">
          {replaceFrom === null && <button className="btn tiny ghost" onClick={() => setReplaceFrom('')}>Replace colour…</button>}
          {replaceFrom === '' && <span className="small">Pick the colour to replace</span>}
          {replaceFrom && (
            <>
              <span className="small">Replace <span className="swatch inline" style={{ background: replaceFrom }} /> with <span className="swatch inline" style={{ background: color }} /></span>
              <button className="btn tiny" onClick={() => { mutate((doc) => { const n = replaceColor(doc, [...hexToRgb(replaceFrom), 255], [...hexToRgb(color), 255]); toast(`Replaced ${n} pixels`, 'ok'); }); setReplaceFrom(null); }}>Apply</button>
              <button className="btn tiny ghost" onClick={() => setReplaceFrom(null)}>Cancel</button>
            </>
          )}
        </div>
        <select value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Palette preset">
          <option value="">Preset palettes…</option>
          {Object.keys(caps?.palettes ?? {}).map((p) => <option key={p}>{p}</option>)}
        </select>
        {presetColors.length > 0 && (
          <>
            <Swatches colors={presetColors} selected={color} onPick={setColor} />
            <button className="btn tiny" onClick={() => mutate((doc) => remapToPalette(doc, presetColors.map(hexToRgb)))}>Remap image to {preset}</button>
          </>
        )}
      </aside>
      <section className="canvas-area">
        <div className="toolbar">
          <button className="btn tiny" onClick={undo} disabled={!hist.current.canUndo} aria-label="Undo (Ctrl+Z)">Undo</button>
          <button className="btn tiny" onClick={redo} disabled={!hist.current.canRedo} aria-label="Redo (Ctrl+Shift+Z)">Redo</button>
          <span className="sep" />
          <button className="btn tiny" onClick={() => setZoom((z) => Math.max(2, z - 2))} aria-label="Zoom out">−</button>
          <span className="mono small">{zoom * 100}%</span>
          <button className="btn tiny" onClick={() => setZoom((z) => Math.min(48, z + 2))} aria-label="Zoom in">+</button>
          <label className="check small"><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grid</label>
          <label className="check small"><input type="checkbox" checked={tilePreview} onChange={(e) => setTilePreview(e.target.checked)} /> Tile 3×3</label>
          <span className="spacer" />
          <span className="mono small muted">{d.w}×{d.h}{hover && hover[0] >= 0 && hover[1] >= 0 && hover[0] < d.w && hover[1] < d.h ? ` · ${hover[0]},${hover[1]}` : ''}</span>
        </div>
        <div className="canvas-scroll">
          <canvas ref={canvasRef} className="pixel-canvas" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)} onContextMenu={(e) => e.preventDefault()} aria-label="Pixel canvas" role="img" />
        </div>
        <div className="timeline panel" aria-label="Animation frames">
          <div className="row gap-s wrap">
            <strong className="small">Frames</strong>
            {d.pixels.map((_, i) => (
              <button key={i} className={cx('frame-btn', i === frame && 'on')} onClick={() => { dropFloating(); setFrame(i); }} aria-label={`Frame ${i + 1}`} aria-pressed={i === frame}>{i + 1}</button>
            ))}
            <button className="btn tiny" onClick={() => addFrame(false)}>+ New</button>
            <button className="btn tiny" onClick={() => addFrame(true)}>Duplicate</button>
            <button className="btn tiny ghost" onClick={() => moveFrame(-1)} aria-label="Move frame left">◀</button>
            <button className="btn tiny ghost" onClick={() => moveFrame(1)} aria-label="Move frame right">▶</button>
            <button className="btn tiny danger" onClick={delFrame} disabled={nFrames <= 1}>Delete</button>
            <label className="check small"><input type="checkbox" checked={onion} onChange={(e) => setOnion(e.target.checked)} /> Onion skin</label>
            <span className="spacer" />
            <button className="btn tiny" onClick={() => setPlaying((p) => !p)} disabled={nFrames <= 1}>{playing ? 'Stop' : 'Play'}</button>
            <label className="small">FPS <input type="number" min={1} max={30} value={fps} onChange={(e) => setFps(Number(e.target.value))} style={{ width: 52 }} /></label>
            <canvas ref={previewRef} className="anim-preview checker" aria-label="Animation preview" />
          </div>
        </div>
      </section>
      <aside className="panel side" aria-label="Layers and file">
        <h3>Layers</h3>
        <ul className="layers">
          {[...d.layers].map((l, i) => ({ l, i })).reverse().map(({ l, i }) => (
            <li key={l.id} className={cx(i === layer && 'on')}>
              <button className="icon-btn" aria-label={l.visible ? 'Hide layer' : 'Show layer'} onClick={() => { l.visible = !l.visible; rerender(); }}>{l.visible ? '◉' : '○'}</button>
              <input className="layer-name" value={l.name} onChange={(e) => { l.name = e.target.value; rerender(); }} onFocus={() => setLayer(i)} aria-label="Layer name" />
              <input type="range" min={0} max={1} step={0.05} value={l.opacity} onChange={(e) => { l.opacity = Number(e.target.value); rerender(); }} aria-label="Layer opacity" title={`Opacity ${Math.round(l.opacity * 100)}%`} />
            </li>
          ))}
        </ul>
        <div className="row wrap gap-s">
          <button className="btn tiny" onClick={addLayer}>+ Layer</button>
          <button className="btn tiny ghost" onClick={() => moveLayer(1)} aria-label="Move layer up">▲</button>
          <button className="btn tiny ghost" onClick={() => moveLayer(-1)} aria-label="Move layer down">▼</button>
          <button className="btn tiny ghost" onClick={mergeDown} disabled={layer === 0}>Merge ↓</button>
          <button className="btn tiny danger" onClick={delLayer} disabled={d.layers.length <= 1}>Delete</button>
        </div>
        <h3>File</h3>
        <p className="small muted">{meta ? <>Editing <strong>{meta.name}</strong> ({meta.project})</> : 'Unsaved sketch'}</p>
        <div className="row wrap gap-s">
          {meta && <button className="btn small primary" onClick={() => save(true)}>Save</button>}
          <button className="btn small" onClick={() => save(false)}>Save as new</button>
          <button className="btn small ghost" onClick={exportPng}>Export PNG{nFrames > 1 ? ' sheet' : ''}</button>
          <label className="btn small ghost">Import image<input type="file" accept="image/png,image/gif,image/webp,image/jpeg" hidden onChange={(e) => importFile(e.target.files?.[0])} /></label>
        </div>
        <div className="row gap-s">
          <input type="number" min={1} max={512} value={newW} onChange={(e) => setNewW(Number(e.target.value))} aria-label="New canvas width" style={{ width: 64 }} />
          <span>×</span>
          <input type="number" min={1} max={512} value={newH} onChange={(e) => setNewH(Number(e.target.value))} aria-label="New canvas height" style={{ width: 64 }} />
          <button className="btn tiny" onClick={() => { if (hist.current.canUndo && !confirm('Discard the current canvas?')) return; resetDoc(newDoc(Math.max(1, Math.min(512, newW)), Math.max(1, Math.min(512, newH)))); setMeta(null); }}>New canvas</button>
        </div>
        <p className="small muted">Keys: B pencil · E eraser · G fill (Shift: all matching) · I pick · L line · U rect (Shift: filled) · M select · V move · X swap · [ ] brush · , . frames · Ctrl+Z/Y</p>
      </aside>
    </div>
  );
}

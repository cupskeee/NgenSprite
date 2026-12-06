import { useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { errorMessage, formatBytes } from '../lib/util';
import { NativeRuntime, logout } from '../runtime/native';
import type { StorageInfo } from '../runtime/types';

export function SettingsPage() {
  const { rt, caps, toast, bumpAssets } = useApp();
  const [st, setSt] = useState<StorageInfo | null>(null);
  const load = () => rt.storage().then(setSt).catch((e) => toast(errorMessage(e), 'error'));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const origin = window.location.origin;
  return (
    <div className="settings-page">
      <section className="panel">
        <h1>Storage</h1>
        {st && (
          <dl className="kv">
            <dt>Workspace</dt><dd className="mono">{st.workspace}</dd>
            {Object.entries(st.projects).map(([p, b]) => <span key={p} style={{ display: 'contents' }}><dt>Project {p}</dt><dd>{formatBytes(b)}</dd></span>)}
            {st.models.blobs_bytes !== undefined && <><dt>Model cache</dt><dd>{formatBytes(st.models.blobs_bytes)}{st.models.partial_bytes ? ` (+${formatBytes(st.models.partial_bytes)} partial downloads)` : ''}</dd></>}
            {st.models.usage_bytes !== undefined && <><dt>Browser storage</dt><dd>{formatBytes(st.models.usage_bytes)} used of {formatBytes(st.models.quota_bytes)} allowed for this site · {st.models.persisted ? 'kept (persistent)' : 'the browser may clear it when space runs low'}</dd></>}
            {st.models.free_bytes !== undefined && <><dt>{rt.kind === 'browser' ? 'Storage left for this site' : 'Free disk'}</dt><dd>{formatBytes(st.models.free_bytes)}</dd></>}
            {st.installed.map((i) => <span key={i.engine_id} style={{ display: 'contents' }}><dt>{i.engine_id}</dt><dd>{i.version} · {formatBytes(i.size)}</dd></span>)}
          </dl>
        )}
        <div className="row wrap gap-s">
          {rt.kind === 'browser' && st && !st.models.persisted && navigator.storage?.persist && (
            <button className="btn small primary" onClick={async () => {
              const ok = await navigator.storage.persist().catch(() => false);
              toast(ok ? 'This browser will keep your projects and models' : 'The browser declined; it decides based on how often you use the site. Export your projects to keep backups.', ok ? 'ok' : 'info');
              void load();
            }}>Keep my data</button>
          )}
          <button className="btn small" onClick={async () => { const n = await rt.rebuildIndex(); toast(`Index rebuilt from project files: ${n} assets`, 'ok'); bumpAssets(); }}>Rebuild index</button>
          {rt instanceof NativeRuntime && <button className="btn small" onClick={async () => { const r = await rt.backup(); toast(`Backup written: ${r.backup} (${formatBytes(r.size)})`, 'ok'); }}>Back up workspace</button>}
          {rt instanceof NativeRuntime && <button className="btn small ghost" onClick={async () => { const r = await rt.gcModels(); toast(`Freed ${formatBytes(r.freed_bytes)}`, 'ok'); void load(); }}>Clean model cache</button>}
        </div>
        {rt.kind === 'browser' && <p className="small warn-text">Browsers can evict their storage. Export your projects from the Assets page to keep backups.</p>}
      </section>
      {rt.kind === 'native' && (
        <section className="panel">
          <h2>MCP integration</h2>
          <p className="small">Agents and IDE assistants connect to this engine and share its queue, models and workspace. Tools: <code>get_capabilities</code>, <code>generate</code>, <code>convert_image</code>, <code>get_job</code>, <code>cancel_job</code>, <code>find_assets</code>.</p>
          <h3>stdio (Claude Desktop, Cursor, …)</h3>
          <pre className="json small">{JSON.stringify({ mcpServers: { ngensprite: { command: 'ngensprite', args: ['mcp'] } } }, null, 2)}</pre>
          <h3>Streamable HTTP</h3>
          <pre className="json small">{`URL:    ${origin}/mcp/\nHeader: Authorization: Bearer <output of \`ngensprite token\`>`}</pre>
          <p className="small muted">Run <code>ngensprite mcp-config --client claude-code|claude-desktop|cursor|vscode|http</code> to print a template.</p>
        </section>
      )}
      <section className="panel">
        <h2>About</h2>
        <dl className="kv small">
          <dt>Version</dt><dd>{caps?.version} (pipeline {caps?.pipeline_version})</dd>
          <dt>Runtime</dt><dd>{rt.kind === 'native' ? `native engine (${caps?.deployment})` : 'browser'}</dd>
          <dt>Telemetry</dt><dd>none</dd>
          <dt>Offline</dt><dd>{caps?.offline ? 'yes: downloads disabled' : 'downloads only when you ask'}</dd>
        </dl>
        {rt.kind === 'native' && <button className="btn small ghost" onClick={async () => { await logout(); window.location.reload(); }}>Sign out of this browser</button>}
      </section>
    </div>
  );
}

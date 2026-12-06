import { useState } from 'react';
import { REPO_URL } from '../lib/util';

const INSTALL_UNIX = `git clone ${REPO_URL ?? 'https://github.com/cupskeee/NgenSprite.git'} ngensprite && cd ngensprite
scripts/install.sh
ngensprite serve --open`;

/** Entry page of the static website: Local Engine / No Local Engine / Self-Hosted (spec §1, §4). */
export function Landing({ onBrowser }: { onBrowser: () => void }) {
  const [show, setShow] = useState<'local' | 'self' | null>(null);
  return (
    <div className="landing">
      <header className="landing-head">
        <div className="brand big"><span className="brand-mark" aria-hidden />NgenSprite</div>
        <p className="tagline">Local-first pixel art generation and editing. Free and open source. No accounts, credits or cloud inference.</p>
      </header>
      <section className="choices" aria-label="Choose how to run NgenSprite">
        <article className="choice">
          <h2>Local Engine</h2>
          <p>Install the native engine. It serves the studio at a local browser address and uses your GPU or CPU to run AI models and procedural generators.</p>
          <ul className="ticks">
            <li>Hardware detection and measured profiles</li>
            <li>AI engines: LiliPixel, SD 1.5, SDXL, FLUX.2 klein</li>
            <li>REST API, CLI and MCP for agents</li>
          </ul>
          <button className="btn primary" onClick={() => setShow(show === 'local' ? null : 'local')}>Install the Local Engine</button>
          {show === 'local' && (
            <div className="install-box">
              <p>macOS / Linux:</p>
              <pre><code>{INSTALL_UNIX}</code></pre>
              <p>Windows (PowerShell): <code>scripts\install.ps1</code>, then <code>ngensprite serve --open</code>.</p>
              <p className="small muted">When the engine is running, open the address it prints (http://127.0.0.1:7860/#token=…).</p>
            </div>
          )}
        </article>
        <article className="choice">
          <h2>No Local Engine</h2>
          <p>Open the studio right here, with nothing to install. Procedural generation, pixel processing and editing run in your browser. AI inference (LiliPixel, running in your browser) downloads its model only when you ask.</p>
          <ul className="ticks">
            <li>Nothing to install</li>
            <li>Assets stay in browser storage; export them to keep them safe</li>
            <li>Same asset and project formats as the engine</li>
          </ul>
          <button className="btn primary" onClick={onBrowser}>Open browser studio</button>
        </article>
        <article className="choice">
          <h2>Self-Hosted</h2>
          <p>Run the same native runtime on your own server or workstation, configure it yourself, and share it on your network over TLS.</p>
          <ul className="ticks">
            <li>Independent deployment, no project infrastructure</li>
            <li>Docker or native install</li>
            <li>Token-authenticated API and MCP</li>
          </ul>
          {REPO_URL ? (
            <a className="btn primary" href={REPO_URL} rel="noopener noreferrer">Go to the repository</a>
          ) : (
            <button className="btn primary" onClick={() => setShow(show === 'self' ? null : 'self')}>Self-hosting guide</button>
          )}
          {show === 'self' && (
            <div className="install-box">
              <p>Clone the project repository, then run either of these:</p>
              <pre><code>{`docker compose up -d            # CPU image
# or
scripts/install.sh && ngensprite serve --host 0.0.0.0 --allow-remote \\
  --tls-cert cert.pem --tls-key key.pem --allowed-host studio.example.lan`}</code></pre>
              <p className="small muted">See docs/SELF_HOSTING.md in the repository. This build has no repository link configured (it is set with VITE_REPO_URL when the site is published).</p>
            </div>
          )}
        </article>
      </section>
      <footer className="landing-foot small muted">Apache-2.0 · No telemetry · Model licences are listed for each engine before you download it.</footer>
    </div>
  );
}

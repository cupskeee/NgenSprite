import { useState } from 'react';
import { login } from '../runtime/native';

/** Shown when an engine is serving this page but the browser has no session yet. */
export function Connect({ onConnected, onBrowser }: { onConnected: () => void; onBrowser: () => void }) {
  const [token, setToken] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (await login(token.trim())) onConnected();
    else setErr('That token was not accepted.');
  };
  return (
    <div className="landing narrow">
      <div className="brand big"><span className="brand-mark" aria-hidden />NgenSprite</div>
      <form className="card" onSubmit={submit}>
        <h2>Connect to this engine</h2>
        <p>The engine needs its access token. Open the address that <code>ngensprite serve</code> printed, or paste the output of <code>ngensprite token</code> here.</p>
        <label className="field">
          <span className="field-label">Token</span>
          <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} required />
        </label>
        {err && <p className="error-text" role="alert">{err}</p>}
        <div className="row gap">
          <button className="btn primary" type="submit">Connect</button>
          <button className="btn ghost" type="button" onClick={onBrowser}>Use the browser studio instead</button>
        </div>
      </form>
    </div>
  );
}

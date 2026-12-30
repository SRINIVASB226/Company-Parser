import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import App from './App.jsx';

function Login({ onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('POST', '/login', { password }); onDone(); } catch (err) { setError(err.message); setPassword(''); } finally { setBusy(false); }
  }
  return (
    <main className="gate"><form className="stack" onSubmit={submit}>
      <h1>Vibo</h1>
      <input type="text" name="username" autoComplete="username" value="vibo" readOnly hidden />
      <label>Password<input type="password" autoComplete="current-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={!password || busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <details><summary className="muted">Forgot your password?</summary><p className="muted">On the computer that runs Vibo, open a terminal in its folder and run <code>npm run reset-password</code>. Your leads are kept.</p></details>
    </form></main>
  );
}

export default function Root() {
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api('GET', '/session').then(s => { setSession(s); setError(''); }).catch(e => setError(e.message)), []);
  useEffect(() => { load(); addEventListener('vibo-signed-out', load); return () => removeEventListener('vibo-signed-out', load); }, [load]);
  if (!session) return error ? <main className="gate"><div className="stack"><p className="error" role="alert">{error}</p><button onClick={load}>Try again</button></div></main> : null;
  if (session.blocked) return <main className="gate"><div className="stack"><h1>Vibo</h1><p>Access from the internet is off until a password is set. Open Vibo on the computer that runs it, then go to Settings and Password.</p></div></main>;
  if (session.passwordSet && !session.signedIn) return <Login onDone={load} />;
  return <App passwordSet={session.passwordSet} onSession={load} />;
}

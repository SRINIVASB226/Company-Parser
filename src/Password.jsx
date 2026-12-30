import { useState } from 'react';
import { api } from './api.js';

export default function Password({ isSet, onSession }) {
  const [f, setF] = useState({ current: '', password: '', again: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const bind = k => ({ type: 'password', value: f[k], onChange: e => setF({ ...f, [k]: e.target.value }) });
  async function save(e) {
    e.preventDefault(); setMsg(null);
    if (f.password !== f.again) return setMsg({ error: 'The two new passwords are different.' });
    setBusy(true);
    try { await api('POST', '/password', { current: f.current, password: f.password }); setF({ current: '', password: '', again: '' }); setMsg({ ok: isSet ? 'Password changed. Other browsers were signed out.' : 'Password login is on.' }); onSession(); }
    catch (err) { setMsg({ error: err.message }); } finally { setBusy(false); }
  }
  const signOut = everywhere => api('POST', '/logout', { everywhere }).then(onSession).catch(e => setMsg({ error: e.message }));
  return (
    <div className="narrow stack">
      <p className="muted">{isSet ? 'Vibo asks for this password in every new browser, on this computer and over the internet. You stay signed in for 30 days.' : 'Set a password to protect your leads and email account. Until you do, Vibo can only be opened on this computer.'}</p>
      <form className="stack" onSubmit={save}>
        <input type="text" name="username" autoComplete="username" value="vibo" readOnly hidden />
        {isSet && <label>Current password<input autoComplete="current-password" required {...bind('current')} /></label>}
        <label>New password, at least 10 characters<input autoComplete="new-password" minLength={10} maxLength={200} required {...bind('password')} /></label>
        <label>New password again<input autoComplete="new-password" required {...bind('again')} /></label>
        {msg?.error && <p className="error" role="alert">{msg.error}</p>}
        {msg?.ok && <p className="ok" role="status">{msg.ok}</p>}
        <div className="row end"><button className="primary" disabled={busy || !f.password || !f.again || (isSet && !f.current)}>{isSet ? 'Change password' : 'Set password'}</button></div>
      </form>
      {isSet && <><h3>Sign out</h3><div className="row start"><button onClick={() => signOut(false)}>Sign out here</button><button onClick={() => signOut(true)}>Sign out of every browser</button></div></>}
    </div>
  );
}

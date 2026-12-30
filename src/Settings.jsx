import { useState } from 'react';
import { api } from './api.js';
import { SetupStatus } from './Claude.jsx';
import Logs from './Logs.jsx';
import Password from './Password.jsx';

const TABS = { settings: 'Settings', password: 'Password', status: 'Setup status', logs: 'Activity log' };

export default function Settings({ settings, status, onSaved, onOpen, tab, setTab, passwordSet, onSession }) {
  const [f, setF] = useState({ senderName: '', smtpUser: '', smtpHost: 'smtp.gmail.com', smtpPort: '465', imapHost: '', ...settings, smtpPass: '', blocked: settings.blocked.join('\n') });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const check = k => ({ type: 'checkbox', checked: f[k] === '1', onChange: e => setF({ ...f, [k]: e.target.checked ? '1' : '0' }) });
  const bind = k => ({ value: f[k], onChange: e => setF({ ...f, [k]: e.target.value }) });

  async function save(test) {
    setBusy(true); setMsg(null);
    try {
      const { hasPassword, ...body } = f;
      const saved = await api('PUT', '/settings', body); onSaved(saved);
      if (test) { const r = await api('POST', '/settings/test'); setMsg(r.repliesError ? { error: `Sending works. ${r.repliesError}` } : { ok: saved.checkReplies === '1' ? 'Connected. Sending and reply detection both work.' : 'Connected. You can send email.' }); } else setMsg({ ok: 'Saved.' });
    } catch (e) { setMsg({ error: e.message }); } finally { setBusy(false); }
  }
  return (
    <div className="settings">
      <h2>Settings</h2>
      <div className="segmented tabs" role="tablist">{Object.entries(TABS).map(([k, v]) => <button key={k} role="tab" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)}>{v}</button>)}</div>
      {tab === 'status' && <div className="narrow"><SetupStatus status={status} /></div>}
      {tab === 'password' && <Password isSet={passwordSet} onSession={onSession} />}
      {tab === 'logs' && <Logs rev={status?.rev} onOpen={onOpen} />}
      {/* Kept in place while other tabs are open, so unsaved changes are not lost. */}
      <form className="narrow" hidden={tab !== 'settings'} onSubmit={e => { e.preventDefault(); save(false); }}>
        <h3>About you</h3>
        <p className="muted">Describe your company under Rules and persona.</p>
        <label>Your name<input {...bind('senderName')} /></label>
        <h3>Email account</h3>
        <p className="muted">For Gmail, turn on 2-Step Verification, then create an <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">App Password</a>. It is stored only on this computer.</p>
        <label>Email address<input type="email" autoComplete="off" {...bind('smtpUser')} /></label>
        <label>App password<input type="password" autoComplete="new-password" placeholder={settings.hasPassword ? 'Saved. Leave blank to keep it.' : ''} {...bind('smtpPass')} /></label>
        <div className="row"><label className="grow">Mail server<input {...bind('smtpHost')} /></label><label className="port">Port<input inputMode="numeric" {...bind('smtpPort')} /></label></div>
        <h3>Replies and follow-ups</h3>
        <label className="check"><input {...check('checkReplies')} />Detect replies in my inbox</label>
        <p className="muted">Checks sender and thread details of new inbox emails every 5 minutes, and opens only those from leads you emailed. Nothing in your inbox is changed.</p>
        <div className="row even"><label>Days before a follow-up<input type="number" min="1" max="60" required {...bind('followUpDays')} /></label>
          <label>Follow-ups per lead<input type="number" min="0" max="5" required {...bind('followUpMax')} /></label></div>
        <label className="check"><input {...check('autoFollowUp')} />Have Claude draft follow-ups when they are due</label>
        <label>Incoming mail server<input placeholder="Automatic, e.g. imap.gmail.com" {...bind('imapHost')} /></label>
        <h3>Sending safeguards</h3>
        <label>Opt-out line, added to every email<textarea rows="2" {...bind('optOutText')} /></label>
        <div className="row even"><label>Most emails to send per day<input type="number" min="1" max="500" required {...bind('dailyLimit')} /></label>
          <label>Minutes between automatic emails<input type="number" min="1" max="240" required {...bind('autoGap')} /></label></div>
        <label>Do not contact, one address or domain per line<textarea rows="3" placeholder={'name@company.com\ncompany.com'} {...bind('blocked')} /></label>
        {msg?.error && <p className="error" role="alert">{msg.error}</p>}
        {msg?.ok && <p className="ok" role="status">{msg.ok}</p>}
        <div className="row end">
          <button type="button" disabled={busy} onClick={() => save(true)}>{busy ? 'Checking…' : 'Save and test'}</button>
          <button className="primary" disabled={busy}>Save</button>
        </div>
      </form>
    </div>
  );
}

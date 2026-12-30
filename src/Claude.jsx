import { useCallback, useEffect, useRef, useState } from 'react';
import { api, hostOf, STATUS } from './api.js';

const EXAMPLES = [
  ['Status report', 'Give me a status report of my whole setup: what is working, what needs my attention, and what I should do next.'],
  ['Draft for new leads', 'Write a draft for every new lead that has an email address. The email is to '],
  ['Scan and draft', 'Scan these websites, then write each one a draft to \n\n'],
  ['Write due follow-ups', 'Write a follow-up for every lead that is due one.'],
  ['Who to contact first', 'Which leads look most worth contacting first, and why?'],
];
const STATE = { waiting: 'Waiting', running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

export function claudeState(s) {
  if (!s) return { kind: 'idle', text: 'Checking…' };
  if (s.offline) return { kind: 'bad', text: 'App server is not running' };
  const { account, active, lastError } = s.claude;
  if (active.length) return { kind: 'working', text: active.map(a => a.label).join(', ') };
  if (account && !account.signedIn) return { kind: 'bad', text: account.missing ? 'Claude Code not found' : 'Signed out' };
  if (/usage limit/i.test(lastError)) return { kind: 'bad', text: 'Usage limit reached' };
  return { kind: 'idle', text: account ? 'Ready' : 'Checking…' };
}

export default function Claude({ status, onOpen, onChange }) {
  const [all, setAll] = useState(false);
  const [showTasks, setShowTasks] = useState(false);
  const [open, setOpen] = useState(false);
  const root = useRef(null), input = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = e => { if (!root.current?.contains(e.target)) setOpen(false); };
    const esc = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const [tasks, setTasks] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => api('GET', '/tasks').then(setTasks).catch(e => setError(e.message)), []);
  useEffect(() => { load(); }, [status?.rev, load]);

  async function assign(e) {
    e.preventDefault(); setError('');
    try { setTasks(await api('POST', '/tasks', { prompt })); setPrompt(''); setShowTasks(true); setOpen(true); onChange(); } catch (err) { setError(err.message); }
  }
  const stop = id => api('POST', '/tasks/stop', { id }).then(setTasks).catch(e => setError(e.message));
  const s = status, state = claudeState(s);

  return (
    <div className="dock" id="claude" ref={root} role="region" aria-label="Claude">
      {open && (
        <div className="dock-panel" id="claude-panel">
          <div className="quick">{EXAMPLES.map(([name, text]) => <button type="button" className="small" key={name} onClick={() => { setPrompt(text); input.current.focus(); }}>{name}</button>)}</div>
          <p className="muted">Tasks can scan, draft and update leads. They never send or delete.</p>
          <details className="tasks" open={showTasks} onToggle={e => setShowTasks(e.currentTarget.open)}>
            <summary>Recent tasks <span className="muted">({tasks.length}{tasks.some(t => t.state === 'running') && ', 1 working'})</span></summary>
            {!tasks.length && <p className="muted">Tasks you assign, and Claude's answers, are kept here.</p>}
            {(all ? tasks : tasks.slice(0, 2)).map(t => (
              <article className="task" key={t.id}>
                <div className="row top"><p className="pre task-prompt">{t.prompt}</p><span className={`t-${t.state}`}>{STATE[t.state]}</span></div>
                {t.reply && <p className="pre">{t.reply}</p>}
                {t.steps.length > 0 && <ul>{t.steps.map((x, i) => <li key={i} className={x.ok ? '' : 'notice'}>{x.leadId ? <button className="link" onClick={() => { setOpen(false); onOpen(x.leadId); }}>{x.text}</button> : x.text}</li>)}</ul>}
                <div className="row"><span className="muted">{new Date(t.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  {['waiting', 'running'].includes(t.state) && <button className="small" onClick={() => stop(t.id)}>Stop</button>}</div>
              </article>
            ))}
            {tasks.length > 2 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${tasks.length}`}</button>}
          </details>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <form className="dock-bar" onSubmit={assign}>
        <button type="button" className={`dock-state is-${state.kind}`} aria-expanded={open} aria-controls="claude-panel" title={state.text} onClick={() => setOpen(!open)}>
          <span className="dot" /><span className="claude-text"><b>Claude</b><span className="ellipsis" role="status">{state.text}</span></span>
        </button>
        <textarea ref={input} rows="1" aria-label="Give Claude a task" placeholder="Give Claude a task" value={prompt} onFocus={() => setOpen(true)} onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (prompt.trim()) assign(e); } }} />
        <button className="primary" disabled={!prompt.trim()}>Assign</button>
      </form>
    </div>
  );
}

export function SetupStatus({ status: s }) {
  if (!s || s.offline) return <p className="muted">Checking…</p>;
  return (
            <dl className="wide">
              <dt>Claude</dt><dd>{!s.claude.account ? 'Checking…' : s.claude.account.signedIn ? <>Signed in{s.claude.account.plan && `, ${s.claude.account.plan[0].toUpperCase()}${s.claude.account.plan.slice(1)} plan`}</> : <span className="error">Not signed in. Run "claude" in a terminal.</span>}
                {s.claude.lastError && <p className="notice">{s.claude.lastError}</p>}</dd>
              <dt>Working on</dt><dd>{s.claude.active.length ? s.claude.active.map((a, i) => <div key={i}>{a.label}</div>) : 'Nothing right now'}{s.claude.waiting > 0 && <div className="muted">{s.claude.waiting} more waiting</div>}</dd>
              <dt>List scanning</dt><dd>{s.queue.paused && s.queue.waiting ? <span className="notice">Paused, {s.queue.waiting} waiting</span> : s.queue.current ? `Scanning ${hostOf(s.queue.current)}, ${s.queue.waiting} waiting` : 'Nothing waiting'}</dd>
              <dt>Password login</dt><dd>{s.passwordSet ? 'On' : <span className="notice">Not set. Internet access is blocked.</span>}</dd>
              <dt>Email account</dt><dd>{s.email || <span className="notice">Not connected. Add it in Settings.</span>}</dd>
              <dt>Replies</dt><dd>{!s.replies.on ? 'Detection is off' : s.replies.error ? <span className="error">{s.replies.error}</span> : s.email ? 'Checked every 5 minutes' : 'Needs an email account'}</dd>
              <dt>Follow-ups</dt><dd>{s.followUps.due} due, {s.followUps.drafted} ready to send</dd>
              <dt>Your details</dt><dd>{s.named ? 'Filled in' : <span className="notice">Add your name in Settings and describe your company in Rules and persona.</span>}</dd>
              <dt>Sending</dt><dd>{s.auto.mode === 'auto' ? 'Automatic' : 'Manual, you approve each email'}</dd>
              <dt>Sent today</dt><dd>{s.sentToday} of {s.dailyLimit}</dd>
              <dt>Do not contact</dt><dd>{s.blocked} {s.blocked === 1 ? 'entry' : 'entries'}</dd>
              <dt>Leads</dt><dd>{Object.keys(STATUS).filter(k => s.counts.status[k]).map(k => <div key={k}>{s.counts.status[k]} {STATUS[k].toLowerCase()}</div>)}{!Object.keys(s.counts.status).length && 'None yet'}
                {s.counts.scan.failed > 0 && <div className="notice">{s.counts.scan.failed} failed to scan</div>}</dd>
            </dl>
  );
}

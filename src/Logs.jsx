import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const KINDS = { '': 'Everything', problems: 'Problems only', scan: 'Scanning', draft: 'Drafts', email: 'Emails', reply: 'Replies', auto: 'Sending mode', task: 'Tasks', lead: 'Leads', claude: 'Claude', settings: 'Settings', security: 'Security', system: 'System' };
const PAGE = 100;

export default function Logs({ rev, onOpen }) {
  const [kind, setKind] = useState('');
  const [rows, setRows] = useState(null);
  const [older, setOlder] = useState([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const get = useCallback(before => api('GET', `/logs?kind=${kind}&before=${before}`), [kind]);
  useEffect(() => {
    let live = true;
    get(0).then(r => { if (live) { setRows(r); setError(''); } }).catch(e => live && setError(e.message));
    return () => { live = false; };
  }, [get, rev]);
  useEffect(() => { setOlder([]); setMore(false); }, [kind]);

  // New entries push the first page along, so merge by id.
  const all = [...new Map([...(rows || []), ...older].map(r => [r.id, r])).values()].sort((a, b) => b.id - a.id);
  async function loadOlder() {
    try { const r = await get(all.at(-1).id); setOlder(o => [...o, ...(rows || []), ...r]); setMore(r.length < PAGE); } catch (e) { setError(e.message); }
  }
  return (
    <div className="logs">
      <select aria-label="Show" value={kind} onChange={e => setKind(e.target.value)}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      {error && <p className="error" role="alert">{error}</p>}
      {rows && !all.length && <p className="muted">Nothing here yet.</p>}
      <ul className="log">{all.map(r => (
        <li key={r.id}>
          <time className="muted" dateTime={r.at}>{new Date(r.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time>
          <span className="muted">{KINDS[r.kind]}</span>
          <span className={r.level === 'error' ? 'error' : r.level === 'warning' ? 'notice' : ''}>{r.text}{r.leadId && <> <button className="link" onClick={() => onOpen(r.leadId)}>Open lead</button></>}</span>
        </li>))}</ul>
      {all.length >= PAGE && !more && <button onClick={loadOlder}>Show older</button>}
    </div>
  );
}

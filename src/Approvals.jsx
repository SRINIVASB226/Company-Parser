import { useCallback, useEffect, useState } from 'react';
import { api, hostOf } from './api.js';

const SHOW = 5;
export default function Approvals({ status, settings, onOpen, onChange, onSettings }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});
  const [all, setAll] = useState(false);
  const load = useCallback(() => api('GET', '/approvals').then(setItems).catch(() => {}), []);
  useEffect(() => { load(); }, [status?.rev, load]);
  if (!items.length) return null;

  // Sends exactly the text shown here, even if the draft changed a moment ago.
  async function approve(x) {
    setBusy(x.id); setErrors(e => ({ ...e, [x.id]: '' }));
    try { await api('POST', `/leads/${x.id}/send`, { to: x.to, subject: x.subject, body: x.body }); await load(); onChange(); }
    catch (e) { setErrors(o => ({ ...o, [x.id]: e.message })); } finally { setBusy(null); }
  }
  return (
    <section>
      <h3>Waiting for your approval <span className="muted">({items.length})</span></h3>
      <div>{(all ? items : items.slice(0, SHOW)).map(x => (
        <details className="approval" key={x.id}>
          <summary><b>{x.company || hostOf(x.url)}</b>{x.followUp && <span className="muted"> follow-up</span>}<span className="approval-subject">{x.subject}</span>{x.hold && <span className="notice">Held: {x.hold}</span>}</summary>
          <p className="muted">To {x.to || 'no address yet'}</p>
          <p className="pre">{x.body}</p>
          {settings && !x.body.includes(settings.optOutText) && <p className="muted pre">{settings.optOutText}</p>}
          {errors[x.id] && <p className="error" role="alert">{errors[x.id]}</p>}
          <div className="row end"><button onClick={() => onOpen(x.id)}>Edit</button>
            {status.email ? <button className="primary" disabled={!x.to || busy !== null} onClick={() => approve(x)}>{busy === x.id ? 'Sending…' : 'Approve and send'}</button>
              : <button className="primary" onClick={onSettings}>Connect email to send</button>}</div>
        </details>))}</div>
      {items.length > SHOW && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}
    </section>
  );
}

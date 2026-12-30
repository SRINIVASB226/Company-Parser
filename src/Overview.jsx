import { useState } from 'react';
import Approvals from './Approvals.jsx';
import Mode from './Mode.jsx';
import { api, FILTERS, hostOf, SCAN, STATUS } from './api.js';

const day = iso => iso ? new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' }) : '';
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

function activity(l) {
  if (l.bounced) return <span className="error">Bounced</span>;
  if (l.replied) return `Replied ${day(l.lastReply)}`;
  const f = l.followUp;
  if (f?.drafted) return <span className="s-drafted">Follow-up ready</span>;
  if (f?.due) return <span className="s-drafted">Follow-up due</span>;
  if (l.lastSent) return <>Emailed {day(l.lastSent)}{f && <div className="muted">Follow-up {day(f.dueAt)}</div>}</>;
  return '';
}

export default function Overview({ leads, shown, status, filter, setFilter, query, settings, onOpen, onChange, onSettings, onSetup }) {
  const [error, setError] = useState('');
  const n = Object.fromEntries(Object.keys(FILTERS).map(k => [k, leads.filter(FILTERS[k].test).length]));
  const s = status, r = s?.replies;
  const tiles = [
    ['', leads.length, 'Links added', n.waiting ? `${n.waiting} waiting to scan` : 'All processed'],
    ['scanned', n.scanned, 'Scanned', n.failed ? `${n.failed} failed` : 'None failed'],
    ['todraft', n.todraft, 'Yet to draft', 'Scanned, no email written'],
    ['drafted', n.drafted, 'Drafts ready', 'Waiting for your approval'],
    ['emailed', n.emailed, 'Emailed', s ? `${s.sentToday} of ${s.dailyLimit} sent today` : ''],
    ['replied', n.replied, 'Replied', n.emailed ? `${Math.round(leads.filter(l => l.emailsSent && l.replied).length / n.emailed * 100)}% of leads emailed` : 'No emails sent yet'],
    ['followup', n.followup, 'Follow-ups due', s ? `${s.followUps.drafted} ready to send` : ''],
  ];
  const check = () => api('POST', '/replies/check').then(x => { setError(''); onChange(); return x; }).catch(e => setError(e.message));

  return (
    <div className="overview">
      <header className="lead-head">
        <h2>Overview</h2>
        {s && <p className="muted reply-line" role="status">
          {!s.email ? 'Connect your email in Settings to send and detect replies.' : !r.on ? 'Reply detection is off.' : r.checking ? 'Checking for replies…' : r.checkedAt ? `Replies checked ${ago(r.checkedAt)}` : 'Replies not checked yet'}
          {s.email && r.on && <button className="small" disabled={r.checking} onClick={check}>Check now</button>}
        </p>}
      </header>
      {(error || (r?.on && r.error)) && <p className="error" role="alert">{error || r.error}</p>}
      {s && !s.offline && <Mode status={s} onChange={onChange} onSetup={onSetup} onSettings={onSettings} />}
      <div className="tiles" role="group" aria-label="Filter leads">
        {tiles.map(([key, value, label, sub]) => (
          <button key={label} className="tile" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            <span>{label}</span><strong>{value.toLocaleString()}</strong><small>{sub}</small>
          </button>
        ))}
      </div>
        <div className="info">
          {['', 'drafted', 'followup'].includes(filter) && <Approvals status={s} settings={settings} onOpen={onOpen} onChange={onChange} onSettings={onSettings} />}
          <section>
            <h3>{FILTERS[filter]?.label || 'All leads'}{query && ` matching "${query}"`} <span className="muted">({shown.length})</span></h3>
            {shown.length === 0 ? <p className="muted">{leads.length ? 'No leads here right now.' : 'Paste a website link above, or add a list, to get started.'}</p> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Company</th><th>Email</th><th>Status</th><th>Activity</th></tr></thead>
                <tbody>{shown.map(l => (
                  <tr key={l.id}>
                    <td><button className="link strong" onClick={() => onOpen(l.id)}>{l.company || hostOf(l.url)}</button><div className="muted ellipsis">{hostOf(l.url)}</div></td>
                    <td className="wrap">{l.email || <span className="muted">None found</span>}</td>
                    <td>{SCAN[l.scan] ? <span className={l.scan === 'failed' ? 'error' : 'muted'}>{SCAN[l.scan]}</span> : <span className={`s-${l.status}`}>{STATUS[l.status]}</span>}</td>
                    <td>{activity(l)}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </section>
        </div>
    </div>
  );
}

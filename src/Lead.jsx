import { useEffect, useState } from 'react';
import { api, hostOf, STATUS } from './api.js';
import Composer from './Composer.jsx';

const SOCIAL = { linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook', x: 'X', youtube: 'YouTube', tiktok: 'TikTok', github: 'GitHub' };
const Ext = ({ href, children, ...p }) => <a href={href} target="_blank" rel="noopener noreferrer" {...p}>{children}</a>;
const pathOf = u => { const p = new URL(u).pathname; return p === '/' ? 'homepage' : p; };
const Source = ({ url }) => <Ext className="source" href={url} title={`Found on ${url}`}>{pathOf(url)}</Ext>;

export default function Lead({ lead, scanning, settings, onSettingsChange, onChange, onDelete, onSettings }) {
  const [to, setTo] = useState(lead.draft?.to || '');
  const [notes, setNotes] = useState(lead.notes);
  const [error, setError] = useState('');
  const { brief, contacts: c } = lead;
  useEffect(() => setNotes(lead.notes), [lead.notes]); // Claude can add notes too
  const patch = b => api('PATCH', `/leads/${lead.id}`, b).then(onChange).catch(e => setError(e.message));
  const pick = email => { setTo(email); patch({ draft: { to: email } }); };
  const day = t => new Date(t).toLocaleDateString([], { dateStyle: 'medium' });
  const f = lead.followUp, person = lead.replies.find(r => r.kind === 'reply'), bounce = lead.replies.find(r => r.kind === 'bounce');
  const none = c && !c.emails.length && !c.phones.length && !c.address && !c.people?.length && !Object.keys(c.socials).length;

  return (
    <>
      <header className="lead-head">
        <div>
          <h2>{brief?.company || hostOf(lead.url)}</h2>
          <p className="muted"><Ext href={lead.url}>{hostOf(lead.url)}</Ext>{brief?.industry && ` · ${brief.industry}`}</p>
        </div>
        <div className="actions">
          <select aria-label="Status" value={lead.status} onChange={e => patch({ status: e.target.value })}>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button disabled={scanning || lead.scan === 'queued'} onClick={() => api('POST', `/leads/${lead.id}/scan`).then(onChange).catch(e => setError(e.message))}>Scan again</button>
          <button className="quiet" onClick={onDelete}>Delete</button>
        </div>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {lead.scan === 'queued' && <p className="muted" role="status">Waiting to be scanned.</p>}
      {scanning && <p className="progress" role="status"><span className="spinner" />{lead.scan === 'reading' ? 'Reading the website…' : 'Claude is writing the company brief…'}</p>}
      {!scanning && lead.error && <p className={lead.scan === 'failed' ? 'error' : 'notice'} role="alert">{lead.error}</p>}

      {person ? <div className="banner"><div><b>{person.sender} replied on {day(person.received_at)}.</b> Follow-ups have stopped. Answer from your email app.</div></div>
        : bounce ? <div className="banner"><div><b>The email could not be delivered.</b> Try another address for this lead.</div></div>
        : f && <div className="banner"><div>{f.drafted ? <><b>Follow-up {f.number} is ready.</b> Review it and send.</> : f.due ? <b>Follow-up {f.number} is due.</b> : <>No reply yet. Follow-up {f.number} is due {day(f.dueAt)}.</>}</div>
          <button className="quiet" onClick={() => patch({ noFollowups: true })}>Stop follow-ups</button></div>}
      {!person && lead.no_followups === 1 && lead.status === 'sent' && <div className="banner"><div>Follow-ups are off for this lead.</div><button className="quiet" onClick={() => patch({ noFollowups: false })}>Turn on</button></div>}

      <div className="columns">
        <div className="info">
          {c && (
            <section>
              <h3>Contact details</h3>
              {none && !scanning && <p className="muted">No contact details are published on the pages scanned.</p>}
              <dl>
                {c.emails.length > 0 && <><dt>Email</dt><dd>{c.emails.map(e => (
                  <div className="item" key={e.value}><span className="value">{e.value}</span><Source url={e.source} />
                    <button className="small" disabled={to === e.value} onClick={() => pick(e.value)}>{to === e.value ? 'Selected' : 'Use'}</button></div>))}</dd></>}
                {c.phones.length > 0 && <><dt>Phone</dt><dd>{c.phones.map(p => <div className="item" key={p.value}><span className="value">{p.value}</span><Source url={p.source} /></div>)}</dd></>}
                {c.address && <><dt>Address</dt><dd><div className="item"><span className="value">{c.address.value}</span><Source url={c.address.source} /></div></dd></>}
                {c.people?.length > 0 && <><dt>People</dt><dd>{c.people.map(p => <div className="item" key={p.name + p.role}><span className="value">{p.name}{p.role && <span className="muted">, {p.role}</span>}</span><Source url={p.source} /></div>)}</dd></>}
                {Object.keys(c.socials).length > 0 && <><dt>Social</dt><dd className="socials">{Object.entries(c.socials).map(([k, v]) => <Ext key={k} href={v}>{SOCIAL[k]}</Ext>)}</dd></>}
              </dl>
            </section>
          )}
          {brief && (
            <section>
              <h3>Company brief</h3>
              <p>{brief.summary}</p>
              <dl>
                {brief.audience && <><dt>Serves</dt><dd>{brief.audience}</dd></>}
                {brief.offerings.length > 0 && <><dt>Offers</dt><dd>{brief.offerings.join(', ')}</dd></>}
              </dl>
              {brief.reasons.length > 0 && <><h4>Ways to open the conversation</h4><ul>{brief.reasons.map(r => <li key={r}>{r}</li>)}</ul></>}
            </section>
          )}
          <section>
            <h3><label htmlFor="notes">Notes</label></h3>
            <textarea id="notes" rows="3" placeholder="Anything to remember about this lead" value={notes} onChange={e => setNotes(e.target.value)} onBlur={() => notes !== lead.notes && patch({ notes })} />
          </section>
          {lead.pages && <details><summary>{lead.pages.length} {lead.pages.length === 1 ? 'page' : 'pages'} scanned</summary><ul>{lead.pages.map(p => <li key={p.url}><Ext href={p.url}>{p.title || p.url}</Ext></li>)}</ul></details>}
        </div>
        <Composer lead={lead} to={to} setTo={setTo} settings={settings} onSettingsChange={onSettingsChange} onChange={onChange} onSettings={onSettings} />
      </div>
    </>
  );
}

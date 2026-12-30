import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { isBlocked } from '../shared/rules.js';

const TONES = ['Friendly', 'Professional', 'Direct', 'Warm and casual'];
const QUICK = ['Make it shorter', 'More personal', 'Softer ask', 'New subject line'];

export default function Composer({ lead, to, setTo, settings, onSettingsChange, onChange, onSettings }) {
  const d = lead.draft || {};
  const [goal, setGoal] = useState(d.goal || settings?.defaultPurpose || '');
  const ideas = lead.brief?.purposes;
  const [tone, setTone] = useState(d.tone || settings?.defaultTone || TONES[0]);
  const [subject, setSubject] = useState(d.subject || '');
  const [body, setBody] = useState(d.body || '');
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const dialog = useRef(null);
  const ready = !!lead.brief, hasDraft = !!(subject || body);
  const isFollowUp = d.kind === 'followup', last = lead.messages[0];
  // The draft box still holds the last email after sending; it is not a new draft.
  const alreadySent = !!last && last.subject === subject.trim() && last.body.startsWith(body.trim());
  const answered = lead.replies.some(r => r.kind === 'reply');
  const blocked = isBlocked(to, settings?.blocked);
  const canMail = settings?.hasPassword && settings?.smtpUser;

  // Preselect the first address found, without overriding a choice already made.
  const first = lead.contacts?.emails[0]?.value;
  useEffect(() => { if (first && !to) setTo(first); }, [first]);

  // Claude can also write a draft from a task while this lead is open.
  useEffect(() => { if (d.at) { setSubject(d.subject); setBody(d.body); if (d.goal) setGoal(d.goal); if (d.tone) setTone(d.tone); if (d.to) setTo(d.to); } }, [d.at]);

  const neverEmail = () => {
    if (confirm(`Never email ${to}? You can undo this in Settings.`)) api('POST', '/blocked', { entry: to }).then(onSettingsChange).catch(e => setMsg({ error: e.message }));
  };
  const save = () => api('PATCH', `/leads/${lead.id}`, { draft: { to, subject, body, goal, tone } }).catch(e => setMsg({ error: e.message }));

  async function run(kind, payload) {
    setBusy(kind); setMsg(null);
    try {
      const next = await api('POST', `/leads/${lead.id}/draft`, { to, ...payload });
      setSubject(next.draft.subject); setBody(next.draft.body); setAsk(''); onChange(next);
    } catch (e) { setMsg({ error: e.message }); } finally { setBusy(''); }
  }
  async function followUp() {
    setBusy('followup'); setMsg(null);
    try { onChange(await api('POST', `/leads/${lead.id}/followup`)); } catch (e) { setMsg({ error: e.message }); } finally { setBusy(''); }
  }
  async function findIdeas() {
    setBusy('ideas'); setMsg(null);
    try { onChange(await api('POST', `/leads/${lead.id}/ideas`)); } catch (e) { setMsg({ error: e.message }); } finally { setBusy(''); }
  }
  const write = () => { if (!hasDraft || alreadySent || confirm('Replace the current draft with a new one?')) run('write', { goal, tone }); };
  const revise = instruction => run('revise', { instruction, subject, body });
  async function send() {
    dialog.current.close(); setBusy('send'); setMsg(null);
    try { onChange(await api('POST', `/leads/${lead.id}/send`, { to, subject, body })); setMsg({ ok: `Sent to ${to}.` }); }
    catch (e) { setMsg({ error: e.message }); } finally { setBusy(''); }
  }

  return (
    <section className="composer" aria-label="Email">
      <h3>{isFollowUp && !alreadySent ? 'Follow-up email' : 'Email'}</h3>
      <label>What is this email for?
        <textarea rows="2" placeholder="e.g. Offer a website redesign and ask for a 15-minute call" value={goal} onChange={e => setGoal(e.target.value)} onBlur={save} />
      </label>
      {ready && <div className="quick ideas"><span className="muted">Ideas from Claude</span>
        {ideas?.map(i => <button key={i.title} type="button" className="small" title={i.purpose} aria-pressed={goal === i.purpose} disabled={!!busy} onClick={() => setGoal(i.purpose)}>{i.title}</button>)}
        <button type="button" className="small quiet" disabled={!!busy} onClick={findIdeas}>{busy === 'ideas' ? 'Thinking…' : ideas?.length ? 'New ideas' : 'Suggest ideas'}</button></div>}
      <div className="row">
        <label className="inline">Tone
          <select value={tone} onChange={e => setTone(e.target.value)}>{TONES.map(t => <option key={t}>{t}</option>)}</select>
        </label>
        <button className={hasDraft ? '' : 'primary'} disabled={!ready || !goal.trim() || !!busy} onClick={write}>{busy === 'write' ? 'Writing…' : hasDraft ? 'Write again' : 'Write email'}</button>
      </div>
      {!ready && <p className="muted">You can write an email once the scan has finished.</p>}

      {hasDraft && <>
        <div className="mail">
          <label className="mail-line"><span>To</span><input type="email" value={to} onChange={e => setTo(e.target.value)} onBlur={save} placeholder="name@company.com" /></label>
          <label className="mail-line"><span>Subject</span><input value={subject} onChange={e => setSubject(e.target.value)} onBlur={save} disabled={!!busy} /></label>
          <textarea aria-label="Message" className="message" value={body} onChange={e => setBody(e.target.value)} onBlur={save} disabled={!!busy} />
        </div>
        {settings && !body.includes(settings.optOutText) && <p className="muted opt-out">Added when sent: {settings.optOutText}</p>}
        <div className="quick">{QUICK.map(q => <button key={q} className="small" disabled={!!busy} onClick={() => revise(q)}>{q}</button>)}</div>
        <form className="row" onSubmit={e => { e.preventDefault(); revise(ask); }}>
          <input aria-label="Ask for a change" placeholder="Ask for a change, e.g. mention their new store" value={ask} onChange={e => setAsk(e.target.value)} />
          <button disabled={!ask.trim() || !!busy}>{busy === 'revise' ? 'Changing…' : 'Change'}</button>
        </form>
        {d.hold && !alreadySent && <p className="notice">Automatic mode held this email: {d.hold}</p>}
        {blocked && <p className="notice">This address is on your do-not-contact list.</p>}
        <div className="row send">
          {alreadySent && !answered && <button className="primary" disabled={!!busy || !ready} onClick={followUp}>{busy === 'followup' ? 'Writing…' : 'Write follow-up'}</button>}
          {canMail
            ? <button className={alreadySent ? '' : 'primary'} disabled={!!busy || !to || blocked || !subject.trim() || !body.trim()} onClick={() => dialog.current.showModal()}>{busy === 'send' ? 'Sending…' : alreadySent ? 'Send again' : isFollowUp ? 'Send follow-up' : 'Send email'}</button>
            : <button className="primary" onClick={onSettings}>Connect email to send</button>}
          <button className="quiet" onClick={() => navigator.clipboard.writeText(`${subject}\n\n${body}`).then(() => setMsg({ ok: 'Copied.' }), () => setMsg({ error: 'Could not copy.' }))}>Copy</button>
          {to && !blocked && <button className="quiet" onClick={neverEmail}>Never email</button>}
        </div>
      </>}
      {msg?.error && <p className="error" role="alert">{msg.error}</p>}
      {msg?.ok && <p className="ok" role="status">{msg.ok}</p>}

      {lead.replies.length > 0 && <div className="history"><h4>Received</h4>{lead.replies.map(r => (
        <details key={r.id} open={r.kind === 'reply'}><summary>{r.subject || '(no subject)'} <span className="muted">{r.kind === 'auto' ? 'automatic reply ' : r.kind === 'bounce' ? 'not delivered ' : ''}from {r.sender}, {new Date(r.received_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></summary><p className="pre">{r.body || 'This email had no readable text.'}</p></details>))}</div>}
      {lead.messages.length > 0 && <div className="history"><h4>Sent</h4>{lead.messages.map(m => (
        <details key={m.id}><summary>{m.subject} <span className="muted">to {m.recipient}, {new Date(m.sent_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></summary>{m.auto === 1 && <p className="muted">Sent automatically</p>}<p className="pre">{m.body}</p></details>))}</div>}

      <dialog ref={dialog}>
        <h3>Send this email?</h3>
        <dl><dt>From</dt><dd>{settings?.smtpUser}</dd><dt>To</dt><dd>{to}</dd><dt>Subject</dt><dd>{subject}</dd></dl>
        {lead.messages.some(m => m.recipient === to) && <p className="notice">{isFollowUp && !alreadySent ? 'This continues your earlier email to this address.' : 'You have already emailed this address.'}</p>}
        <div className="row end"><button onClick={() => dialog.current.close()}>Cancel</button><button className="primary" onClick={send}>Send email</button></div>
      </dialog>
    </section>
  );
}

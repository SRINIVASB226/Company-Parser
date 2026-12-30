import { useEffect, useState } from 'react';
import { api } from './api.js';

const TONES = ['Friendly', 'Professional', 'Direct', 'Warm and casual'];
const ABOUT = {
  persona: ['Your company', 'Who you are and what you offer. Claude only claims things about you that are written here. Text inside <!-- --> is ignored.', 'e.g. We are a web studio in Pune that builds online shops for small brands'],
  rules: ['Email rules', 'How Claude writes: style, length, structure and what to avoid. Read fresh for every email.', 'e.g. Make emails shorter and always offer a free review'],
};

function Editor({ id, doc, onSaved }) {
  const [title, help, example] = ABOUT[id];
  const [text, setText] = useState(doc.text);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const dirty = text !== doc.text;
  useEffect(() => { if (!dirty) return; const f = e => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f); }, [dirty]);

  async function save() {
    setBusy('save'); setMsg(null);
    try { onSaved(await api('PUT', '/docs', { key: id, text, previous: doc.text })); setMsg({ ok: 'Saved. Claude uses it from the next email.' }); } catch (e) { setMsg({ error: e.message }); } finally { setBusy(''); }
  }
  async function edit(e) {
    e.preventDefault(); setBusy('ask'); setMsg(null);
    try { const r = await api('POST', '/docs/edit', { key: id, text, instruction: ask }); setText(r.text); setAsk(''); setMsg({ ok: 'Claude updated the text above. Check it, then save.' }); } catch (err) { setMsg({ error: err.message }); } finally { setBusy(''); }
  }
  return (
    <section>
      <div><h3>{title} <span className="muted file-name">{doc.name}</span></h3><p className="muted">{help}</p></div>
      <textarea className="doc" aria-label={doc.name} spellCheck="true" maxLength={20000} value={text} disabled={busy === 'ask'} onChange={e => setText(e.target.value)} />
      <form className="row" onSubmit={edit}><input aria-label={`Ask Claude to change ${doc.name}`} placeholder={`Ask Claude to change it, ${example}`} value={ask} onChange={e => setAsk(e.target.value)} />
        <button disabled={!ask.trim() || !!busy}>{busy === 'ask' ? 'Changing…' : 'Change'}</button></form>
      <div className="row end">{msg?.error && <p className="error grow" role="alert">{msg.error}</p>}{msg?.ok && <p className="ok grow" role="status">{msg.ok}</p>}
        {dirty && <button className="quiet" disabled={!!busy} onClick={() => { setText(doc.text); setMsg(null); }}>Undo changes</button>}
        <button className="primary" disabled={!dirty || !!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button></div>
    </section>
  );
}

export default function Docs({ settings, onSettingsChange }) {
  const [docs, setDocs] = useState(null);
  const [purpose, setPurpose] = useState(settings?.defaultPurpose || '');
  const [tone, setTone] = useState(settings?.defaultTone || TONES[0]);
  const [msg, setMsg] = useState(null);
  useEffect(() => { api('GET', '/docs').then(setDocs).catch(e => setMsg({ error: e.message })); }, []);
  const changed = purpose.trim() !== settings?.defaultPurpose || tone !== settings?.defaultTone;
  async function save(e) {
    e.preventDefault();
    try { onSettingsChange(await api('PUT', '/settings', { defaultPurpose: purpose, defaultTone: tone })); setMsg({ ok: 'Saved.' }); } catch (err) { setMsg({ error: err.message }); }
  }
  return (
    <div className="overview">
      <header><h2>Rules and persona</h2><p className="muted">Claude reads all of this before writing any email.</p></header>
      <section>
        <div><h3>Default purpose</h3><p className="muted">What most of your emails are for. It is filled in for every lead, and you can change it for any of them.</p></div>
        <form className="stack" onSubmit={save}>
          <textarea rows="2" aria-label="Default purpose" placeholder="e.g. Offer a free website review and ask for a 15-minute call" value={purpose} onChange={e => { setPurpose(e.target.value); setMsg(null); }} />
          <div className="row"><label className="inline">Tone<select value={tone} onChange={e => setTone(e.target.value)}>{TONES.map(t => <option key={t}>{t}</option>)}</select></label>
            <div className="row">{msg?.error && <p className="error" role="alert">{msg.error}</p>}{msg?.ok && <p className="ok" role="status">{msg.ok}</p>}<button className="primary" disabled={!changed}>Save</button></div></div>
        </form>
      </section>
      {docs && <div className="columns docs">{['persona', 'rules'].map(k => <Editor key={k} id={k} doc={docs[k]} onSaved={setDocs} />)}</div>}
      {docs && <p className="muted">You can also edit both files in any text editor. They are in {docs.dir}</p>}
    </div>
  );
}

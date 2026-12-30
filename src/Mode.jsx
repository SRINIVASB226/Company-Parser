import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const time = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export default function Mode({ status: s, onChange, onSetup, onSettings }) {
  const dialog = useRef(null);
  const [error, setError] = useState('');
  const a = s.auto, auto = a.mode === 'auto';
  useEffect(() => setError(''), [a.mode]);
  const set = mode => api('POST', '/mode', { mode }).then(onChange).catch(e => setError(e.message));
  const waiting = a.queue + (s.followUps.auto ? s.followUps.due - s.followUps.drafted : 0);
  const needsSettings = a.missing.some(m => /email account|your name/.test(m)), needsSetup = a.missing.some(m => /persona|purpose/.test(m));

  let line;
  if (!auto) line = a.missing.some(m => /persona|purpose/.test(m)) ? 'Set a default purpose and describe your company, and Claude will draft an email for each new lead.' : `Claude drafts an email for each new lead. Nothing is sent until you approve it.${a.queue ? ` ${a.queue} still to draft.` : ''}`;
  else if (a.limitReached) line = `Today's limit of ${s.dailyLimit} emails is reached. Sending continues tomorrow.`;
  else if (a.resting) line = `Waiting to try again. ${a.resting}`;
  else if (!waiting) line = 'Claude writes and sends emails by itself. No leads are waiting right now.';
  else line = `Claude writes and sends emails by itself. ${waiting} waiting, next ${a.nextAt > Date.now() ? `at ${time(a.nextAt)}` : 'one now'}.`;

  return (
    <section className={`mode ${auto ? 'mode-auto' : ''}`} aria-label="Sending mode">
      <div className="mode-row">
        <div className="segmented" role="group" aria-label="Sending mode">
          <button aria-pressed={!auto} onClick={() => auto && set('manual')}>Manual</button>
          <button aria-pressed={auto} onClick={() => !auto && dialog.current.showModal()}>Auto</button>
        </div>
        <p role="status">{line}</p>
        {!auto && needsSetup && <button className="small" onClick={onSetup}>Set up</button>}
      </div>
      {a.stopped && <p className="error" role="alert"><b>Automatic mode was turned off.</b> {a.stopped}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <dialog ref={dialog}>
        <h3>Turn on automatic mode?</h3>
        {a.missing.length > 0 ? <>
          <p>Before Claude can send emails by itself, you need to:</p>
          <ul>{a.missing.map(m => <li key={m}>{m[0].toUpperCase() + m.slice(1)}</li>)}</ul>
          <div className="row end"><button onClick={() => dialog.current.close()}>Close</button>
            {needsSettings && <button onClick={() => { dialog.current.close(); onSettings(); }}>Open Settings</button>}
            {needsSetup && <button className="primary" onClick={() => { dialog.current.close(); onSetup(); }}>Open Rules and persona</button>}</div>
        </> : <>
          <p>Claude will write and send emails from <b>{s.email}</b> without showing them to you first.</p>
          <ul>
            <li>{waiting ? <><b>{waiting} {waiting === 1 ? 'lead is' : 'leads are'} waiting</b> and will be emailed, starting now.</> : 'No leads are waiting now. New leads are emailed after they are scanned.'}</li>
            <li>One email every {a.gap} minutes, at most {s.dailyLimit} a day.</li>
            <li>{s.followUps.auto ? 'Follow-ups are sent too.' : 'Follow-ups are not sent.'}</li>
            <li>Drafts already waiting for your approval are not sent.</li>
            <li>Emails with unexpected links, unfilled text or a doubtful address are held for you.</li>
          </ul>
          <div className="row end"><button onClick={() => dialog.current.close()}>Cancel</button><button className="primary" onClick={() => { dialog.current.close(); set('auto'); }}>Turn on automatic sending</button></div>
        </>}
      </dialog>
    </section>
  );
}

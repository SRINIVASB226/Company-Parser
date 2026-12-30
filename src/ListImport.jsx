import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { extractLinks } from '../shared/rules.js';

export default function ListImport({ onClose, onAdded }) {
  const ref = useRef(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const count = useMemo(() => extractLinks(text).length, [text]);
  const [reading, setReading] = useState(false);
  useEffect(() => { ref.current.showModal(); }, []);

  async function readFile(e) {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const excel = /\.xlsx$|\.xlsm$/i.test(file.name);
    if (/\.xls$/i.test(file.name)) return setError('That is the older .xls format. Open it in Excel, save it as .xlsx, and try again.');
    if (file.size > (excel ? 15_000_000 : 2_000_000)) return setError(`That file is larger than ${excel ? 15 : 2} MB.`);
    setError(''); setReading(true);
    let t;
    try {
      if (excel) {
        const { linksFromExcel } = await import('../shared/excel.js');
        const links = linksFromExcel(new Uint8Array(await file.arrayBuffer()));
        if (!links.length) throw new Error('No website links were found in that workbook.');
        t = links.join('\n');
      } else t = await file.text();
    } catch (err) { setError(err.message); return; } finally { setReading(false); }
    setText(old => (old.trim() ? old.trimEnd() + '\n' : '') + t);
  }
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const r = await api('POST', '/leads/bulk', { text });
      onAdded(`Added ${r.added} ${r.added === 1 ? 'website' : 'websites'}.${r.existing ? ` ${r.existing} already in your leads.` : ''}`);
      ref.current.close();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <dialog ref={ref} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <h2>Add a list of websites</h2>
        <label>Paste links, or choose an Excel or CSV file. Other columns are ignored.
          <textarea rows="9" placeholder={'example.com\nhttps://another-example.com'} value={text} onChange={e => setText(e.target.value)} />
        </label>
        <div className="row"><label className="file button">{reading ? 'Reading…' : 'Choose Excel or CSV file'}<input type="file" accept=".xlsx,.xlsm,.xls,.csv,.tsv,.txt" onChange={readFile} /></label>
          <span className="muted" role="status">{count} {count === 1 ? 'website' : 'websites'} found</span></div>
        <p className="muted">They are scanned one by one, and each scan uses some of your Claude plan. If you reach your limit, scanning pauses and you can resume later.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row end"><button type="button" onClick={() => ref.current.close()}>Cancel</button><button className="primary" disabled={!count || busy}>Scan {count || ''} {count === 1 ? 'website' : 'websites'}</button></div>
      </form>
    </dialog>
  );
}

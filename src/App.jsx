import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, FILTERS, hostOf, STATUS, SCAN } from './api.js';
import Lead from './Lead.jsx';
import Settings from './Settings.jsx';
import Docs from './Docs.jsx';
import Claude from './Claude.jsx';
import Overview from './Overview.jsx';
import { getTheme, setTheme, THEMES } from './theme.js';
import ListImport from './ListImport.jsx';

const WORKSPACES = { company: 'Parse company', event: 'Parse event' };
const savedWorkspace = () => { try { return localStorage.getItem('workspace') === 'event' ? 'event' : 'company'; } catch { return 'company'; } };

export default function App({ passwordSet, onSession }) {
  const [leads, setLeads] = useState(null);
  const [lead, setLead] = useState(null);
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [view, setView] = useState('overview');
  const [workspace, setWorkspace] = useState(savedWorkspace);
  const isEvent = workspace === 'event';
  const [settingsTab, setSettingsTab] = useState('settings');
  const [theme, chooseTheme] = useState(getTheme);
  const [dialog, setDialog] = useState('');
  const [url, setUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = useRef(null);

  const refreshList = useCallback(() => api('GET', '/leads').then(setLeads), []);
  // Late answers for a lead that is no longer open update the list only.
  const apply = useCallback(next => { if (current.current === next.id) setLead(next); refreshList().catch(() => {}); }, [refreshList]);
  const switchTo = useCallback(w => { setWorkspace(w); try { localStorage.setItem('workspace', w); } catch { /* private window */ } }, []);
  const open = useCallback(async id => {
    current.current = id; setError(''); switchTo('company'); setView('lead');
    try { const l = await api('GET', `/leads/${id}`); if (current.current === id) setLead(l); } catch (e) { setError(e.message); }
  }, []);
  const poll = useCallback(() => api('GET', '/status').then(setStatus).catch(e => { if (!e.status) setStatus(s => s && { ...s, offline: true }); }), []);

  useEffect(() => {
    api('GET', '/leads').then(setLeads).catch(e => { setLeads([]); setError(e.message); });
    api('GET', '/settings').then(setSettings).catch(() => {});
    poll();
    const t = setInterval(() => { if (!document.hidden) poll(); }, 1500);
    document.addEventListener('visibilitychange', poll);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', poll); };
  }, [poll]);

  // The server's revision changes whenever data does, whoever changed it.
  useEffect(() => {
    if (!status?.rev) return;
    refreshList().catch(() => {});
    const id = current.current;
    if (id) api('GET', `/leads/${id}`).then(l => { if (current.current === id) setLead(l); }).catch(() => {});
  }, [status?.rev, status?.followUps?.due, refreshList]);

  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(t); }, [notice]);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (leads || []).filter(l => (!filter || FILTERS[filter].test(l)) && words.every(w => l.search.includes(w)));
  }, [leads, query, filter]);

  async function add(e) {
    e.preventDefault(); setError(''); setNotice(''); setAdding(true);
    try { const l = await api('POST', '/leads', { url }); current.current = l.id; setLead(l); setView('lead'); setUrl(''); await refreshList(); }
    catch (err) { setError(err.message); } finally { setAdding(false); }
  }
  async function remove() {
    if (!confirm(`Delete ${hostOf(lead.url)} with its notes, draft and sent history?`)) return;
    try {
      await api('DELETE', `/leads/${lead.id}`);
      current.current = null; setLead(null); setView('overview');
      await refreshList();
    } catch (e) { setError(e.message); }
  }
  async function queue(action) {
    if (action === 'clear' && !confirm(`Remove the ${status.queue.waiting} websites still waiting to be scanned?`)) return;
    try { await api('POST', `/queue/${action}`); await poll(); } catch (e) { setError(e.message); }
  }
  async function exportCsv() {
    setError('');
    try {
      const { csv } = await api('POST', '/export', { ids: shown.map(l => l.id) });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `leads-${new Date().toLocaleDateString('sv')}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { setError(e.message); }
  }

  const scanning = !!lead && (lead.scan === 'reading' || lead.scan === 'analyzing');
  const q = status?.queue;

  return (
    <div className="app">
      <aside className="sidebar">
        <h1>Vibo</h1>
        <div className="segmented workspace" role="group" aria-label="What to parse">{Object.entries(WORKSPACES).map(([k, v]) => <button key={k} aria-pressed={workspace === k} onClick={() => { switchTo(k); setView('overview'); }}>{v}</button>)}</div>
        {isEvent ? <div className="spacer" /> : <>
        <button className="nav-btn" aria-current={view === 'overview' || undefined} onClick={() => { setView('overview'); setFilter(''); setQuery(''); }}>Overview</button>
        <button className="nav-btn" aria-current={view === 'docs' || undefined} onClick={() => setView('docs')}>Rules and persona</button>
        <div className="find">
          <input type="search" aria-label="Search leads" placeholder="Search leads" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="row">
            <select aria-label="Filter leads" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="">All leads</option>{Object.entries(FILTERS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}
            </select>
            <button disabled={!shown.length} onClick={exportCsv} title="Download the leads shown below as a CSV file">Export {shown.length}</button>
          </div>
        </div>
        <nav aria-label="Leads">
          {leads?.length === 0 && <p className="muted pad">Websites you scan are listed here.</p>}
          {leads?.length > 0 && !shown.length && <p className="muted pad">No leads match.</p>}
          {shown.map(l => (
            <button key={l.id} className="lead-row" aria-current={(view === 'lead' && lead?.id === l.id) || undefined} onClick={() => open(l.id)}>
              <span className="lead-name ellipsis">{l.company || hostOf(l.url)}</span>
              <span className="lead-sub"><span className="ellipsis">{hostOf(l.url)}</span>
                {SCAN[l.scan] ? <span className={l.scan === 'failed' ? 'error' : ''}>{SCAN[l.scan]}</span> : <span className={`s-${l.status}`}>{STATUS[l.status]}</span>}</span>
            </button>
          ))}
        </nav>
        </>}
        <div className="row foot">
          <button className="quiet settings-btn" aria-current={view === 'settings' || undefined} onClick={() => setView('settings')}>Settings</button>
          <select aria-label="Theme" value={theme} onChange={e => { setTheme(e.target.value); chooseTheme(e.target.value); }}>{Object.entries(THEMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
      </aside>
      <main>
        {!isEvent && <form className="scan-bar" onSubmit={add}>
          <input aria-label="Website link" placeholder="Paste a website link, e.g. example.com" value={url} onChange={e => setUrl(e.target.value)} />
          <button className="primary" disabled={adding || !url.trim()}>Scan website</button>
          <button type="button" onClick={() => { setNotice(''); setDialog('list'); }}>Add a list</button>
        </form>}
        {status?.offline && <p className="error" role="alert">The app server is not running. Start it with npm start.</p>}
        {!isEvent && q && (q.waiting > 0 || (q.current && !q.paused)) && (
          <div className="queue" role="status">
            <div>
              {q.paused ? <><b>Scanning is paused.</b> {q.waiting} waiting. <span className="muted">{q.paused}</span></>
                : <>{q.current ? `Scanning ${hostOf(q.current)}` : 'Starting…'}{q.waiting > 0 && `, ${q.waiting} waiting`}</>}
            </div>
            <div className="actions">
              {q.paused ? <button onClick={() => queue('resume')}>Resume</button> : <button onClick={() => queue('pause')}>Pause</button>}
              {q.waiting > 0 && <button className="quiet" onClick={() => queue('clear')}>Cancel the rest</button>}
            </div>
          </div>
        )}
        {!passwordSet && (isEvent || view === 'overview') && view !== 'settings' && <div className="banner"><div><b>No password is set.</b> Vibo can only be opened on this computer until you add one.</div><button onClick={() => { setSettingsTab('password'); setView('settings'); }}>Set password</button></div>}
        {notice && <p className="ok" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {isEvent && view !== 'settings' ? <section className="empty"><h2>Parse event</h2><p>Nothing is set up here yet.</p></section>
          : view === 'overview' && leads ? <Overview leads={leads} shown={shown} status={status} filter={filter} setFilter={setFilter} query={query} settings={settings} onOpen={open} onChange={poll} onSettings={() => setView('settings')} onSetup={() => setView('docs')} />
          : view === 'docs' && settings ? <Docs settings={settings} onSettingsChange={s => { setSettings(s); poll(); }} />
          : view === 'settings' && settings ? <Settings settings={settings} status={status} onSaved={s => { setSettings(s); poll(); }} onOpen={open} tab={settingsTab} setTab={setSettingsTab} passwordSet={passwordSet} onSession={onSession} />
          : lead && view === 'lead' ? <Lead key={lead.id} lead={lead} scanning={scanning} settings={settings} onSettingsChange={setSettings} onChange={apply} onDelete={remove} onSettings={() => setView('settings')} />
          : null}
      </main>
      {!isEvent && <Claude status={status} onOpen={open} onChange={poll} />}
      {dialog === 'list' && <ListImport onClose={() => setDialog('')} onAdded={m => { setNotice(m); poll(); }} />}
    </div>
  );
}

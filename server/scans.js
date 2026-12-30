import * as db from './db.js';
import { analyzeSite } from './claude.js';
import { collectContacts, mergeVerified, scrapeSite } from './scrape.js';

async function runScan(id, url, fromList) {
  let contacts;
  db.updateLead(id, { scan: 'reading', error: '' });
  try {
    const { pages, note } = await scrapeSite(url);
    if (!pages.some(p => p.text.length > 40)) throw new Error('The page loaded but had no readable text.');
    contacts = { ...collectContacts(pages), people: [], address: null };
    db.updateLead(id, { contacts, pages: pages.map(p => ({ url: p.url, title: p.title })), scan: 'analyzing', error: note });
    const ai = await analyzeSite(pages);
    const { company, industry, summary, audience, offerings, reasons, purposes = [] } = ai;
    db.updateLead(id, { contacts: mergeVerified(contacts, ai, pages), scan: 'done',
      brief: { company: company || pages[0].title || new URL(url).hostname, industry, summary, audience, offerings, reasons, purposes: purposes.slice(0, 3) } });
    const found = db.getLead(id)?.contacts;
    if (found) db.log('scan', `Scanned ${company || new URL(url).hostname}: ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}, ${found.emails.length} email ${found.emails.length === 1 ? 'address' : 'addresses'}`, { lead: id });
  } catch (e) {
    if (fromList && e.blocking) { pauseQueue(e.message); db.updateLead(id, { scan: 'queued', error: '' }); return; }
    db.log('scan', `Could not scan ${new URL(url).hostname}: ${e.message}`, { lead: id, level: 'error' });
    db.updateLead(id, { scan: 'failed', error: contacts ? `Contacts were collected, but the company brief failed. ${e.message}` : e.message });
  }
}

/** A single link added by hand starts at once, even while a list is running or paused. */
export const startScan = (id, url) => { runScan(id, url, false).catch(console.error); };

// Links from a list are scanned one by one. The queue is stored, so it survives a restart.
let current = null;
export async function pump() {
  if (current) return;
  let next;
  while (!db.getSettings().queuePaused && (next = db.nextQueued())) {
    current = next;
    try { await runScan(next.id, next.url, true); } catch (e) { console.error(e); pauseQueue('Scanning stopped because of an unexpected error.'); } finally { current = null; }
  }
}
export const pauseQueue = reason => { db.saveSettings({ queuePaused: reason }); db.log('scan', `List scanning paused. ${reason}`, { level: reason.startsWith('You') ? 'info' : 'warning' }); };
export const resumeQueue = () => { db.log('scan', 'List scanning resumed'); db.saveSettings({ queuePaused: '' }); pump(); };
export const clearQueue = () => { db.log('scan', 'The websites still waiting in the list were cancelled'); db.clearQueue(); db.saveSettings({ queuePaused: '' }); };
export const queueStatus = () => ({ waiting: db.counts().scan.queued || 0, current: current?.url || '', paused: db.getSettings().queuePaused || '' });

export function addToQueue(links) {
  const ids = [], existing = [];
  for (const url of links) { const id = db.findByUrl(url); if (id) existing.push(id); else ids.push(db.createLead(url, 'queued')); }
  if (ids.length) db.log('scan', `Added ${ids.length} ${ids.length === 1 ? 'website' : 'websites'} to scan`);
  pump();
  return { added: ids.length, existing: existing.length, ids, existingIds: existing };
}
export function requeue(id) { db.updateLead(id, { scan: 'queued' }); pump(); }

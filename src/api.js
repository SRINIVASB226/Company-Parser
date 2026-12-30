export async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch { throw new Error('The app server is not running. Start it with npm start.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) dispatchEvent(new Event('vibo-signed-out'));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  return data;
}
export const hostOf = url => { try { const u = new URL(url); return u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname); } catch { return url; } };
export const STATUS = { new: 'New', drafted: 'Drafted', sent: 'Sent', replied: 'Replied', closed: 'Closed' };
export const SCAN = { queued: 'Waiting', reading: 'Scanning', analyzing: 'Scanning', failed: 'Scan failed' };
export const FILTERS = {
  waiting: { label: 'Waiting to scan', test: l => ['queued', 'reading', 'analyzing'].includes(l.scan) },
  scanned: { label: 'Scanned', test: l => l.scan === 'done' },
  failed: { label: 'Scan failed', test: l => l.scan === 'failed' },
  todraft: { label: 'Yet to draft', test: l => l.scan === 'done' && l.status === 'new' && !l.hasDraft },
  drafted: { label: 'Drafts ready', test: l => l.status === 'drafted' },
  emailed: { label: 'Emailed', test: l => l.emailsSent > 0 },
  followup: { label: 'Follow-ups due', test: l => !!l.followUp?.due },
  replied: { label: 'Replied', test: l => l.replied },
  closed: { label: 'Closed', test: l => l.status === 'closed' },
};

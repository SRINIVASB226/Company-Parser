import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as db from './db.js';
import { claudeStatus, editDoc, reviseDraft, suggestPurposes, writeDraft } from './claude.js';
import { verifyMail } from './mail.js';
import { sendLead } from './send.js';
import { isRemote, login, logout, passwordSet, sessionInfo, setPassword, signedIn } from './auth.js';
import { autoStatus, setMode, startAuto } from './auto.js';
import { DOCS, ensureDocs, MAX_DOC, personaReady, readDoc, writeDoc } from './docs.js';
import { normalizeUrl } from './scrape.js';
import { addToQueue, clearQueue, pauseQueue, pump, queueStatus, resumeQueue, startScan } from './scans.js';
import { addTask, stopTask } from './tasks.js';
import { draftFollowUp, draftIsSent, followUpState, startFollowUps } from './followups.js';
import { checkReplies, replyStatus, startReplyChecks } from './replies.js';
import { leadsToCsv } from './export.js';
import { extractLinks } from '../shared/rules.js';

const PORT = Number(process.env.PORT) || 4321;
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '').replace(/\/+$/, ''); // one extra address, such as a tunnel
const DIST = path.join(import.meta.dirname, '..', 'dist');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const text = (v, max, name) => { if (typeof v !== 'string' || v.length > max) fail(400, `${name} is missing or too long.`); return v; };
const STATUSES = ['new', 'drafted', 'sent', 'replied', 'closed'];
const SETTING_KEYS = { senderName: 200, defaultPurpose: 3000, defaultTone: 50, autoGap: 4, smtpHost: 200, smtpPort: 5, smtpUser: 254, smtpPass: 200, dailyLimit: 4, optOutText: 500, followUpDays: 2, followUpMax: 1, autoFollowUp: 1, checkReplies: 1, imapHost: 200 };
// The log names what changed, never the values.
const SETTING_NAMES = { senderName: 'your name', defaultPurpose: 'default purpose', defaultTone: 'tone', autoGap: 'minutes between automatic emails', smtpHost: 'mail server', smtpPort: 'mail port', smtpUser: 'email address', smtpPass: 'app password', dailyLimit: 'daily limit', optOutText: 'opt-out line', followUpDays: 'days before a follow-up', followUpMax: 'follow-ups per lead', autoFollowUp: 'automatic follow-up drafts', checkReplies: 'reply detection', imapHost: 'incoming mail server' };
const publicSettings = () => { const { smtpPass, queuePaused, imapCursor, autoStopped, senderAbout, passwordHash, ...s } = db.getSettings(); return { ...s, hasPassword: !!smtpPass, blocked: db.listBlocked() }; };

function blockEntry(v) {
  const e = String(v).trim().toLowerCase().replace(/^@/, '');
  if (e.length > 254 || !/^([^\s@,;]+@)?([\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,}$/u.test(e)) fail(400, `"${e.slice(0, 60)}" is not an email address or domain.`);
  return e;
}
const withFollowUp = lead => ({ ...lead, followUp: followUpState(lead, db.getSettings()) });
const status = () => {
  const s = db.getSettings(), leads = db.allLeads(), next = leads.map(l => followUpState(l, s)).filter(f => f?.due);
  return { rev: db.revision(), claude: claudeStatus(), queue: queueStatus(), counts: db.counts(), sentToday: db.sentToday(), dailyLimit: Number(s.dailyLimit),
    email: s.smtpUser && s.smtpPass ? s.smtpUser : '', followUps: { due: next.length, drafted: next.filter(f => f.drafted).length, days: Number(s.followUpDays), auto: s.autoFollowUp === '1' }, replies: replyStatus(),
    named: !!s.senderName && personaReady(), auto: autoStatus(leads), approvals: leads.filter(needsApproval).length, passwordSet: passwordSet(), blocked: db.listBlocked().length };
};

const docs = () => ({ dir: db.dir, ...Object.fromEntries(Object.entries(DOCS).map(([k, name]) => [k, { name, text: readDoc(k) }])) });
// Unsent drafts, except for leads that have answered or were closed.
const needsApproval = l => !!l.draft?.body?.trim() && !!l.draft.subject && ['new', 'drafted', 'sent'].includes(l.status) && !draftIsSent(l) && !l.replies.some(r => r.kind === 'reply');
const routes = {
  'GET /api/leads': () => { const s = db.getSettings(); return db.listLeads(l => followUpState(l, s)); },
  'POST /api/leads': (_, b) => {
    let url; try { url = normalizeUrl(text(b.url, 2000, 'The link')); } catch (e) { fail(400, e.message); }
    const existing = db.findByUrl(url);
    if (existing) return db.getLead(existing);
    const id = db.createLead(url);
    db.log('scan', `Added ${url}`, { lead: id });
    startScan(id, url);
    return db.getLead(id);
  },
  'POST /api/leads/bulk': (_, b) => {
    const links = extractLinks(text(b.text, 2_000_000, 'The list'));
    if (!links.length) fail(400, 'No website links were found in that list.');
    if (links.length > 500) fail(400, `That list has ${links.length} links. Add up to 500 at a time.`);
    return addToQueue(links);
  },
  'POST /api/queue/pause': () => { pauseQueue('You paused scanning.'); return queueStatus(); },
  'POST /api/queue/resume': () => { resumeQueue(); return queueStatus(); },
  'POST /api/queue/clear': () => { clearQueue(); return queueStatus(); },
  'POST /api/export': (_, b) => { const ids = new Set(Array.isArray(b.ids) ? b.ids : []); db.log('lead', `Exported ${ids.size} ${ids.size === 1 ? 'lead' : 'leads'}`); return { csv: leadsToCsv(db.allLeads().filter(l => ids.has(l.id)), db.lastSent()) }; },
  'GET /api/status': () => status(),
  'GET /api/tasks': () => db.listTasks(),
  'POST /api/tasks': (_, b) => addTask(text(b.prompt, 20_000, 'The task').trim() || fail(400, 'Write a task first.'), status),
  'POST /api/tasks/stop': (_, b) => { stopTask(Number(b.id)); return db.listTasks(); },
  'GET /api/logs': (_, b, q) => { const kind = q.get('kind') || ''; return db.listLogs({ kind, before: Number(q.get('before')) || 0 }); },
  'POST /api/blocked': (_, b) => { const entry = blockEntry(b.entry); db.block(entry); db.log('settings', `Added ${entry} to the do-not-contact list`); return publicSettings(); },
  'POST /api/replies/check': async () => { await checkReplies(true); return replyStatus(); },
  'GET /api/leads/:id': lead => lead,
  'PATCH /api/leads/:id': (lead, b) => {
    const f = {};
    if ('notes' in b) f.notes = text(b.notes, 20_000, 'Notes');
    if ('status' in b) f.status = STATUSES.includes(b.status) ? b.status : fail(400, 'Unknown status.');
    if ('draft' in b) { f.draft = { ...lead.draft }; for (const k of ['to', 'subject', 'body', 'goal', 'tone']) if (k in (b.draft || {})) f.draft[k] = text(b.draft[k], 20_000, k); }
    if ('noFollowups' in b) f.no_followups = b.noFollowups ? 1 : 0;
    db.updateLead(lead.id, f);
    if (f.status && f.status !== lead.status) db.log('lead', `You marked ${db.nameOf(lead)} as ${f.status}`, { lead: lead.id });
    if ('no_followups' in f) db.log('lead', `Follow-ups turned ${f.no_followups ? 'off' : 'on'} for ${db.nameOf(lead)}`, { lead: lead.id });
    return db.getLead(lead.id);
  },
  'DELETE /api/leads/:id': lead => { db.deleteLead(lead.id); db.log('lead', `You deleted ${db.nameOf(lead)}`); return { ok: true }; },
  'POST /api/leads/:id/scan': lead => { if (['done', 'failed'].includes(lead.scan)) startScan(lead.id, lead.url); return db.getLead(lead.id); },
  'POST /api/leads/:id/followup': async lead => { try { await draftFollowUp(lead.id); } catch (e) { fail(e.status || 502, e.message); } return db.getLead(lead.id); },
  'POST /api/leads/:id/draft': async (lead, b) => {
    const s = db.getSettings();
    const to = text(b.to ?? '', 254, 'Recipient');
    let out, extra = { to };
    if (b.instruction) out = await reviseDraft(lead, s, { instruction: text(b.instruction, 2000, 'Request'), subject: text(b.subject, 1000, 'Subject'), body: text(b.body, 20_000, 'Email') });
    else {
      if (!lead.brief) fail(400, 'Finish scanning the website before writing an email.');
      const goal = text(b.goal, 3000, 'Goal').trim() || fail(400, 'Say what the email is for.');
      extra = { to, goal, tone: text(b.tone, 50, 'Tone') };
      out = await writeDraft(lead, s, extra);
      extra.kind = 'first';
    }
    const now = db.getLead(lead.id) || fail(404, 'This lead was deleted.');
    db.updateLead(lead.id, { draft: { ...now.draft, ...extra, subject: out.subject, body: out.body, at: Date.now(), hold: '' }, status: now.status === 'new' ? 'drafted' : now.status });
    db.log('draft', `Claude ${b.instruction ? 'changed the' : 'drafted an'} email to ${db.nameOf(lead)}`, { lead: lead.id });
    return db.getLead(lead.id);
  },
  'POST /api/leads/:id/send': (lead, b) => sendLead(lead.id, { to: text(b.to, 254, 'Recipient'), subject: text(b.subject, 1000, 'Subject'), body: text(b.body, 20_000, 'Email') }),
  'POST /api/leads/:id/ideas': async lead => {
    if (!lead.brief) fail(400, 'Scan the website first.');
    const { purposes } = await suggestPurposes(lead), now = db.getLead(lead.id) || fail(404, 'This lead was deleted.');
    db.updateLead(lead.id, { brief: { ...now.brief, purposes: purposes.slice(0, 3) } });
    return db.getLead(lead.id);
  },
  'GET /api/approvals': () => db.allLeads().filter(needsApproval).map(l => ({ id: l.id, url: l.url, company: l.brief?.company || '', to: l.draft.to || '', subject: l.draft.subject, body: l.draft.body, hold: l.draft.hold || '', followUp: l.draft.kind === 'followup' && l.messages.length > 0 })),
  'POST /api/mode': (_, b) => { if (!['manual', 'auto'].includes(b.mode)) fail(400, 'Unknown mode.'); setMode(b.mode); return status(); },
  'GET /api/docs': () => docs(),
  'PUT /api/docs': (_, b) => {
    if (!Object.hasOwn(DOCS, b.key)) fail(400, 'Unknown file.');
    const next = text(b.text, MAX_DOC, DOCS[b.key]);
    if (text(b.previous, MAX_DOC * 2, 'The earlier text') !== readDoc(b.key)) fail(409, `${DOCS[b.key]} was changed somewhere else while you were editing. Copy your text, reload the page and try again.`);
    writeDoc(b.key, next); db.log('settings', `You changed ${DOCS[b.key]}`); return docs();
  },
  'POST /api/docs/edit': (_, b) => { if (!Object.hasOwn(DOCS, b.key)) fail(400, 'Unknown file.'); return editDoc(DOCS[b.key], text(b.text, MAX_DOC, 'The file'), text(b.instruction, 2000, 'Request')); },
  'GET /api/settings': () => publicSettings(),
  'PUT /api/settings': (_, b) => {
    const s = {};
    for (const [k, max] of Object.entries(SETTING_KEYS)) if (k in b) s[k] = text(b[k], max, k).trim();
    if (!s.smtpPass) delete s.smtpPass; // blank keeps the saved password
    else if (/gmail\.com$/.test(s.smtpHost || '')) s.smtpPass = s.smtpPass.replace(/\s/g, '');
    if ('dailyLimit' in s && !(/^\d+$/.test(s.dailyLimit) && s.dailyLimit >= 1 && s.dailyLimit <= 500)) fail(400, 'The daily limit must be a number from 1 to 500.');
    for (const [k, min, max, name] of [['autoGap', 1, 240, 'Minutes between automatic emails'], ['followUpDays', 1, 60, 'Days before a follow-up'], ['followUpMax', 0, 5, 'Follow-ups per lead']])
      if (k in s && !(/^\d+$/.test(s[k]) && s[k] >= min && s[k] <= max)) fail(400, `${name} must be a number from ${min} to ${max}.`);
    for (const k of ['autoFollowUp', 'checkReplies']) if (k in s && !/^[01]$/.test(s[k])) fail(400, `Unknown value for ${k}.`);
    if (s.optOutText === '') s.optOutText = db.DEFAULTS.optOutText;
    const blocked = 'blocked' in b && [...new Set(text(b.blocked, 200_000, 'The do-not-contact list').split(/[\n,;]+/).filter(x => x.trim()).map(blockEntry))];
    const old = db.getSettings(), changed = Object.keys(s).filter(k => s[k] !== (old[k] ?? '')).map(k => SETTING_NAMES[k]);
    if (blocked && blocked.slice().sort().join() !== db.listBlocked().join()) changed.push('do-not-contact list');
    db.saveSettings(s);
    if (blocked) db.setBlocked(blocked);
    if (changed.length) db.log('settings', `Settings changed: ${changed.join(', ')}`);
    return publicSettings();
  },
  'POST /api/settings/test': async () => { await verifyMail(db.getSettings()); if (db.getSettings().checkReplies === '1') await checkReplies(true); return { ok: true, repliesError: replyStatus().error }; },
};

async function readJson(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) fail(415, 'Expected JSON.');
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 3_000_000) fail(413, 'Request too large.'); chunks.push(c); }
  try { const b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); if (b && typeof b === 'object') return b; } catch { /* below */ }
  fail(400, 'Invalid JSON.');
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

const server = http.createServer(async (req, res) => {
  const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };
  try {
    // Other websites open in the browser must not be able to drive this app.
    const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
    if (!hosts.includes(req.headers.host)) fail(403, 'Forbidden.');
    if (req.headers.origin && req.headers.origin !== ALLOWED_ORIGIN && !hosts.some(h => req.headers.origin === `http://${h}`)) fail(403, 'Forbidden.');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      const call = `${req.method} ${pathname}`;
      if (call === 'GET /api/session') return json(200, sessionInfo(req));
      // Without a password only this computer may use Vibo. With one, every request needs a signed-in session.
      if (!passwordSet()) { if (isRemote(req)) fail(403, 'Access from the internet is off until a password is set on the computer that runs Vibo.'); }
      else if (call === 'POST /api/login') return json(200, await login(req, res, await readJson(req)));
      else if (!signedIn(req)) fail(401, 'Please sign in.');
      if (call === 'POST /api/password') return json(200, await setPassword(req, res, await readJson(req)));
      if (call === 'POST /api/logout') return json(200, logout(req, res, await readJson(req)));
      const m = /^\/api\/leads\/(\d+)(\/\w+)?$/.exec(pathname);
      const route = routes[`${req.method} ${m ? `/api/leads/:id${m[2] || ''}` : pathname}`] || fail(404, 'Not found.');
      const lead = m && (db.getLead(Number(m[1])) || fail(404, 'This lead no longer exists.'));
      const out = await route(lead, req.method === 'GET' ? {} : await readJson(req), searchParams);
      return json(200, out?.messages && out.url ? withFollowUp(out) : out);
    }
    const file = path.join(DIST, pathname === '/' ? 'index.html' : path.normalize(pathname));
    if (!file.startsWith(DIST + path.sep)) fail(404, 'Not found.');
    const data = await readFile(file).catch(() => fail(404, 'Not found.'));
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (!e.status) console.error(e.message);
    if (!res.headersSent) json(e.status || 500, { error: e.message }); else res.end();
  }
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Try: PORT=4400 npm start` : e.message); process.exit(1); });
ensureDocs();
server.listen(PORT, '127.0.0.1', () => { console.log(`Vibo is running at http://localhost:${PORT}`); db.log('system', 'Vibo started'); pump(); startReplyChecks(); startFollowUps(); startAuto(); });

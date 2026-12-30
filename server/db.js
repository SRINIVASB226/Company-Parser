import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { linkKey } from '../shared/rules.js';

export const dir = process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = path.join(dir, 'outreach.db');
const db = new DatabaseSync(file);
chmodSync(file, 0o600); // holds the email app password
db.exec('PRAGMA busy_timeout = 4000');
db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'new',
    scan TEXT NOT NULL DEFAULT 'reading', error TEXT NOT NULL DEFAULT '', brief TEXT, contacts TEXT, pages TEXT,
    notes TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, sent_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sent_log (sent_at TEXT NOT NULL);
  INSERT INTO sent_log SELECT sent_at FROM messages WHERE NOT EXISTS (SELECT 1 FROM sent_log);
  CREATE TABLE IF NOT EXISTS blocked (entry TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY, prompt TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', reply TEXT NOT NULL DEFAULT '',
    steps TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
  UPDATE leads SET scan = 'queued' WHERE scan IN ('reading', 'analyzing');
  UPDATE tasks SET state = 'stopped' WHERE state IN ('waiting', 'running');
`);

function addColumn(table, name, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}
addColumn('messages', 'message_id', "TEXT NOT NULL DEFAULT ''");
addColumn('messages', 'kind', "TEXT NOT NULL DEFAULT 'first'");
addColumn('messages', 'auto', 'INTEGER NOT NULL DEFAULT 0');
addColumn('leads', 'no_followups', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE, mail_id TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL, received_at TEXT NOT NULL)`);

db.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires TEXT NOT NULL)');
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'logs'").get()) db.exec(`
  CREATE TABLE logs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL, lead_id INTEGER);
  INSERT INTO logs (at, kind, level, text, lead_id) SELECT * FROM (
    SELECT created_at AS at, 'scan', 'info', 'Added ' || url, id FROM leads
    UNION ALL SELECT sent_at, 'email', 'info', 'Sent "' || subject || '" to ' || recipient, lead_id FROM messages
    UNION ALL SELECT received_at, 'reply', 'info', 'Email received from ' || sender, lead_id FROM replies
    UNION ALL SELECT created_at, 'task', 'info', 'Task assigned: ' || substr(prompt, 1, 200), NULL FROM tasks) ORDER BY at`);

let rev = 1; // changes on every write, so the interface knows when to reload
export const revision = () => rev;
const write = (sql, ...args) => { rev++; return db.prepare(sql).run(...args); };

const JSON_COLS = ['brief', 'contacts', 'pages', 'draft'];
const COLS = ['no_followups', 'url', 'status', 'scan', 'error', 'notes', ...JSON_COLS];
const hydrate = r => r && { ...r, ...Object.fromEntries(JSON_COLS.map(k => [k, r[k] ? JSON.parse(r[k]) : null])) };

export function allLeads() {
  const group = rows => { const m = new Map(); for (const r of rows) m.has(r.lead_id) ? m.get(r.lead_id).push(r) : m.set(r.lead_id, [r]); return m; };
  const messages = group(db.prepare('SELECT * FROM messages ORDER BY id DESC').all()), replies = group(db.prepare('SELECT * FROM replies ORDER BY received_at DESC').all());
  return db.prepare('SELECT * FROM leads ORDER BY id DESC').all().map(r => ({ ...hydrate(r), messages: messages.get(r.id) || [], replies: replies.get(r.id) || [] }));
}
export const listLeads = followUp => allLeads().map(l => ({ id: l.id, url: l.url, status: l.status, scan: l.scan, company: l.brief?.company || '',
  email: l.messages[0]?.recipient || l.draft?.to || l.contacts?.emails[0]?.value || '', hasDraft: !!l.draft?.body, lastSent: l.messages[0]?.sent_at || '', emailsSent: l.messages.length,
  replied: l.replies.some(r => r.kind === 'reply') || l.status === 'replied', bounced: l.replies.some(r => r.kind === 'bounce'), lastReply: l.replies.find(r => r.kind === 'reply')?.received_at || '', followUp: followUp(l),
  search: [l.url, l.brief?.company, l.brief?.industry, l.notes, ...(l.contacts?.emails || []).map(e => e.value), ...(l.contacts?.people || []).map(p => p.name)].join(' ').toLowerCase() }));
export function getLead(id) {
  const lead = hydrate(db.prepare('SELECT * FROM leads WHERE id = ?').get(id));
  if (lead) {
    lead.messages = db.prepare('SELECT * FROM messages WHERE lead_id = ? ORDER BY id DESC').all(id);
    lead.replies = db.prepare('SELECT * FROM replies WHERE lead_id = ? ORDER BY received_at DESC').all(id);
  }
  return lead;
}
export function findByUrl(url) { const k = linkKey(url); return db.prepare('SELECT id, url FROM leads').all().find(r => linkKey(r.url) === k)?.id; }
export const nextQueued = () => db.prepare("SELECT id, url FROM leads WHERE scan = 'queued' ORDER BY id LIMIT 1").get();
export function counts() {
  const by = col => Object.fromEntries(db.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM leads GROUP BY ${col}`).all().map(r => [r.k, r.n]));
  return { status: by('status'), scan: by('scan') };
}
export function clearQueue() {
  write("DELETE FROM leads WHERE scan = 'queued' AND contacts IS NULL AND notes = ''");
  write("UPDATE leads SET scan = CASE WHEN brief IS NULL THEN 'failed' ELSE 'done' END, error = CASE WHEN brief IS NULL THEN 'The scan was cancelled.' ELSE '' END WHERE scan = 'queued'");
}
export const createLead = (url, scan = 'reading') => Number(write('INSERT INTO leads (url, scan, created_at) VALUES (?, ?, ?)', url, scan, new Date().toISOString()).lastInsertRowid);
export function updateLead(id, fields) {
  const keys = Object.keys(fields).filter(k => COLS.includes(k));
  if (keys.length) write(`UPDATE leads SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map(k => JSON_COLS.includes(k) ? JSON.stringify(fields[k]) : fields[k]), id);
}
export const deleteLead = id => write('DELETE FROM leads WHERE id = ?', id);
export function addMessage(id, m) {
  write('INSERT INTO sent_log VALUES (?)', new Date().toISOString());
  write('INSERT INTO messages (lead_id, recipient, subject, body, sent_at, message_id, kind, auto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, m.to, m.subject, m.body, new Date().toISOString(), m.messageId, m.kind, m.auto ? 1 : 0);
}
export const DEFAULTS = { mode: 'manual', autoGap: '5', defaultPurpose: '', defaultTone: 'Friendly', followUpDays: '4', followUpMax: '2', autoFollowUp: '1', checkReplies: '1', dailyLimit: '30', optOutText: "If you'd rather not hear from me, just reply and say so, and I won't email you again." };
export const getSettings = () => Object.assign({ ...DEFAULTS }, Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value])));
export function saveSettings(s) {
  rev++;
  const q = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(s)) q.run(k, String(v));
}

export function sentToday() {
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  return db.prepare('SELECT COUNT(*) AS n FROM sent_log WHERE sent_at >= ?').get(midnight.toISOString()).n;
}
export const lastSent = () => new Map(db.prepare('SELECT lead_id, recipient, MAX(sent_at) AS at FROM messages GROUP BY lead_id').all().map(r => [r.lead_id, r]));

export const listBlocked = () => db.prepare('SELECT entry FROM blocked ORDER BY entry').all().map(r => r.entry);
export const block = entry => write('INSERT OR IGNORE INTO blocked VALUES (?)', entry);
export function setBlocked(entries) {
  db.exec('BEGIN');
  try { write('DELETE FROM blocked'); entries.forEach(block); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const task = r => r && { ...r, steps: JSON.parse(r.steps) };
export const listTasks = (n = 50) => db.prepare('SELECT * FROM tasks ORDER BY id DESC LIMIT ?').all(n).map(task);
export const getTask = id => task(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
export const createTask = prompt => Number(write('INSERT INTO tasks (prompt, created_at) VALUES (?, ?)', prompt, new Date().toISOString()).lastInsertRowid);
export const updateTask = (id, t) => write('UPDATE tasks SET state = ?, reply = ?, steps = ? WHERE id = ?', t.state, t.reply, JSON.stringify(t.steps), id);

export const allMessages = () => db.prepare('SELECT lead_id, recipient, message_id, sent_at FROM messages').all();
export const hasReply = mailId => !!db.prepare('SELECT 1 FROM replies WHERE mail_id = ?').get(mailId);
export const addReply = (id, r) => write('INSERT OR IGNORE INTO replies (lead_id, mail_id, sender, subject, body, kind, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, r.mailId, r.sender, r.subject, r.body, r.kind, r.receivedAt);

export const lastSentAt = () => db.prepare('SELECT MAX(sent_at) AS at FROM sent_log').get().at;
export const wasEmailed = to => !!db.prepare('SELECT 1 FROM messages WHERE recipient = ? COLLATE NOCASE').get(to);
export const recentBounces = () => db.prepare("SELECT COUNT(DISTINCT lead_id) AS n FROM replies WHERE kind = 'bounce' AND lead_id IN (SELECT lead_id FROM messages ORDER BY id DESC LIMIT 20)").get().n;

/** Activity log. Never pass passwords or full email bodies here. */
export function log(kind, text, { lead = null, level = 'info' } = {}) {
  const { lastInsertRowid } = write('INSERT INTO logs (at, kind, level, text, lead_id) VALUES (?, ?, ?, ?, ?)', new Date().toISOString(), kind, level, String(text).slice(0, 500), lead);
  if (lastInsertRowid % 200 === 0) write('DELETE FROM logs WHERE id <= ?', Number(lastInsertRowid) - 5000);
}
export const listLogs = ({ kind = '', before = 0, limit = 100 }) => db.prepare(`SELECT logs.id, at, kind, level, text, leads.id AS leadId FROM logs LEFT JOIN leads ON leads.id = lead_id
  WHERE (? = '' OR kind = ? OR (? = 'problems' AND level != 'info')) AND (? = 0 OR logs.id < ?) ORDER BY logs.id DESC LIMIT ?`).all(kind, kind, kind, before, before, limit);
export const nameOf = lead => lead?.brief?.company || (lead ? new URL(lead.url).hostname.replace(/^www\./, '') : 'a deleted lead');

// Only a hash of each session token is stored.
export const hasSession = id => !!db.prepare('SELECT 1 FROM sessions WHERE id = ? AND expires > ?').get(id, new Date().toISOString());
export function addSession(id, expires) { write('DELETE FROM sessions WHERE expires <= ?', new Date().toISOString()); write('INSERT INTO sessions VALUES (?, ?)', id, expires); }
export const dropSession = id => write('DELETE FROM sessions WHERE id = ?', id);
export const clearSessions = () => write('DELETE FROM sessions');

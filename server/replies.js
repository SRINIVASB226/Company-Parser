import { ImapFlow } from 'imapflow';
import * as db from './db.js';
import { parsePage } from './scrape.js';

const state = { checkedAt: 0, checking: false, error: '', stopped: false };
export const replyStatus = () => ({ on: db.getSettings().checkReplies === '1', checkedAt: state.checkedAt, checking: state.checking, error: state.error });

const ids = v => String(v || '').match(/<[^<>\s]+>/g) || [];
const header = (raw, name) => new RegExp(`^${name}:[ \\t]*((?:.*(?:\\r?\\n[ \\t]+.*)*))`, 'im').exec(raw)?.[1].trim() || '';

/** Decides whether an incoming email belongs to a lead. Returns null for everything else. */
export function matchReply({ from, messageId, headers, date }, sent, me) {
  from = String(from || '').toLowerCase();
  if (sent.some(m => m.message_id && m.message_id === messageId)) return null; // our own email, sent to ourselves
  const refs = new Set([...ids(header(headers, 'In-Reply-To')), ...ids(header(headers, 'References'))]);
  const byThread = sent.find(m => m.message_id && refs.has(m.message_id));
  const machine = /^(mailer-daemon|postmaster)@/.test(from);
  const bySender = !machine && from !== me.toLowerCase() && sent.filter(m => m.recipient.toLowerCase() === from && Date.parse(m.sent_at) <= date.getTime() + 60_000).at(-1);
  const hit = byThread || bySender;
  if (!hit) return null;
  if (byThread && from === me.toLowerCase() && byThread.recipient.toLowerCase() !== from) return null; // the user writing in the thread
  const auto = header(headers, 'Auto-Submitted').toLowerCase();
  const kind = machine ? 'bounce' : (auto && auto !== 'no') || /^(bulk|auto_reply|junk)$/i.test(header(headers, 'Precedence')) || header(headers, 'X-Autoreply') ? 'auto' : 'reply';
  return { leadId: hit.lead_id, kind };
}

/** Keeps what the person wrote and drops the quoted earlier emails. */
export function trimQuoted(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l, i) => /^(-{2,} ?Original Message|_{10,}|From: .+@)/i.test(l) || /^On .{5,200}wrote:\s*$/i.test(l) || (/^On .{5,}/.test(l) && /wrote:\s*$/.test(lines[i + 1] || '')));
  return (cut > 0 ? lines.slice(0, cut) : lines).filter(l => !l.startsWith('>')).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}

const findPart = (n, type) => n?.type === type && n.disposition !== 'attachment' ? n : (n?.childNodes || []).map(c => findPart(c, type)).find(Boolean);
async function readBody(client, msg) {
  const plain = findPart(msg.bodyStructure, 'text/plain'), part = plain || findPart(msg.bodyStructure, 'text/html');
  if (!part) return '';
  const { content } = await client.download(msg.uid, part.part || '1', { uid: true, maxBytes: 200_000 });
  const chunks = []; for await (const c of content) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return trimQuoted(plain ? text : parsePage(text, 'https://mail.invalid/').text);
}

async function readInbox(s) {
  const sent = db.allMessages();
  if (!sent.length) return;
  const host = s.imapHost || (s.smtpHost || 'smtp.gmail.com').replace(/^smtp\./, 'imap.');
  const local = /^(localhost|127\.0\.0\.1)$/.test(host);
  const client = new ImapFlow({ host, port: Number(process.env.IMAP_PORT) || 993, secure: !local, ...(local && { doSTARTTLS: false }), logger: false, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
    auth: { user: s.smtpUser, pass: s.smtpPass } });
  client.on('error', () => {});
  try {
    await client.connect();
    // Read-only: nothing is marked as read, moved or deleted.
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    const account = `${s.smtpUser}|${host}|${box.uidValidity}`;
    const saved = JSON.parse(s.imapCursor || '{}');
    const start = saved.account === account ? saved.uid : 0;
    const since = new Date(Math.min(...sent.map(m => Date.parse(m.sent_at))) - 86_400_000);
    const uids = (await client.search(start ? { uid: `${start + 1}:*` } : { since }, { uid: true }) || []).filter(u => u > start);
    const hits = []; let top = start;
    if (uids.length) for await (const m of client.fetch(uids, { uid: true, envelope: true, internalDate: true, bodyStructure: true, headers: ['in-reply-to', 'references', 'auto-submitted', 'precedence', 'x-autoreply'] }, { uid: true })) {
      top = Math.max(top, m.uid);
      const from = m.envelope.from?.[0]?.address || '', date = new Date(m.internalDate || m.envelope.date || Date.now());
      const match = matchReply({ from, messageId: m.envelope.messageId, headers: m.headers?.toString() || '', date }, sent, s.smtpUser);
      if (match) hits.push({ m, from, date, ...match });
    }
    for (const { m, from, date, leadId, kind } of hits) {
      const mailId = m.envelope.messageId || `${account}|${m.uid}`;
      if (db.hasReply(mailId)) continue;
      const body = await readBody(client, m), lead = db.getLead(leadId);
      if (!lead) continue;
      db.addReply(leadId, { mailId, sender: from, subject: m.envelope.subject || '', body, kind, receivedAt: date.toISOString() });
      db.log('reply', kind === 'reply' ? `${from} replied (${db.nameOf(lead)})` : kind === 'bounce' ? `An email to ${db.nameOf(lead)} could not be delivered` : `Automatic reply from ${from} (${db.nameOf(lead)})`, { lead: leadId, level: kind === 'bounce' ? 'warning' : 'info' });
      if (kind === 'reply' && ['sent', 'drafted'].includes(lead.status)) db.updateLead(leadId, { status: 'replied' });
    }
    if (top > start) db.saveSettings({ imapCursor: JSON.stringify({ account, uid: top }) });
  } finally { await client.logout().catch(() => client.close()); }
}

let running = null;
export function checkReplies(manual = false) {
  if (running) return running;
  const s = db.getSettings();
  if (!s.smtpUser || !s.smtpPass || (!manual && (s.checkReplies !== '1' || state.stopped))) return Promise.resolve();
  state.checking = true;
  return running = readInbox(s).then(() => { if (state.error) db.log('reply', 'Checking for replies works again'); state.error = ''; state.stopped = false; state.checkedAt = Date.now(); }, e => {
    state.stopped = !!e.authenticationFailed; // repeated bad sign-ins can lock an account
    const before = state.error;
    state.error = e.authenticationFailed ? 'Your email provider rejected the sign-in for reading replies. Check the App Password in Settings.' : `Could not check for replies: ${e.responseText || e.message}`;
    if (state.error !== before) db.log('reply', state.error, { level: 'error' });
  }).finally(() => { state.checking = false; running = null; });
}
export function startReplyChecks() {
  setTimeout(() => checkReplies(), 3000); setInterval(() => checkReplies(), 300_000);
}

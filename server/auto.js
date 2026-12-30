import * as db from './db.js';
import { writeDraft } from './claude.js';
import { docForClaude, personaReady } from './docs.js';
import { draftFollowUp, draftIsSent, followUpState } from './followups.js';
import { sendLead } from './send.js';
import { isBlocked } from '../shared/rules.js';

const FREE = /^(gmail|googlemail|outlook|hotmail|live|yahoo|ymail|icloud|me|aol|proton|protonmail|zoho|zohomail|rediffmail|gmx|mail|web)\.[a-z.]+$/;
const NOT_FOR_US = /^(no-?reply|do-?not-?reply|privacy|abuse|dpo|gdpr|legal|careers?|jobs?|hr|recruit\w*|press|media|postmaster|webmaster|hostmaster|security|unsubscribe)([.+_-].*)?@/;
const bare = h => h.replace(/^www\./, '');

/** Best published address for a first email. "sure" is false when it may belong to someone else, such as a web agency. */
export function pickRecipient(lead, blocked) {
  const site = bare(new URL(lead.url).hostname);
  const rank = e => { const d = e.split('@')[1]; return d === site || site.endsWith('.' + d) || d.endsWith('.' + site) ? 2 : FREE.test(d) ? 1 : 0; };
  const list = (lead.contacts?.emails || []).map(x => x.value).filter(e => !NOT_FOR_US.test(e) && !isBlocked(e, blocked)).map(e => ({ to: e, rank: rank(e) })).sort((a, b) => b.rank - a.rank);
  return list[0] ? { to: list[0].to, sure: list[0].rank > 0 } : null;
}

/** Website text can influence what Claude writes, so an unread email must pass these checks. Returns a reason to hold it. */
export function holdReason({ subject, body }, lead, trusted) {
  if (!subject.trim() || !body.trim()) return 'The email is incomplete.';
  if (subject.length > 150 || body.length > 3000) return 'The email is unusually long.';
  if (/\[[^\]\n]{2,60}\]|\{\{|<[a-z ]{3,40}>|\b(lorem ipsum|XXX+)\b/i.test(subject + '\n' + body)) return 'It seems to contain an unfilled placeholder.';
  const site = bare(new URL(lead.url).hostname), known = trusted.toLowerCase();
  const links = (subject + '\n' + body).toLowerCase().match(/(?:https?:\/\/|www\.)[^\s)>\]]+|[^\s@<(]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|in|biz|info|shop|xyz|ru|cn|me|app|dev|online|site)\b(?:\/\S*)?/g) || [];
  for (const raw of links) { const l = raw.replace(/[.,;:!?]+$/, ''), h = bare(l.replace(/^https?:\/\//, '').replace(/^.*@/, '').split(/[/?#]/)[0]); if (h !== site && !known.includes(h)) return `It contains a link or address that is not in your own files: ${l.slice(0, 80)}`; }
  const phones = (body.match(/\+?\d[\d\s().-]{7,}\d/g) || []).map(p => p.replace(/\D/g, '')), digits = trusted.replace(/\D/g, '');
  if (phones.some(p => !digits.includes(p))) return 'It contains a phone number that is not in your own files.';
  return '';
}

const needsFirst = (l, blocked) => l.scan === 'done' && l.status === 'new' && l.brief && !l.messages.length && !l.draft?.body?.trim() && !!pickRecipient(l, blocked);
export function missingForAuto(s) {
  const m = [];
  if (!s.smtpUser || !s.smtpPass) m.push('connect your email account');
  if (!s.senderName) m.push('add your name');
  if (!personaReady()) m.push('describe your company in persona.md');
  if (!s.defaultPurpose) m.push('set a default purpose');
  return m;
}
const nextAt = s => { const last = db.lastSentAt(); return last ? Date.parse(last) + Number(s.autoGap) * 60_000 : 0; };

let busy = false, restUntil = 0, restReason = '';
const skipUntil = new Map();
export function autoStatus(leads = db.allLeads()) {
  const s = db.getSettings(), blocked = db.listBlocked(), auto = s.mode === 'auto';
  return { mode: s.mode, stopped: s.autoStopped || '', missing: missingForAuto(s), queue: leads.filter(l => needsFirst(l, blocked)).length, gap: Number(s.autoGap), purpose: !!s.defaultPurpose,
    nextAt: auto ? nextAt(s) : 0, limitReached: db.sentToday() >= Number(s.dailyLimit), resting: Date.now() < restUntil ? restReason : '' };
}
export function setMode(mode) {
  if (mode === 'auto') {
    const m = missingForAuto(db.getSettings());
    if (m.length) throw Object.assign(new Error(`Before using automatic mode, ${m.join(', ')}.`), { status: 400 });
    restUntil = 0;
  }
  db.saveSettings({ mode, autoStopped: '' });
  db.log('auto', mode === 'auto' ? 'You turned on automatic mode' : 'You switched to manual mode');
  setTimeout(run, 200);
}
const stopAuto = reason => { db.saveSettings({ mode: 'manual', autoStopped: reason }); db.log('auto', `Automatic mode was turned off. ${reason}`, { level: 'error' }); };

/** Writes the first email for a lead with the default purpose, unless the user got there first. */
async function draftFirst(id) {
  const lead = db.getLead(id), s = db.getSettings(), pick = pickRecipient(lead, db.listBlocked());
  const opts = { to: lead.draft?.to || pick.to, goal: lead.draft?.goal?.trim() || s.defaultPurpose, tone: lead.draft?.tone || s.defaultTone };
  const out = await writeDraft(lead, s, opts), now = db.getLead(id);
  if (!now || now.status !== 'new' || now.draft?.body?.trim()) return null;
  db.updateLead(id, { status: 'drafted', draft: { ...now.draft, ...opts, kind: 'first', subject: out.subject, body: out.body, at: Date.now(), hold: '' } });
  db.log('draft', `Claude drafted an email to ${db.nameOf(lead)}`, { lead: id });
  return { sure: opts.to !== pick.to || pick.sure };
}

async function sendUnread(id, sure) {
  const lead = db.getLead(id), s = db.getSettings();
  if (!lead || s.mode !== 'auto') return; // switched to manual meanwhile: it now waits for approval
  const d = lead.draft, first = d.kind !== 'followup';
  let hold = holdReason(d, lead, [docForClaude('persona'), docForClaude('rules'), s.defaultPurpose, d.goal, s.senderName, s.smtpUser, ...lead.messages.map(m => m.body)].join('\n'));
  if (!hold && first && !sure) hold = `${d.to} may not belong to this company.`;
  if (!hold && first && db.wasEmailed(d.to)) hold = `${d.to} was already emailed for another lead.`;
  if (hold) { db.log('auto', `Held the email to ${db.nameOf(lead)} for approval: ${hold}`, { lead: id, level: 'warning' }); return db.updateLead(id, { draft: { ...d, hold } }); }
  try { await sendLead(id, d, true); }
  catch (e) { db.updateLead(id, { draft: { ...d, hold: e.message } }); if (!e.status || /Settings first/.test(e.message)) stopAuto(e.message); }
}

async function step() {
  const s = db.getSettings(), auto = s.mode === 'auto', skip = id => (skipUntil.get(id) || 0) > Date.now();
  if (!s.defaultPurpose || !personaReady()) return false;
  if (auto) {
    if (db.recentBounces() >= 3) { stopAuto('3 of your last 20 emails could not be delivered. Check the addresses before turning automatic mode back on.'); return false; }
    if (db.sentToday() >= Number(s.dailyLimit) || Date.now() < nextAt(s)) return false;
  }
  const leads = db.allLeads().reverse(), blocked = db.listBlocked();
  const due = auto && s.autoFollowUp === '1' && leads.find(l => { const f = followUpState(l, s); return f?.due && !f.drafted && draftIsSent(l) && !isBlocked(l.messages[0].recipient, blocked) && !skip(l.id); });
  const lead = due || leads.find(l => needsFirst(l, blocked) && !skip(l.id));
  if (!lead) return false;
  try {
    const done = due ? (await draftFollowUp(lead.id), { sure: true }) : await draftFirst(lead.id);
    if (auto && done) await sendUnread(lead.id, done.sure);
  } catch (e) {
    if (e.blocking) { restUntil = Date.now() + 3_600_000; restReason = e.message; return false; }
    skipUntil.set(lead.id, Date.now() + 6 * 3_600_000);
  }
  return true;
}
export async function run() {
  if (busy || Date.now() < restUntil) return;
  busy = true;
  try { while (await step()); } catch (e) { console.error(e); } finally { busy = false; }
}
export const startAuto = () => setInterval(run, Number(process.env.AUTO_MS) || 15_000);

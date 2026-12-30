import * as db from './db.js';
import { writeFollowUp } from './claude.js';
import { isBlocked } from '../shared/rules.js';

const DAY = 86_400_000;
const refuse = message => Object.assign(new Error(message), { status: 400 });

/** True when the draft is just a copy of the last email sent, so it is safe to replace. */
export const draftIsSent = lead => {
  const m = lead.messages[0], d = lead.draft;
  return !d?.body?.trim() || (!!m && m.subject === d.subject.trim() && m.body.startsWith(d.body.trim()));
};

/** Null when no follow-up applies: not emailed, answered, bounced, closed, switched off, or enough already sent. */
export function followUpState(lead, s, now = Date.now()) {
  const last = lead.messages[0];
  if (lead.status !== 'sent' || !last || lead.no_followups || lead.replies.some(r => r.kind !== 'auto')) return null;
  const number = lead.messages.findIndex(m => m.kind !== 'followup') + 1 || lead.messages.length;
  if (number > Number(s.followUpMax)) return null;
  const dueAt = Date.parse(last.sent_at) + Number(s.followUpDays) * DAY;
  return { number, dueAt: new Date(dueAt).toISOString(), due: now >= dueAt, drafted: lead.draft?.kind === 'followup' && !draftIsSent(lead) };
}

/** Writes a follow-up into the lead's draft. It is never sent from here. */
export async function draftFollowUp(id) {
  const lead = db.getLead(id), last = lead?.messages[0];
  if (!last) throw refuse('This lead has not been emailed yet.');
  if (!lead.brief) throw refuse('Scan the website first.');
  if (lead.replies.some(r => r.kind === 'reply') || lead.status === 'replied') throw refuse('This lead has already replied.');
  if (isBlocked(last.recipient, db.listBlocked())) throw refuse('This address is on your do-not-contact list.');
  if (!draftIsSent(lead)) throw refuse(lead.draft.kind === 'followup' ? 'A follow-up is already drafted.' : 'There is an unsent draft for this lead. Send or clear it first.');
  const days = Math.max(1, Math.round((Date.now() - Date.parse(last.sent_at)) / DAY));
  const out = await writeFollowUp(lead, db.getSettings(), [...lead.messages].reverse().slice(-4), days);
  const now = db.getLead(id);
  if (!now || now.draft?.body !== lead.draft?.body || now.messages.length !== lead.messages.length || now.replies.some(r => r.kind !== 'auto')) throw refuse('This lead changed while the follow-up was being written, so it was not saved.');
  db.updateLead(id, { draft: { ...now.draft, to: last.recipient, kind: 'followup', subject: /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`, body: out.body, at: Date.now(), hold: '' } });
  db.log('draft', `Claude drafted a follow-up to ${db.nameOf(lead)}`, { lead: id });
}

// Drafts due follow-ups in the background, so they are ready to review and send.
const skipUntil = new Map();
let busy = false, restUntil = 0;
export async function tick() {
  if (busy || Date.now() < restUntil) return;
  busy = true;
  try {
    const s = db.getSettings();
    if (s.autoFollowUp !== '1' || s.mode === 'auto') return; // automatic mode writes and sends its own
    for (const l of db.allLeads()) {
      const f = followUpState(l, s);
      if (!f?.due || f.drafted || !draftIsSent(l) || (skipUntil.get(l.id) || 0) > Date.now()) continue;
      try { await draftFollowUp(l.id); }
      catch (e) { if (e.blocking) { restUntil = Date.now() + 3_600_000; return; } skipUntil.set(l.id, Date.now() + 6 * 3_600_000); }
    }
  } finally { busy = false; }
}
export function startFollowUps() {
  const every = Number(process.env.FOLLOWUP_MS) || 600_000;
  const run = () => tick().catch(e => console.error(e.message));
  setTimeout(run, Math.min(every, 20_000)); setInterval(run, every);
}

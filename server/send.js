import * as db from './db.js';
import { sendMail } from './mail.js';
import { isBlocked } from '../shared/rules.js';

const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
const sending = new Set();

/** The only way an email leaves the app, whether a person approved it or automatic mode sent it. */
export async function sendLead(id, { to, subject, body }, auto = false) {
  const lead = db.getLead(id) || refuse(404, 'This lead no longer exists.');
  to = to.trim(); subject = subject.trim(); body = body.trim();
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) refuse(400, 'Enter one valid recipient email address.');
  if (!subject || !body) refuse(400, 'The email needs a subject and a message.');
  if (sending.has(id)) refuse(409, 'This email is already being sent.');
  const s = db.getSettings();
  if (isBlocked(to, db.listBlocked())) refuse(400, 'This address is on your do-not-contact list.');
  if (db.sentToday() + sending.size >= Number(s.dailyLimit)) refuse(400, `You have reached your daily limit of ${s.dailyLimit} emails. You can send again tomorrow, or change the limit in Settings.`);
  const full = body.includes(s.optOutText) ? body : `${body}\n\n${s.optOutText}`;
  sending.add(id);
  try {
    const kind = lead.draft?.kind === 'followup' && lead.messages.length ? 'followup' : 'first';
    const thread = kind === 'followup' ? lead.messages.map(m => m.message_id).filter(Boolean).reverse() : [];
    const messageId = await sendMail(s, { to, subject, body: full, thread });
    db.addMessage(id, { to, subject, body: full, messageId, kind, auto });
    db.updateLead(id, { status: 'sent', draft: { ...lead.draft, to, subject, body, hold: '' } });
    db.log('email', `${auto ? 'Automatically sent' : 'Sent'} ${kind === 'followup' ? 'a follow-up' : 'an email'} to ${to} (${db.nameOf(lead)})`, { lead: id });
  } catch (e) { db.log('email', `Email to ${to} failed: ${e.message}`, { lead: id, level: 'error' }); throw e; } finally { sending.delete(id); }
  return db.getLead(id);
}

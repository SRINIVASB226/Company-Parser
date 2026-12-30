import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

function transport(s) {
  if (!s.smtpUser || !s.smtpPass) throw Object.assign(new Error('Add your email account in Settings first.'), { status: 400 });
  const host = s.smtpHost || 'smtp.gmail.com', port = Number(s.smtpPort) || 465;
  const local = host === 'localhost' || host === '127.0.0.1';
  return nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: !local, ignoreTLS: local,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, auth: { user: s.smtpUser, pass: s.smtpPass } });
}
function explain(e) {
  if (e.status) return e;
  if (e.code === 'EAUTH') return new Error('Your email provider rejected the sign-in. For Gmail, use an App Password, not your normal password.');
  if (['ESOCKET', 'ETIMEDOUT', 'EDNS', 'ECONNECTION'].includes(e.code)) return new Error(`Could not reach the mail server (${e.message}).`);
  return new Error(`The email was not sent: ${e.message}`);
}
export async function verifyMail(s) { try { await transport(s).verify(); } catch (e) { throw explain(e); } }
export async function sendMail(s, { to, subject, body, thread = [] }) {
  const messageId = `<${randomUUID()}@${(s.smtpUser || '').split('@')[1] || 'localhost'}>`;
  try { await transport(s).sendMail({ from: { name: s.senderName || '', address: s.smtpUser }, to: { name: '', address: to }, subject, text: body, messageId,
    ...(thread.length && { inReplyTo: thread.at(-1), references: thread }) }); return messageId; }
  catch (e) { throw explain(e); }
}

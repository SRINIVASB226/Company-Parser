import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-'));
const { holdReason, pickRecipient } = await import('../server/auto.js');
const { docForClaude, writeDoc } = await import('../server/docs.js');

const lead = (...emails) => ({ url: 'https://www.acme.com/', contacts: { emails: emails.map(value => ({ value })) } });
test('automatic mode picks the company address and doubts others', () => {
  assert.deepEqual(pickRecipient(lead('hi@agency.net', 'acme@gmail.com', 'info@acme.com'), []), { to: 'info@acme.com', sure: true });
  assert.deepEqual(pickRecipient(lead('no-reply@acme.com', 'privacy@acme.com', 'hi@agency.net'), []), { to: 'hi@agency.net', sure: false });
  assert.equal(pickRecipient(lead('info@acme.com'), ['acme.com']), null);
  assert.equal(pickRecipient(lead(), []), null);
});
test('suspicious emails are held', () => {
  const h = (body, trusted = 'site https://me.studio call +91 98765 43210', subject = 'Hi') => holdReason({ subject, body }, lead(), trusted);
  for (const ok of ['Hello Acme, could we talk for 15 minutes?', 'I saw acme.com and www.acme.com/shop.', 'See https://me.studio/work', 'Call +91 98765 43210', 'You supply 40 cafes since 2019, e.g. in Pune.']) assert.equal(h(ok), '', ok);
  for (const bad of ['', 'Hi [Name], hello', 'Dear {{first}}', 'Pay at https://evil.test/x', 'visit evil.com', 'write to a@evil.com', 'Call 020 5550 9999 now', 'x'.repeat(3001)]) assert.notEqual(h(bad), '', bad.slice(0, 30));
});
test('unfilled parts of the files are not shown to Claude', () => {
  writeDoc('persona', '# About us\n\nWe build shops.\n\n## Prices\n<!-- add prices -->\n\n## Goals\nMore clients');
  assert.equal(docForClaude('persona'), '# About us\n\nWe build shops.\n\n## Goals\nMore clients');
});

test('manual waits for approval, automatic sends within its limits', async t => {
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); const n = q.url.slice(1); r.end(`<p>${'We make anvils. '.repeat(40)} ${n === 'doubt' ? 'x@agency.test' : n + '@gmail.com'}</p>`); }).listen(0, '127.0.0.1'); await once(site, 'listening');
  const mails = []; let refuse = false;
  const smtp = new SMTPServer({ allowInsecureAuth: true, hideSTARTTLS: true, onAuth: (a, _, cb) => refuse ? cb(new Error('no')) : cb(null, { user: 1 }), onData: (s, x, cb) => { let d = ''; s.on('data', c => d += c); s.on('end', () => { mails.push({ to: x.envelope.rcptTo[0].address, d }); cb(); }); } });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  const PORT = 20000 + Math.floor(Math.random() * 20000), DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-')), base = `http://127.0.0.1:${site.address().port}`;
  const app = spawn(process.execPath, ['server/index.js'], { cwd: path.join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT, DATA_DIR, AUTO_MS: 250, FOLLOWUP_MS: 300, ALLOW_PRIVATE_HOSTS: '1', CLAUDE_BIN: path.join(import.meta.dirname, 'fake-claude.mjs') } });
  await once(app.stdout, 'data');
  t.after(() => { app.kill(); site.close(); site.closeAllConnections(); smtp.close(); rmSync(DATA_DIR, { recursive: true }); });
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); return { status: r.status, data: await r.json() }; };
  const until = async (f, what) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } assert.fail('timed out: ' + what); };
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const get = async n => (await call('GET', '/leads')).data.find(l => l.url === `${base}/${n}`), scan = n => call('POST', '/leads', { url: `${base}/${n}` });
  const sql = q => { const d = new DatabaseSync(path.join(DATA_DIR, 'outreach.db')); d.exec('PRAGMA busy_timeout=2000'); d.exec(q); d.close(); };
  const skipGap = () => sql("UPDATE sent_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '-6 minutes')");
  const approvals = async () => (await call('GET', '/approvals')).data;

  // Nothing is drafted until a purpose is set, and automatic mode cannot start.
  await scan('one'); await until(async () => (await get('one')).scan === 'done', 'scan'); await pause(700);
  assert.equal((await get('one')).status, 'new');
  const no = await call('POST', '/mode', { mode: 'auto' }); assert.equal(no.status, 400); assert.match(no.data.error, /email account.*persona.*purpose/);

  // The files: saving, conflict, and Claude's edits.
  const docs = (await call('GET', '/docs')).data; assert.match(docs.rules.text, /# Email rules/);
  assert.equal((await call('PUT', '/docs', { key: 'persona', text: '# About us\nWe build online shops for makers.', previous: docs.persona.text })).status, 200);
  writeFileSync(path.join(DATA_DIR, 'email-rule.md'), 'changed on disk');
  assert.equal((await call('PUT', '/docs', { key: 'rules', text: 'x', previous: docs.rules.text })).status, 409);
  assert.equal(readFileSync(path.join(DATA_DIR, 'email-rule.md'), 'utf8'), 'changed on disk');
  assert.equal((await call('PUT', '/docs', { key: '../x', text: 'x', previous: '' })).status, 400);
  assert.equal((await call('POST', '/docs/edit', { key: 'rules', text: 'a', instruction: 'b' })).data.text, 'EDITED');

  // Manual: a draft appears for approval and nothing is sent.
  await call('PUT', '/settings', { defaultPurpose: 'Offer a review', smtpHost: '127.0.0.1', smtpPort: String(smtp.server.address().port), smtpUser: 'me@me.test', smtpPass: 'x', senderName: 'Me', checkReplies: '0' });
  await until(async () => (await get('one')).status === 'drafted', 'manual draft'); await pause(600);
  assert.equal(mails.length, 0); assert.deepEqual((await approvals()).map(a => a.to), ['one@gmail.com']);
  assert.equal((await call('POST', `/leads/${(await get('one')).id}/ideas`)).data.brief.purposes[0].title, 'New idea');

  // Automatic: new leads are sent one per gap; the draft from manual mode still waits.
  assert.equal((await call('POST', '/mode', { mode: 'auto' })).status, 200);
  await scan('two'); await scan('three');
  await until(() => mails.length === 1, 'first automatic'); await until(async () => (await get('three')).scan === 'done' && (await get('two')).scan === 'done', 'scans'); await pause(900);
  assert.equal(mails.length, 1); assert.match(mails[0].d.replace(/=\r\n/g, ''), /rather not hear from me/);
  skipGap(); await until(() => mails.length === 2, 'second automatic');
  assert.deepEqual(mails.map(m => m.to).sort(), ['three@gmail.com', 'two@gmail.com']); assert.equal((await get('one')).status, 'drafted');

  // Doubtful emails are held.
  skipGap(); await scan('evil'); await until(async () => (await get('evil')).status === 'drafted', 'evil'); await scan('doubt'); await until(async () => (await get('doubt')).status === 'drafted', 'doubt'); await pause(400);
  const held = await approvals(); assert.match(held.find(a => a.url.endsWith('/evil')).hold, /evil\.test/); assert.match(held.find(a => a.url.endsWith('/doubt')).hold, /may not belong/); assert.equal(mails.length, 2);

  // Follow-ups are sent in the same thread, once.
  sql(`UPDATE messages SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-5 days') WHERE recipient = 'two@gmail.com'`); skipGap();
  await until(() => mails.length === 3, 'follow-up'); assert.equal(mails[2].to, 'two@gmail.com'); assert.match(mails[2].d, /Subject: Re: Hello/); assert.match(mails[2].d, /In-Reply-To: </);
  skipGap(); await pause(700); assert.equal(mails.length, 3);

  // The daily limit holds, and a mail failure turns automatic mode off with the email kept for approval.
  await call('PUT', '/settings', { dailyLimit: '3' }); await scan('four'); await until(async () => (await get('four')).scan === 'done', 'four'); await pause(700); assert.equal((await get('four')).status, 'new');
  refuse = true; await call('PUT', '/settings', { dailyLimit: '30' });
  const s = await until(async () => { const x = (await call('GET', '/status')).data; return x.auto.mode === 'manual' && x; }, 'stop'); assert.match(s.auto.stopped, /rejected the sign-in/);
  assert.equal(mails.length, 3); assert.equal((await approvals()).find(a => a.url.endsWith('/four')).to, 'four@gmail.com');

  // The activity log covers all of it, newest first, without secrets.
  const logs = (await call('GET', '/logs')).data, has = re => assert.ok(logs.some(l => re.test(l.text)), String(re));
  for (const re of [/^Vibo started/, /^Added http/, /^Scanned Acme/, /^Claude drafted an email/, /^Automatically sent an email to t/, /^Automatically sent a follow-up/, /^Held the email .*evil/, /^You turned on automatic mode/, /^Automatic mode was turned off/, /^You changed persona\.md/, /^Settings changed: .*app password/]) has(re);
  assert.ok(logs[0].id > logs.at(-1).id); assert.ok(!/"x"|smtpPass/.test(JSON.stringify(logs)));
  const problems = (await call('GET', '/logs?kind=problems')).data; assert.ok(problems.length && problems.every(l => l.level !== 'info'));
  assert.equal((await call('GET', `/logs?before=${logs[1].id}`)).data[0].id, logs[2].id);
});

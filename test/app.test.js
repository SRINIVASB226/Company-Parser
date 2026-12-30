import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';

test('scan, draft, revise and send', async t => {
  const site = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    if (q.url === '/') return r.end(`<title>Acme</title><p>${'We make anvils. '.repeat(40)}</p><a href="/contact">Contact</a>`);
    if (q.url === '/contact') return r.end('<p>hello@acme.test</p>');
    r.statusCode = 404; r.end();
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const mails = [];
  const smtp = new SMTPServer({ allowInsecureAuth: true, hideSTARTTLS: true, logger: false,
    onAuth: (a, _, cb) => a.password === 'pw' ? cb(null, { user: 1 }) : cb(new Error('bad login')),
    onData: (s, sess, cb) => { let d = ''; s.on('data', c => d += c); s.on('end', () => { mails.push({ to: sess.envelope.rcptTo.map(x => x.address), d }); cb(); }); } });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  const PORT = 20000 + Math.floor(Math.random() * 20000), DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-'));
  const app = spawn(process.execPath, ['server/index.js'], { cwd: path.join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DATA_DIR, ALLOW_PRIVATE_HOSTS: '1', CLAUDE_BIN: path.join(import.meta.dirname, 'fake-claude.mjs') } });
  t.after(() => { app.kill(); site.close(); site.closeAllConnections(); smtp.close(); rmSync(DATA_DIR, { recursive: true }); });
  await once(app.stdout, 'data');
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };

  assert.equal((await call('POST', '/leads', { url: 'x.test' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('POST', '/leads', { url: 'x.test' }, { 'content-type': 'text/plain' })).status, 415);

  const url = `http://127.0.0.1:${site.address().port}`;
  let lead = (await call('POST', '/leads', { url })).data;
  for (let i = 0; i < 100 && !['done', 'failed'].includes(lead.scan); i++) { await new Promise(r => setTimeout(r, 100)); lead = (await call('GET', `/leads/${lead.id}`)).data; }
  assert.equal(lead.scan, 'done', lead.error);
  assert.deepEqual(lead.contacts.emails, [{ value: 'hello@acme.test', source: `${url}/contact` }]);
  assert.equal((await call('POST', '/leads', { url })).data.id, lead.id);

  const p = `/leads/${lead.id}`, to = 'hello@acme.test';
  lead = (await call('POST', `${p}/draft`, { to, goal: 'sell', tone: 'Direct' })).data;
  assert.equal(lead.status, 'drafted'); assert.equal(lead.draft.subject, 'Hello');
  lead = (await call('POST', `${p}/draft`, { to, instruction: 'shorter', subject: 'Hello', body: 'b' })).data;
  assert.equal(lead.draft.subject, 'Revised'); assert.equal(lead.draft.goal, 'sell');

  const mail = { to, subject: 'Hi', body: 'Hello there' };
  assert.equal((await call('POST', `${p}/send`, mail)).status, 400);
  const cfg = { smtpHost: '127.0.0.1', smtpPort: String(smtp.server.address().port), smtpUser: 'me@me.test', senderName: 'Me' };
  await call('PUT', '/settings', { ...cfg, smtpPass: 'wrong' });
  assert.match((await call('POST', `${p}/send`, mail)).data.error, /rejected the sign-in/);
  const saved = await call('PUT', '/settings', { ...cfg, smtpPass: 'pw' });
  assert.ok(!JSON.stringify(saved.data).includes('pw"'));
  await call('PUT', '/settings', { ...cfg, smtpPass: '' });
  assert.equal((await call('POST', '/settings/test', {})).status, 200);
  for (const bad of ['a@b.test,c@d.test', 'nope', 'a@b.test\nBcc: c@d.test']) assert.equal((await call('POST', `${p}/send`, { ...mail, to: bad })).status, 400);
  lead = (await call('POST', `${p}/send`, mail)).data;
  assert.equal(lead.status, 'sent'); assert.equal(lead.messages.length, 1);
  assert.equal(mails.length, 1); assert.deepEqual(mails[0].to, [to]); assert.match(mails[0].d, /Hello there/);
  assert.equal((await call('DELETE', p, {})).status, 200);
  assert.equal((await call('GET', p)).status, 404);
});

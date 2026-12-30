import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';

test('lists, safeguards, tasks and restart', async t => {
  let limited = true;
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html');
    if (q.url === '/slow') return setTimeout(() => r.end('<p>' + 'slow text '.repeat(60) + '</p>'), 1200);
    r.end(`<p>${'We make anvils. '.repeat(40)} ${q.url === '/limit' && limited ? 'LIMITED' : ''} info@${q.url.slice(1) || 'root'}.test</p>`); }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const mails = [], smtp = new SMTPServer({ allowInsecureAuth: true, hideSTARTTLS: true, onAuth: (a, _, cb) => cb(null, { user: 1 }),
    onData: (s, x, cb) => { let d = ''; s.on('data', c => d += c); s.on('end', () => { mails.push(d); cb(); }); } });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  const PORT = 20000 + Math.floor(Math.random() * 20000), DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-')), base = `http://127.0.0.1:${site.address().port}`;
  let app;
  const start = async () => { app = spawn(process.execPath, ['server/index.js'], { cwd: path.join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DATA_DIR, ALLOW_PRIVATE_HOSTS: '1', CLAUDE_BIN: path.join(import.meta.dirname, 'fake-claude.mjs') } }); await once(app.stdout, 'data'); };
  await start();
  t.after(() => { app.kill(); site.close(); site.closeAllConnections(); smtp.close(); rmSync(DATA_DIR, { recursive: true }); });
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); return { status: r.status, data: await r.json() }; };
  const until = async (f, what) => { for (let i = 0; i < 80; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } assert.fail('timed out: ' + what); };
  const leads = async () => (await call('GET', '/leads')).data, status = async () => (await call('GET', '/status')).data;
  const find = async p => (await leads()).find(l => l.url === base + p);

  // A usage limit pauses the list without losing the website, and resume finishes it.
  let r = (await call('POST', '/leads/bulk', { text: `${base}/one\n${base}/limit\n${base}/three\n${base}/one` })).data;
  assert.equal(r.added, 3);
  let s = await until(async () => { const x = await status(); return x.queue.paused && !x.queue.current && x; }, 'pause');
  assert.match(s.queue.paused, /usage limit/); assert.equal(s.queue.waiting, 2); assert.equal((await find('/one')).scan, 'done');
  limited = false; await call('POST', '/queue/resume');
  await until(async () => (await leads()).every(l => l.scan === 'done'), 'resume');
  assert.equal((await call('POST', '/leads/bulk', { text: `${base}/one` })).data.existing, 1);
  assert.equal((await call('POST', '/leads/bulk', { text: 'nothing here' })).status, 400);

  // A list survives a restart; cancelling keeps finished leads.
  await call('POST', '/leads/bulk', { text: `${base}/slow ${base}/five` });
  await until(async () => (await find('/slow')).scan === 'reading', 'slow start');
  app.kill(); await once(app, 'exit'); await start();
  await until(async () => (await find('/five'))?.scan === 'done', 'restart');
  await call('POST', '/queue/pause'); await call('POST', '/leads/bulk', { text: `${base}/six` }); await call('POST', '/queue/clear');
  assert.equal((await leads()).length, 5);

  // Tasks: drafts are written, links the user did not give are refused, finished drafts are kept.
  const one = await find('/one'), three = await find('/three');
  const task = async actions => { const [x] = (await call('POST', '/tasks', { prompt: `ACTIONS${JSON.stringify(actions)}ENDACTIONS ${base}/seven` })).data;
    return until(async () => { const y = (await call('GET', '/tasks')).data.find(z => z.id === x.id); return ['done', 'failed'].includes(y.state) && y; }, 'task'); };
  let done = await task([{ type: 'scan_websites', urls: [`${base}/seven`] }, { type: 'write_drafts', leadIds: [one.id], urls: [`${base}/seven`], goal: 'sell' }, { type: 'set_status', leadIds: [three.id], status: 'closed' }, { type: 'add_note', leadIds: [three.id], note: 'Later' }]);
  assert.equal(done.state, 'done', JSON.stringify(done.steps));
  assert.equal((await find('/seven')).status, 'drafted'); assert.equal((await find('/one')).status, 'drafted'); assert.equal((await find('/three')).status, 'closed');
  done = await task([{ type: 'write_drafts', leadIds: [one.id], goal: 'sell' }]); assert.match(done.steps[0].text, /Kept the existing/);
  done = await task([{ type: 'send_email', leadIds: [one.id] }, { type: 'set_status', leadIds: [one.id], status: 'sent' }]);
  assert.equal((await find('/one')).status, 'drafted'); assert.equal(mails.length, 0);
  const [bad] = (await call('POST', '/tasks', { prompt: `ACTIONS[{"type":"scan_websites","urls":["${base}/evil"]}]ENDACTIONS`.replace(base + '/evil', 'http://evil.te\\u0073t/') })).data;
  await until(async () => (await call('GET', '/tasks')).data.find(z => z.id === bad.id).state === 'done', 'refusal');
  assert.ok(!(await leads()).some(l => l.url.includes('evil')));

  // Safeguards.
  const bad1 = await call('PUT', '/settings', { dailyLimit: '0' }); assert.equal(bad1.status, 400);
  assert.equal((await call('PUT', '/settings', { blocked: 'not valid' })).status, 400);
  await call('PUT', '/settings', { smtpHost: '127.0.0.1', smtpPort: String(smtp.server.address().port), smtpUser: 'me@me.test', smtpPass: 'x', dailyLimit: '1', blocked: 'Blocked.test\n' });
  const send = to => call('POST', `/leads/${one.id}/send`, { to, subject: 'Hi', body: 'Hello' });
  assert.match((await send('a@mail.blocked.test')).data.error, /do-not-contact/);
  assert.equal((await send('a@fine.test')).status, 200);
  assert.match(mails[0].replace(/=\r\n/g, ''), /rather not hear from me/);
  await call('DELETE', `/leads/${one.id}`);
  assert.match((await call('POST', `/leads/${three.id}/send`, { to: 'b@fine.test', subject: 'Hi', body: 'x' })).data.error, /daily limit/);
  assert.equal(mails.length, 1);
  assert.equal((await call('POST', '/export', { ids: [three.id] })).data.csv.trim().split('\r\n').length, 2);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('password login protects everything', async t => {
  const PORT = 20000 + Math.floor(Math.random() * 20000), DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-')), root = path.join(import.meta.dirname, '..'), TUNNEL = 'https://my.tunnel.test';
  const env = { ...process.env, PORT, DATA_DIR, ALLOWED_ORIGIN: TUNNEL, CLAUDE_BIN: path.join(import.meta.dirname, 'fake-claude.mjs') };
  let app; const start = async () => { app = spawn(process.execPath, ['server/index.js'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env }); await once(app.stdout, 'data'); };
  await start(); t.after(() => { app.kill(); rmSync(DATA_DIR, { recursive: true }); });
  const call = async (method, p, body, { cookie = '', ip } = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api${p}`, { method, headers: { 'content-type': 'application/json', cookie, ...(ip && { 'cf-connecting-ip': ip, 'x-forwarded-proto': 'https', origin: TUNNEL }) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    return { status: r.status, data: await r.json(), set: r.headers.get('set-cookie') || '', cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const web = { ip: '1.1.1.1' }, good = 'correct horse battery';

  // Before a password: this computer works, the internet sees nothing and cannot claim it.
  assert.equal((await call('GET', '/leads')).status, 200);
  for (const [m, p] of [['GET', '/leads'], ['GET', '/settings'], ['GET', '/logs'], ['POST', '/login'], ['POST', '/mode']]) assert.equal((await call(m, p, { mode: 'auto' }, web)).status, 403, p);
  assert.equal((await call('POST', '/password', { password: good }, web)).status, 403);
  assert.deepEqual((await call('GET', '/session', null, web)).data, { passwordSet: false, signedIn: false, blocked: true });
  assert.equal((await call('POST', '/password', { password: 'short' })).status, 400);

  const first = await call('POST', '/password', { password: good }); assert.equal(first.status, 200); assert.match(first.set, /HttpOnly; SameSite=Strict/);
  for (const o of [{}, web, { cookie: 'vibo_session=' + 'a'.repeat(43) }]) for (const [m, p] of [['GET', '/leads'], ['GET', '/status'], ['GET', '/docs'], ['PUT', '/settings'], ['POST', '/tasks'], ['POST', '/password'], ['POST', '/logout'], ['POST', '/export']]) assert.equal((await call(m, p, { password: 'another long one' }, o)).status, 401, `${m} ${p}`);
  const mine = { cookie: first.cookie };
  const settings = await call('GET', '/settings', null, mine); assert.equal(settings.status, 200); assert.ok(!('passwordHash' in settings.data));
  assert.ok(!readFileSync(path.join(DATA_DIR, 'outreach.db')).includes(good)); assert.ok(!readFileSync(path.join(DATA_DIR, 'outreach.db')).includes(first.cookie.split('=')[1]));

  // Signing in, surviving a restart, and guessing limits per visitor, even when sent at once.
  const there = await call('POST', '/login', { password: good }, web); assert.equal(there.status, 200); assert.match(there.set, /Secure/);
  app.kill(); await once(app, 'exit'); await start(); assert.equal((await call('GET', '/leads', null, { ...web, cookie: there.cookie })).status, 200);
  const guesses = await Promise.all(Array.from({ length: 12 }, () => call('POST', '/login', { password: 'wrong' }, { ip: '6.6.6.6' })));
  assert.equal(guesses.filter(g => g.status === 403).length, 5); assert.equal(guesses.filter(g => g.status === 429).length, 7);
  assert.equal((await call('POST', '/login', { password: good }, { ip: '6.6.6.6' })).status, 429); assert.equal((await call('POST', '/login', { password: good }, web)).status, 200);

  // Changing the password needs the old one and signs out everyone else.
  assert.equal((await call('POST', '/password', { password: 'a new long password' }, mine)).status, 400);
  assert.equal((await call('POST', '/password', { current: 'wrong', password: 'a new long password' }, mine)).status, 403);
  const next = await call('POST', '/password', { current: good, password: 'a new long password' }, mine); assert.equal(next.status, 200);
  assert.equal((await call('GET', '/leads', null, mine)).status, 401); assert.equal((await call('GET', '/leads', null, { ...web, cookie: there.cookie })).status, 401);
  const now = { cookie: next.cookie }; const logs = JSON.stringify((await call('GET', '/logs?kind=security', null, now)).data); assert.match(logs, /Wrong password entered from the internet/); assert.ok(!logs.includes('correct horse'));
  assert.equal((await call('POST', '/logout', {}, now)).status, 200); assert.equal((await call('GET', '/leads', null, now)).status, 401);

  // Forgotten password: removed from the command line while running; the internet is blocked again.
  execFileSync(process.execPath, ['server/reset-password.js'], { cwd: root, env }); assert.equal((await call('GET', '/leads')).status, 200); assert.equal((await call('GET', '/leads', null, web)).status, 403);
});

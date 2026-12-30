import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPublic, isPrivateAddress } from '../server/net.js';
import { collectContacts, mergeVerified, normalizeUrl, parsePage, pickLinks } from '../server/scrape.js';

test('private addresses are refused', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1']) assert.equal(isPrivateAddress(ip), true, ip);
  assert.equal(isPrivateAddress('93.184.216.34'), false);
  for (const u of ['http://localhost/', 'http://127.1/', 'http://[::1]/', 'http://2130706433/']) await assert.rejects(assertPublic(u), /private/, u);
  await assert.rejects(assertPublic('file:///etc/passwd'), /http/);
});
test('links are normalised', () => {
  assert.equal(normalizeUrl(' example.com '), 'https://example.com/');
  for (const bad of ['', 'hello', 'javascript:alert(1)', 'file:///etc/passwd']) assert.throws(() => normalizeUrl(bad), undefined, bad);
});
test('emails are found in every common form', () => {
  const cf = '42' + [...Buffer.from('cf@acme.test')].map(b => (b ^ 0x42).toString(16).padStart(2, '0')).join('');
  const p = parsePage(`<body><a href="mailto:Hi@acme.test?subject=x">m</a><p>sales [at] acme [dot] test</p><p>a@acme.test</p><p>b@acme.test</p>
    <a data-cfemail="${cf}">[email protected]</a><img src="logo@2x.png"> logo@2x.png <a href="tel:+911234567890">call</a>
    <a href="https://www.linkedin.com/company/acme">in</a><a href="javascript:alert(1)">x</a></body>`, 'https://acme.test/');
  assert.deepEqual(p.emails.sort(), ['a@acme.test', 'b@acme.test', 'cf@acme.test', 'hi@acme.test', 'sales@acme.test']);
  assert.deepEqual(p.phones, ['+911234567890']);
  assert.deepEqual(Object.keys(p.socials), ['linkedin']);
});
test('contact pages are chosen first and other sites ignored', () => {
  const p = parsePage('<a href="/blog/x">b</a><a href="/about">About</a><a href="/contact">Contact</a><a href="https://other.test/contact">o</a>', 'https://acme.test/');
  assert.deepEqual(pickLinks(p), ['https://acme.test/contact', 'https://acme.test/about']);
});
test('details Claude cannot back up from the page are dropped', () => {
  const pages = [parsePage('<p>Asha Rao, Founder</p><p>Call (020) 555-0143</p><p>12 Hill Road<br>Pune 411001</p>', 'https://acme.test/')];
  const r = mergeVerified(collectContacts(pages), { emails: ['ceo@acme.test'], phones: ['(020) 555-0143', '+1 999 888 7777'],
    people: [{ name: 'Asha Rao', role: 'Founder' }, { name: 'Bob Fake', role: 'CEO' }], address: '12 Hill Road, Pune 411001' }, pages);
  assert.deepEqual(r.emails, []);
  assert.deepEqual(r.phones.map(p => p.value), ['(020) 555-0143']);
  assert.deepEqual(r.people.map(p => p.name), ['Asha Rao']);
  assert.equal(r.address.value, '12 Hill Road, Pune 411001');
});
test('a hostile deeply nested page does not hang or crash', () => {
  const t = Date.now();
  parsePage('<div>'.repeat(20_000) + 'x', 'https://acme.test/');
  assert.ok(Date.now() - t < 5000, `${Date.now() - t}ms`);
});
test('hidden code is ignored, titles and JSON-LD are read', () => {
  const p = parsePage(`<title>Acme &amp; Co</title><script>var a="js@acme.test"</script><svg><title>icon</title></svg>
    <script type="application/ld+json">{"telephone":"+91 20 5550 1430","address":{"streetAddress":"1 Hill Rd"}}</script><p>Hi<br>there</p>`, 'https://acme.test/');
  assert.equal(p.title, 'Acme & Co'); assert.equal(p.text, 'Hi\nthere'); assert.deepEqual(p.emails, []);
  assert.deepEqual(p.phones, ['+91 20 5550 1430']); assert.match(p.structured, /1 Hill Rd/);
});
test('hostile text does not cause slow matching', () => {
  const t = Date.now();
  for (const s of [' '.repeat(1e6) + 'x', 'a@' + 'a.'.repeat(3e5), '[ at '.repeat(2e5), '1('.repeat(3e5), 'a'.repeat(1e6)]) {
    const p = parsePage(s, 'https://acme.test/'); mergeVerified(collectContacts([p]), { phones: ['1234567890'], emails: ['z@z.test'] }, [p]);
  }
  assert.ok(Date.now() - t < 5000, `${Date.now() - t}ms`);
});

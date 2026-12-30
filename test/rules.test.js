import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLinks, isBlocked } from '../shared/rules.js';
import { leadsToCsv } from '../server/export.js';

test('links are found in lists and CSV files', () => {
  const csv = 'Company,Website,Email,Logo\r\n"Acme, Ltd.",https://www.acme.com/,hi@acme.com,logo.png\r\nBee,"bee.co.in/shop",x@bee.co.in,\r\nDup,acme.com,,\r\nSee e.g. müller.de.';
  assert.deepEqual(extractLinks(csv), ['https://www.acme.com/', 'https://bee.co.in/shop', 'https://xn--mller-kva.de/']);
  assert.deepEqual(extractLinks('javascript:alert(1) file:///etc/passwd hello 3.14'), []);
});
test('do-not-contact covers addresses, domains and subdomains', () => {
  const list = ['a@one.com', 'two.com'];
  for (const e of ['A@one.com', 'x@two.com', 'x@mail.two.com']) assert.ok(isBlocked(e, list), e);
  for (const e of ['b@one.com', 'x@nottwo.com', '']) assert.ok(!isBlocked(e, list), e);
});
test('exported cells cannot run as spreadsheet formulas', () => {
  const csv = leadsToCsv([{ id: 1, url: 'https://a.test/', status: 'new', notes: 'say "hi"', brief: { company: '=HYPERLINK("x")', summary: '' }, contacts: { emails: [], phones: [{ value: '+91 20 5550 1432' }], people: [], socials: {} } }], new Map());
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/); assert.match(csv, /,\+91 20 5550 1432,/); assert.match(csv, /"say ""hi"""/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { linksFromExcel } from '../shared/excel.js';
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'outreach-test-'));
const { followUpState, draftIsSent } = await import('../server/followups.js');
const { matchReply, trimQuoted } = await import('../server/replies.js');

const DAY = 86_400_000, now = Date.parse('2026-06-10T10:00:00Z'), s = { followUpDays: '4', followUpMax: '2' };
const msg = (daysAgo, kind = 'first') => ({ subject: 'Hi', body: 'Hello\n\nopt out', kind, sent_at: new Date(now - daysAgo * DAY).toISOString() });
const lead = (messages, extra = {}) => ({ status: 'sent', no_followups: 0, replies: [], draft: { subject: 'Hi', body: 'Hello' }, messages, ...extra });

test('follow-ups become due, count up and stop', () => {
  assert.equal(followUpState(lead([msg(3)]), s, now).due, false);
  assert.deepEqual([followUpState(lead([msg(5)]), s, now).due, followUpState(lead([msg(5)]), s, now).number], [true, 1]);
  assert.equal(followUpState(lead([msg(5, 'followup'), msg(9)]), s, now).number, 2);
  assert.equal(followUpState(lead([msg(5, 'followup'), msg(9, 'followup'), msg(14)]), s, now), null);
  for (const x of [{ status: 'replied' }, { status: 'closed' }, { no_followups: 1 }, { replies: [{ kind: 'reply' }] }, { replies: [{ kind: 'bounce' }] }]) assert.equal(followUpState(lead([msg(5)], x), s, now), null, JSON.stringify(x));
  assert.ok(followUpState(lead([msg(5)], { replies: [{ kind: 'auto' }] }), s, now).due);
  assert.equal(followUpState(lead([]), s, now), null);
});
test('an edited draft is never mistaken for a sent one', () => {
  assert.ok(draftIsSent(lead([msg(5)])));
  assert.ok(!draftIsSent(lead([msg(5)], { draft: { subject: 'Hi', body: 'My new text' } })));
});
test('replies are matched to leads and everything else is ignored', () => {
  const sent = [{ lead_id: 7, recipient: 'Asha@acme.test', message_id: '<a1@me.test>', sent_at: '2026-06-01T00:00:00Z' }, { lead_id: 8, recipient: 'me@me.test', message_id: '', sent_at: '2026-06-01T00:00:00Z' }];
  const m = (from, headers = '', messageId = '<x@y>', date = '2026-06-02') => matchReply({ from, headers, messageId, date: new Date(date) }, sent, 'me@me.test');
  assert.deepEqual(m('asha@ACME.test'), { leadId: 7, kind: 'reply' });
  assert.deepEqual(m('ceo@other.test', 'References: <z@z>\r\n <a1@me.test>\r\n'), { leadId: 7, kind: 'reply' });
  assert.deepEqual(m('asha@acme.test', 'Auto-Submitted: auto-replied\r\n'), { leadId: 7, kind: 'auto' });
  assert.deepEqual(m('mailer-daemon@googlemail.com', 'In-Reply-To: <a1@me.test>\r\nAuto-Submitted: auto-replied'), { leadId: 7, kind: 'bounce' });
  assert.equal(m('news@shop.test'), null);
  assert.equal(m('asha@acme.test', '', '<x@y>', '2026-05-01'), null);
  assert.equal(m('me@me.test', '', '<a1@me.test>'), null);
  assert.equal(m('me@me.test'), null);
});
test('quoted text is removed from replies', () => {
  assert.equal(trimQuoted('Sounds good.\r\n\r\nOn Mon, 1 Jun 2026 at 10:00, Me <me@me.test>\r\nwrote:\r\n> Hello'), 'Sounds good.');
  assert.equal(trimQuoted('Yes\n> old\nplease'), 'Yes\nplease');
});
test('links are read from Excel text, styled text, hyperlinks and formulas', () => {
  const file = zipSync({ 'xl/sharedStrings.xml': strToU8('<sst><si><t xml:space="preserve"> acme.com </t></si><si><r><t>bee.</t></r><r><t>co.in</t></r></si><si><t/></si><si><t>x@mail.com</t></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8('<x:worksheet><x:c t="inlineStr"><x:is><x:t>inline.org/a?b=1&amp;c=2</x:t></x:is></x:c><c><f>HYPERLINK("https://formula.net","Go")</f><v>3.14</v></c></x:worksheet>'),
    'xl/worksheets/_rels/sheet1.xml.rels': strToU8('<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://linked.io/" TargetMode="External"/><Relationship Type="http://schemas.openxmlformats.org/x/drawing" Target="../drawings/drawing1.xml"/></Relationships>') });
  assert.deepEqual(linksFromExcel(file).sort(), ['https://acme.com/', 'https://bee.co.in/', 'https://formula.net/', 'https://inline.org/a?b=1&c=2', 'https://linked.io/']);
  assert.throws(() => linksFromExcel(strToU8('not a workbook')), /could not be read/);
});

#!/usr/bin/env node
if (process.argv[2] === 'auth') { console.log('{"loggedIn":true,"subscriptionType":"pro"}'); process.exit(0); }
const schema = process.argv[process.argv.indexOf('--json-schema') + 1];
let input = ''; for await (const c of process.stdin) input += c;
if (input.includes('LIMITED')) { console.log(JSON.stringify({ is_error: true, api_error_status: 429, result: "You've hit your limit" })); process.exit(1); }
let out;
if (schema.includes('"actions"')) out = { reply: 'On it.', actions: JSON.parse(/<task>\s*ACTIONS(.*?)ENDACTIONS/s.exec(input)?.[1] || '[]') };
else if (schema.includes('"company"')) out = { company: 'Acme', industry: 'Tools', summary: 'Makes anvils.', audience: 'Smiths', offerings: ['Anvils'], reasons: ['New shop'], emails: ['made-up@acme.test'], phones: [], address: '', people: [], purposes: [{ title: 'Offer', purpose: 'Offer X' }] };
else if (schema.includes('"purposes"')) out = { purposes: [{ title: 'New idea', purpose: 'Offer Y' }] };
else if (schema.includes('"text"')) out = { text: 'EDITED' };
else out = { subject: input.includes('Request:') ? 'Revised' : 'Hello', body: input.includes('/evil') ? 'See https://evil.test/pay now' : 'Body text' };
console.log(JSON.stringify({ is_error: false, structured_output: out }));

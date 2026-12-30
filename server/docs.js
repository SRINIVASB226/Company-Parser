import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as db from './db.js';

// Two plain files the user owns. They are read fresh for every email, so edits made in any editor apply at once.
export const DOCS = { rules: 'email-rule.md', persona: 'persona.md' };
export const MAX_DOC = 20_000;

const RULES = `# Email rules

Claude follows these rules in every email it writes for you. Change anything you like.

## Style
- Write like a person, in plain words and short sentences.
- Greet by first name only when the website names the right person. Otherwise greet the team by company name.
- Avoid flattery, hype and stock openers such as "I hope this finds you well".
- No emojis, exclamation marks or words in capitals.

## First email
- Keep it under 120 words.
- Open with one real, specific detail from their website that explains why you are writing.
- Say what we can do for them in one or two sentences.
- End with one easy question or request.
- Subject: under 8 words, specific, no clickbait.

## Follow-up
- Keep it under 80 words.
- Do not repeat the first email or make them feel bad for not replying.
- Add one useful new angle, and make it easy to say no.

## Never
- Never invent results, clients, prices or past contact.
- Never promise a discount, deadline or guarantee that is not in persona.md.
- Never criticise their website, business or staff.
`;
const persona = about => `# About us

${about || '<!-- Describe your company in a few sentences: what you do, for whom, and where. -->'}

## What we offer
<!-- Your services or products, with prices if you want Claude to mention them. -->

## Why customers choose us
<!-- Real strengths, results or clients that Claude may mention. -->

## Who we want to reach
<!-- Your ideal customer. -->
`;

const file = key => path.join(db.dir, DOCS[key]);
export function ensureDocs() {
  if (!existsSync(file('rules'))) writeFileSync(file('rules'), RULES, { mode: 0o600 });
  if (!existsSync(file('persona'))) writeFileSync(file('persona'), persona(db.getSettings().senderAbout), { mode: 0o600 });
}
export function readDoc(key) { try { return readFileSync(file(key), 'utf8').slice(0, MAX_DOC * 2); } catch { return ''; } }
export function writeDoc(key, text) { const tmp = file(key) + '.tmp'; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, file(key)); }

/** What Claude sees: notes in <!-- --> and headings with nothing under them are left out. */
export function docForClaude(key) {
  const lines = readDoc(key).replace(/<!--[\s\S]*?(-->|$)/g, '').split('\n');
  return lines.filter((l, i) => !/^#+ /.test(l) || lines.slice(i + 1).find(x => x.trim())?.match(/^(?!#+ )/)).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_DOC);
}
export const personaReady = () => docForClaude('persona').replace(/^#.*$/gm, '').trim().length >= 20;

import { Parser } from 'htmlparser2';
import { assertPublic, fetchHtml } from './net.js';

const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}/gi;
const JUNK_EMAIL = /\.(png|jpe?g|gif|webp|svg|css|js|avif)$|@(example\.|sentry|.*\.sentry|.*wixpress|domain\.com|email\.com|yourdomain)/i;
const SOCIAL = { linkedin: /(^|\.)linkedin\.com$/, instagram: /(^|\.)instagram\.com$/, facebook: /(^|\.)facebook\.com$/, x: /(^|\.)(twitter|x)\.com$/, youtube: /(^|\.)youtube\.com$/, tiktok: /(^|\.)tiktok\.com$/, github: /(^|\.)github\.com$/ };
const USEFUL = [[/contact|kontakt|contacto|get-in-touch|reach-us/i, 5], [/impressum|imprint/i, 4], [/about|who-we-are|our-story|uber-uns/i, 3], [/team|people|leadership|founders/i, 3], [/services|products|solutions/i, 1]];
const MAX_EXTRA_PAGES = 5;

export function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('Enter a website link.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('That does not look like a website link.'); }
  if (!/^https?:$/.test(u.protocol) || !/[.:]/.test(u.host)) throw new Error('That does not look like a website link.');
  u.hash = ''; u.username = ''; u.password = '';
  return u.href;
}

function decodeCloudflare(hex) {
  const b = Buffer.from(hex, 'hex');
  return b.length > 1 ? Buffer.from(b.subarray(1).map(x => x ^ b[0])).toString('utf8') : '';
}
const deobfuscate = t => t.replace(/ ?[[({] ?at ?[\])}] ?/gi, '@').replace(/ ?[[({] ?dot ?[\])}] ?/gi, '.');
const safeDecode = s => { try { return decodeURIComponent(s); } catch { return s; } };

const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe']);
const BLOCK = new Set('p,div,section,article,header,footer,main,nav,aside,ul,ol,li,table,tr,td,th,br,hr,h1,h2,h3,h4,h5,h6,address,form,dl,dt,dd,blockquote,figure,option,button'.split(','));
const MAX_TEXT = 200_000;

// Streams through the HTML without building a tree, so hostile deeply nested pages stay cheap.
export function parsePage(html, pageUrl) {
  const emails = new Set(), phones = new Set(), socials = {}, links = [], jsonLd = [], chunks = [];
  let title = '', description = '', skipTag = '', skipDepth = 0, capture = null, link = null;
  const addEmail = e => { e = e.toLowerCase().replace(/\.$/, ''); if (!JUNK_EMAIL.test(e)) emails.add(e); };
  const addEmails = t => { for (const m of t.match(EMAIL) || []) addEmail(m); };
  const skip = tag => { skipTag = tag; skipDepth = 1; };

  function onLink(href) {
    if (/^mailto:/i.test(href)) return addEmails(safeDecode(href.slice(7)).split('?')[0]);
    if (/^tel:/i.test(href)) { const p = safeDecode(href.slice(4)).trim(); if (p.replace(/\D/g, '').length >= 7) phones.add(p); return; }
    let u; try { u = new URL(href, pageUrl); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    for (const [name, re] of Object.entries(SOCIAL))
      if (re.test(u.hostname) && u.pathname.length > 1 && !/share|intent|\/embed|\/watch/i.test(u.pathname)) socials[name] ??= u.href;
    u.hash = '';
    if (links.length < 2000) links.push(link = { url: u.href, text: '' });
  }

  const parser = new Parser({
    onopentag(tag, at) {
      if (skipDepth) { if (tag === skipTag) skipDepth++; return; }
      if (tag === 'script' && /ld\+json/i.test(at.type || '')) capture = 'ld';
      if (capture === 'ld') { jsonLd.push(''); return; }
      if (SKIP.has(tag)) return skip(tag);
      if (tag === 'title') { capture = 'title'; return; }
      if (tag === 'meta' && /^description$/i.test(at.name || '')) description = (at.content || '').trim();
      if (BLOCK.has(tag)) chunks.push('\n');
      if (tag === 'a') { link = null; if (at.href) onLink(at.href.trim()); }
      if (at['data-cfemail']) { const e = decodeCloudflare(at['data-cfemail']); addEmails(e); chunks.push(e); skip(tag); }
    },
    ontext(t) {
      if (skipDepth) return;
      if (capture === 'ld') { jsonLd[jsonLd.length - 1] += t; return; }
      if (capture === 'title') { title += t; return; }
      chunks.push(t);
      if (link && link.text.length < 80) link.text += t;
    },
    onclosetag(tag) {
      if (skipDepth) { if (tag === skipTag) skipDepth--; return; }
      if (capture) { if (tag === 'script' || tag === 'title') capture = null; return; }
      if (tag === 'a') link = null;
      if (BLOCK.has(tag)) chunks.push('\n');
    },
  });
  parser.write(html); parser.end();

  let structured = '';
  const walk = (o, d = 0) => {
    if (!o || typeof o !== 'object' || d > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'object') { walk(v, d + 1); continue; }
      if (typeof v !== 'string') continue;
      if (k === 'telephone') phones.add(v.trim());
      if (k === 'email') addEmails(v);
      if (/^(name|legalName|description|telephone|email|streetAddress|addressLocality|addressRegion|postalCode|addressCountry|jobTitle)$/.test(k) && structured.length < 3000) structured += `${k}: ${v.slice(0, 500)}\n`;
    }
  };
  for (const j of jsonLd) try { walk(JSON.parse(j)); } catch { /* invalid JSON-LD is common */ }

  const text = deobfuscate(chunks.join('').replace(/\s+/g, m => m.includes('\n') ? '\n' : ' ').trim().slice(0, MAX_TEXT));
  addEmails(text);
  return { url: pageUrl, title: title.replace(/\s+/g, ' ').trim().slice(0, 300), description: description.slice(0, 1000), text, structured, emails: [...emails], phones: [...phones], socials, links };
}

const host = u => new URL(u).hostname.replace(/^www\./, '');
const key = u => { const x = new URL(u); return host(u) + x.pathname.replace(/\/$/, ''); };

export function pickLinks(home) {
  const best = new Map();
  for (const l of home.links) {
    if (host(l.url) !== host(home.url) || key(l.url) === key(home.url)) continue;
    if (/\.(pdf|jpe?g|png|zip|docx?|mp4)$/i.test(new URL(l.url).pathname)) continue;
    const s = new URL(l.url).pathname + ' ' + l.text;
    const score = Math.max(0, ...USEFUL.map(([re, n]) => re.test(s) ? n : 0)) - new URL(l.url).pathname.split('/').length / 10;
    if (score > 0 && score > (best.get(key(l.url))?.score ?? 0)) best.set(key(l.url), { url: l.url, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, MAX_EXTRA_PAGES).map(x => x.url);
}

// Only started for pages that are nearly empty without JavaScript.
async function openBrowser() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.route('**/*', async route => {
    try { await assertPublic(route.request().url()); } catch { return route.abort(); }
    if (['image', 'media', 'font'].includes(route.request().resourceType())) return route.abort();
    return route.continue();
  });
  return {
    async load(url) {
      const page = await ctx.newPage();
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
        await assertPublic(page.url());
        return { url: page.url(), html: await page.content() };
      } finally { await page.close(); }
    },
    close: () => browser.close(),
  };
}

export async function scrapeSite(startUrl) {
  let browser, note = '';
  try {
    const load = async u => { const r = browser ? await browser.load(u) : await fetchHtml(u); return parsePage(r.html, r.url); };
    let home = await load(startUrl);
    if (home.text.length < 400) {
      try {
        browser = await openBrowser();
        const rendered = await load(home.url);
        if (rendered.text.length > home.text.length) home = rendered;
      } catch { note = 'This site needs a browser to load and that did not work, so details may be missing.'; await browser?.close(); browser = null; }
    }
    const extra = await Promise.allSettled(pickLinks(home).map(load));
    const pages = [home, ...extra.filter(r => r.status === 'fulfilled').map(r => r.value)];
    const seen = new Set();
    return { pages: pages.filter(p => !seen.has(key(p.url)) && seen.add(key(p.url))), note };
  } finally { await browser?.close(); }
}

export function collectContacts(pages) {
  const emails = new Map(), phones = new Map(), socials = {};
  for (const p of pages) {
    for (const e of p.emails) if (!emails.has(e)) emails.set(e, { value: e, source: p.url });
    for (const t of p.phones) { const d = t.replace(/\D/g, ''); if (!phones.has(d)) phones.set(d, { value: t, source: p.url }); }
    for (const [k, v] of Object.entries(p.socials)) socials[k] ??= v;
  }
  return { emails: [...emails.values()], phones: [...phones.values()], socials };
}

// Claude's findings are kept only when the same text is really on a scanned page.
export function mergeVerified(contacts, ai, pages) {
  const squash = s => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
  const digits = s => String(s || '').replace(/\D/g, '');
  const corpus = pages.map(p => {
    const raw = `${p.title}\n${p.text}\n${p.structured}\n${p.emails.join('\n')}`;
    const runs = [...(raw.match(/\+?\d[\d\s().\-/]{5,}\d/g) || []), ...p.phones].map(digits);
    return { url: p.url, lower: raw.toLowerCase(), squashed: squash(raw), runs };
  });
  const find = test => corpus.find(test)?.url;
  const emails = [...contacts.emails], phones = [...contacts.phones], people = [];
  for (const e of ai.emails || []) {
    const v = String(e).toLowerCase().trim();
    if (!v.match(EMAIL) || v.match(EMAIL)[0] !== v || emails.some(x => x.value === v)) continue;
    const source = find(c => (c.lower.match(EMAIL) || []).includes(v));
    if (source) emails.push({ value: v, source });
  }
  for (const p of ai.phones || []) {
    const d = digits(p);
    if (d.length < 7 || phones.some(x => digits(x.value).endsWith(d) || d.endsWith(digits(x.value)))) continue;
    const source = find(c => c.runs.some(r => r.includes(d)));
    if (source) phones.push({ value: String(p).trim(), source });
  }
  for (const p of ai.people || []) {
    const n = squash(p.name), source = n.length > 3 && find(c => c.squashed.includes(n));
    if (!source) continue;
    const role = p.role && corpus.some(c => c.squashed.includes(squash(p.role))) ? p.role : '';
    people.push({ name: p.name, role, source });
  }
  const a = squash(ai.address), addressSource = a.length > 7 && find(c => c.squashed.includes(a));
  return { ...contacts, emails, phones, people, address: addressSource ? { value: ai.address, source: addressSource } : null };
}

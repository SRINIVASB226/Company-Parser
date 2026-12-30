// Used by both the server and the interface.
const FILE = /\.(jpe?g|png|gif|webp|svg|pdf|docx?|xlsx?|csv|txt|zip|html?|js|css|mp4)$/i;
const LINK = /^(https?:\/\/)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})\.)+(?:\p{L}{2,24}|xn--[a-z0-9-]+)(?::\d{1,5})?(?:[/?#]\S*)?$/iu;
const LOCAL = /^https?:\/\/\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/\S*)?$/;

export const linkKey = url => { const u = new URL(url); return u.host.replace(/^www\./, '') + u.pathname.replace(/\/$/, '') + u.search; };

/** Picks website links out of pasted text or a CSV file, without duplicates. */
export function extractLinks(text) {
  const found = new Map();
  for (let t of String(text).split(/[\s,;|"'<>()[\]]+/)) {
    t = t.replace(/[.:!?]+$/, '');
    if (!t || t.length > 2000 || (!/^https?:/i.test(t) && (t.includes('@') || FILE.test(t)))) continue;
    if (!LINK.test(t) && !LOCAL.test(t)) continue;
    try { const u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); u.hash = ''; u.username = ''; u.password = ''; if (!found.has(linkKey(u.href))) found.set(linkKey(u.href), u.href); } catch { /* not a link */ }
  }
  return [...found.values()];
}

/** Entries are whole addresses (a@b.com) or domains (b.com, which also covers mail.b.com). */
export function isBlocked(email, entries = []) {
  const e = String(email).trim().toLowerCase(), domain = e.split('@')[1] || '';
  return entries.some(x => x === e || (!x.includes('@') && (domain === x || domain.endsWith('.' + x))));
}

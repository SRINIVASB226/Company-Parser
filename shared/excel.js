import { strFromU8, unzipSync } from 'fflate';
import { extractLinks } from './rules.js';

const decode = s => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const inner = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?(?<!/)>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g'))].map(m => m[1]);
const WANTED = /^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml|worksheets\/_rels\/[^/]+\.rels)$/;

/** Finds website links in every sheet of an .xlsx file: cell text, hyperlinks and HYPERLINK formulas. */
export function linksFromExcel(bytes) {
  let files;
  try { files = unzipSync(bytes, { filter: f => WANTED.test(f.name) && f.originalSize < 60_000_000 }); }
  catch { throw new Error('That file could not be read as an Excel workbook. Save it as .xlsx and try again.'); }
  if (!Object.keys(files).some(n => n.startsWith('xl/worksheets/'))) throw new Error('No sheets were found in that file.');
  const found = [];
  for (const [name, data] of Object.entries(files)) {
    const xml = strFromU8(data);
    if (name.endsWith('.rels')) for (const [tag] of xml.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)) { if (/Type="[^"]*\/hyperlink"/.test(tag)) found.push(decode(/Target="([^"]*)"/.exec(tag)?.[1] || '')); }
    // A cell's text can be split into styled pieces, so join them before looking for links.
    else if (name.endsWith('sharedStrings.xml')) for (const si of inner(xml, 'si')) found.push(decode(inner(si, 't').join('')));
    else { for (const is of inner(xml, 'is')) found.push(decode(inner(is, 't').join(''))); for (const f of inner(xml, 'f')) found.push(decode(f)); for (const v of inner(xml, 'v')) if (/[a-z]/i.test(v)) found.push(decode(v)); }
  }
  return extractLinks(found.join('\n'));
}

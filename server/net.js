import dns from 'node:dns/promises';
import net from 'node:net';

// Scanned sites (and whatever they redirect to) must never reach this machine or its network.
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]])
  blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]])
  blocked.addSubnet(a, p, 'ipv6');

export function isPrivateAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v === 6) return /^::ffff:/i.test(ip) || blocked.check(ip, 'ipv6');
  return true;
}

export async function assertPublic(input) {
  const url = new URL(input);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http and https links can be scanned.');
  if (process.env.ALLOW_PRIVATE_HOSTS === '1') return url; // tests only
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  try { addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }); }
  catch { throw new Error(`Could not find the website "${host}". Check the link for typos.`); }
  if (addrs.some(a => isPrivateAddress(a.address))) throw new Error('That link points to a private network address, so it was not opened.');
  return url;
}

const MAX_BYTES = 3_000_000;

export async function fetchHtml(input) {
  let url = await assertPublic(input);
  const signal = AbortSignal.timeout(20_000);
  for (let hop = 0; hop < 6; hop++) {
    let res;
    try {
      res = await fetch(url, { redirect: 'manual', signal, headers: {
        'user-agent': 'Mozilla/5.0 (compatible; SiteReader/1.0)', accept: 'text/html,application/xhtml+xml', 'accept-language': 'en;q=0.9,*;q=0.5' } });
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? 'The website took too long to respond.' : `Could not connect to ${url.hostname}.`);
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel();
      url = await assertPublic(new URL(loc, url));
      continue;
    }
    if (!res.ok) { await res.body?.cancel(); throw new Error(`The website refused the request (HTTP ${res.status}).`); }
    const type = res.headers.get('content-type') || '';
    if (type && !/html/i.test(type)) { await res.body?.cancel(); throw new Error('That link is not a web page.'); }
    const chunks = []; let size = 0;
    for await (const c of res.body) { chunks.push(c); size += c.length; if (size > MAX_BYTES) break; }
    const buf = Buffer.concat(chunks);
    const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1] || 'utf-8';
    let html;
    try { html = new TextDecoder(charset).decode(buf); } catch { html = buf.toString('utf8'); }
    return { url: url.href, html };
  }
  throw new Error('The website redirected too many times.');
}

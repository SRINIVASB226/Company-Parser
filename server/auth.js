import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import * as db from './db.js';

const derive = promisify(scrypt), COST = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const COOKIE = 'vibo_session', DAYS = 30, MIN_LENGTH = 10;
const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
const sha = t => createHash('sha256').update(t).digest('hex');

export const passwordSet = () => !!db.getSettings().passwordHash;
/** A tunnel or proxy adds these headers; a browser on this computer does not. */
export const isRemote = req => ['cf-connecting-ip', 'cf-ray', 'cf-visitor', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'via'].some(h => h in req.headers);
const tokenOf = req => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,100})`).exec(req.headers.cookie || '')?.[1] || '';
export const signedIn = req => { const t = tokenOf(req); return !!t && db.hasSession(sha(t)); };
export const sessionInfo = req => ({ passwordSet: passwordSet(), signedIn: signedIn(req), blocked: isRemote(req) && !passwordSet() });

async function hash(password) { const salt = randomBytes(16); return `${salt.toString('hex')}:${(await derive(password.normalize('NFKC'), salt, 64, COST)).toString('hex')}`; }
async function matches(password) {
  const [salt, key] = db.getSettings().passwordHash.split(':').map(x => Buffer.from(x, 'hex'));
  return timingSafeEqual(await derive(password.normalize('NFKC'), salt, 64, COST), key);
}
const cookie = (req, value, seconds) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${/https/i.test(`${req.headers['x-forwarded-proto']} ${req.headers['cf-visitor']}`) ? '; Secure' : ''}`;
function startSession(req, res) {
  const token = randomBytes(32).toString('base64url');
  db.addSession(sha(token), new Date(Date.now() + DAYS * 86_400_000).toISOString());
  res.setHeader('set-cookie', cookie(req, token, DAYS * 86_400));
}

// Wrong guesses: 5 per visitor and 30 in total from the internet, then a 15 minute wait.
const WINDOW = 15 * 60_000, tries = new Map();
function countTry(key, max) {
  const now = Date.now();
  if (tries.size > 5000) for (const [k, v] of tries) if (now > v.until) tries.delete(k);
  let t = tries.get(key);
  if (!t || now > t.until) tries.set(key, t = { n: 0, until: now + WINDOW });
  if (t.n >= max) refuse(429, `Too many wrong passwords. Try again in ${Math.ceil((t.until - now) / 60_000)} minutes.`);
  t.n++;
}
async function check(req, password) {
  const remote = isRemote(req), who = remote ? `ip:${req.headers['cf-connecting-ip'] || 'unknown'}` : 'local';
  if (typeof password !== 'string' || password.length > 200) refuse(400, 'Enter your password.');
  // Counted before checking, so many guesses at once cannot slip through.
  countTry(who, 5); if (remote) countTry('internet', 30);
  if (!await matches(password)) {
    db.log('security', `Wrong password entered ${remote ? 'from the internet' : 'on this computer'}`, { level: 'warning' });
    refuse(403, 'That password is not right.');
  }
  tries.delete(who); if (remote) tries.get('internet').n--;
}

export async function login(req, res, b) {
  if (!passwordSet()) refuse(400, 'No password has been set yet.');
  await check(req, b.password);
  startSession(req, res);
  db.log('security', `Signed in ${isRemote(req) ? 'from the internet' : 'on this computer'}`);
  return { ok: true };
}
export async function setPassword(req, res, b) {
  if (typeof b.password !== 'string' || b.password.length < MIN_LENGTH || b.password.length > 200) refuse(400, `Use at least ${MIN_LENGTH} characters.`);
  const first = !passwordSet();
  if (first && isRemote(req)) refuse(403, 'Set the first password on the computer that runs Vibo.');
  if (!first) await check(req, b.current);
  const h = await hash(b.password);
  if (first && passwordSet()) refuse(409, 'A password was just set. Sign in with it.');
  db.saveSettings({ passwordHash: h });
  db.clearSessions(); // signs out every other browser
  startSession(req, res);
  db.log('security', first ? 'Password login was turned on' : 'The password was changed and other browsers were signed out');
  return { ok: true };
}
export function logout(req, res, b) {
  if (b.everywhere) db.clearSessions(); else db.dropSession(sha(tokenOf(req)));
  res.setHeader('set-cookie', cookie(req, '', 0));
  db.log('security', b.everywhere ? 'Signed out of every browser' : 'Signed out');
  return { ok: true };
}

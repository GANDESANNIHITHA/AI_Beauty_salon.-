// Owner login for the dashboard: one owner account set in .env
// (OWNER_EMAIL / OWNER_PASSWORD), sessions kept in memory, an HttpOnly cookie,
// and a simple lockout after repeated wrong passwords.

const crypto = require('crypto');

const DEFAULT_EMAIL = 'owner@bellasalon.com';
const DEFAULT_PASSWORD = 'bella-demo-2026';

const OWNER_EMAIL = (process.env.OWNER_EMAIL || DEFAULT_EMAIL).trim().toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || DEFAULT_PASSWORD;
const usingDefault = !process.env.OWNER_PASSWORD;

const COOKIE = 'owner_session';
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;

const sessions = new Map(); // token -> { email, expires }
const failures = new Map(); // ip -> { count, until }

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function session(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return s;
}

function setCookie(res, token, maxAgeSec) {
  res.set('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`);
}

function login(req, res) {
  const ip = req.ip || 'local';
  const f = failures.get(ip);
  if (f && f.until > Date.now()) {
    return res.status(429).json({ error: 'Too many attempts. Please wait 15 minutes and try again.' });
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!same(email, OWNER_EMAIL) || !same(password, OWNER_PASSWORD)) {
    const count = (f && f.until <= Date.now() ? 0 : f ? f.count : 0) + 1;
    failures.set(ip, { count, until: count >= LOCK_AFTER ? Date.now() + LOCK_MS : 0 });
    return res.status(401).json({ error: 'That email and password do not match.' });
  }
  failures.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { email, expires: Date.now() + SESSION_MS });
  setCookie(res, token, SESSION_MS / 1000);
  res.json({ ok: true, email });
}

function logout(req, res) {
  const token = readCookie(req, COOKIE);
  if (token) sessions.delete(token);
  setCookie(res, '', 0);
  res.json({ ok: true });
}

function status(req, res) {
  const s = session(req);
  res.json({ loggedIn: !!s, email: s ? s.email : null, usingDefault });
}

// For JSON APIs: 401 when not logged in.
function requireOwner(req, res, next) {
  if (session(req)) return next();
  res.status(401).json({ error: 'Please log in as the salon owner.' });
}

// For owner pages: send visitors to the login page first.
function ownerPage(req, res, next) {
  if (session(req)) return next();
  res.redirect(`/login.html?next=${encodeURIComponent(req.path)}`);
}

module.exports = { login, logout, status, requireOwner, ownerPage, usingDefault };

'use strict';
// ============================================================================
// util.js — small helpers shared by the whole server: escaping HTML, reading
// request bodies, cookies, sending responses, password hashing, sign-in rate
// limiting, and the admin-password session used to protect the web pages.
// ============================================================================
const crypto = require('crypto'); // Node's built-in cryptography

// Make text safe to put inside HTML by replacing the five special characters.
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Read a (small) request body into a Buffer, refusing anything over `limit` bytes.
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; // pieces as they arrive
    let size = 0;      // bytes so far
    req.on('data', (c) => {
      size += c.length;
      // Too big: stop with HTTP 413 "Payload Too Large".
      if (size > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks))); // all arrived
    req.on('error', reject);                             // network trouble
  });
}
// Read an HTML form post into an object.
async function readForm(req) {
  return Object.fromEntries(new URLSearchParams((await readBody(req, 256 * 1024)).toString('utf8')));
}
// Read a JSON body into an object (empty body = {}).
async function readJson(req) {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}

// "a=1; b=2" → { a: '1', b: '2' }
function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Headers sent with every page: no MIME sniffing, no framing by other sites,
// no referrer leaks, and scripts only from this server.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
};
// Send a response with extra headers.
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
// Send an HTML page (never cached).
function html(res, body, status = 200, headers = {}) {
  // Pages leave <!--signin--> in their header for "name · Sign out" (set by the server).
  if (res.signinHeader !== undefined) body = String(body).replace('<!--signin-->', res.signinHeader);
  send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
// Send JSON.
function json(res, obj, status = 200) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}
// Redirect after a form post (303 "See Other").
function redirect(res, loc, headers = {}) {
  send(res, 303, '', { Location: loc, ...headers });
}

// Compare secrets in constant time (so timing doesn't reveal how much matched).
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// A random URL-safe token.
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

// Hash a password with scrypt (deliberately slow, so guessing is expensive).
function scryptHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex') };
}
// Check a password against a stored { salt, hash }.
function scryptVerify(password, rec) {
  if (!rec || !rec.salt || !rec.hash) return false;
  return safeEqual(scryptHash(password, rec.salt).hash, rec.hash);
}

// Failed sign-ins per key (address or IP) → times, for a simple rate limit.
const attempts = new Map();
function rateLimited(key, max = 8, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < windowMs); // forget old ones
  attempts.set(key, list);
  return list.length >= max;
}
function noteFailure(key) {
  attempts.set(key, [...(attempts.get(key) || []), Date.now()]);
}
// Where a request came from.
function clientIp(req) {
  return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}
// What's wrong with a new password, or null if it's fine.
function passwordProblem(pw) {
  if (!pw || pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/[^A-Za-z]/.test(pw)) return 'Use a mix of letters and numbers or symbols.';
  return null;
}

// "1.2 GB", "340 MB", "12 KB"
function fmtSize(n) {
  if (!n) return '0 KB';
  if (n < 1e6) return Math.max(1, Math.round(n / 1e3)) + ' KB';
  if (n < 1e9) return Math.round(n / 1e6) + ' MB';
  return (n / 1e9).toFixed(1) + ' GB';
}

// ---------------------------------------------------------------------------
// Admin sessions: one admin password protects the web pages. Sessions live in
// memory; CSRF protection uses a token in a cookie that must be echoed back.
// ---------------------------------------------------------------------------
function makeAuth(cookieName) {
  const sessions = new Map();          // id → last-seen time
  const IDLE = 12 * 3600e3;            // sign out after 12 idle hours
  const csrfCookie = cookieName + '_csrf';
  return {
    // True if the request carries a live session (and refreshes it).
    signedIn(req) {
      const id = parseCookies(req.headers.cookie)[cookieName];
      const seen = id && sessions.get(id);
      if (!seen || Date.now() - seen > IDLE) { if (id) sessions.delete(id); return false; }
      sessions.set(id, Date.now());
      return true;
    },
    // Start a session; returns the Set-Cookie value.
    start() {
      const id = randomToken();
      sessions.set(id, Date.now());
      return `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict`;
    },
    // End the session; returns a Set-Cookie value that deletes the cookie.
    end(req) {
      sessions.delete(parseCookies(req.headers.cookie)[cookieName]);
      return `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
    },
    // The CSRF token for this browser (made and set as a cookie if new).
    csrf(req, res) {
      let t = parseCookies(req.headers.cookie)[csrfCookie];
      if (!t) {
        t = randomToken(18);
        res.setHeader('Set-Cookie', `${csrfCookie}=${t}; Path=/; SameSite=Strict`);
      }
      return t;
    },
    // True if `value` matches the CSRF cookie.
    csrfOk(req, value) {
      const t = parseCookies(req.headers.cookie)[csrfCookie];
      return Boolean(t && value && safeEqual(t, value));
    },
  };
}
// Add Set-Cookie values without losing ones already set.
function withCookies(res, ...cookies) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(prev ? [].concat(prev) : []), ...cookies]);
}

module.exports = {
  esc, readBody, readForm, readJson, parseCookies, send, html, json, redirect, safeEqual, randomToken,
  scryptHash, scryptVerify, rateLimited, noteFailure, clientIp, passwordProblem, fmtSize, makeAuth, withCookies, SECURITY_HEADERS,
};

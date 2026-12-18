'use strict';
// ============================================================================
// signin.js — signing in to a home app with your WebMail account.
// Shared by the home apps (NetBoot, Arcade, Podcasts, Wiki, Network). Each app
// keeps its own copy of this file, so each can be installed and run on its own.
//
// How it works:
//  • The sign-in form posts a user name and password to this app, which asks
//    WebMail whether they're right (POST WEBMAIL_URL/api/auth/check, from
//    this server; the password never goes anywhere else).
//      - "admin" with the WebMail admin password signs in as the
//        administrator, so every app shares one admin password.
//      - Anyone else signs in with their mailbox address (or just the part
//        before the @) and their WebMail password.
//  • If WebMail can't be reached (switched off, restarting, being updated),
//    anyone who signed in to this app in the last 30 days can still sign in:
//    after each good sign-in the app keeps a scrambled (scrypt) copy of the
//    password and checks against that instead. So each app keeps working on
//    its own. A wrong password reported by WebMail removes that copy.
//  • With no WEBMAIL_URL set, the app runs fully on its own: the first visit
//    asks for an admin password just for this app.
// Sign-ins are kept in sessions.json, so restarting or updating the app
// doesn't sign anyone out. The file holds only a SHA-256 of each session id,
// so the file alone can't be turned back into a working cookie.
// ============================================================================
const crypto = require('crypto'); // random ids, scrypt, constant-time compare
const fs = require('fs');         // the small signin.json file
const path = require('path');     // building its path

const OFFLINE_DAYS = 30;            // how long a remembered sign-in works while WebMail is unreachable
const IDLE_MS = 12 * 3600e3;        // signed out after 12 hours without a visit
const TRY_LIMIT = 8;                // wrong passwords allowed per address and name…
const TRY_WINDOW_MS = 5 * 60e3;     // …in five minutes

// HTML-escape a value for safe use in a page.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Turn the Cookie header ("a=1; b=2") into { a: '1', b: '2' }.
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Scramble a password with a random salt (scrypt). Returns { salt, hash } in hex.
function scryptHash(pw) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') };
}
// True if `pw` matches a { salt, hash } made by scryptHash.
function scryptVerify(pw, rec) {
  if (!rec || !rec.salt || !rec.hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(rec.salt, 'hex'), 32);
  const want = Buffer.from(rec.hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Read a POSTed HTML form (application/x-www-form-urlencoded), at most 16 KB.
function readForm(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 16384) { reject(new Error('Too much data')); req.destroy(); } });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on('error', reject);
  });
}

// Only allow going back to a page of this app after signing in (never another site).
const safeNext = (n) => (n && n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/');

// Make the sign-in helper for one app.
//   appName     shown on the sign-in page, e.g. "Arcade"
//   cookie      session cookie name, different for each app on the same server, e.g. "ra_session"
//   dataDir     folder for signin.json (remembered sign-ins, local password)
//   webmailUrl  e.g. "http://192.168.12.147:8085"; empty = this app's own password
//   adminOnly   true = only the administrator may use this app
//   page(title, innerHtml)  wraps a small form in the app's sign-in page design
function create({ appName, cookie, dataDir, webmailUrl = '', adminOnly = false, page }) {
  const file = path.join(dataDir, 'signin.json');
  const sessionFile = path.join(dataDir, 'sessions.json');
  const sessions = new Map();   // SHA-256 of a session id → { username, displayName, email, admin, seen }
  const tries = new Map();      // rate-limit key → [times of wrong passwords]
  const base = String(webmailUrl || '').trim().replace(/\/+$/, '');
  const mode = base ? 'webmail' : 'local';
  const csrfCookie = cookie + '_csrf';

  // The settings file: { local: {salt,hash} | null, cache: { name: { salt, hash, at, user } } }.
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { state = {}; }
  state = { local: state.local || null, cache: state.cache || {} };
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 }); // only this app can read it
    fs.renameSync(file + '.tmp', file);                                               // replace in one step
  }

  // ---- rate limiting ----
  function limited(key) {
    const now = Date.now();
    const list = (tries.get(key) || []).filter((t) => now - t < TRY_WINDOW_MS);
    tries.set(key, list);
    return list.length >= TRY_LIMIT;
  }
  function failed(key) { tries.set(key, [...(tries.get(key) || []), Date.now()]); }

  // ---- CSRF: a random token in a cookie that each form must send back ----
  function csrf(req, res) {
    let t = parseCookies(req.headers.cookie)[csrfCookie];
    if (!t) {
      t = crypto.randomBytes(18).toString('base64url');
      const prev = res.getHeader('Set-Cookie');
      res.setHeader('Set-Cookie', [...(prev ? [].concat(prev) : []), `${csrfCookie}=${t}; Path=/; SameSite=Lax`]);
    }
    return t;
  }
  function csrfOk(req, value) {
    const t = parseCookies(req.headers.cookie)[csrfCookie];
    return Boolean(t && value && t.length === String(value).length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(String(value))));
  }

  // ---- checking a user name and password ----

  // Ask WebMail. Returns { reachable: false } if it can't be asked right now.
  async function askWebmail(username, password) {
    let r;
    try {
      r = await fetch(base + '/api/auth/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(8000),             // give up after 8 seconds
      });
    } catch { return { reachable: false }; }
    // 5xx = WebMail or its mail server is having trouble; 404 = an older WebMail without app sign-in.
    if (r.status >= 500 || r.status === 404) return { reachable: false };
    const j = await r.json().catch(() => ({}));
    return { reachable: true, status: r.status, ...j };
  }

  // Remember a good sign-in (scrambled) for when WebMail is unreachable.
  function remember(names, password, user) {
    const rec = { ...scryptHash(password), at: Date.now(), user };
    for (const n of new Set(names)) state.cache[n] = rec;
    save();
  }
  function forget(names) {
    let changed = false;
    for (const n of names) if (state.cache[n]) { delete state.cache[n]; changed = true; }
    if (changed) save();
  }

  // Check a user name and password. Returns { ok: true, user, offline } or { ok: false, error }.
  async function check(username, password) {
    username = String(username || '').trim().toLowerCase();
    password = String(password || '');
    if (mode === 'local') {
      if (!state.local) return { ok: false, error: 'Set the admin password first.' };
      return scryptVerify(password, state.local)
        ? { ok: true, user: { username: 'admin', displayName: 'Administrator', admin: true } }
        : { ok: false, error: "That password isn't right." };
    }
    if (!username || !password) return { ok: false, error: 'Enter your user name and password.' };
    const a = await askWebmail(username, password);
    if (a.reachable) {
      if (a.ok && a.user) {
        const user = { username: a.user.username, displayName: a.user.displayName || a.user.username, email: a.user.email || '', admin: Boolean(a.admin) };
        remember([username, user.username], password, user);
        return { ok: true, user };
      }
      if (a.status === 401) forget([username]);         // the password changed: stop trusting the old copy
      return { ok: false, error: a.error || "That user name or password isn't right." };
    }
    // WebMail can't be reached: use the copy from the last good sign-in, if recent.
    const rec = state.cache[username];
    if (rec && Date.now() - rec.at < OFFLINE_DAYS * 864e5 && scryptVerify(password, rec)) return { ok: true, user: rec.user, offline: true };
    return { ok: false, error: rec ? "WebMail can't be reached right now, and that password doesn't match your last sign-in here." : "WebMail can't be reached right now, so this sign-in can't be checked. Try again in a minute." };
  }

  // ---- sessions ----
  // The key a session is stored under: a SHA-256 of the id in the cookie.
  const keyOf = (id) => crypto.createHash('sha256').update(String(id)).digest('base64url');
  // Load the sessions saved before the last restart (skipping timed-out ones).
  try {
    const saved = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    for (const [k, s] of Object.entries(saved)) if (s && Date.now() - s.seen < IDLE_MS) sessions.set(k, s);
  } catch { /* no file yet */ }
  let sessionsChanged = false;
  function saveSessions() {
    sessionsChanged = false;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(sessionFile + '.tmp', JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
      fs.renameSync(sessionFile + '.tmp', sessionFile);
    } catch (e) { console.error('could not save sign-ins:', e.message); }
  }
  function start(user) {
    const id = crypto.randomBytes(32).toString('base64url');
    sessions.set(keyOf(id), { ...user, seen: Date.now() });
    saveSessions();
    // HttpOnly: page scripts can't read it. SameSite=Lax: sent when you follow a
    // link here (e.g. from the dashboard), but not with other sites' form posts.
    return `${cookie}=${id}; Path=/; HttpOnly; SameSite=Lax`;
  }
  // The signed-in person for this request, or null (and refreshes the idle timer).
  function current(req) {
    const id = parseCookies(req.headers.cookie)[cookie];
    const k = id && keyOf(id);
    const s = k && sessions.get(k);
    if (!s) return null;
    if (Date.now() - s.seen > IDLE_MS) { sessions.delete(k); sessionsChanged = true; return null; }
    s.seen = Date.now();
    sessionsChanged = true;     // saved within a minute (see below)
    return s;
  }
  function end(req) {
    const id = parseCookies(req.headers.cookie)[cookie];
    if (id && sessions.delete(keyOf(id))) saveSessions();
    return `${cookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }
  // Every minute: forget timed-out sessions and save if anything changed.
  setInterval(() => {
    const now = Date.now();
    for (const [k, s] of sessions) if (now - s.seen > IDLE_MS) { sessions.delete(k); sessionsChanged = true; }
    if (sessionsChanged) saveSessions();
  }, 60e3).unref();

  // ---- pages ----
  function setCookie(res, value) {
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', [...(prev ? [].concat(prev) : []), value]);
  }
  function sendHtml(res, body, status = 200) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(body);
  }
  function redirect(res, to) { res.writeHead(303, { Location: to }); res.end(); }
  const note = (msg, kind) => (msg ? `<div class="cl-note ${kind || 'error'}" role="status">${esc(msg)}</div>` : '');

  function loginPage({ token, error, username = '', next = '' }) {
    if (mode === 'local') {
      return page('Sign in', `${note(error)}
<form method="post" action="/login">
  <input type="hidden" name="csrf" value="${esc(token)}"><input type="hidden" name="next" value="${esc(next)}">
  <input type="hidden" name="username" value="admin">
  <label class="cl-field"><span>Admin password:</span><input name="password" type="password" autocomplete="current-password" required autofocus></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Sign in</button></p>
</form>`);
    }
    return page('Sign in', `${note(error)}
<p>Sign in with your <strong>WebMail</strong> account.</p>
<form method="post" action="/login">
  <input type="hidden" name="csrf" value="${esc(token)}"><input type="hidden" name="next" value="${esc(next)}">
  <label class="cl-field"><span>Email address or user name:</span><input name="username" value="${esc(username)}" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
  <label class="cl-field"><span>Password:</span><input name="password" type="password" autocomplete="current-password" required></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Sign in</button></p>
</form>
<p class="cl-small cl-muted">${adminOnly ? `Only the administrator can use ${esc(appName)}: use the user name <strong>admin</strong> and the WebMail admin password.` : 'Administrator? Use the user name <strong>admin</strong> and the WebMail admin password.'}</p>`);
  }
  function setupPage({ token, error }) {
    return page('Welcome to ' + appName, `<p>Create the admin password for ${esc(appName)}.</p>${note(error)}
<form method="post" action="/setup" autocomplete="off">
  <input type="hidden" name="csrf" value="${esc(token)}">
  <label class="cl-field"><span>Password:</span><input name="password" type="password" autocomplete="new-password" minlength="10" required autofocus></label>
  <label class="cl-field"><span>Retype password:</span><input name="confirm" type="password" autocomplete="new-password" minlength="10" required></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Create</button></p>
</form>
<p class="cl-small cl-muted">To use your WebMail sign-in instead, set WEBMAIL_URL in the app's settings.</p>`);
  }
  // At least 10 characters with a letter and a non-letter.
  function passwordProblem(pw) {
    if (!pw || pw.length < 10) return 'Use at least 10 characters.';
    if (pw.length > 200) return 'That password is too long.';
    if (!/[a-z]/i.test(pw) || !/[^a-z]/i.test(pw)) return 'Use letters and at least one number or symbol.';
    return null;
  }

  // Handle /login, /logout and /setup. Returns true if it answered the request.
  async function handle(req, res, url) {
    const p = url.pathname;
    const ip = String(req.socket.remoteAddress || '');
    if (p === '/setup') {
      if (mode !== 'local' || state.local) { redirect(res, '/'); return true; }
      const token = csrf(req, res);
      if (req.method !== 'POST') { sendHtml(res, setupPage({ token })); return true; }
      const f = await readForm(req);
      if (!csrfOk(req, f.csrf)) { sendHtml(res, setupPage({ token, error: 'This page expired. Try again.' }), 400); return true; }
      const problem = passwordProblem(f.password) || (f.password !== f.confirm ? "The two passwords don't match." : null);
      if (problem) { sendHtml(res, setupPage({ token, error: problem }), 400); return true; }
      state.local = scryptHash(f.password);
      save();
      setCookie(res, start({ username: 'admin', displayName: 'Administrator', admin: true }));
      redirect(res, '/');
      return true;
    }
    if (p === '/login') {
      if (mode === 'local' && !state.local) { redirect(res, '/setup'); return true; }
      const token = csrf(req, res);
      const next = url.searchParams.get('next') || '';
      if (req.method !== 'POST') {
        if (current(req)) { redirect(res, safeNext(next)); return true; }
        sendHtml(res, loginPage({ token, next }));
        return true;
      }
      const f = await readForm(req);
      const again = (error, status) => sendHtml(res, loginPage({ token, error, username: f.username, next: f.next }), status);
      if (!csrfOk(req, f.csrf)) { again('This page expired. Try again.', 400); return true; }
      const name = String(f.username || '').trim().toLowerCase();
      const key = ip + '|' + name;
      if (limited(key) || limited(ip)) { again('Too many tries. Wait five minutes and try again.', 429); return true; }
      const r = await check(name, f.password);
      if (!r.ok) { failed(key); failed(ip); again(r.error, 401); return true; }
      if (adminOnly && !r.user.admin) { again(`Only the administrator can use ${appName}. Sign in as admin with the WebMail admin password.`, 403); return true; }
      setCookie(res, start(r.user));
      redirect(res, safeNext(f.next));
      return true;
    }
    if (p === '/logout' && req.method === 'POST') {
      const f = await readForm(req);
      if (csrfOk(req, f.csrf)) setCookie(res, end(req));
      redirect(res, '/login');
      return true;
    }
    return false;
  }

  // Use before any page that needs a signed-in person. Returns the person, or
  // null after sending them to the sign-in page (or a 401 for /api/ requests).
  function guard(req, res, url) {
    const s = current(req);
    if (s) return s;
    if (mode === 'local' && !state.local) { redirect(res, '/setup'); return null; }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Please sign in again.', redirect: '/login' }));
      return null;
    }
    const next = req.method === 'GET' ? url.pathname + url.search : '/';
    redirect(res, '/login' + (next !== '/' ? '?next=' + encodeURIComponent(next) : ''));
    return null;
  }

  // The "Signed in as … · Sign out" bit for an app's header.
  function headerHtml(s, token) {
    if (!s) return '';
    return `<span title="${esc(s.email || s.username)}"><strong>${esc(s.displayName || s.username)}</strong></span>
<form method="post" action="/logout"><input type="hidden" name="csrf" value="${esc(token)}"><button type="submit">Sign out</button></form>`;
  }

  return { handle, guard, current, check, csrf, csrfOk, headerHtml, mode };
}

module.exports = { create, scryptHash, scryptVerify };

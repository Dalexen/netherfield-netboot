'use strict';
// ============================================================================
// server.js — Netherfield NetBoot's web server. One port (8086) does two jobs:
//
//   For people (password-protected): the pages to add ISO images, change the
//   boot menu and settings, and see activity.
//
//   For computers that are network-booting (no password, home network only):
//   the boot menu script, the files taken out of each ISO, the ISOs
//   themselves, and the Windows Setup helpers.
//
// It also starts the boot service (dnsmasq, see lib/dhcp.js) and downloads
// the boot programs (lib/bootfiles.js) on first start.
// ============================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const store = require('./lib/store');
const util = require('./lib/util');
const images = require('./lib/images');
const bootfiles = require('./lib/bootfiles');
const dhcp = require('./lib/dhcp');
const ipxe = require('./lib/ipxe');
const views = require('./lib/views');
const download = require('./lib/download');

const { html, json, send, redirect, esc } = util;
const auth = util.makeAuth('nb_session'); // admin sessions and CSRF tokens

// ---------- Static files (theme, scripts, icon) ----------
const PUBLIC = path.join(__dirname, 'public');
const STATIC = {
  '/classic.css': 'text/css; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8',
  '/icons.js': 'text/javascript; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/auth.js': 'text/javascript; charset=utf-8',
  '/icon.svg': 'image/svg+xml',
};

// ---------- Who may download boot files ----------

// True for addresses on a home network, this machine, or a VPN such as
// Tailscale (100.64.0.0/10). Boot files are refused to anyone else.
function isLocal(ip) {
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(ip)
    || ip === '::1' || /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
}

// Don't log every single file request: once per computer and thing per minute.
const lastNoted = new Map();
function noteOnce(key, text) {
  const now = Date.now();
  if (now - (lastNoted.get(key) || 0) < 60e3) return;
  lastNoted.set(key, now);
  store.logEvent(text);
}

// ---------- Sending large files (with "Range" support) ----------

// Send a file. Supports HEAD and a single byte range ("Range: bytes=100-199"),
// which iPXE uses for "sanboot" and resumable downloads.
function serveFile(req, res, file, type = 'application/octet-stream') {
  let st;
  try { st = fs.statSync(file); } catch { return send(res, 404, 'Not found\n', { 'Content-Type': 'text/plain' }); }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Last-Modified': st.mtime.toUTCString(), 'Cache-Control': 'no-cache' };
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); }
    else { start = Math.max(0, st.size - Number(m[2])); }               // "bytes=-500": the last 500 bytes
    if (start > end || start >= st.size) {
      return send(res, 416, '', { 'Content-Range': `bytes */${st.size}` }); // range not satisfiable
    }
    status = 206;                                                        // partial content
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, { ...util.SECURITY_HEADERS, ...headers });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// ---------- Boot routes (for computers) ----------

// Returns true if the request was a boot request and has been answered.
function bootRoutes(req, res, url, ip) {
  const p = url.pathname;
  if (!/^\/(boot\.ipxe|wimboot|memdisk|files\/|iso\/|win\/)/.test(p)) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, ''); return true; }
  if (!isLocal(ip)) { send(res, 403, 'Boot files are only available on the local network.\n', { 'Content-Type': 'text/plain' }); return true; }

  // The menu. "server" is the address the computer used to reach us, so the
  // script keeps working even if SERVER_IP isn't what the computer sees.
  if (p === '/boot.ipxe') {
    const host = /^[A-Za-z0-9.:[\]-]+$/.test(req.headers.host || '') ? req.headers.host : `${config.SERVER_IP}:${config.WEB_PORT}`;
    noteOnce(`menu ${ip}`, `${ip} opened the boot menu.`);
    send(res, 200, ipxe.menuScript(`http://${host}`), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return true;
  }
  // wimboot and memdisk.
  if (p === '/wimboot' || p === '/memdisk') {
    const f = bootfiles.bootFile(p.slice(1));
    if (!f) send(res, 404, 'Not downloaded yet\n'); else serveFile(req, res, f);
    return true;
  }
  // Files taken out of an image: /files/<id>/<path inside the ISO>
  let m = /^\/files\/([a-z0-9-]+)\/(.+)$/.exec(p);
  if (m) {
    const img = images.get(m[1]);
    const rel = decodeURIComponent(m[2]);
    const f = img && img.status === 'ready' ? images.resolveFile(m[1], rel) : null;
    if (!f) { send(res, 404, 'Not found\n'); return true; }
    // The first big file of a start (kernel or boot.wim) means someone is starting this image.
    if (req.method === 'GET' && !req.headers.range && img.boot && [img.boot.kernel, img.boot.wim].includes(rel)) noteOnce(`start ${ip} ${img.id}`, `${ip} is starting ${img.name}.`);
    serveFile(req, res, f);
    return true;
  }
  // The ISO itself: /iso/<id>/<file name> (the name is only there to look nice).
  m = /^\/iso\/([a-z0-9-]+)(\/.*)?$/.exec(p);
  if (m) {
    const img = images.get(m[1]);
    if (!img || !['ready', 'queued', 'preparing'].includes(img.status)) { send(res, 404, 'Not found\n'); return true; }
    if (req.method === 'GET') noteOnce(`start ${ip} ${img.id}`, `${ip} is starting ${img.name}.`); // at most once a minute
    serveFile(req, res, images.isoPath(img), 'application/x-iso9660-image');
    return true;
  }
  // Windows Setup helpers: /win/<id>/install.bat and /win/<id>/winpeshl.ini
  m = /^\/win\/([a-z0-9-]+)\/(install\.bat|winpeshl\.ini)$/.exec(p);
  if (m) {
    const img = images.get(m[1]);
    if (!img) { send(res, 404, 'Not found\n'); return true; }
    const text = m[2] === 'winpeshl.ini' ? ipxe.winpeshl() : ipxe.installBat(img, config.SERVER_IP);
    send(res, 200, text, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return true;
  }
  send(res, 404, 'Not found\n');
  return true;
}

// ---------- Pages (for people) ----------

// Fixed messages shown after a redirect (?done=code), so no text comes from the URL.
const DONE = {
  saved: 'Saved.', deleted: 'Deleted.', scanned: 'Checked the folder.', queued: 'Checking and preparing the image again.',
  downloading: 'Downloading. You can watch its progress here, or close this page.', bootfiles: 'Downloaded the boot programs again.',
};

// Everything that needs the admin password.
async function adminRoutes(req, res, url, ip) {
  const p = url.pathname;
  const s = store.load();
  const csrf = auth.csrf(req, res);
  const post = req.method === 'POST';
  // Read a posted form and check its CSRF token (protects against other sites posting here).
  const form = async () => {
    const f = await util.readForm(req);
    if (!auth.csrfOk(req, f.csrf)) throw Object.assign(new Error('This page has expired. Go back, reload it and try again.'), { status: 403 });
    return f;
  };

  // ---- First visit: create the password ----
  if (!s.admin) {
    if (p === '/setup' && post) {
      const f = await form();
      const problem = util.passwordProblem(f.password) || (f.password !== f.confirm ? 'The two passwords don\'t match.' : null);
      if (problem) return html(res, views.setupPage({ csrf, error: problem }), 400);
      store.update((st) => { st.admin = util.scryptHash(f.password); });
      store.logEvent('Created the admin password.');
      util.withCookies(res, auth.start());
      return redirect(res, '/');
    }
    return p === '/setup' ? html(res, views.setupPage({ csrf })) : redirect(res, '/setup');
  }

  // ---- Sign in / out ----
  if (p === '/login') {
    if (!post) return html(res, views.loginPage({ csrf }));
    const f = await form();
    if (util.rateLimited(ip)) return html(res, views.loginPage({ csrf, error: 'Too many tries. Wait five minutes and try again.' }), 429);
    if (!util.scryptVerify(f.password || '', s.admin)) {
      util.noteFailure(ip);
      return html(res, views.loginPage({ csrf, error: 'That password isn\'t right.' }), 401);
    }
    util.withCookies(res, auth.start());
    return redirect(res, '/');
  }
  if (!auth.signedIn(req)) {
    if (p.startsWith('/api/')) return json(res, { error: 'Please sign in again.' }, 401);
    return redirect(res, '/login');
  }
  if (p === '/logout' && post) {
    await form();
    util.withCookies(res, auth.end(req));
    return redirect(res, '/login');
  }
  if (p === '/setup') return redirect(res, '/');

  const done = DONE[url.searchParams.get('done')] || '';
  const common = () => ({ csrf, settings: s.settings, svc: dhcp.status(), files: bootfiles.status() });

  // ---- Boot menu (list of images) ----
  if (p === '/' && !post) {
    return html(res, views.imagesPage({ ...common(), imgs: images.list(), flashMsg: done, flashKind: 'ok' }));
  }
  if (p === '/scan' && post) {
    await form();
    images.scan();
    return redirect(res, '/?done=scanned');
  }

  // ---- One image ----
  let m = /^\/image\/([a-z0-9-]+)(\/delete|\/prepare)?$/.exec(p);
  if (m) {
    const img = images.get(m[1]);
    if (!img) return html(res, views.imagesPage({ ...common(), imgs: images.list(), flashMsg: 'That image no longer exists.', flashKind: 'warn' }), 404);
    if (post && m[2] === '/delete') { await form(); images.remove(img.id); return redirect(res, '/?done=deleted'); }
    if (post && m[2] === '/prepare') { await form(); images.cancel(img.id); images.enqueue(img.id); return redirect(res, `/image/${img.id}?done=queued`); }
    // The commands this image runs, shown for the curious.
    const script = img.status === 'ready' ? ipxe.menuScript(`http://${config.SERVER_IP}:${config.WEB_PORT}`).split('\n\n').find((b) => b.startsWith(`:img-${img.id}\n`)) : '';
    if (post) {
      const f = await form();
      try {
        images.setOptions(img.id, { name: f.name, inMenu: f.inMenu === '1', method: f.method, args: f.args });
        store.update((st) => {
          if (f.isDefault === '1') st.settings.defaultEntry = img.id;                       // make it the default…
          else if (st.settings.defaultEntry === img.id) st.settings.defaultEntry = 'local';  // …or stop it being one
        });
      } catch (e) {
        return html(res, views.imagePage({ csrf, img, settings: s.settings, script, flashMsg: e.message, flashKind: 'error' }), 400);
      }
      return redirect(res, `/image/${img.id}?done=saved`);
    }
    return html(res, views.imagePage({ csrf, img, settings: s.settings, script, flashMsg: done, flashKind: 'ok' }));
  }

  // ---- Add an image ----
  if (p === '/add' && !post) return html(res, views.addPage({ csrf, free: download.freeSpace(images.ISO_DIR) }));
  if (p === '/add/url' && post) {
    const f = await form();
    try {
      images.startDownload(String(f.url || '').trim(), String(f.name || '').trim());
    } catch (e) {
      return html(res, views.addPage({ csrf, free: download.freeSpace(images.ISO_DIR), flashMsg: e.message, flashKind: 'error' }), 400);
    }
    return redirect(res, '/?done=downloading');
  }
  // Upload: the browser sends the raw file as the body of a PUT request.
  if (p === '/api/upload' && req.method === 'PUT') {
    if (!auth.csrfOk(req, req.headers['x-csrf'])) return json(res, { error: 'This page has expired. Reload it and try again.' }, 403);
    try {
      const img = await images.receiveUpload(req, url.searchParams.get('name'));
      return json(res, { ok: true, id: img.id });
    } catch (e) {
      return json(res, { error: e.message }, 400);
    }
  }
  // Status of every image, for the live progress bars.
  if (p === '/api/images' && !post) {
    return json(res, { images: images.list().map((i) => ({ id: i.id, status: i.status, progress: i.progress, error: i.error })) });
  }
  m = /^\/api\/image\/([a-z0-9-]+)\/cancel$/.exec(p);
  if (m && post) {
    if (!auth.csrfOk(req, req.headers['x-csrf'])) return json(res, { error: 'Expired' }, 403);
    images.cancel(m[1]);
    return json(res, { ok: true });
  }

  // ---- Settings ----
  if (p === '/settings' && !post) {
    return html(res, views.settingsPage({ ...common(), imgs: images.list(), hasWinPw: Boolean(store.readWinPassword()), flashMsg: done, flashKind: 'ok' }));
  }
  if (p === '/settings/menu' && post) {
    const f = await form();
    store.update((st) => {
      st.settings.menuTitle = ipxe.label(f.menuTitle || config.APP_NAME).trim().slice(0, 50) || config.APP_NAME;
      st.settings.timeout = Math.min(3600, Math.max(0, parseInt(f.timeout, 10) || 0));
      st.settings.defaultEntry = f.defaultEntry === 'local' || images.get(f.defaultEntry) ? f.defaultEntry : 'local';
      st.settings.netbootxyz = f.netbootxyz === '1';
    });
    return redirect(res, '/settings?done=saved');
  }
  if (p === '/settings/windows' && post) {
    const f = await form();
    const share = String(f.winShare || '').trim().replace(/\//g, '\\');
    const user = String(f.winUser || '').trim();
    const pw = String(f.winPassword || '');
    // These values go into a batch file, so quotes and line breaks aren't allowed.
    const bad = [share, user, pw].some((v) => /["\r\n]/.test(v));
    const shareOk = !share || /^\\\\[^\\]+\\[^\\]+/.test(share);
    if (bad || !shareOk) {
      return html(res, views.settingsPage({ ...common(), imgs: images.list(), hasWinPw: Boolean(store.readWinPassword()),
        flashMsg: bad ? 'Quotes and line breaks can\'t be used here.' : 'The shared folder should look like \\\\server\\share.', flashKind: 'error' }), 400);
    }
    store.update((st) => { st.settings.winShare = share; st.settings.winUser = user; });
    if (pw) store.writeWinPassword(pw);
    else if (f.forgetPw === '1') store.writeWinPassword('');
    return redirect(res, '/settings?done=saved');
  }
  if (p === '/settings/bootfiles' && post) {
    await form();
    const problems = await bootfiles.ensure({ force: true });
    if (problems.length) {
      return html(res, views.settingsPage({ ...common(), imgs: images.list(), hasWinPw: Boolean(store.readWinPassword()), flashMsg: problems.join(' · '), flashKind: 'error' }), 502);
    }
    return redirect(res, '/settings?done=bootfiles');
  }

  // ---- Activity and help ----
  if (p === '/activity') return html(res, views.activityPage({ csrf, log: s.log, svc: dhcp.status() }));
  if (p === '/help') return html(res, views.helpPage({ csrf }));

  return send(res, 404, 'Not found\n', { 'Content-Type': 'text/plain' });
}

// ---------- The server ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = util.clientIp(req);
  try {
    if (url.pathname === '/health') return send(res, 200, 'ok\n', { 'Content-Type': 'text/plain' });
    if (STATIC[url.pathname] && req.method === 'GET') {
      return send(res, 200, fs.readFileSync(path.join(PUBLIC, url.pathname)), { 'Content-Type': STATIC[url.pathname], 'Cache-Control': 'no-cache' });
    }
    if (bootRoutes(req, res, url, ip)) return;
    await adminRoutes(req, res, url, ip);
  } catch (e) {
    // Errors with a status (bad form, expired page) are shown simply; others are logged.
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, `<p>${esc(e.message || 'Something went wrong.')}</p><p><a href="javascript:history.back()">Go back</a></p>`, { 'Content-Type': 'text/html; charset=utf-8' });
    else res.destroy();
  }
});
// Large uploads can take a long time: no request time limit.
server.requestTimeout = 0;
server.headersTimeout = 60e3;

// ---------- Start-up ----------

store.load();
images.startup();                                    // resume work, scan the isos folder
dhcp.start();                                        // the network-boot service
bootfiles.ensure().catch((e) => console.error('boot files:', e.message)); // first-start downloads
server.listen(config.WEB_PORT, () => {
  console.log(`${config.APP_NAME} on http://${config.SERVER_IP}:${config.WEB_PORT} (network card ${config.INTERFACE}, ${config.DHCP_MODE} mode)`);
});

// Stop cleanly (Docker sends SIGTERM): stop dnsmasq and save.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    dhcp.stop();
    store.save();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

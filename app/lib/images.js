'use strict';
// ============================================================================
// images.js — the library of ISO images.
//
//   /library/isos/<file>.iso   the images themselves (upload them in the web
//                              page, download them from a URL, or just copy
//                              them into this folder over the network)
//   /library/trees/<id>/       files taken out of an image for network booting
//
// Every image goes through: arriving (uploading/downloading) → queued →
// preparing (list its files, work out how to boot it, extract what's needed)
// → ready. Preparing runs one image at a time, to go easy on small servers.
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');
const sevenzip = require('./sevenzip');
const { detect } = require('./detect');
const download = require('./download');

const ISO_DIR = path.join(config.LIBRARY_DIR, 'isos');   // where images live
const TREE_DIR = path.join(config.LIBRARY_DIR, 'trees'); // where extracted files go
fs.mkdirSync(ISO_DIR, { recursive: true });
fs.mkdirSync(TREE_DIR, { recursive: true });

const jobs = new Map();  // id → AbortController for the running upload/download/prepare
const queue = [];        // ids waiting to be prepared
let working = false;     // true while an image is being prepared

// ---------- Looking things up ----------

// All images, sorted by name.
function list() {
  return Object.values(store.load().images).sort((a, b) => a.name.localeCompare(b.name));
}
// One image by id (or undefined).
function get(id) {
  return store.load().images[id];
}
// Full path of an image's ISO file.
function isoPath(img) {
  return path.join(ISO_DIR, img.file);
}
// Folder of an image's extracted files.
function treePath(id) {
  return path.join(TREE_DIR, id);
}

// A friendly display name from a file name: "ubuntu-24.04.1-desktop-amd64.iso" → "ubuntu 24.04.1 desktop amd64".
function niceName(file) {
  return file.replace(/\.iso$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}
// A safe file name for a new ISO: no folders, only ordinary characters, ending in ".iso".
function safeFileName(name) {
  let base = path.basename(String(name || '')).replace(/[^A-Za-z0-9._ ()+-]/g, '_').replace(/^\.+/, '').slice(0, 150);
  if (!base) throw new Error('Please give the image a file name.');
  if (!/\.iso$/i.test(base)) base += '.iso';
  return base;
}
// A short id like "ubuntu-24-04-1-desktop-3fa2" (letters, digits and dashes only).
function newId(file) {
  const slug = file.toLowerCase().replace(/\.iso$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
  return `${slug}-${crypto.randomBytes(2).toString('hex')}`;
}

// ---------- Changing the list ----------

// Add a new image record and return it.
function register(file, extra = {}) {
  const img = {
    id: newId(file),        // stable id used in URLs and the boot menu
    name: niceName(file),   // what the boot menu shows (editable)
    file,                   // the ISO's file name in isos/
    size: 0,                // bytes
    sha256: '',             // checksum, when known (uploads and downloads)
    added: new Date().toISOString(),
    source: 'folder',       // 'upload', 'url' or 'folder'
    status: 'queued',       // see the top of this file
    progress: 0,            // percent, for the current step
    error: '',              // what went wrong, if anything
    inMenu: true,           // show in the boot menu
    method: 'auto',         // 'auto' (the detected way), 'sanboot' or 'memdisk'
    args: null,             // custom kernel options (null = the detected ones)
    ...extra,
  };
  store.update((s) => { s.images[img.id] = img; });
  return img;
}
// Change fields of an image record and save.
function patch(id, fields) {
  store.update((s) => { if (s.images[id]) Object.assign(s.images[id], fields); });
}
// Is a file name already used?
function fileTaken(file) {
  return fs.existsSync(path.join(ISO_DIR, file)) || fs.existsSync(path.join(ISO_DIR, file + '.part'))
    || list().some((i) => i.file.toLowerCase() === file.toLowerCase());
}

// Receive an upload from the browser (the request body is the raw file).
async function receiveUpload(req, name) {
  const file = safeFileName(name);
  if (fileTaken(file)) throw new Error(`There is already an image called ${file}.`);
  const total = Number(req.headers['content-length']) || 0;               // size the browser announced
  const free = download.freeSpace(ISO_DIR);
  if (total && total > free - 512e6) throw new Error('Not enough free disk space for this file.'); // keep 512 MB spare
  const img = register(file, { source: 'upload', status: 'uploading', size: total });
  const ctl = new AbortController();
  jobs.set(img.id, ctl);
  req.on('aborted', () => ctl.abort());                                     // browser closed or cancelled
  try {
    const r = await download.saveStream(req, isoPath(img), {
      signal: ctl.signal,
      maxBytes: free - 512e6,
      onProgress: (n) => { img.progress = total ? Math.floor((n / total) * 100) : 0; },
    });
    patch(img.id, { size: r.size, sha256: r.sha256, status: 'queued', progress: 0 });
    store.logEvent(`Uploaded ${file} (${(r.size / 1e9).toFixed(2)} GB).`);
    enqueue(img.id);
    return get(img.id);
  } catch (e) {
    forget(img.id);                                                          // nothing usable arrived
    throw e;
  } finally {
    jobs.delete(img.id);
  }
}

// Start downloading an image from a web address (returns at once; runs in the background).
function startDownload(url, name) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Use an http:// or https:// address.');
  const file = safeFileName(name || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'download.iso'));
  if (fileTaken(file)) throw new Error(`There is already an image called ${file}.`);
  const img = register(file, { source: 'url', url, status: 'downloading' });
  const ctl = new AbortController();
  jobs.set(img.id, ctl);
  let total = 0;
  download.fromUrl(url, isoPath(img), {
    signal: ctl.signal,
    maxBytes: download.freeSpace(ISO_DIR) - 512e6,
    onStart: (t) => { total = t; img.size = t; },
    onProgress: (n) => { img.progress = total ? Math.floor((n / total) * 100) : 0; img.size = Math.max(total, n); },
  }).then((r) => {
    patch(img.id, { size: r.size, sha256: r.sha256, status: 'queued', progress: 0 });
    store.logEvent(`Downloaded ${file} from ${new URL(url).host}.`);
    enqueue(img.id);
  }).catch((e) => {
    if (ctl.signal.aborted) return forget(img.id);                          // cancelled: just remove it
    patch(img.id, { status: 'error', error: `Download failed: ${e.message}` });
    store.logEvent(`Download of ${file} failed: ${e.message}`, 'error');
  }).finally(() => jobs.delete(img.id));
  return img;
}

// Look in the isos folder for images copied there directly, and notice removed ones.
function scan() {
  const files = fs.readdirSync(ISO_DIR).filter((f) => /\.iso$/i.test(f) && !f.startsWith('.'));
  const known = new Map(list().map((i) => [i.file, i]));
  const added = [];
  for (const f of files) {
    const img = known.get(f);
    if (!img) {                                                              // new file
      const size = fs.statSync(path.join(ISO_DIR, f)).size;
      added.push(register(f, { size }));
    } else if (img.status === 'missing') {                                   // came back
      patch(img.id, { status: 'queued', error: '' });
      enqueue(img.id);
    }
  }
  for (const img of list()) {                                                // gone from the folder?
    if (['ready', 'error', 'queued'].includes(img.status) && !files.includes(img.file)) {
      patch(img.id, { status: 'missing', error: 'The ISO file is no longer in the isos folder.' });
    }
  }
  added.forEach((img) => { store.logEvent(`Found ${img.file} in the isos folder.`); enqueue(img.id); });
  return added.length;
}

// Remove an image: stop any work on it, delete its ISO and extracted files.
function remove(id) {
  const img = get(id);
  if (!img) return;
  cancel(id);
  fs.rmSync(isoPath(img), { force: true });
  fs.rmSync(isoPath(img) + '.part', { force: true });
  forget(id);
  store.logEvent(`Deleted ${img.file}.`);
}
// Drop the record and extracted files (but not the ISO).
function forget(id) {
  fs.rmSync(treePath(id), { recursive: true, force: true });
  store.update((s) => { delete s.images[id]; });
  const q = queue.indexOf(id);
  if (q >= 0) queue.splice(q, 1);
}
// Stop an upload, download or preparation in progress.
function cancel(id) {
  const ctl = jobs.get(id);
  if (ctl) ctl.abort();
}

// Change what the menu shows and how the image starts.
function setOptions(id, { name, inMenu, method, args }) {
  const img = get(id);
  if (!img) throw new Error('No such image.');
  const fields = {};
  if (name !== undefined) fields.name = String(name).replace(/[\r\n]/g, ' ').trim().slice(0, 80) || img.name;
  if (inMenu !== undefined) fields.inMenu = Boolean(inMenu);
  if (method !== undefined) {
    if (!['auto', 'sanboot', 'memdisk'].includes(method)) throw new Error('Unknown start method.');
    fields.method = method;
  }
  if (args !== undefined) {
    // Kernel options: one line, printable characters only (they go into the boot script).
    const clean = String(args).replace(/[\r\n]/g, ' ').trim();
    if (/[^\x20-\x7e]/.test(clean)) throw new Error('Kernel options may only use plain characters.');
    fields.args = clean === '' || (img.boot && clean === img.boot.args) ? null : clean.slice(0, 1000);
  }
  patch(id, fields);
}

// ---------- Preparing ----------

// Put an image in line to be prepared, and start working if idle.
function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);
  patch(id, { status: 'queued', progress: 0 });
  setImmediate(work);
}
// Prepare queued images one at a time.
async function work() {
  if (working) return;
  working = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      if (get(id)) await prepare(id);
    }
  } finally {
    working = false;
  }
}
// List an image's files, decide how to boot it, and extract what that needs.
async function prepare(id) {
  const img = get(id);
  const ctl = new AbortController();
  jobs.set(id, ctl);
  patch(id, { status: 'preparing', progress: 0, error: '' });
  try {
    const iso = isoPath(img);
    if (!fs.existsSync(iso)) throw new Error('The ISO file is missing.');
    const size = fs.statSync(iso).size;
    const listing = await sevenzip.list(iso);                                // what's inside
    const paths = listing.files.map((f) => f.path);
    const plan = detect(paths);                                              // how to boot it
    // How much needs extracting, and is there room?
    const need = plan.extract === 'all'
      ? listing.files.reduce((n, f) => n + f.size, 0)
      : listing.files.filter((f) => plan.extract.includes(f.path)).reduce((n, f) => n + f.size, 0);
    if (need > download.freeSpace(TREE_DIR) - 256e6) throw new Error(`Needs ${(need / 1e9).toFixed(1)} GB of free space to prepare.`);
    // Start from a clean folder, then extract.
    fs.rmSync(treePath(id), { recursive: true, force: true });
    await sevenzip.extract(iso, listing.type, plan.extract, treePath(id), {
      signal: ctl.signal,
      onProgress: (p) => { img.progress = p; },
    });
    patch(id, {
      status: 'ready', progress: 100, size, fsType: listing.type,
      kind: plan.kind, label: plan.label, note: plan.note, boot: plan.boot,
      fileCount: paths.length, extractedBytes: need,
    });
    store.logEvent(`${img.name} is ready (${plan.label}).`, 'ok');
  } catch (e) {
    if (!get(id)) return;                                                     // deleted meanwhile
    patch(id, { status: 'error', error: e.message });
    store.logEvent(`Couldn't prepare ${img.name}: ${e.message}`, 'error');
  } finally {
    jobs.delete(id);
  }
}

// ---------- Serving extracted files ----------

// Find a file inside an image's extracted folder, ignoring upper/lower case
// (Windows ISOs mix "Boot/BCD" and "boot/bcd"). Returns a full path or null.
// Never leaves the image's folder: "..", empty and hidden segments are refused.
function resolveFile(id, rel) {
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  let cur = treePath(id);
  for (const seg of String(rel).split('/').filter(Boolean)) {
    if (seg === '.' || seg === '..' || seg.startsWith('.')) return null;
    const exact = path.join(cur, seg);
    if (fs.existsSync(exact)) { cur = exact; continue; }
    let match = null;
    try { match = fs.readdirSync(cur).find((n) => n.toLowerCase() === seg.toLowerCase()); } catch { return null; }
    if (!match) return null;
    cur = path.join(cur, match);
  }
  try { return fs.statSync(cur).isFile() ? cur : null; } catch { return null; }
}

// ---------- Start-up ----------

// After a restart: uploads/downloads that were cut off can't resume, and
// interrupted preparation starts again. Then look for new files.
function startup() {
  for (const img of list()) {
    if (img.status === 'uploading' || img.status === 'downloading') {
      fs.rmSync(isoPath(img) + '.part', { force: true });
      if (img.source === 'url' && img.url) { forget(img.id); startDownload(img.url, img.file); } // try the download again
      else forget(img.id);                                                     // an upload must be sent again
    } else if (img.status === 'queued' || img.status === 'preparing') {
      enqueue(img.id);
    }
  }
  scan();
  setInterval(() => { try { scan(); } catch (e) { console.error('scan:', e.message); } }, 60e3).unref(); // every minute
}

module.exports = {
  ISO_DIR, TREE_DIR, list, get, isoPath, treePath, receiveUpload, startDownload, scan, remove, cancel,
  setOptions, enqueue, resolveFile, startup, safeFileName,
};

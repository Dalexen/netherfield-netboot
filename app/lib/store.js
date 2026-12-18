'use strict';
// ============================================================================
// store.js — NetBoot's settings and image list, kept in one JSON file
// (/data/netherfield.json). Written safely: temp file, then rename.
// ============================================================================
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.DATA_DIR, 'netherfield.json'); // the settings file
let state = null;                                            // loaded once, kept in memory

// A brand-new install.
function defaults() {
  return {
    admin: null,           // { salt, hash } of the admin password
    images: {},            // id → image record (see images.js)
    settings: {
      menuTitle: config.APP_NAME,  // heading of the boot menu
      timeout: 20,                 // seconds before the default entry starts (0 = wait for a choice)
      defaultEntry: 'local',       // an image id, or "local" = carry on to the hard drive
      netbootxyz: true,            // offer the netboot.xyz internet menu as an extra entry
      winShare: '',                // Windows installs: \\server\share that holds the "trees" folder
      winUser: '',                 // …the user name for that share (password is typed at boot, or saved separately)
    },
    log: [],               // recent activity (newest first)
  };
}

// Load once, merging in any settings added in newer versions.
function load() {
  if (state) return state;
  const d = defaults();
  try {
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    state = { ...d, ...saved, settings: { ...d.settings, ...(saved.settings || {}) } };
    // Version 1.0 used the codename as the boot menu's title; show the plain name instead.
    if (state.settings.menuTitle === 'Netherfield NetBoot') state.settings.menuTitle = config.APP_NAME;
  } catch {
    state = d; // no file yet (first start) or unreadable
  }
  return state;
}
// Save to disk (temp file + rename, so a crash never leaves half a file).
function save() {
  load();
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
  fs.renameSync(FILE + '.tmp', FILE);
}
// Change and save in one go: store.update(s => { s.settings.timeout = 5; }).
function update(fn) {
  load();
  fn(state);
  save();
  return state;
}

// Remember a line of activity (the newest 300 are kept). Saved every few
// seconds rather than on every line, because booting makes lots of them.
let dirty = false;
function logEvent(text, kind = 'info') {
  load();
  state.log.unshift({ at: new Date().toISOString(), text, kind });
  state.log = state.log.slice(0, 300);
  dirty = true;
}
setInterval(() => { if (dirty) { dirty = false; save(); } }, 5000).unref(); // .unref(): don't keep Node alive just for this

// The Windows-share password (optional) lives in its own owner-only file.
const SECRET = path.join(config.DATA_DIR, '.win-share-password');
function readWinPassword() { try { return fs.readFileSync(SECRET, 'utf8'); } catch { return ''; } }
function writeWinPassword(v) {
  if (!v) { fs.rmSync(SECRET, { force: true }); return; } // blank = forget it
  fs.writeFileSync(SECRET, v, { mode: 0o600 });
}

module.exports = { load, save, update, logEvent, readWinPassword, writeWinPassword };

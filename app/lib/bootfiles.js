'use strict';
// ============================================================================
// bootfiles.js — fetches the small programs that network booting needs.
// They aren't included in this repository (they're separate open-source
// projects under the GPL); the server downloads them from their official
// sites the first time it starts, and again when you press "Update".
//
//   undionly.kpxe  iPXE for older (BIOS / "legacy") computers   } sent by TFTP
//   snponly.efi    iPXE for UEFI computers (64-bit)             } to the computer
//   wimboot        starts Windows installers                    } sent over HTTP
//   memdisk        loads small disc images into memory (BIOS)   } from iPXE
// ============================================================================
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');
const download = require('./download');

const TFTP_DIR = path.join(config.DATA_DIR, 'tftp'); // served by dnsmasq's TFTP server
const BOOT_DIR = path.join(config.DATA_DIR, 'boot'); // served by our HTTP server
fs.mkdirSync(TFTP_DIR, { recursive: true });
fs.mkdirSync(BOOT_DIR, { recursive: true });

// Every program: where it goes, where it comes from, and whether we can't do without it.
const FILES = [
  { name: 'undionly.kpxe', dir: TFTP_DIR, url: `${config.IPXE_BASE}/undionly.kpxe`, needed: true },
  // The UEFI builds live in a folder named for the processor type (64-bit PCs).
  { name: 'snponly.efi', dir: TFTP_DIR, url: `${config.IPXE_BASE}/x86_64-efi/snponly.efi`, needed: true },
  { name: 'ipxe.efi', dir: TFTP_DIR, url: `${config.IPXE_BASE}/x86_64-efi/ipxe.efi`, needed: false },
  { name: 'wimboot', dir: BOOT_DIR, url: config.WIMBOOT_URL, needed: false },
];
// Where Linux packages put memdisk (part of SYSLINUX); copied if present.
const MEMDISK_SOURCES = ['/usr/share/syslinux/memdisk', '/usr/lib/syslinux/memdisk', '/usr/lib/syslinux/bios/memdisk'];

// What each file's state is, for the Settings page.
function status() {
  const rows = FILES.map((f) => {
    const p = path.join(f.dir, f.name);
    const st = fs.existsSync(p) ? fs.statSync(p) : null;
    return { name: f.name, needed: f.needed, ok: Boolean(st && st.size > 0), size: st ? st.size : 0, date: st ? st.mtime.toISOString() : '' };
  });
  const md = path.join(BOOT_DIR, 'memdisk');
  rows.push({ name: 'memdisk', needed: false, ok: fs.existsSync(md), size: fs.existsSync(md) ? fs.statSync(md).size : 0, date: '' });
  return rows;
}

// Download anything missing (or everything, with force). Returns a list of problems.
async function ensure({ force = false } = {}) {
  const problems = [];
  for (const f of FILES) {
    const dest = path.join(f.dir, f.name);
    if (!force && fs.existsSync(dest) && fs.statSync(dest).size > 0) continue; // already here
    try {
      await download.fromUrl(f.url, dest, { maxBytes: 50e6 });               // these are all small
      fs.chmodSync(dest, 0o644);                                              // readable by dnsmasq's user
      store.logEvent(`Downloaded ${f.name}.`);
    } catch (e) {
      problems.push(`${f.name}: ${e.message}`);
      store.logEvent(`Couldn't download ${f.name}: ${e.message}`, f.needed ? 'error' : 'warn');
    }
  }
  // memdisk: copy from the system package if it's installed (it's optional).
  const src = MEMDISK_SOURCES.find((p) => fs.existsSync(p));
  if (src) fs.copyFileSync(src, path.join(BOOT_DIR, 'memdisk'));
  return problems;
}

// Full path of a file in BOOT_DIR (wimboot, memdisk), or null if it isn't there.
function bootFile(name) {
  if (!['wimboot', 'memdisk'].includes(name)) return null;
  const p = path.join(BOOT_DIR, name);
  return fs.existsSync(p) ? p : null;
}

module.exports = { TFTP_DIR, BOOT_DIR, status, ensure, bootFile };

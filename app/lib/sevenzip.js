'use strict';
// ============================================================================
// sevenzip.js — reads ISO images with the 7-Zip command-line program:
// listing the files inside, and extracting some or all of them.
//
// Windows ISOs keep their files in a UDF file system (the ISO 9660 part only
// holds a README), while Linux ISOs use ISO 9660. We try UDF first, then
// ISO 9660, and keep whichever shows more files.
// ============================================================================
const { spawn, spawnSync } = require('child_process'); // run 7-Zip
const fs = require('fs');
const path = require('path');

// The 7-Zip program's name differs between packages ("7zz" upstream, "7z" in many distros).
const BIN = ['7zz', '7z', '7za'].find((b) => spawnSync(b, ['i'], { stdio: 'ignore' }).status === 0) || null;

// Run 7-Zip; resolves with stdout. onLine(line) sees output lines as they arrive (for progress).
function run(args, { onLine, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!BIN) return reject(new Error('7-Zip is not installed on the server.'));
    const child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';      // everything printed (for listings)
    let err = '';      // error messages
    let partial = '';  // an unfinished line of output
    // Stop 7-Zip if the job is cancelled.
    if (signal) signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    child.stdout.on('data', (d) => {
      const text = d.toString();
      out += text;
      if (out.length > 64 * 1024 * 1024) child.kill('SIGTERM'); // runaway output guard
      if (onLine) {
        // Progress lines end in "\r" or "\b" rather than "\n"; split on all of them.
        const parts = (partial + text).split(/[\r\n\b]+/);
        partial = parts.pop();
        parts.forEach((l) => l.trim() && onLine(l.trim()));
      }
    });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (signal && signal.aborted) return reject(new Error('Cancelled'));
      // 7-Zip exit codes: 0 = OK, 1 = warnings (still usable), 2+ = error.
      if (code === 0 || code === 1) resolve(out);
      else reject(new Error((err || out).trim().split('\n').slice(-3).join(' ') || `7-Zip failed (${code})`));
    });
  });
}

// Parse "7z l -slt" output into [{ path, size, dir }].
function parseListing(text) {
  const items = [];
  // The technical listing is blocks of "Key = Value" lines separated by blank lines.
  for (const block of text.split(/\n\s*\n/)) {
    const get = (k) => { const m = block.match(new RegExp(`^${k} = (.*)$`, 'm')); return m ? m[1].trim() : ''; };
    const p = get('Path');
    if (!p || !/^(Size|Folder|Attributes) = /m.test(block)) continue; // header blocks have no Size/Folder
    const dir = get('Folder') === '+' || /^D/.test(get('Attributes'));
    items.push({ path: p.replace(/\\/g, '/'), size: Number(get('Size')) || 0, dir });
  }
  return items;
}

// List the files in an ISO. Returns { type: 'udf'|'iso', files: [{path,size}] }.
async function list(isoPath) {
  let best = { type: 'iso', files: [] };
  for (const type of ['udf', 'iso']) {
    try {
      const out = await run(['l', '-slt', `-t${type}`, isoPath]);
      const files = parseListing(out).filter((i) => !i.dir && !i.path.startsWith('[')); // skip folders and "[BOOT]" entries
      if (files.length > best.files.length) best = { type, files };
    } catch { /* that file system isn't in this ISO */ }
  }
  if (!best.files.length) throw new Error('This doesn\'t look like a readable ISO image.');
  return best;
}

// Extract `which` ('all' or an array of paths) from the ISO into `dest`.
// onProgress(percent) is called as 7-Zip reports progress.
async function extract(isoPath, type, which, dest, { onProgress, signal } = {}) {
  fs.mkdirSync(dest, { recursive: true });
  const args = ['x', `-t${type}`, isoPath, `-o${dest}`, '-y', '-bsp1', '-bb0'];
  // A list of particular files goes in a list file (avoids very long command lines).
  let listFile = null;
  if (which !== 'all') {
    if (!which.length) return;                     // nothing to extract
    listFile = path.join(dest, '.extract-list');
    fs.writeFileSync(listFile, which.join('\n') + '\n');
    args.push(`@${listFile}`);                    // "@file": extract the paths listed in it
  }
  try {
    await run(args, {
      signal,
      // Progress lines look like " 42% 13 - sources/install.wim".
      onLine: (l) => { const m = l.match(/^(\d{1,3})%/); if (m && onProgress) onProgress(Number(m[1])); },
    });
  } finally {
    if (listFile) fs.rmSync(listFile, { force: true });
  }
}

module.exports = { available: () => Boolean(BIN), list, extract, parseListing };

'use strict';
// ============================================================================
// download.js — saves a stream (an upload from the browser, or a file from
// the internet) to disk safely: into "name.part" first, renamed only when it
// is complete, with progress reports and an optional SHA-256 checksum.
// ============================================================================
const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

// Copy `source` (a readable stream) to `dest`. onProgress(bytesSoFar) is called
// at most twice a second. Resolves with { size, sha256 }.
async function saveStream(source, dest, { onProgress, signal, maxBytes = Infinity } = {}) {
  const part = dest + '.part';                       // temporary name while writing
  const hash = crypto.createHash('sha256');          // checksum, computed as data passes
  let size = 0;                                      // bytes so far
  let last = 0;                                      // when progress was last reported
  // A pass-through step that counts, hashes and reports progress.
  async function* count(src) {
    for await (const chunk of src) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('Not enough free disk space for this file.');
      hash.update(chunk);
      if (onProgress && Date.now() - last > 500) { last = Date.now(); onProgress(size); }
      yield chunk;
    }
  }
  try {
    await pipeline(source, count, fs.createWriteStream(part), { signal });
  } catch (e) {
    fs.rmSync(part, { force: true });                // never leave half a file behind
    throw e;
  }
  fs.renameSync(part, dest);                         // complete: give it its real name
  if (onProgress) onProgress(size);
  return { size, sha256: hash.digest('hex') };
}

// Download `url` to `dest`. onStart(totalBytes or 0) is called once the server answers.
async function fromUrl(url, dest, { onStart, onProgress, signal, maxBytes } = {}) {
  // Only plain web addresses: no file://, ftp:// or other schemes.
  if (!/^https?:\/\//i.test(url)) throw new Error('Use an http:// or https:// address.');
  const res = await fetch(url, { redirect: 'follow', signal, headers: { 'User-Agent': 'NetherfieldNetBoot/1.0' } });
  if (!res.ok || !res.body) throw new Error(`The server answered ${res.status} ${res.statusText}.`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (total && maxBytes && total > maxBytes) throw new Error('Not enough free disk space for this file.');
  if (onStart) onStart(total);
  return saveStream(Readable.fromWeb(res.body), dest, { onProgress, signal, maxBytes });
}

// Free bytes on the disk that holds `dir`.
function freeSpace(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize; // blocks available to us × block size
  } catch {
    return Infinity;           // can't tell: don't block
  }
}

module.exports = { saveStream, fromUrl, freeSpace };

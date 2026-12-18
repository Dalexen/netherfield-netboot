/* ===========================================================================
   app.js — the small amount of JavaScript the NetBoot pages use:
   "are you sure?" prompts, uploading an ISO with a progress bar, and
   live progress for images that are uploading, downloading or preparing.
   =========================================================================== */
(function () {
  'use strict';
  const app = document.querySelector('.cl-app');
  const csrf = app ? app.dataset.csrf : '';   // the page's anti-forgery token

  // Forms with data-confirm ask first.
  for (const f of document.querySelectorAll('form[data-confirm]')) {
    f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
  }

  // "1.2 GB" / "340 MB"
  function size(n) {
    if (n < 1e6) return Math.max(1, Math.round(n / 1e3)) + ' KB';
    if (n < 1e9) return Math.round(n / 1e6) + ' MB';
    return (n / 1e9).toFixed(2) + ' GB';
  }

  // ---------- Uploading (Add an image page) ----------
  const drop = document.getElementById('drop');
  const input = document.getElementById('isoFile');
  if (drop && input) {
    const state = document.getElementById('uploadState');
    const bar = document.getElementById('uploadBar');
    const text = document.getElementById('uploadText');
    const cancel = document.getElementById('uploadCancel');
    let xhr = null;      // the upload in progress
    let leaving = false; // true once the upload finished and we move on

    // Send one file. XMLHttpRequest (rather than fetch) reports upload progress.
    function upload(file) {
      if (!/\.iso$/i.test(file.name)) { alert('Please choose an .iso file.'); return; }
      drop.hidden = true;
      state.hidden = false;
      document.getElementById('uploadName').textContent = file.name;
      const started = Date.now();
      xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api/upload?name=' + encodeURIComponent(file.name));
      xhr.setRequestHeader('X-CSRF', csrf);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const pct = Math.floor((e.loaded / e.total) * 100);
        const secs = (Date.now() - started) / 1000;
        const rate = e.loaded / Math.max(secs, 1);                 // bytes per second
        const left = Math.round((e.total - e.loaded) / Math.max(rate, 1));
        bar.style.width = pct + '%';
        text.textContent = `${size(e.loaded)} of ${size(e.total)} (${pct}%) · ${size(rate)}/s · about ${left > 90 ? Math.round(left / 60) + ' min' : left + ' s'} left`;
      };
      xhr.onload = () => {
        let res = {};
        try { res = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status === 200 && res.ok) {
          leaving = true;
          text.textContent = 'Uploaded. Preparing it for the boot menu…';
          location.href = '/image/' + encodeURIComponent(res.id);
        } else {
          fail(res.error || `Upload failed (${xhr.status}).`);
        }
      };
      xhr.onerror = () => fail('The connection to the server was lost.');
      xhr.onabort = () => fail('Upload cancelled.');
      xhr.send(file);
    }
    function fail(msg) {
      xhr = null;
      text.textContent = msg;
      bar.style.width = '0';
      cancel.textContent = 'Try another file';
    }
    cancel.addEventListener('click', () => {
      if (xhr) { xhr.abort(); return; }
      state.hidden = true;        // after a failure: back to the drop zone
      drop.hidden = false;
      cancel.textContent = 'Cancel';
    });
    // Warn before closing the page mid-upload.
    window.addEventListener('beforeunload', (e) => { if (xhr && !leaving) { e.preventDefault(); e.returnValue = ''; } });

    input.addEventListener('change', () => { if (input.files[0]) upload(input.files[0]); });
    // Drag and drop.
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]);
    });
  }

  // ---------- Live progress on the Boot menu page ----------
  const rows = document.querySelectorAll('tr[data-id]');
  const busy = (s) => ['uploading', 'downloading', 'preparing', 'queued'].includes(s);
  if ([...rows].some((r) => busy(r.dataset.status))) {
    const timer = setInterval(async () => {
      let data;
      try { data = await (await fetch('/api/images', { credentials: 'same-origin' })).json(); } catch { return; }
      if (!data.images) return;
      let changed = false;
      for (const img of data.images) {
        const row = document.querySelector(`tr[data-id="${CSS.escape(img.id)}"]`);
        if (!row) { changed = true; continue; }                  // a new image appeared
        if (row.dataset.status !== img.status) { changed = true; continue; }
        const bar = row.querySelector('.cl-progress i');
        const label = row.querySelector('[data-progress]');
        if (bar) bar.style.width = (img.progress || 0) + '%';
        if (label) label.textContent = label.textContent.replace(/\d+%/, (img.progress || 0) + '%');
      }
      if (changed) { clearInterval(timer); location.reload(); }   // a status changed: show the new state
    }, 2000);
  }
})();

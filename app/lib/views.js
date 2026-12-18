'use strict';
// ============================================================================
// views.js — the HTML for every page, built as template strings.
// Everything that came from a person, a file name or an ISO goes through
// esc() so it can't inject HTML. Styling: public/classic.css (the shared
// "Classic Live" theme) and public/style.css (NetBoot-only parts).
// ============================================================================
const { esc, fmtSize } = require('./util');
const icons = require('./icons');
const config = require('./config');

const BRAND = config.APP_NAME;            // "Netherfield NetBoot"
const LOGO = icons.logo('netboot');       // the glossy green disc orb

// Logo + name, with the second word smaller ("Netherfield <small>NetBoot</small>").
function brandHtml() {
  const [first, ...rest] = BRAND.split(' ');
  return `${LOGO}<span>${esc(first)}${rest.length ? ` <small>${esc(rest.join(' '))}</small>` : ''}</span>`;
}

// A whole HTML document.
function page(title, body, { scripts = ['/app.js'] } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - ${esc(BRAND)}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/classic.css">
<link rel="stylesheet" href="/style.css">
</head>
<body>
${body}
${scripts.map((s) => `<script src="${s}"></script>`).join('\n')}
</body>
</html>`;
}

// A coloured notice (kind: info, ok, warn, error); nothing without a message.
function flash(msg, kind = 'info') {
  if (!msg) return '';
  return `<div class="cl-note ${kind === 'info' ? '' : esc(kind)}" role="status">${esc(msg)}</div>`;
}
// "Dec 17, 2026, 3:04 PM"
function fmtTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ---------- Sign-in pages ----------

function authShell(title, inner) {
  return page(title, `
<div class="cl-signin-page">
  <div class="cl-signin-brand">${brandHtml()}</div>
  <div class="cl-signin-card">
    <h1>${esc(title)}</h1>
    <div class="cl-box-body">${inner}</div>
  </div>
  <div class="cl-signin-foot">Install operating systems over your network &middot; ${esc(BRAND)}</div>
</div>`, { scripts: ['/auth.js'] });
}
// First visit: create the admin password.
function setupPage({ csrf, error }) {
  return authShell('Welcome to ' + BRAND, `
<p>Create a password for this page. Anyone who has it can add, change and delete boot images.</p>
${flash(error, 'error')}
<form method="post" action="/setup" autocomplete="off">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <label class="cl-field"><span>Password:</span><input name="password" type="password" autocomplete="new-password" minlength="10" required autofocus></label>
  <label class="cl-field"><span>Retype password:</span><input name="confirm" type="password" autocomplete="new-password" minlength="10" required></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Create</button></p>
</form>`);
}
// Sign in.
function loginPage({ csrf, error }) {
  return authShell('Sign in', `
${flash(error, 'error')}
<form method="post" action="/login">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <label class="cl-field"><span>Password:</span><input name="password" type="password" autocomplete="current-password" required autofocus></label>
  <p><button class="cl-btn cl-btn-primary" type="submit">Sign in</button></p>
</form>`);
}

// ---------- The main layout ----------

// Header, navigation pane and content. `active` highlights the current section.
function shell(title, active, inner, csrf, { toolbar = '' } = {}) {
  const item = (href, id, label, icon) => `<a class="cl-item${active === id ? ' active' : ''}" href="${href}">${icons.svg(icon)}<span class="cl-name">${label}</span></a>`;
  return page(title, `
<div class="cl-app" data-csrf="${esc(csrf)}">
  <header class="cl-header">
    <a class="cl-brand" href="/">${brandHtml()}</a>
    <div class="cl-header-links">
      <a href="/help">Help</a>
      <form method="post" action="/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out</button></form>
    </div>
  </header>
  ${toolbar ? `<div class="cl-toolbar">${toolbar}</div>` : ''}
  <div class="cl-body">
    <nav class="cl-nav">
      <div class="cl-nav-head">NetBoot</div>
      <div class="cl-navlist">
        ${item('/', 'images', 'Boot menu', 'disc')}
        ${item('/add', 'add', 'Add an image', 'upload')}
        ${item('/settings', 'settings', 'Settings', 'settings')}
        ${item('/activity', 'activity', 'Activity', 'server')}
        ${item('/help', 'help', 'How to boot', 'computer')}
      </div>
    </nav>
    <main class="cl-main">${inner}</main>
  </div>
  <footer class="cl-footer"><span>${esc(BRAND)}</span> &middot; <span>Boot server ${esc(config.SERVER_IP)}</span></footer>
</div>`);
}
// A toolbar button that is a link.
const tool = (href, icon, label) => `<a class="cl-tool" href="${href}">${icons.svg(icon)}<span class="cl-label">${label}</span></a>`;
// A toolbar button that posts a small form.
const toolPost = (action, csrf, icon, label) => `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-tool" type="submit">${icons.svg(icon)}<span class="cl-label">${label}</span></button></form>`;

// The status of an image as a pill, or a progress bar while it's busy.
function statusCell(img) {
  const busy = { uploading: 'Uploading', downloading: 'Downloading', preparing: 'Preparing' }[img.status];
  if (busy) {
    return `<div class="nb-busy"><div class="cl-progress${img.status === 'preparing' ? '' : ' blue'}"><i style="width:${Number(img.progress) || 0}%"></i></div>
      <span class="cl-small cl-muted" data-progress>${busy} ${Number(img.progress) || 0}%</span></div>`;
  }
  const pill = {
    ready: ['ok', 'Ready'], queued: ['wait', 'Waiting'], error: ['bad', 'Problem'], missing: ['bad', 'File missing'],
  }[img.status] || ['wait', img.status];
  return `<span class="cl-pill ${pill[0]}">${pill[1]}</span>`;
}

// A short summary of the boot service, shown at the top of the main page.
function serviceNote(svc) {
  if (!svc.installed) return flash('The network-boot service (dnsmasq) isn\'t installed in this container, so computers can\'t boot from here yet.', 'error');
  if (!svc.running) return flash(`The network-boot service isn't running. ${svc.lastError || ''}`, 'error');
  if (svc.mode === 'off') return flash(`Network booting is answering TFTP only (proxy DHCP is off). Set your router's boot server to ${svc.ip} and its boot file to undionly.kpxe (BIOS) or snponly.efi (UEFI).`, 'warn');
  return '';
}

// ---------- Boot menu (image list) ----------

function imagesPage({ csrf, imgs, settings, svc, files, flashMsg, flashKind }) {
  const missing = files.filter((f) => f.needed && !f.ok).map((f) => f.name);
  const rows = imgs.map((img) => `
    <tr data-id="${esc(img.id)}" data-status="${esc(img.status)}">
      <td>${icons.svg(img.kind === 'windows' ? 'computer' : 'disc')}</td>
      <td><a href="/image/${esc(img.id)}"><b>${esc(img.name)}</b></a>
        ${settings.defaultEntry === img.id ? ' <span class="cl-pill ok">Default</span>' : ''}${img.inMenu ? '' : ' <span class="cl-pill wait">Hidden</span>'}
        <div class="cl-small cl-muted">${img.label ? `${esc(img.label)} &middot; ` : ''}${esc(img.file)}</div>
        ${img.error ? `<div class="cl-small nb-error">${esc(img.error)}</div>` : ''}</td>
      <td class="num nowrap">${img.size ? fmtSize(img.size) : ''}</td>
      <td class="nowrap" data-status-cell>${statusCell(img)}</td>
      <td class="actions nowrap">
        <form method="post" action="/image/${esc(img.id)}/delete" data-confirm="Delete ${esc(img.file)}? The ISO file and its extracted files are removed from the server for good.">
          <input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn cl-btn-small cl-btn-danger" type="submit" title="Delete">Delete</button>
        </form>
      </td>
    </tr>`).join('');
  return shell('Boot menu', 'images', `
${serviceNote(svc)}
${missing.length ? flash(`Still downloading the boot programs (${missing.join(', ')}). If this doesn't go away, open Settings › Boot programs.`, 'warn') : ''}
${flash(flashMsg, flashKind)}
<div class="cl-box">
  <div class="cl-box-title">Images in the boot menu</div>
  ${imgs.length ? `<table class="cl-table nb-images">
    <thead><tr><th></th><th>Name</th><th class="num">Size</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
  </table>` : `<div class="cl-box-body"><p>No images yet. <a href="/add">Add an ISO image</a> &mdash; for example a Windows, Ubuntu or Fedora installer &mdash; and it will appear in the boot menu of any computer on your network that starts from the network.</p></div>`}
</div>
<p class="cl-small cl-muted">Computers on this network see this menu when they start from the network. <a href="/help">How do I do that?</a></p>`, csrf, {
    toolbar: `${tool('/add', 'upload', 'Add an image')}${toolPost('/scan', csrf, 'refresh', 'Check folder for new ISOs')}<span class="cl-spacer"></span>${tool('/boot.ipxe', 'search', 'View menu script')}`,
  });
}

// ---------- One image ----------

function imagePage({ csrf, img, settings, script, flashMsg, flashKind }) {
  const method = img.method || 'auto';
  const autoType = img.boot ? img.boot.type : 'sanboot';
  const autoText = { linux: 'Start its system directly (recommended)', wimboot: 'Windows Setup with wimboot (recommended)', sanboot: 'Network disk (recommended)' }[autoType];
  const radio = (v, text, hint) => `<label><input type="radio" name="method" value="${v}"${method === v ? ' checked' : ''}> ${text}${hint ? ` <span class="cl-muted">&mdash; ${hint}</span>` : ''}</label>`;
  const row = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
  return shell(img.name, 'images', `
${flash(flashMsg, flashKind)}
${img.status === 'error' || img.status === 'missing' ? flash(img.error, 'error') : ''}
<div class="cl-grid">
<div class="cl-box">
  <div class="cl-box-title">${esc(img.name)}</div>
  <div class="cl-box-body">
  <form method="post" action="/image/${esc(img.id)}">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>Name in the menu:</span><input name="name" value="${esc(img.name)}" maxlength="80" required></label>
    <div class="cl-field"><span>Show:</span><div class="cl-radio">
      <label><input type="checkbox" name="inMenu" value="1"${img.inMenu ? ' checked' : ''}> In the boot menu</label>
      <label><input type="checkbox" name="isDefault" value="1"${settings.defaultEntry === img.id ? ' checked' : ''}> Start automatically when the countdown ends</label>
    </div></div>
    <div class="cl-field"><span>Start it as:</span><div class="cl-radio">
      ${radio('auto', esc(autoText || 'Automatic'))}
      ${autoType !== 'sanboot' ? radio('sanboot', 'Network disk', 'the whole ISO as a disk; works for many tools') : ''}
      ${radio('memdisk', 'Copy into memory', 'small images on BIOS computers only')}
    </div></div>
    ${autoType === 'linux' ? `<label class="cl-field"><span>Kernel options:</span><textarea name="args" rows="3" spellcheck="false">${esc(img.args ?? img.boot.args)}</textarea></label>
    <p class="cl-small cl-muted">{files} is replaced with this image's file address and {iso} with the ISO's. Clear the box to go back to the detected options.</p>` : ''}
    <p><button class="cl-btn cl-btn-primary" type="submit">Save</button> <a class="cl-btn" href="/">Back</a></p>
  </form>
  </div>
</div>
<div class="cl-box">
  <div class="cl-box-title">Details</div>
  <div class="cl-box-body">
  <table class="cl-table nb-details"><tbody>
    ${row('Status', statusCell(img))}
    ${row('Type', esc(img.label || 'Not checked yet'))}
    ${row('About', esc(img.note || ''))}
    ${row('ISO file', `<span class="cl-code">${esc(img.file)}</span>`)}
    ${row('Size', img.size ? fmtSize(img.size) : '')}
    ${row('Files inside', img.fileCount ? String(img.fileCount) : '')}
    ${row('Extracted', img.extractedBytes ? fmtSize(img.extractedBytes) : (img.status === 'ready' ? 'Nothing (boots straight from the ISO)' : ''))}
    ${row('From', img.url ? `<span class="cl-code">${esc(img.url)}</span>` : esc({ upload: 'Uploaded in the browser', folder: 'Copied into the isos folder' }[img.source] || ''))}
    ${row('SHA-256', img.sha256 ? `<span class="cl-code">${esc(img.sha256)}</span>` : '')}
    ${row('Added', esc(fmtTime(img.added)))}
  </tbody></table>
  <p>
    <form method="post" action="/image/${esc(img.id)}/prepare" class="nb-inline"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn" type="submit">Check and prepare again</button></form>
    <form method="post" action="/image/${esc(img.id)}/delete" class="nb-inline" data-confirm="Delete ${esc(img.file)}? The ISO file and its extracted files are removed from the server for good."><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn cl-btn-danger" type="submit">Delete</button></form>
  </p>
  </div>
</div>
${script ? `<div class="cl-box cl-wide">
  <div class="cl-box-title">What the computer runs</div>
  <div class="cl-box-body"><pre class="nb-script">${esc(script)}</pre></div>
</div>` : ''}
</div>`, csrf);
}

// ---------- Add an image ----------

function addPage({ csrf, free, flashMsg, flashKind }) {
  const folder = config.LIBRARY_HINT ? `${config.LIBRARY_HINT}/isos` : `${config.LIBRARY_DIR}/isos`;
  return shell('Add an image', 'add', `
${flash(flashMsg, flashKind)}
<div class="cl-grid">
<div class="cl-box">
  <div class="cl-box-title">${icons.svg('upload')} Upload from this computer</div>
  <div class="cl-box-body">
    <div class="cl-drop" id="drop">
      <p><b>Drag an .iso file here</b><br>or</p>
      <p><label class="cl-btn cl-btn-primary">Choose a file&hellip;<input type="file" id="isoFile" accept=".iso" hidden></label></p>
    </div>
    <div id="uploadState" hidden>
      <p><b id="uploadName"></b></p>
      <div class="cl-progress blue"><i id="uploadBar"></i></div>
      <p class="cl-small cl-muted"><span id="uploadText"></span> <button class="cl-btn cl-btn-small" type="button" id="uploadCancel">Cancel</button></p>
    </div>
    <p class="cl-small cl-muted">Free space on the server: ${free === Infinity ? 'unknown' : fmtSize(free)}. Keep this page open until the upload finishes.</p>
  </div>
</div>
<div class="cl-box">
  <div class="cl-box-title">${icons.svg('download')} Download from the internet</div>
  <div class="cl-box-body">
  <form method="post" action="/add/url">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>ISO address:</span><input name="url" type="url" placeholder="https://…/something.iso" required></label>
    <label class="cl-field"><span>Save as:</span><input name="name" placeholder="(the name in the address)"></label>
    <p><button class="cl-btn cl-btn-primary" type="submit">Download</button></p>
  </form>
  <p class="cl-small cl-muted">The server downloads it directly, so you can close this page. Use the official download page of the system you want and copy the link to the .iso file.</p>
  </div>
</div>
<div class="cl-box cl-wide">
  <div class="cl-box-title">${icons.svg('folder')} Or copy it into the folder</div>
  <div class="cl-box-body">
    <p>ISO files copied into <span class="cl-code">${esc(folder)}</span> on the server (for example through a network share) are found automatically within a minute.</p>
    <form method="post" action="/scan"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn" type="submit">Check the folder now</button></form>
  </div>
</div>
</div>`, csrf);
}

// ---------- Settings ----------

function settingsPage({ csrf, settings, imgs, files, svc, hasWinPw, flashMsg, flashKind }) {
  const opts = [['local', 'Continue to the computer\'s own disk'], ...imgs.filter((i) => i.status === 'ready').map((i) => [i.id, i.name])]
    .map(([v, t]) => `<option value="${esc(v)}"${settings.defaultEntry === v ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const fileRows = files.map((f) => `<tr><td class="cl-code nowrap">${esc(f.name)}</td><td>${f.ok ? '<span class="cl-pill ok">Ready</span>' : `<span class="cl-pill ${f.needed ? 'bad' : 'wait'}">${f.needed ? 'Missing' : 'Not available'}</span>`}</td><td class="num">${f.size ? fmtSize(f.size) : ''}</td><td>${esc({ 'undionly.kpxe': 'iPXE for BIOS computers', 'snponly.efi': 'iPXE for UEFI computers', 'ipxe.efi': 'iPXE for UEFI (all drivers)', wimboot: 'Starts Windows installers', memdisk: 'Loads small images into memory (BIOS)' }[f.name] || '')}</td></tr>`).join('');
  return shell('Settings', 'settings', `
${flash(flashMsg, flashKind)}
<div class="cl-grid">
<div class="cl-box">
  <div class="cl-box-title">Boot menu</div>
  <div class="cl-box-body">
  <form method="post" action="/settings/menu">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>Menu title:</span><input name="menuTitle" value="${esc(settings.menuTitle)}" maxlength="50" required></label>
    <label class="cl-field"><span>Countdown (seconds):</span><input name="timeout" type="number" min="0" max="3600" value="${esc(settings.timeout)}"></label>
    <label class="cl-field"><span>When it ends:</span><select name="defaultEntry">${opts}</select></label>
    <div class="cl-field"><span>Extras:</span><div class="cl-radio"><label><input type="checkbox" name="netbootxyz" value="1"${settings.netbootxyz ? ' checked' : ''}> Offer netboot.xyz (installers straight from the internet)</label></div></div>
    <p class="cl-small cl-muted">A countdown of 0 waits until someone chooses. Keep "Continue to the computer's own disk" as the default if computers on your network are set to try the network first.</p>
    <p><button class="cl-btn cl-btn-primary" type="submit">Save</button></p>
  </form>
  </div>
</div>
<div class="cl-box">
  <div class="cl-box-title">Windows installs</div>
  <div class="cl-box-body">
  <p>Windows Setup starts from the network, then needs the image's files from a <b>shared folder</b>. Share the NetBoot library folder${config.LIBRARY_HINT ? ` (<span class="cl-code">${esc(config.LIBRARY_HINT)}</span>)` : ''} read-only on your network, and enter its address here.</p>
  <form method="post" action="/settings/windows" autocomplete="off">
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label class="cl-field"><span>Shared folder:</span><input name="winShare" value="${esc(settings.winShare)}" placeholder="\\\\${esc(config.SERVER_IP)}\\NetBoot" spellcheck="false"></label>
    <label class="cl-field"><span>User name:</span><input name="winUser" value="${esc(settings.winUser)}" autocomplete="off" spellcheck="false"></label>
    <label class="cl-field"><span>Password:</span><input name="winPassword" type="password" autocomplete="new-password" placeholder="${hasWinPw ? '(saved — leave blank to keep)' : '(leave blank to type it at the computer)'}"></label>
    ${hasWinPw ? '<div class="cl-field"><span></span><div class="cl-radio"><label><input type="checkbox" name="forgetPw" value="1"> Forget the saved password</label></div></div>' : ''}
    <p class="cl-small cl-muted">A saved password is sent to every computer that starts Windows Setup from this menu, so use an account that can only read this folder &mdash; or leave it blank and type it when Setup asks.</p>
    <p><button class="cl-btn cl-btn-primary" type="submit">Save</button></p>
  </form>
  </div>
</div>
<div class="cl-box">
  <div class="cl-box-title">Network</div>
  <div class="cl-box-body">
  <table class="cl-table nb-details"><tbody>
    <tr><th>Boot server address</th><td class="cl-code nowrap">${esc(svc.ip)}</td></tr>
    <tr><th>Network card</th><td class="cl-code nowrap">${esc(svc.iface)}</td></tr>
    <tr><th>Mode</th><td>${svc.mode === 'proxy' ? 'Proxy DHCP &mdash; works beside your router without changing it' : 'TFTP only &mdash; your router points computers here'}</td></tr>
    <tr><th>Boot service</th><td>${svc.running ? '<span class="cl-pill ok">Running</span>' : '<span class="cl-pill bad">Stopped</span>'} ${esc(svc.lastError || '')}</td></tr>
  </tbody></table>
  <p class="cl-small cl-muted">If the address is wrong, set SERVER_IP and INTERFACE in the app's settings (environment variables) and restart it. Run only one network-boot server on a network.</p>
  </div>
<div class="cl-box cl-wide">
  <div class="cl-box-title">Boot programs</div>
  <table class="cl-table"><tbody>${fileRows}</tbody></table>
  <div class="cl-box-body">
    <p class="cl-small cl-muted">Downloaded from boot.ipxe.org and github.com/ipxe/wimboot (open-source, GPL).</p>
    <form method="post" action="/settings/bootfiles"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="cl-btn" type="submit">Download again</button></form>
  </div>
</div>
</div>
</div>`, csrf);
}

// ---------- Activity ----------

function activityPage({ csrf, log, svc }) {
  const rows = log.map((e) => `<tr class="nb-${esc(e.kind || 'info')}"><td class="nowrap cl-muted">${esc(fmtTime(e.at))}</td><td>${esc(e.text)}</td></tr>`).join('');
  return shell('Activity', 'activity', `
<div class="cl-box">
  <div class="cl-box-title">Recent activity</div>
  ${rows ? `<table class="cl-table"><tbody>${rows}</tbody></table>` : '<div class="cl-box-body"><p>Nothing yet.</p></div>'}
</div>
<details class="cl-box nb-raw"><summary class="cl-box-title">Boot service log (technical)</summary>
  <div class="cl-box-body"><pre class="nb-script">${esc(svc.recent.join('\n') || '(empty)')}</pre>
  <p class="cl-small cl-muted">Settings in use:</p><pre class="nb-script">${esc(svc.configText)}</pre></div>
</details>`, csrf, { toolbar: `${tool('/activity', 'refresh', 'Refresh')}` });
}

// ---------- Help ----------

function helpPage({ csrf }) {
  return shell('How to boot', 'help', `
<div class="cl-grid">
<div class="cl-box cl-wide">
  <div class="cl-box-title">Start a computer from the network</div>
  <div class="cl-box-body">
  <ol class="cl-steps">
    <li>Plug the computer into your network <b>with a cable</b> (most computers can't network-boot over Wi-Fi).</li>
    <li>Turn it on and press its <b>boot menu key</b> straight away (see the table), then choose the entry that mentions <b>Network</b>, <b>PXE</b>, <b>LAN</b> or <b>IPv4</b>.</li>
    <li>The <b>${esc(BRAND)}</b> menu appears. Pick the system to install or start.</li>
    <li>When the installer asks where to install, choose the computer's own disk as usual.</li>
  </ol>
  <p>No entry for the network? Open the computer's firmware settings (usually <b>F2</b> or <b>Del</b> at start-up) and turn on <b>Network stack</b>, <b>PXE boot</b> or <b>Boot from LAN</b>.</p>
  </div>
</div>
<div class="cl-box">
  <div class="cl-box-title">Boot menu keys</div>
  <table class="cl-table"><tbody>
    <tr><th>Dell</th><td>F12</td></tr><tr><th>HP</th><td>F9 (or Esc, then F9)</td></tr>
    <tr><th>Lenovo</th><td>F12 (ThinkPad: Enter, then F12)</td></tr><tr><th>ASUS</th><td>F8 (laptops: Esc)</td></tr>
    <tr><th>Acer</th><td>F12</td></tr><tr><th>MSI / Gigabyte / ASRock</th><td>F11 / F12 / F11</td></tr>
    <tr><th>Apple Macs</th><td>Not supported (Macs don't use PXE network booting)</td></tr>
    <tr><th>Virtual machines</th><td>Set the boot order to Network / PXE</td></tr>
  </tbody></table>
</div>
<div class="cl-box">
  <div class="cl-box-title">If something goes wrong</div>
  <div class="cl-box-body">
  <ul class="cl-steps">
    <li><b>"No boot filename received" / "PXE-E53"</b>: the computer didn't hear this server. Check it's on the same network (not a guest Wi-Fi), and look at Activity.</li>
    <li><b>Secure Boot violation</b>: turn Secure Boot off in the firmware settings while installing, then back on afterwards if the new system supports it.</li>
    <li><b>Linux live systems stop at a "(initramfs)" prompt</b>: the computer may not have enough memory for that image. See the note on the image's page.</li>
    <li><b>Windows Setup says it can't connect</b>: check Settings &rsaquo; Windows installs and that the shared folder can be opened from another PC.</li>
  </ul>
  </div>
</div>
</div>`, csrf);
}

module.exports = { setupPage, loginPage, imagesPage, imagePage, addPage, settingsPage, activityPage, helpPage, statusCell };

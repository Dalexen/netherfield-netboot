'use strict';
// ============================================================================
// ipxe.js — writes the boot menu that a network-booting computer shows.
//
// iPXE runs a small script language: "menu"/"item"/"choose" draw the menu,
// "kernel"/"initrd"/"boot" start a system, "sanboot" boots a whole disc image.
// See https://ipxe.org/cmd for every command.
//
// Also writes the two small files injected into Windows Setup (install.bat
// and winpeshl.ini) that connect to the shared folder and start Setup.
// ============================================================================
const config = require('./config');
const store = require('./store');
const images = require('./images');
const bootfiles = require('./bootfiles');

// iPXE text can't contain line breaks, and "$" / "{" / "}" would start a variable;
// keep menu labels to plain printable characters.
function label(s) {
  return String(s).replace(/[\r\n]/g, ' ').replace(/[${}]/g, '').replace(/[^\x20-\x7e]/g, '?').slice(0, 70);
}
// Menu entry ids are the image ids (letters, digits, dashes), prefixed to avoid clashing with our own labels.
const target = (id) => `img-${id}`;

// URLs (inside the script) for an image's extracted files and its ISO.
// ${server} is set at the top of the script, so the script works from any address.
const filesUrl = (img) => `\${server}/files/${img.id}`;
// A path inside the image, made safe for a URL ("my file.img" → "my%20file.img").
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const isoUrl = (img) => `\${server}/iso/${img.id}/${encodeURIComponent(img.file)}`;

// The commands that start one image, depending on its start method.
function bootCommands(img) {
  const method = img.method === 'auto' ? img.boot.type : img.method;
  const out = [];
  if (method === 'linux') {
    const b = img.boot;
    const args = (img.args ?? b.args).replace(/\{files\}/g, filesUrl(img)).replace(/\{iso\}/g, isoUrl(img));
    // Name each initrd so the kernel line can list them (needed on UEFI).
    const names = b.initrds.map((p, i) => `initrd${i}`);
    out.push(`kernel ${filesUrl(img)}/${enc(b.kernel)} ${names.map((n) => `initrd=${n}`).join(' ')} ${args} || goto failed`);
    b.initrds.forEach((p, i) => out.push(`initrd --name ${names[i]} ${filesUrl(img)}/${enc(p)} || goto failed`));
    out.push('boot || goto failed');
  } else if (method === 'wimboot') {
    const b = img.boot;
    out.push('kernel ${server}/wimboot gui || goto failed');                         // "gui": show the Windows logo screen
    out.push(`initrd ${'${server}'}/win/${img.id}/install.bat install.bat || goto failed`);  // our start-up script…
    out.push(`initrd ${'${server}'}/win/${img.id}/winpeshl.ini winpeshl.ini || goto failed`); // …and the file that runs it
    if (b.bcd) out.push(`initrd ${filesUrl(img)}/${enc(b.bcd)} BCD || goto failed`);
    if (b.sdi) out.push(`initrd ${filesUrl(img)}/${enc(b.sdi)} boot.sdi || goto failed`);
    out.push(`initrd ${filesUrl(img)}/${enc(b.wim)} boot.wim || goto failed`);
    out.push('boot || goto failed');
  } else if (method === 'memdisk') {
    // memdisk copies the whole ISO into memory; BIOS computers only.
    out.push('iseq ${platform} efi && goto no-memdisk ||');
    out.push('kernel ${server}/memdisk iso raw || goto failed');
    out.push(`initrd ${isoUrl(img)} || goto failed`);
    out.push('boot || goto failed');
  } else {
    // sanboot: the ISO appears to the computer as a disk on the network.
    out.push(`sanboot --no-describe ${isoUrl(img)} || goto failed`);
  }
  return out;
}

// The whole boot menu. `server` is "http://address:port" as the computer reached us.
function menuScript(server) {
  const s = store.load().settings;
  const ready = images.list().filter((i) => i.inMenu && i.status === 'ready');
  const haveWimboot = Boolean(bootfiles.bootFile('wimboot'));
  const usable = ready.filter((i) => (i.method === 'auto' ? i.boot.type : i.method) !== 'wimboot' || haveWimboot);
  // The entry that starts on its own when the countdown ends.
  const def = usable.some((i) => i.id === s.defaultEntry) ? target(s.defaultEntry) : 'local';
  const timeout = Math.max(0, Number(s.timeout) || 0) * 1000; // iPXE counts in milliseconds

  const L = [];
  L.push('#!ipxe');
  L.push('# NetBoot menu (generated; changes are made in the web page).');
  L.push(`set server ${server}`);
  L.push(':start');
  L.push(`menu ${label(s.menuTitle)} - \${manufacturer} \${product}`);
  if (usable.length) {
    L.push('item --gap -- Install or start');
    for (const img of usable) L.push(`item ${target(img.id)} ${label(img.name)}`);
  } else {
    L.push('item --gap -- (No images are ready yet. Add some in the NetBoot web page.)');
  }
  L.push('item --gap -- Other choices');
  L.push('item local Continue to this computer\'s own disk');
  if (s.netbootxyz) L.push('item netbootxyz netboot.xyz (installers from the internet)');
  L.push('item shell iPXE command line');
  L.push('item reboot Restart this computer');
  // Wait for a choice; when the countdown ends, start the default entry.
  L.push(`choose ${timeout ? `--timeout ${timeout} ` : ''}--default ${def} selected || goto local`);
  L.push('goto ${selected}');
  L.push('');

  // One section per image.
  for (const img of usable) {
    L.push(`:${target(img.id)}`);
    L.push(`echo Starting ${label(img.name)}...`);
    L.push('imgfree');                       // forget anything loaded before
    L.push(...bootCommands(img));
    L.push('');
  }

  // Fixed entries.
  L.push(':local');
  L.push('echo Continuing to the local disk...');
  // UEFI: "exit" hands back to the firmware, which tries the next boot option.
  // BIOS: boot the first hard disk directly; if that fails, exit as well.
  L.push('iseq ${platform} efi && exit ||');
  L.push('sanboot --no-describe --drive 0x80 || exit');
  L.push('');
  L.push(':netbootxyz');
  L.push('chain --autofree https://boot.netboot.xyz || chain --autofree http://boot.netboot.xyz || goto failed');
  L.push('');
  L.push(':shell');
  L.push('echo Type "exit" to return to the menu.');
  L.push('shell');
  L.push('goto start');
  L.push('');
  L.push(':reboot');
  L.push('reboot');
  L.push('');
  L.push(':no-memdisk');
  L.push('echo This image is set to load into memory (memdisk), which only works on BIOS computers.');
  L.push('echo Change its start method to "network disk" in the NetBoot web page.');
  L.push('prompt Press any key to go back to the menu...');
  L.push('goto start');
  L.push('');
  L.push(':failed');
  L.push('echo');
  L.push('echo That didn\'t start. The messages above say why.');
  L.push('prompt Press any key to go back to the menu...');
  L.push('goto start');
  return L.join('\n') + '\n';
}

// ---------- Windows Setup helpers ----------

// winpeshl.ini tells Windows PE what to run instead of its usual start-up.
function winpeshl() {
  return '[LaunchApps]\r\n"install.bat"\r\n';
}

// install.bat: start networking, connect to the shared folder with this image's
// extracted files, and run Setup from there. Batch files need CRLF line ends.
function installBat(img, serverIp) {
  const s = store.load().settings;
  const share = (s.winShare || '').replace(/[/\\]+$/, '');          // \\server\NetBoot
  const tree = `${share}\\trees\\${img.id}`;                          // \\server\NetBoot\trees\<id>
  const pw = store.readWinPassword();
  // In a batch file "%" must be doubled; quotes aren't allowed in our values.
  const bat = (v) => String(v).replace(/%/g, '%%');
  const L = [
    '@echo off',
    'rem Written by NetBoot.',
    `title ${config.APP_NAME} - Windows Setup`,
    'echo Starting the network...',
    'wpeinit',
  ];
  if (!share) {
    L.push(
      'echo.',
      'echo Windows Setup needs the shared folder that holds the extracted files,',
      'echo but none is set. In the NetBoot web page open Settings and fill in',
      'echo "Windows installs", then start this computer again.',
      'echo.',
      'cmd /k',
    );
    return L.join('\r\n') + '\r\n';
  }
  L.push(
    // Wait until the network is up (ping the NetBoot server, up to about a minute).
    'set /a tries=0',
    ':waitnet',
    `ping -n 1 ${serverIp} >nul 2>&1 && goto connect`,
    'set /a tries+=1',
    'if %tries% geq 30 goto nonet',
    'ping -n 3 127.0.0.1 >nul',
    'goto waitnet',
    ':connect',
    `echo Connecting to ${bat(tree)}`,
  );
  if (s.winUser && pw) L.push(`net use Z: "${bat(tree)}" "${bat(pw)}" /user:"${bat(s.winUser)}" /persistent:no`);
  else if (s.winUser) L.push(`echo Type the password for ${bat(s.winUser)} when asked.`, `net use Z: "${bat(tree)}" /user:"${bat(s.winUser)}" /persistent:no`);
  else L.push(`net use Z: "${bat(tree)}" /persistent:no`);
  L.push(
    'if errorlevel 1 goto noshare',
    'echo Starting Windows Setup...',
    'Z:\\setup.exe',
    'exit /b',
    ':nonet',
    'echo The network didn\'t start (Windows Setup may not have a driver for this network card).',
    'cmd /k',
    ':noshare',
    `echo Couldn't connect to ${bat(tree)}. Check the share name, user name and password,`,
    'echo then type:  net use Z: \\\\server\\share\\trees\\...   and  Z:\\setup.exe',
    'cmd /k',
  );
  return L.join('\r\n') + '\r\n';
}

module.exports = { menuScript, winpeshl, installBat, label };

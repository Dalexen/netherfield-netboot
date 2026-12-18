'use strict';
// ============================================================================
// dhcp.js — runs dnsmasq, the small program that answers network-boot
// requests on your home network.
//
// How a computer network-boots:
//   1. Its network card asks "who can give me an address, and is there
//      anything to boot?" (DHCP). Your router answers with an address as
//      usual; dnsmasq, in "proxy" mode, adds only the boot information.
//      It never hands out addresses, so it can't clash with your router.
//   2. The card downloads iPXE (a better network-boot program) by TFTP.
//   3. iPXE asks again; this time dnsmasq points it to our boot menu
//      (http://<server>:8086/boot.ipxe), and everything else goes over HTTP.
//
// This module writes dnsmasq's settings, starts it, restarts it if it stops,
// and turns its log lines into readable activity entries.
// ============================================================================
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const config = require('./config');
const store = require('./store');
const { TFTP_DIR } = require('./bootfiles');

const CONF = path.join(config.DATA_DIR, 'dnsmasq.conf'); // the settings file we write
const BIN = ['/usr/sbin/dnsmasq', '/usr/bin/dnsmasq'].find((p) => fs.existsSync(p)) || null;

let child = null;          // the running dnsmasq process
let stopping = false;      // true while we deliberately stop it
let restartTimer = null;   // pending restart after a crash
let failures = 0;          // crashes in a row (for back-off)
const recent = [];         // the last 200 raw log lines, for the Status page
const state = { running: false, since: '', lastError: '' };

// dnsmasq's settings, generated from our configuration.
function configText() {
  const ip = config.SERVER_IP;                                   // this server
  const menuUrl = `http://${ip}:${config.WEB_PORT}/boot.ipxe`;  // the boot menu iPXE will load
  const lines = [
    '# Written by Netherfield NetBoot. Changes here are overwritten.',
    'port=0',                                   // no DNS service: only DHCP (proxy) and TFTP
    `interface=${config.INTERFACE}`,            // the home-network card
    'bind-dynamic',                             // listen only there, even if it appears later
    'log-dhcp',                                 // log boot requests (shown in Activity)
    'enable-tftp',                              // built-in TFTP server…
    `tftp-root=${TFTP_DIR}`,                    // …serving the iPXE programs
    'tftp-no-blocksize',                        // some old network cards dislike large blocks
  ];
  if (config.DHCP_MODE === 'proxy') {
    lines.push(
      `dhcp-range=${ip},proxy`,                 // proxy mode for this network: boot info only, no addresses
      'dhcp-no-override',                       // don't reuse fields that confuse old clients
      'dhcp-option=vendor:PXEClient,6,2b',      // PXE: skip discovery, download the boot file at once
      // Is the request from iPXE already? (iPXE sends option 175 listing its features.)
      'dhcp-match=set:ipxe-http,175,19',        // iPXE that can use HTTP
      'dhcp-match=set:ipxe-menu,175,39',        // …and can show menus
      'tag-if=set:ipxe-ok,tag:ipxe-http,tag:ipxe-menu',
      // Not iPXE yet: send the right iPXE program for the computer's firmware.
      `pxe-service=tag:!ipxe-ok,X86PC,${config.APP_NAME},undionly.kpxe,${ip}`,        // BIOS
      `pxe-service=tag:!ipxe-ok,BC_EFI,${config.APP_NAME},snponly.efi,${ip}`,         // UEFI (reported as type 7 by many PCs)
      `pxe-service=tag:!ipxe-ok,X86-64_EFI,${config.APP_NAME},snponly.efi,${ip}`,     // UEFI 64-bit
      // Already iPXE: load our boot menu over HTTP. (Keep this line last.)
      `dhcp-boot=tag:ipxe-ok,${menuUrl},,${ip}`,
    );
  }
  return lines.join('\n') + '\n';
}

// Turn a dnsmasq log line into a friendly activity entry (or nothing).
function describe(line) {
  let m;
  // "PXE(eth0) aa:bb:cc:dd:ee:ff proxy" — a computer asked to network-boot.
  if ((m = line.match(/PXE\([^)]*\)\s+(?:(\d+\.\d+\.\d+\.\d+)\s+)?([0-9a-f:]{17})\s+proxy/i))) return `A computer (${m[2]}) asked to network-boot.`;
  // "sent /data/tftp/undionly.kpxe to 192.168.1.50" — it downloaded iPXE.
  if ((m = line.match(/sent\s+\S*\/([^/\s]+)\s+to\s+(\S+)/i))) return `${m[2]} downloaded ${m[1]}.`;
  // "file /data/tftp/x not found" or other TFTP errors.
  if ((m = line.match(/file\s+(\S+)\s+not found/i))) return `A computer asked for a missing file: ${path.basename(m[1])}.`;
  if (/failed to bind|address in use|unknown interface|FAILED to start/i.test(line)) return `Boot service problem: ${line}`;
  return null;
}

// Start dnsmasq (writes the settings first). Safe to call again to apply changes.
function start() {
  if (!BIN) { state.lastError = 'dnsmasq is not installed, so network booting is off.'; return; }
  if (config.DHCP_MODE === 'off' && !fs.existsSync(TFTP_DIR)) return;
  fs.writeFileSync(CONF, configText());
  // Check the settings before using them.
  const test = spawnSync(BIN, ['--test', `--conf-file=${CONF}`], { encoding: 'utf8' });
  if (test.status !== 0) { state.lastError = (test.stderr || test.stdout || 'Invalid settings').trim(); store.logEvent(state.lastError, 'error'); return; }
  stopping = false;
  // -k: stay in the foreground (so we can watch it); --log-facility=-: log to stderr.
  child = spawn(BIN, ['-k', `--conf-file=${CONF}`, '--log-facility=-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  state.running = true;
  state.since = new Date().toISOString();
  state.lastError = '';
  let partial = '';
  const onData = (d) => {
    const lines = (partial + d.toString()).split('\n');
    partial = lines.pop();
    for (const line of lines.filter(Boolean)) {
      recent.push(line);
      if (recent.length > 200) recent.shift();
      const text = describe(line);
      if (text) store.logEvent(text, /problem/.test(text) ? 'error' : 'info');
      if (/failed|error/i.test(line) && !/dhcp-script|tftp/i.test(line)) state.lastError = line;
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => {
    state.running = false;
    child = null;
    if (stopping) return;                                             // we asked it to stop
    failures++;
    state.lastError = state.lastError || `dnsmasq stopped (exit code ${code}).`;
    const wait = Math.min(60, 5 * failures);                          // 5 s, 10 s, … up to 60 s
    restartTimer = setTimeout(start, wait * 1000);
  });
  // A run of more than a minute counts as healthy again.
  setTimeout(() => { if (child) failures = 0; }, 60e3).unref();
}

// Stop dnsmasq.
function stop() {
  stopping = true;
  clearTimeout(restartTimer);
  if (child) child.kill('SIGTERM');
}
// Apply new settings: stop, then start again once it has exited.
function restart() {
  if (!child) return start();
  const c = child;
  stop();
  c.once('exit', () => start());
}

// For the Status page.
function status() {
  return {
    installed: Boolean(BIN),
    running: state.running,
    since: state.since,
    lastError: state.lastError,
    mode: config.DHCP_MODE,
    ip: config.SERVER_IP,
    iface: config.INTERFACE,
    recent: recent.slice(-60).reverse(),
    configText: configText(),
  };
}

module.exports = { start, stop, restart, status, configText, describe };

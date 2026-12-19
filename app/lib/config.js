'use strict';
// ============================================================================
// config.js — every setting NetBoot (codename Netherfield) reads from its environment.
// All of them are optional; the defaults suit a Docker install that uses the
// host's network (needed for network booting).
// ============================================================================
const os = require('os'); // to find this machine's network address

// An environment variable, trimmed, or a default.
function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

// Find this machine's home-network (LAN) address. Booting computers download
// everything from it. Candidates are ranked: 192.168.x.x first, then 10.x.x.x,
// then 172.16–31.x.x; virtual interfaces (Docker, VPNs, loopback) are skipped.
function detectNetwork() {
  const skip = /^(lo|docker|veth|br-[0-9a-f]{6,}|virbr|tailscale|zt|tun|tap|wg|cni|flannel|kube)/; // virtual NICs
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  const found = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (skip.test(name)) continue;                                 // not a real network card
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;             // IPv4, not loopback
      if (/^(169\.254|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(a.address)) continue; // link-local / VPN range
      found.push({ ip: a.address, netmask: a.netmask, iface: name });
    }
  }
  found.sort((x, y) => rank(x.ip) - rank(y.ip));                   // best first
  return found[0] || { ip: '127.0.0.1', netmask: '255.0.0.0', iface: 'lo' };
}
const net = detectNetwork();

module.exports = {
  APP_NAME: env('APP_NAME', 'NetBoot'),                 // name in the header and the boot menu
  // WebMail's address, for signing in with the WebMail admin password (e.g.
  // http://192.168.12.147:8085). Empty = NetBoot has its own admin password.
  WEBMAIL_URL: env('WEBMAIL_URL', ''),
  ACCOUNTS_URL: env('ACCOUNTS_URL', ''),                    // the Accounts app's address, for signing in with home accounts (checked before WEBMAIL_URL)
  DATA_DIR: env('DATA_DIR', '/data'),                    // settings, boot programs, dnsmasq files
  LIBRARY_DIR: env('LIBRARY_DIR', '/library'),           // isos/ (the images) and trees/ (files taken out of them)
  LIBRARY_HINT: env('LIBRARY_HINT', ''),                 // where that folder is on the host, shown in the pages (e.g. /DATA/NetBoot)
  WEB_PORT: Number(env('WEB_PORT', '8086')),             // web pages and boot files (HTTP)
  SERVER_IP: env('SERVER_IP', net.ip),                   // address booting computers download from
  INTERFACE: env('INTERFACE', net.iface),                // network card the boot service listens on
  DHCP_MODE: env('DHCP_MODE', 'proxy'),                  // "proxy" (works beside any router) or "off"
  IPXE_BASE: env('IPXE_BASE', 'https://boot.ipxe.org'),  // where the iPXE boot programs are downloaded from
  WIMBOOT_URL: env('WIMBOOT_URL', 'https://github.com/ipxe/wimboot/releases/latest/download/wimboot'), // Windows boot helper
  detectNetwork,                                         // exported for the status page
};

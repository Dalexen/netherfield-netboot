'use strict';
// ============================================================================
// detect.js — looks at the list of files inside an ISO image and works out
// how to start it over the network.
//
// Most installers can't simply be "played" from the network as a whole disc:
// once their own Linux or Windows kernel starts, it looks for a CD drive that
// isn't there. So for the families we recognise, we take out only the kernel
// and start-up files, and tell the system where to fetch the rest over HTTP.
// Anything we don't recognise falls back to iPXE "sanboot", which presents
// the whole ISO as a network disk (good for many tools and rescue discs).
//
// The result is a "plan":
//   { kind, label, note, extract: 'all' | [paths], boot: {...} }
// where boot is one of
//   { type: 'linux',   kernel, initrds: [...], args }   start a kernel directly
//   { type: 'wimboot', bcd, sdi, wim }                   Windows installer (needs the share)
//   { type: 'sanboot' }                                   whole ISO as a network disk
// In args, {files} becomes the URL of the extracted files for this image and
// {iso} the URL of the ISO itself (both filled in by ipxe.js at boot time).
// ============================================================================

// Find the first path matching a regular expression (paths compared in lower case).
function find(paths, re) {
  return paths.find((p) => re.test(p.toLowerCase())) || null;
}
// All paths matching a regular expression.
function findAll(paths, re) {
  return paths.filter((p) => re.test(p.toLowerCase()));
}
// All paths under a folder (e.g. "arch/").
function under(paths, prefix) {
  const lower = prefix.toLowerCase();
  return paths.filter((p) => p.toLowerCase().startsWith(lower));
}
// The real-case spelling of a folder prefix, taken from a file inside it.
function realPrefix(file, depth) {
  return file.split('/').slice(0, depth).join('/') + '/';
}

// Pick the "main" kernel when there are several (e.g. vmlinuz and vmlinuz-686):
// prefer the shortest name, which is normally the default 64-bit one.
function shortest(list) {
  return list.slice().sort((a, b) => a.length - b.length || a.localeCompare(b))[0] || null;
}

// Each recogniser gets the file list (paths of files only, "/"-separated) and
// returns a plan or null. They are tried in order; the first match wins.
const RECOGNISERS = [
  // ---- Windows 7/8/10/11 and Windows Server installers ----
  function windows(paths) {
    const wim = find(paths, /^sources\/boot\.wim$/);
    if (!wim) return null;
    return {
      kind: 'windows',
      label: 'Windows installer',
      note: 'Starts Windows Setup with wimboot, then runs Setup from the shared folder set in Settings › Windows installs.',
      extract: 'all', // Setup needs every file (install.wim/esd) from the share
      boot: {
        type: 'wimboot',
        wim,
        bcd: find(paths, /^boot\/bcd$/),
        sdi: find(paths, /^boot\/boot\.sdi$/),
      },
    };
  },

  // ---- Ubuntu and its family (Kubuntu, Xubuntu, Mint, Pop!_OS, elementary…), "casper" live systems ----
  function casper(paths) {
    const kernel = shortest(findAll(paths, /^casper\/(hwe-)?vmlinuz(\.efi)?$/));
    const initrd = shortest(findAll(paths, /^casper\/(hwe-)?initrd(\.lz|\.gz|\.img)?$/));
    if (!kernel || !initrd) return null;
    return {
      kind: 'casper',
      label: 'Ubuntu-style live system',
      note: 'The computer downloads the whole ISO into memory, so it needs more RAM than the ISO\'s size (plus about 1 GB).',
      extract: [kernel, initrd],
      boot: {
        type: 'linux',
        kernel,
        initrds: [initrd],
        // boot=casper: live system; url=: fetch the ISO over HTTP; ip=dhcp: get an address first;
        // cloud-config-url=/dev/null stops the server installer waiting for cloud-init data.
        args: 'boot=casper ip=dhcp url={iso} cloud-config-url=/dev/null',
      },
    };
  },

  // ---- Arch Linux and archiso-based systems ----
  function arch(paths) {
    const kernel = find(paths, /^arch\/boot\/x86_64\/vmlinuz-linux$/);
    const initrd = find(paths, /^arch\/boot\/x86_64\/initramfs-linux\.img$/);
    if (!kernel || !initrd) return null;
    const ucode = findAll(paths, /^arch\/boot\/(intel|amd)[-_]ucode\.img$/); // CPU microcode, loaded first
    return {
      kind: 'arch',
      label: 'Arch Linux (archiso)',
      note: 'Downloads the root file system into memory; 2 GB of RAM or more recommended.',
      extract: under(paths, realPrefix(kernel, 1)), // the whole "arch/" folder
      boot: {
        type: 'linux',
        kernel,
        initrds: [...ucode, initrd],
        // archisobasedir: folder name; archiso_http_srv: where that folder can be downloaded.
        args: `archisobasedir=${realPrefix(kernel, 1).slice(0, -1)} archiso_http_srv={files}/ ip=dhcp`,
      },
    };
  },

  // ---- Debian Live, Kali, Clonezilla, GParted Live and other "live-boot" systems ----
  function debianLive(paths) {
    const squash = find(paths, /^live\/filesystem\.squashfs$/);
    const kernel = shortest(findAll(paths, /^live\/vmlinuz[^/]*$/));
    const initrd = shortest(findAll(paths, /^live\/initrd[^/]*$/));
    if (!squash || !kernel || !initrd) return null;
    return {
      kind: 'debian-live',
      label: 'Debian-style live system',
      note: 'Downloads the live file system into memory; the computer needs more RAM than that file.',
      extract: [kernel, initrd, squash],
      boot: {
        type: 'linux',
        kernel,
        initrds: [initrd],
        // boot=live components: Debian live-boot; fetch=: download the file system over HTTP.
        args: `boot=live components ip=dhcp fetch={files}/${squash}`,
      },
    };
  },

  // ---- Fedora, CentOS Stream, Rocky, Alma, RHEL (live images) ----
  function fedoraLive(paths) {
    const kernel = find(paths, /^(images\/pxeboot|isolinux)\/vmlinuz$/);
    const initrd = find(paths, /^(images\/pxeboot|isolinux)\/initrd\.img$/);
    const live = findAll(paths, /^liveos\//);
    if (!kernel || !initrd || !live.length) return null;
    const rootImg = find(live, /^liveos\/(squashfs|rootfs)\.img$/) || live[0];
    return {
      kind: 'fedora-live',
      label: 'Fedora-style live system',
      note: 'Downloads the live file system into memory; 4 GB of RAM or more recommended.',
      extract: [kernel, initrd, ...live],
      boot: {
        type: 'linux',
        kernel,
        initrds: [initrd],
        // root=live:URL: dracut downloads the live image; rd.live.image: boot it as a live system.
        args: `root=live:{files}/${rootImg} rd.live.image ip=dhcp rd.neednet=1`,
      },
    };
  },

  // ---- Fedora / RHEL / Rocky / Alma installer DVDs and boot ISOs (Anaconda) ----
  function anaconda(paths) {
    const kernel = find(paths, /^images\/pxeboot\/vmlinuz$/);
    const initrd = find(paths, /^images\/pxeboot\/initrd\.img$/);
    if (!kernel || !initrd) return null;
    return {
      kind: 'anaconda',
      label: 'Fedora/Red Hat-style installer',
      note: 'The installer reads its files and packages from this server over HTTP.',
      extract: 'all', // the installer reads packages from the extracted tree
      boot: {
        type: 'linux',
        kernel,
        initrds: [initrd],
        // inst.repo: where the installation tree is; ip=dhcp: get an address first.
        args: 'inst.repo={files}/ ip=dhcp',
      },
    };
  },

  // ---- openSUSE / SUSE installers ----
  function suse(paths) {
    const kernel = find(paths, /^boot\/x86_64\/loader\/linux$/);
    const initrd = find(paths, /^boot\/x86_64\/loader\/initrd$/);
    if (!kernel || !initrd) return null;
    return {
      kind: 'suse',
      label: 'openSUSE-style installer',
      note: 'The installer reads its files and packages from this server over HTTP.',
      extract: 'all',
      boot: { type: 'linux', kernel, initrds: [initrd], args: 'install={files}/' },
    };
  },

  // ---- Alpine Linux ----
  function alpine(paths) {
    const kernel = shortest(findAll(paths, /^boot\/vmlinuz-[a-z]+$/));
    if (!kernel) return null;
    const flavour = kernel.split('-').pop();                         // "lts", "virt"…
    const initrd = find(paths, new RegExp(`^boot/initramfs-${flavour}$`));
    const modloop = find(paths, new RegExp(`^boot/modloop-${flavour}$`));
    if (!initrd || !modloop || !find(paths, /^apks\//)) return null;
    return {
      kind: 'alpine',
      label: 'Alpine Linux',
      note: 'Starts Alpine from memory; packages come from this server.',
      extract: [...under(paths, realPrefix(kernel, 1)), ...under(paths, realPrefix(find(paths, /^apks\//), 1))],
      boot: {
        type: 'linux',
        kernel,
        initrds: [initrd],
        // alpine_repo: package repository; modloop: kernel modules; ip=dhcp: network first.
        args: `alpine_repo={files}/apks modloop={files}/${modloop} ip=dhcp`,
      },
    };
  },
];

// Work out the plan for an ISO from its list of file paths.
function detect(paths) {
  for (const recognise of RECOGNISERS) {
    const plan = recognise(paths);
    if (plan) return plan;
  }
  // Nothing recognised: offer the whole ISO as a network disk.
  return {
    kind: 'other',
    label: 'Whole disc image',
    note: 'Started as a network disk (sanboot). Works for many tools and rescue discs; some installers can\'t find their files this way.',
    extract: [],
    boot: { type: 'sanboot' },
  };
}

module.exports = { detect, find };

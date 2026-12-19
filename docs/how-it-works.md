# How NetBoot works (codename Netherfield)

## The boot chain

1. **DHCP.** A computer set to start from the network broadcasts a DHCP
   request marked "PXEClient". Your router answers with an IP address as
   usual. NetBoot's dnsmasq runs in *proxy DHCP* mode: it adds only the boot
   information (which file to download and from where). It never gives out
   addresses, so it doesn't interfere with your router.
2. **TFTP.** The network card downloads a small program by TFTP:
   `undionly.kpxe` for BIOS computers or `snponly.efi` for UEFI ones. Both are
   [iPXE](https://ipxe.org), a much more capable network-boot program.
3. **iPXE.** iPXE asks DHCP again. dnsmasq recognises it (iPXE announces its
   features in DHCP option 175) and this time answers with
   `http://<server>:8086/boot.ipxe`, the menu.
4. **The menu** is a script that `lib/ipxe.js` writes on every request, from the
   images that are ready. Picking an entry downloads that system's kernel and
   start-up files over HTTP, which is far faster than TFTP.

## Preparing an image

When an ISO arrives, `lib/images.js` lists the files inside it with 7-Zip
(`lib/sevenzip.js`), and `lib/detect.js` recognises the family from the file
layout:

| Family | Recognised by | How it starts | Extracted |
| --- | --- | --- | --- |
| Windows | `sources/boot.wim` | wimboot + Setup from a shared folder | everything |
| Ubuntu-style (casper) | `casper/vmlinuz`, `casper/initrd*` | kernel + `url=` (downloads the ISO into memory) | kernel, initrd |
| Arch (archiso) | `arch/boot/x86_64/vmlinuz-linux` | kernel + `archiso_http_srv=` | `arch/` folder |
| Debian live (live-boot) | `live/vmlinuz*`, `live/filesystem.squashfs` | kernel + `fetch=` | kernel, initrd, squashfs |
| Fedora-style live | `images/pxeboot/vmlinuz`, `LiveOS/` | kernel + `root=live:` | kernel, initrd, `LiveOS/` |
| Fedora/RHEL installer | `images/pxeboot/vmlinuz` | kernel + `inst.repo=` | everything |
| openSUSE installer | `boot/x86_64/loader/linux` | kernel + `install=` | everything |
| Alpine | `boot/vmlinuz-*`, `apks/` | kernel + `alpine_repo=`, `modloop=` | `boot/`, `apks/` |
| Anything else | | `sanboot` (the ISO as a network disk) | nothing |

You can change the start method and the kernel options on each image's page.

### Why not just "boot the ISO" for everything?

iPXE can present a whole ISO as a network disk (`sanboot`) and the computer
starts from it as if it were a DVD. But as soon as the system on it loads its
own kernel, that kernel looks for a DVD drive and doesn't find one. Tools that
run entirely from their first loader (memory testers, some rescue discs) work
fine; most installers don't. That's why NetBoot starts known families directly
and tells them where to fetch the rest over HTTP.

### Memory

The live systems (Ubuntu, Debian live, Fedora live, Arch) copy their main file
system into memory, so the computer needs more RAM than that file — for
Ubuntu Desktop, more than the whole ISO. Installers that read from the server
(Windows, Fedora/RHEL, openSUSE) don't have that limit.

## Who can download what

- Pages and settings: only after the administrator signs in (user name
  `admin` and the WebMail admin password, or NetBoot's own password when
  `WEBMAIL_URL` is empty; see `app/lib/signin.js`).
- `/boot.ipxe`, `/files/…`, `/iso/…`, `/win/…`, `/wimboot`, `/memdisk`: no
  password (a starting computer can't sign in), but only for private network
  addresses (192.168.x.x, 10.x.x.x, 172.16–31.x.x, Tailscale's 100.64/10).

## Folders

| Folder | Contents |
| --- | --- |
| `/data/netherfield.json` | Settings, image list, activity log. |
| `/data/signin.json` | Remembered sign-ins (hashes) and, without WebMail, the admin password hash. |
| `/data/sessions.json` | Who is signed in, so a restart or update doesn't sign anyone out. Holds only a SHA-256 of each session id; sessions end after 12 hours without a visit. |
| `/data/tftp/` | `undionly.kpxe`, `snponly.efi`, `ipxe.efi` (served by TFTP). Downloaded from boot.ipxe.org: `undionly.kpxe` from the top folder, the two UEFI programs from its `x86_64-efi/` folder. |
| `/data/boot/` | `wimboot`, `memdisk` (served over HTTP). |
| `/data/dnsmasq.conf` | Written by `lib/dhcp.js` on every start. |
| `/library/isos/` | Your ISO images. |
| `/library/trees/<id>/` | Files extracted from each image. |

## Signing in with Accounts

When `ACCOUNTS_URL` is set, `lib/signin.js` checks sign-ins with the Accounts app first:

1. **Joining.** NetBoot makes an id and a random key, keeps them in `signin.json`
   (readable by this app only) and asks to join (`POST /api/apps/join`), sending only a
   SHA-256 of the key. The administrator presses **Allow** on Accounts' Apps page. Until
   then, the sign-in page says so and NetBoot uses WebMail (or its own password) as before.
2. **Checking a sign-in.** `POST /api/auth/check` with the user name and password, and the
   key as `Authorization: Bearer <id>.<key>`. Accounts answers whether the password is
   right and what the person may do in NetBoot: use it, administer it, or nothing.
3. **The copy.** Every five minutes (every minute while waiting to be allowed), NetBoot
   copies the people who may use it (`GET /api/directory`): user names, other names
   (email address, aliases), names, roles and scrypt verifiers, never passwords. People
   who were removed, turned off or lost access are signed out.
4. **Accounts off.** If Accounts can't be reached, sign-ins are checked against the copy,
   so the same user names and passwords keep working. People who aren't on the copy aren't
   let in through WebMail either.


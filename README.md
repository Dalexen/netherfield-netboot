# Netherfield NetBoot

**NetBoot** (codename Netherfield) installs operating systems over your home network, **without a USB stick**.
Upload ISO images in a web page; any computer on the same network can then
start from the network and pick one from a menu.

- **Add ISOs three ways:** upload in the browser (with a progress bar), give a download link, or copy files into a shared folder.
- **Knows the common installers** and starts them the reliable way: Windows 7–11 and Server, Ubuntu and its family (Mint, Pop!_OS, Kubuntu…), Debian live, Kali, Clonezilla, GParted, Fedora, Rocky, Alma, CentOS Stream, Arch, Alpine, openSUSE. Anything else is offered as a network disk.
- **Works beside your router.** It answers only the "network boot" part of the request ("proxy DHCP"), so you don't change any router settings and it never hands out addresses.
- **BIOS and UEFI** computers, 64-bit x86.
- Optional **netboot.xyz** entry for installers straight from the internet.
- **One admin password for your home apps:** sign in as `admin` with the [WebMail](https://github.com/Dalexen/pemberley-webmail) admin password (or give NetBoot its own password if you don't run WebMail).
- A classic late-2000s look (the "Classic Live" theme shared with [WebMail](https://github.com/Dalexen/pemberley-webmail), [Arcade](https://github.com/Dalexen/rosings-arcade), [Podcasts](https://github.com/Dalexen/longbourn-podcasts), [Wiki](https://github.com/Dalexen/lambton-wiki) and [Network](https://github.com/Dalexen/meryton-network)).
- Plain Node.js with no npm packages; every line is commented.


## What's new in 1.3.0

- **Updates itself**: an Updates page for administrators checks GitHub for new releases, installs one with a click, and can install them by itself at night (3–5 a.m.).
- **Remember this computer**: a box on the sign-in page keeps you signed in on that device for 30 days.
- Signs in with home accounts automatically when the Accounts app is on the same server.

## How it works

```
 computer starts from network ──► "who can boot me?" (DHCP broadcast)
        │  router: "here's your address"         NetBoot (dnsmasq, proxy): "get iPXE from me"
        ▼
 downloads iPXE (TFTP) ──► asks again ──► NetBoot: "load http://server:8086/boot.ipxe"
        ▼
 shows the menu ──► you pick "Ubuntu 24.04"
        ▼
 downloads the kernel and start-up files (HTTP) ──► the installer fetches the rest over HTTP
```

For Windows, [wimboot](https://ipxe.org/wimboot) starts Windows Setup, and a
small script connects Setup to a shared folder that holds the installation
files. More in [docs/how-it-works.md](docs/how-it-works.md).

## What you need

- A Linux server with Docker (a home server, NAS, ZimaOS/CasaOS box, Raspberry Pi…), **wired** to your home network.
- Computers to install on, also **wired** (network booting doesn't work over Wi-Fi).
- Enough disk space for your ISOs (and, for Windows and some installers, room for their extracted files too).

## Install with Docker Compose

```bash
git clone https://github.com/Dalexen/netherfield-netboot.git
cd netherfield-netboot
docker compose up -d
```

Open `http://<server>:8086`, create the admin password (or, with `WEBMAIL_URL` set, sign in as `admin` with the WebMail admin password), and add an image.

## Install on ZimaOS or CasaOS

App Store › Custom install › **Import**, paste [zimaos/compose.yaml](zimaos/compose.yaml), set
`WEBMAIL_URL` to your WebMail's address (or leave it empty), Install.
ISO images go in `/DATA/NetBoot/isos`.

## Signing in

NetBoot is for the administrator only. With `WEBMAIL_URL` set, sign in with
the user name **admin** and the WebMail admin password: one admin password
for all your home apps. NetBoot asks WebMail whether it's right, and
remembers a hash of it for 30 days, so it keeps working while WebMail is
down. Without `WEBMAIL_URL`, NetBoot asks you to create its own admin
password on the first visit.

## Starting a computer from the network

Turn it on and press its boot-menu key (F12 on most Dell, Lenovo and Acer;
F9 on HP; F8 on ASUS; F11 on MSI), then choose the **network / PXE / IPv4**
entry. The **How to boot** page in the app has more, including what to do
about Secure Boot. See also [docs/booting.md](docs/booting.md).

## Windows installs

Windows Setup reads its files from a shared folder:

1. Share the library folder (on ZimaOS: `/DATA/NetBoot`) on your network, read-only if you can.
2. In **Settings › Windows installs**, enter its address (e.g. `\\192.168.1.10\NetBoot`) and a user name.
   Leave the password empty to type it on the computer when Setup asks, or save one for an account that can only read that folder.

Details: [docs/windows.md](docs/windows.md).

## Home accounts

With the [Accounts](https://github.com/Dalexen/gracechurch-accounts) app, set `ACCOUNTS_URL` to its
address (for example `http://192.168.1.20:8094`) and press **Allow** next to NetBoot on
Accounts' Apps page. People then sign in with their home account, and Accounts decides who
may use NetBoot (administrators only). NetBoot keeps a scrambled copy of the list, so
sign-ins keep working while Accounts is off. Without `ACCOUNTS_URL`, NetBoot works as
described above.

## Settings (environment variables)

| Variable | Default | What it does |
| --- | --- | --- |
| `SERVER_IP` | detected | The address computers download from. Set it if detection picks the wrong network card. |
| `INTERFACE` | detected | The network card to answer boot requests on. |
| `DHCP_MODE` | `proxy` | `proxy` works beside any router. `off` answers TFTP only, for routers you've set to hand out `undionly.kpxe` / `snponly.efi` themselves. |
| `WEB_PORT` | `8086` | Port of the pages and boot files. |
| `LIBRARY_DIR` | `/library` | Where `isos/` and `trees/` are, inside the container. |
| `LIBRARY_HINT` | *(empty)* | The same folder as seen on the host, shown on the pages. |
| `DATA_DIR` | `/data` | Settings and downloaded boot programs. |
| `IPXE_BASE` | `https://boot.ipxe.org` | Where iPXE is downloaded from. |
| `WIMBOOT_URL` | latest wimboot release | Where wimboot is downloaded from. |
| `APP_NAME` | `NetBoot` | Name in the header and boot menu. |
| `ACCOUNTS_URL` | (none) | The Accounts app's address, to sign in with home accounts (checked before `WEBMAIL_URL`). |
| `WEBMAIL_URL` | *(empty)* | WebMail's address, to sign in with the WebMail admin password. Empty: NetBoot has its own. |

## Security notes

- Run **one** network-boot server per network.
- The web pages need the admin's sign-in. Keep port 8086 on your own network (or VPN); don't forward it from the internet.
- Boot files (the menu, kernels, ISOs) have to be readable **without** a password, because a starting computer can't sign in. They are refused to addresses outside private networks, but anyone on your network can download your images.
- A saved Windows-share password is sent to computers that start Windows Setup; prefer typing it at the computer, or use a read-only account.

## Files

[docs/files.md](docs/files.md) explains every file.

## The other home apps

**On its own.** Without `ACCOUNTS_URL` or `WEBMAIL_URL`, NetBoot needs
nothing else: the first visit shows a welcome screen that says what it
does, and offers two ways to start: choose a password for its
administrator (then a short list of where to start), or type the address of
your Accounts app to sign in with home accounts.

**With Accounts.** People added in Accounts with a one-time password choose
their own password right on NetBoot's sign-in page, at their first sign-in.

NetBoot shares the "Classic Live" look and the home accounts with [Pemberley WebMail](https://github.com/Dalexen/pemberley-webmail), [Gracechurch Accounts](https://github.com/Dalexen/gracechurch-accounts), [Rosings Arcade](https://github.com/Dalexen/rosings-arcade), [Longbourn Podcasts](https://github.com/Dalexen/longbourn-podcasts), [Lambton Wiki](https://github.com/Dalexen/lambton-wiki), [Meryton Network](https://github.com/Dalexen/meryton-network), [Hunsford Backups](https://github.com/Dalexen/hunsford-backups) and [Kympton Virtual Machines](https://github.com/Dalexen/kympton-vms).
Your own apps can sign people in with the same accounts through the
[Accounts API](https://github.com/Dalexen/gracechurch-accounts-api).

## License

MIT, see [LICENSE](LICENSE). The boot programs it downloads at first start are separate projects:
[iPXE](https://ipxe.org) and [wimboot](https://github.com/ipxe/wimboot) (GPL-2.0), and, installed in the container,
[dnsmasq](https://thekelleys.org.uk/dnsmasq/doc.html) (GPL), [7-Zip](https://7-zip.org) (LGPL) and SYSLINUX memdisk (GPL).

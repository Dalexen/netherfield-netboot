# Installing Windows over the network

Windows Setup itself starts from the network with
[wimboot](https://ipxe.org/wimboot): iPXE downloads `boot.wim` (the small
Windows PE system that runs Setup) and starts it. Setup then needs the rest of
the installation files, mainly `sources/install.wim` or `install.esd`, which can
be several gigabytes. Windows PE can't download them over HTTP, but it can
open a Windows (SMB) shared folder.

So NetBoot extracts the whole ISO into `trees/<id>/` and adds two small files
to Windows PE as it starts:

- `winpeshl.ini` tells Windows PE to run `install.bat` instead of Setup.
- `install.bat` starts networking, connects drive `Z:` to
  `\\server\share\trees\<id>`, and runs `Z:\setup.exe`.

## Setting it up

1. **Share the library folder.** It's the folder mounted at `/library`:
   on ZimaOS, `/DATA/NetBoot` (Files › right-click › Share). On another Linux
   server, a Samba share of the `library` folder. Read-only is enough.
2. In NetBoot, open **Settings › Windows installs** and enter:
   - **Shared folder:** e.g. `\\192.168.1.10\NetBoot`
   - **User name:** an account that can read the share.
   - **Password:** leave empty to type it on the computer (recommended), or
     save it. A saved password is included in `install.bat`, which any
     computer on your network can download.
3. Add a Windows ISO and wait until it shows **Ready**.

## On the computer

Start from the network and pick the Windows entry. You'll see "Starting the
network…", then (if no password is saved) a password prompt, then Windows Setup.

## Notes

- **Drivers.** If Windows PE has no driver for the computer's network card,
  `install.bat` says the network didn't start. Most wired cards work.
- **Secure Boot.** iPXE from boot.ipxe.org isn't signed for Secure Boot. Turn
  Secure Boot off while installing; Windows 11 can have it turned back on
  afterwards.
- **Windows 11 requirements** (TPM 2.0, Secure Boot capable, 4 GB RAM) still
  apply, as with a USB stick.

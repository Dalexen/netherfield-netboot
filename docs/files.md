# A guide to every file

Every source file starts with a header explaining its job, and the code is
commented line by line.

| File | What it does |
| --- | --- |
| `compose.yaml` | Docker Compose for any Linux server (host networking). |
| `zimaos/compose.yaml` | The same for ZimaOS/CasaOS import; downloads the app code from the GitHub release. |
| `Dockerfile` | `node:22-alpine` plus dnsmasq, 7-Zip and SYSLINUX. |
| `app/server.js` | The web server: pages, uploads, and the boot files for computers. Starts everything else. |
| `app/lib/signin.js` | Sign-in for the administrator, shared with the other home apps: through the Accounts app when `ACCOUNTS_URL` is set (with a scrambled copy of the list, so sign-ins work while Accounts is off), else with WebMail accounts (with a 30-day offline fallback), else NetBoot's own admin password. Sign-ins are kept across restarts in `sessions.json` (hashed ids only). |
| `app/lib/config.js` | Settings from environment variables; detects the server's network address. |
| `app/lib/util.js` | HTML escaping, request reading, responses, password hashing, sessions and CSRF protection. |
| `app/lib/store.js` | The settings file (`netherfield.json`) and the activity log. |
| `app/lib/images.js` | The ISO library: uploads, downloads, folder scanning, preparing, deleting, serving extracted files. |
| `app/lib/sevenzip.js` | Lists and extracts the files inside ISOs with 7-Zip (UDF and ISO 9660). |
| `app/lib/detect.js` | Recognises the system family from an ISO's files and decides how to boot it. |
| `app/lib/download.js` | Saves uploads and downloads safely, with progress and SHA-256. |
| `app/lib/bootfiles.js` | Downloads iPXE and wimboot on first start; copies memdisk. |
| `app/lib/dhcp.js` | Writes dnsmasq's settings, runs it, and turns its log into activity entries. |
| `app/lib/ipxe.js` | Writes the iPXE boot menu, and `install.bat` / `winpeshl.ini` for Windows Setup. |
| `app/lib/views.js` | The HTML of every page. |
| `app/lib/icons.js` | The shared "Classic Live" icon set and app logos. |
| `app/public/classic.css` | The shared "Classic Live" theme. |
| `app/public/style.css` | NetBoot-only styles. |
| `app/public/icons.js` | Same as `app/lib/icons.js`, for the browser. |
| `app/public/dialog.js` | The shared "Are you sure?" and notice boxes, drawn inside the page in the classic look (the browser's own `confirm()` pop-ups don't show in some embedded browsers). Forms with `data-confirm` ask through it. |
| `app/public/app.js` | Upload with progress, live status, confirm prompts. |
| `app/public/auth.js` | Warns when "Retype password" doesn't match. |
| `app/public/icon.svg` | The app icon. |

# Installing and updating

Today: Bun and git are required. `git clone`, then `start.sh` (`scripts/start.mjs`): runs `bun install` when the
lockfile, the patches, the install settings or Bun's version changed since the last install; builds or fetches the page
(`scripts/build-ui.mjs --ensure`); fetches the engine by source hash from a GitHub release (`engine/fetch.js`), or builds
it with cargo between releases (Rust). No data migrations (importing upstream's data is an import, not a migration).
Update: `git pull`, then the same script.

## Goal

Nothing to install first, nothing to build, nothing to run by hand: download, run, and the app keeps itself current
from then on, with a way back.

## Launcher

A small native program (Rust, one static binary per platform, no runtime) that the user installs and runs. It owns
versions; the app is data to it.

- **Versions side by side**: each version is a directory with everything it needs: Node, the server, the built page,
  the engine, every native module prebuilt for the platform. Install = unpack next to the others; switch = change which
  one the launcher starts (atomic: rename a pointer file into place). The previous version stays until the next one has
  run, so rollback is switching back.
- **Data outside the app**: user data lives in the platform's data directory (XDG on Linux, `%APPDATA%` on Windows,
  `~/Library/Application Support` on macOS, Termux's home on Android), never in a version directory, so no update
  touches it. An existing checkout's `data/` is adopted in place (the launcher records its path), never copied without
  asking.
- **Running**: starts the current version's server, opens the browser at it, shows a tray icon (open, update, versions,
  logs, quit) on desktops. Headless where there's no desktop (servers, Docker, Termux), with the same commands on its
  CLI: `st update`, `st versions`, `st use <version>`, `st logs`.
- **Developers**: a git checkout is a version too (`st use ./path`), built by the checkout's own scripts; no second
  setup.

## System integration

Launcher install step per platform:

| Platform | Added |
|---|---|
| Windows | Start menu entry; optional desktop shortcut; an Installed apps entry (uninstall, version); optional start at login |
| macOS | the app in Applications (Dock, Launchpad); optional Login Item |
| Linux | a `.desktop` file in `~/.local/share/applications`, icons in the hicolor theme; optional autostart; AppImage and tarball installs get it from `st integrate`, Flatpak does its own |
| Termux | a Termux:Widget shortcut |

- File associations: "Open with" for `.charx`, `.byaf`, lorebook and preset files, passed to the input handlers
  (`core/PLAN.md`). Not PNG or JSON (too generic to claim).
- Link scheme `sillytavern://import?url=…`, so a site's "open in SillyTavern" reaches the import handlers.
- Uninstall removes the app and its integration; data stays unless the user asks to remove it.

## Packages

Per platform, the launcher in the platform's usual form. Each fetches the current version on first run (or carries it,
for offline installs). Every platform, mobile included, on every relevant architecture.

| Platform | Form |
|---|---|
| Windows (x64, arm64) | a signed installer (per-user, no admin), and on winget and Scoop |
| macOS (arm64, x64) | a signed, notarized app in a DMG, and on Homebrew |
| Linux (x64, arm64, armv7) | an AppImage, a tarball, and Flatpak |
| Android | a Termux package now; an app later (OT2) |
| Docker | the existing image, built from the same version archives |

CI builds one version archive per platform from a release commit: Node, the server, the page, the engine and the native
modules, prebuilt and tested on that platform.

## Updating

- **Source**: this fork's GitHub releases (engine and page builds are already released there), with a manifest per
  channel listing versions, their archives per platform, sizes and hashes.
- **Trust**: every manifest and archive is signed (minisign); the launcher carries the public key and refuses anything
  unsigned or altered. HTTPS alone isn't trusted.
- **Channels**: release; staging (every staging commit that passes CI).
- **Flow**: the launcher checks the channel at start and daily, never during a generation. The page shows a notice with
  the release notes. On the user's go-ahead the launcher downloads the archive (resumable), checks its signature,
  unpacks it beside the current version, stops the server, switches, starts the new version and health-checks it; on
  failure it switches back by itself and says why.
- **Rollback**: from the tray or `st use`, to any installed version.

## Our own format changes

While there are no users, a change to our own formats is a hard cutover: the repo keeps no code that converts or reads
an earlier format of ours, and a store opens without checking its format. Data that must carry over (the developer's
own) is converted by a throwaway script run from outside the repo, never committed. Importing upstream SillyTavern's
data is not a migration and stays. How our formats change once there are users is not decided.

## start.sh, Start.bat and config

- `start.sh` / `Start.bat` stay: git installs, their guides, Termux and headless setups, and third-party installers
  (SillyTavern Launcher, Pinokio, StabilityMatrix) call them. They become thin: in a launcher install they hand off to
  the launcher; in a plain checkout they run it as a version, as now (dependencies, page and engine fetched or built,
  then start).
- Remote access (`Remote-Link.cmd`) and the config file become launcher settings shown in the page.

## Headless and remote access

### Headless

A one-line install (downloads the launcher, checks its signature) that installs it as a service: a systemd unit on
Linux, a launchd agent on macOS, a Windows service. Everything over SSH with `st` (status, logs, update, versions,
rollback). Updates run on a user-set schedule, never during a generation, with the health check and rollback.

### Access from other devices

One "Access from other devices" setup in the page: a choice per situation, writing the few settings it needs (listen
addresses, allowed ranges, login, TLS):

| Situation | What it sets up |
|---|---|
| same network | listens on the LAN address; allows the LAN range; login required |
| Tailscale | `tailscale serve` (HTTPS on the tailnet name, no certificates to manage); allows tailnet addresses; Funnel (public through Tailscale) only as its own explicit choice |
| WireGuard or another VPN | listens on that interface's address; allows the VPN's subnet |
| public, with a domain | HTTPS by ACME (Let's Encrypt) itself, or behind the user's reverse proxy (Caddy, nginx) with trusted proxy headers |
| tunnel | Cloudflare Tunnel (what `Remote-Link.cmd` does), run by the launcher |

Invariants: localhost only until a choice is made; never beyond localhost without a login; never public without HTTPS;
the page shows how and from where the app is reachable now.

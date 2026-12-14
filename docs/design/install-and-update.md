# Installing and updating

Today: Bun and git required; `git clone`, then `start.sh` (`scripts/start.mjs`) runs `bun install` when the lockfile,
the patches, the install settings or Bun's version changed since the last install, builds or fetches the page (`scripts/build-ui.mjs --ensure`), and fetches the engine by
source hash from a GitHub release (`engine/fetch.js`), building it with cargo between releases (Rust). There are
no data migrations (importing upstream's data is an import, not one). Updating is `git pull` and the same script.

## The goal

Nothing to install first, nothing to build, nothing to run by hand: download, run, and from then on the app keeps
itself current, with a way back.

## The launcher

A small native program (Rust: one static binary per platform, no runtime) is what the user installs and runs. It
owns versions; the app is data to it.

- **Versions side by side**: each version is a directory holding everything it needs: Node, the server, the page
  built, the engine and every native module prebuilt for the platform. Installing a version is unpacking it next to
  the others; switching is changing which one the launcher starts (atomic: a pointer file renamed into place). The
  previous version stays until the next one has run, so going back is switching back.
- **Data outside the app**: the user's data lives in the platform's data directory (XDG on Linux,
  `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, Termux's home on Android), never in a version's
  directory, so no update touches it. An existing checkout's `data/` is adopted where it is (the launcher records
  its path), never copied without asking.
- **Running**: starts the server of the current version, opens the browser at it, shows a tray icon (open, update,
  versions, logs, quit) on desktops; runs headless where there's no desktop (servers, Docker, Termux) with the same
  commands on its CLI (`st update`, `st versions`, `st use <version>`, `st logs`).
- **Developers**: a git checkout is a version too (`st use ./path`), built by the checkout's own scripts, so working
  on the app needs no second setup.

## Fitting into the system

The launcher's install step, per platform:

| Platform | Added |
|---|---|
| Windows | Start menu entry; optional desktop shortcut; an Installed apps entry (uninstall, version); optional start at login |
| macOS | the app in Applications (Dock, Launchpad); optional Login Item |
| Linux | a `.desktop` file in `~/.local/share/applications`, icons in the hicolor theme; optional autostart; AppImage and tarball installs get it from `st integrate`, Flatpak does its own |
| Termux | a Termux:Widget shortcut |

- File associations: "Open with" for `.charx`, `.byaf`, lorebook and preset files, handed to the input handlers
  (`core/PLAN.md`); not PNG or JSON (too generic to claim).
- A link scheme, `sillytavern://import?url=…`, so a site's "open in SillyTavern" lands in the import handlers.
- Uninstalling removes the app and its integration; the data stays unless the user asks for it to go.

## Packages

Per platform, the launcher in the platform's usual form; each fetches the current version on first run (or carries
it, for offline installs). The platforms are all of them, mobile included, on every relevant architecture.

| Platform | Form |
|---|---|
| Windows (x64, arm64) | a signed installer (per-user, no admin), and on winget and Scoop |
| macOS (arm64, x64) | a signed, notarized app in a DMG, and on Homebrew |
| Linux (x64, arm64, armv7) | an AppImage, a tarball, and Flatpak |
| Android | a Termux package now; an app later (OT2) |
| Docker | the existing image, built from the same version archives |

A version archive per platform is built by CI from a release commit: Node, the server, the page, the engine and the
native modules, prebuilt and tested on that platform.

## Updating

- **Where from**: releases of this fork on GitHub (the engine and page builds are released there already), with a
  manifest per channel listing versions, their archives per platform, sizes and hashes.
- **Trust**: every manifest and archive is signed (minisign); the launcher carries the public key and refuses
  anything unsigned or altered. HTTPS alone isn't trusted.
- **Channels**: release; staging (every staging commit CI passes).
- **The flow**: the launcher checks the channel (at start and daily, never while generating); the page shows a
  notice with what changed (the release notes); on the user's word it downloads the archive (resumable), checks its
  signature, unpacks it beside the current version, stops the server, switches, starts the new version, and checks
  it came up (a health check); if it didn't, it switches back by itself and says why.
- **Rolling back**: from the tray or `st use`, any version still installed.

## Changes to our own data formats

While there are no users, a change to our own formats is a hard cutover: the repo keeps no code that converts or
reads an earlier format of ours, and a store opens without checking what format it was written in. Data that must be
carried over (the developer's own) is converted by a throwaway script run from outside the repo, never committed.
Upstream SillyTavern's data is imported; that is not a migration, and it stays. How our own formats change once there
are users is not decided.

## Also

- `start.sh` / `Start.bat` stay: git installs, their guides, Termux and headless setups, and third-party installers
  (SillyTavern Launcher, Pinokio, StabilityMatrix) call them. They become thin: in a launcher install they hand
  off to the launcher; in a plain checkout they run it as a version, as now (dependencies, the page and engine fetched
  or built, then start).
- Remote access (`Remote-Link.cmd`) and the config file become launcher settings shown in the page.

## Running elsewhere, and reaching it

### Headless

A one-line install (downloads the launcher, checks its signature) that installs it as a service: a systemd unit on
Linux, a launchd agent on macOS, a Windows service. Everything over SSH with `st` (status, logs, update, versions,
rollback); updates on a schedule the user sets, never during a generation, with the health check and rollback.

### From other devices

One "Access from other devices" setup in the page, a choice per situation that writes the few settings it needs
(listen addresses, allowed ranges, login, TLS):

| Situation | What it sets up |
|---|---|
| same network | listens on the LAN address; allows the LAN range; login required |
| Tailscale | `tailscale serve` (HTTPS on the tailnet name, no certificates to manage); allows tailnet addresses; Funnel (public through Tailscale) only as its own explicit choice |
| WireGuard or another VPN | listens on that interface's address; allows the VPN's subnet |
| public, with a domain | HTTPS by ACME (Let's Encrypt) itself, or behind the user's reverse proxy (Caddy, nginx) with trusted proxy headers |
| tunnel | Cloudflare Tunnel (what `Remote-Link.cmd` does), run by the launcher |

Always: localhost only until one is chosen; never beyond localhost without a login; never public without HTTPS; the
page shows how and from where it is reachable now.

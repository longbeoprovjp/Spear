# Repository map

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

## Top level

| Path | What's there |
|---|---|
| [`server/`](../server/) | Everything that runs on the home server: Docker Compose stack, Caddy config, setup, deploy and backup scripts |
| [`api/`](../api/) | **spear-api**, our Rust service (Axum) |
| [`client/`](../client/) | Our fork of Cinny v5.0.3 (only our files and patches): the Spear web app |
| [`element-call/`](../element-call/) | Our fork of Element Call v0.30.2 (only our files and patches): the call UI embedded in Spear |
| [`relay/`](../relay/) | Script that turns a small cloud VM into the internet entrance |
| [`scripts/fork.sh`](../scripts/fork.sh) | Builds the full fork sources in `.forks/` and saves edits back (see [Developing](development.md)) |

## `server/`

| File | Purpose |
|---|---|
| [`docker-compose.yml`](../server/docker-compose.yml) | The whole stack: continuwuity, LiveKit, lk-jwt-service, Cinny, spear-api, Caddy |
| [`Caddyfile`](../server/Caddyfile) | HTTPS, routing, federation block, rate limits, PROXY-protocol trust for the relay |
| [`caddy.Dockerfile`](../server/caddy.Dockerfile) | Caddy with the DuckDNS DNS plugin and the rate-limit plugin |
| [`games.json`](../server/games.json) | The game servers members may start (admin-only file; starts empty) |
| [`add-game.sh`](../server/add-game.sh) | Adds a game from your template (asks for its settings) or removes one, see [Adding a game](games.md) |
| [`game-templates/`](../server/game-templates/) | `example.json`, the pattern to copy for your own games |
| [`game-pictures/`](../server/game-pictures/) | Optional tile pictures, named after the game id |
| `games.env` | Game passwords and settings (created by `add-game.sh`, never committed) |
| [`livekit.yaml`](../server/livekit.yaml) | LiveKit ports and room settings |
| [`setup.sh`](../server/setup.sh) | Creates `.env` with fresh secrets |
| [`go-public.sh`](../server/go-public.sh) | Switches a new install to its permanent domain and a real certificate (**starts a fresh database**) |
| [`sygnal.yaml`](../server/sygnal.yaml) | Push gateway configuration (Web Push app, allowed push services) |
| [`watchdog.sh`](../server/watchdog.sh) | Health checks with phone alerts through Telegram (or ntfy); runs on the server and the relay |
| [`backup.sh`](../server/backup.sh) | Backs up the database, sounds, bot trackers, `.env` and game worlds; restore steps in its header |
| [`offsite-backup.sh`](../server/offsite-backup.sh) | Encrypts backups with [age](https://age-encryption.org) and uploads them to another machine |

## `api/src/` (spear-api)

| File | Purpose |
|---|---|
| [`main.rs`](../api/src/main.rs) | Startup, configuration, routes |
| [`relay.rs`](../api/src/relay.rs) | Receives the relay's SSH and WireGuard report for the Security page |
| [`security.rs`](../api/src/security.rs) | Security page report: reads Caddy's access log, sorts out failed logins and scans |
| [`login.rs`](../api/src/login.rs) | Login guard: one answer for unknown users and wrong passwords, per-account lockout |
| [`auth.rs`](../api/src/auth.rs) | Checks Matrix access tokens (with a short cache); admin list |
| [`sounds.rs`](../api/src/sounds.rs) | Soundboard storage; file types checked by content, not by name |
| [`games.rs`](../api/src/games.rs) | Starts and stops game-server containers through the Docker socket |
| [`gifs.rs`](../api/src/gifs.rs) | GIF search proxy with signed, expiring media links and a small cache |
| [`links.rs`](../api/src/links.rs) | Downloads phishing lists every 6 hours and answers link checks locally |
| [`bots.rs`](../api/src/bots.rs) | Bots page backend: trackers, their rooms, privacy, the Bots space |
| [`web.rs`](../api/src/web.rs) | Web page watcher bot: loads pages people track (public addresses only) and posts when a word appears or goes away |
| [`steam.rs`](../api/src/steam.rs) | Steam bot: resolves profiles, polls Steam every minute, posts changes |
| [`watch.rs`](../api/src/watch.rs) | Watch Together cleanup bot: deletes watch rooms (and their uploaded videos) once the call is empty |
| [`http.rs`](../api/src/http.rs) | Minimal HTTP client for the Docker socket and continuwuity |

## `client/` (Cinny fork)

Only our side of the fork is stored: new files at their real paths, and each changed upstream file as
`patches/<path>.patch`. [`UPSTREAM`](../client/UPSTREAM) pins the Cinny commit. Changes inside upstream files are
marked with `Spear:` comments; new files are named `Spear*`, or live in
[`plugins/spear/`](../client/src/app/plugins/spear/).

| Path | Purpose |
|---|---|
| [`spear.Dockerfile`](../client/spear.Dockerfile) | Rebuilds both forks from upstream + patches, builds Element Call and embeds it into the Cinny build |
| [`patches/`](../client/patches/) | Our changes to upstream Cinny files, one patch per file |
| [`src/app/plugins/spear/`](../client/src/app/plugins/spear/) | Shared logic: [`api.ts`](../client/src/app/plugins/spear/api.ts) (spear-api calls), [`watch.ts`](../client/src/app/plugins/spear/watch.ts) (Watch Together sync), [`gallery.ts`](../client/src/app/plugins/spear/gallery.ts), [`invites.ts`](../client/src/app/plugins/spear/invites.ts), [`linkSafety.ts`](../client/src/app/plugins/spear/linkSafety.ts), [`notifySound.ts`](../client/src/app/plugins/spear/notifySound.ts), [`profile.ts`](../client/src/app/plugins/spear/profile.ts) |
| [`src/app/pages/client/`](../client/src/app/pages/client/) | Pages: [`bots/`](../client/src/app/pages/client/bots/), [`gallery/`](../client/src/app/pages/client/gallery/), [`games/`](../client/src/app/pages/client/games/), [`soundboard/`](../client/src/app/pages/client/soundboard/); always-on features [`SpearGeneralRoom.tsx`](../client/src/app/pages/client/SpearGeneralRoom.tsx), [`SpearLinkGuard.tsx`](../client/src/app/pages/client/SpearLinkGuard.tsx), [`SpearPopups.tsx`](../client/src/app/pages/client/SpearPopups.tsx), mounted in [`ClientNonUIFeatures.tsx`](../client/patches/src/app/pages/client/ClientNonUIFeatures.tsx.patch) |
| [`src/app/features/watch/`](../client/src/app/features/watch/) | Watch Together: the panel shown in watch rooms and the YouTube / SoundCloud / file players |
| [`src/app/pages/client/sidebar/`](../client/src/app/pages/client/sidebar/) | Sidebar buttons: Games, Soundboard, Gallery, Bots |
| [`src/app/pages/Router.tsx`](../client/patches/src/app/pages/Router.tsx.patch), [`paths.ts`](../client/patches/src/app/pages/paths.ts.patch) | Routes for the pages above |
| [`src/app/features/settings/`](../client/src/app/features/settings/) | [Account extras](../client/src/app/features/settings/account/SpearAccount.tsx), [popups & sound](../client/src/app/features/settings/notifications/SpearPopupSettings.tsx), [About](../client/patches/src/app/features/settings/about/About.tsx.patch), [Keyboard Shortcuts](../client/src/app/features/settings/shortcuts/Shortcuts.tsx) |
| [`src/app/state/settings.ts`](../client/patches/src/app/state/settings.ts.patch) | Per-device settings (stored in the browser), including popup position and sound |
| [`src/sw.ts`](../client/patches/src/sw.ts.patch) | Service worker: adds the login token to media requests; animated GIF avatars |

## `element-call/` (Element Call fork)

Same layout as `client/`: [`UPSTREAM`](../element-call/UPSTREAM), new files, and [`patches/`](../element-call/patches/).

| File | Purpose |
|---|---|
| [`spearScreenShare.ts`](../element-call/src/livekit/spearScreenShare.ts) | Screen-share resolution, frame rate, codec, bitrate and simulcast layers |
| [`spearSoundboard.ts`](../element-call/src/livekit/spearSoundboard.ts) | Publishes soundboard clips as an extra encrypted audio track |
| [`spearVolumes.ts`](../element-call/src/livekit/spearVolumes.ts) | How loud each voice and the soundboard play for you; [`volumes.ts`](../element-call/src/volumes.ts) is the same file as in the client |
| [`SpearStreamStats.tsx`](../element-call/src/tile/SpearStreamStats.tsx) | The stats overlay on screen-share tiles |
| [`spearNoiseFilter.ts`](../element-call/src/livekit/spearNoiseFilter.ts) | Microphone noise filter: RNNoise, the browser's filter, or off |
| [`SpearNoiseFilterSelection.tsx`](../element-call/src/settings/SpearNoiseFilterSelection.tsx) | The Noise filter choice in the call's Settings → Audio |

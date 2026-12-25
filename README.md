<p align="center"><img src="assets/spear-icon.svg" width="112" height="112" alt="Spear icon"></p>

# Spear

A self-hosted, end-to-end encrypted, Discord-style chat server for a group of friends: text channels,
voice and video calls, 1440p120 screen sharing, a soundboard, GIFs, a media gallery, game servers and bots.
Friends only need a browser.

**[Try the live demo](https://longbeoprovjp.github.io/Spear/demo/)**: the real web app with made-up friends, running
entirely in your browser ([about the demo](demo/README.md)).

It is built from open-source parts: [Matrix](https://matrix.org) (the chat protocol),
[continuwuity](https://continuwuity.org) (the Matrix server), [Cinny](https://github.com/cinnyapp/cinny) (the web
client, forked here), [Element Call](https://github.com/element-hq/element-call) (calls, forked here) and
[LiveKit](https://livekit.io) (call media), plus our own Rust service, **spear-api**, for everything Matrix doesn't do.

**At a glance:** runs on one home PC in Docker, reachable from the internet even behind an apartment NAT, and
in use by my friends and family since November 2026. ~4,000 lines of Rust in spear-api, a TypeScript/React client
kept as a patch set on top of Cinny, and the deploy, backup, relay and monitoring scripts around them.

## Why I built it

Three reasons. My friends and I lived in Discord, and I wanted a place where we own the server and the data, and
messages are end-to-end encrypted. I didn't want the things we used most, like high-quality screen sharing, big
uploads and a soundboard, to sit behind a subscription. And I wanted a real project with real users to learn
self-hosting, networking and Rust on.

## Screenshots

<p align="center"><img src="assets/screenshots/chat.jpg" alt="A text channel: messages, a shared picture with reactions, a reply, and the member list" width="900"></p>

| Voice call | Public rooms |
|:---:|:---:|
| ![Four people in a voice room, cameras off](assets/screenshots/voice-call.jpg) | ![Explore Community: the server's public rooms and spaces, each with View](assets/screenshots/explore.jpg) |
| **Gallery** | **Soundboard** |
| ![Gallery page: every picture shared in the channels, with filters](assets/screenshots/gallery.jpg) | ![Soundboard page with four clips](assets/screenshots/soundboard.jpg) |
| **Games** | **Bots** |
| ![Games page: games to play together in the browser, and Minecraft, Terraria and Valheim servers with Start buttons](assets/screenshots/games.jpg) | ![Bots page: add a web page watcher, and a bot someone shared](assets/screenshots/bots.jpg) |
| **Quick tour** | **Phone** |
| ![The quick tour new members are offered, here explaining spaces](assets/screenshots/tour.jpg) | <img src="assets/screenshots/phone.jpg" alt="The same channel on a phone" width="260"> |

### Desktop app

<p align="center"><img src="assets/screenshots/desktop-app.png" alt="The Spear desktop app on Linux: a voice call with four people" width="900"></p>

Spear in its own window on Linux. It adds what a browser tab can't: a tray icon, starting at login, system
notifications and **Share with GPU**, screen sharing encoded by your graphics card. Everything that reaches into
your system is off until you switch it on in its settings. Its code isn't in this repository yet.

<p align="center"><img src="assets/screenshots/desktop-settings.jpg" alt="Desktop app settings: server, tray, start at login, notifications, GPU sharing quality and memory use" width="420"></p>

### Native app (currently being built)

<p align="center"><img src="assets/screenshots/native-app.png" alt="The native Spear app, signed in, with spaces on the left and the room list" width="900"></p>

A lightweight client written in Rust (Slint) for chat, calls and screen sharing, aimed at using far less memory
than a browser or an Electron app. The full feature set stays in the web and desktop apps. It is still being built,
and its code isn't in this repository yet.

## How it works

```mermaid
flowchart LR
    B["Friends' browsers<br/>(web app, phone or PC)"]
    subgraph Cloud["Small cloud VM (relay)"]
        R["HAProxy + nftables<br/>passes TLS through,<br/>never decrypts"]
    end
    subgraph Home["Home server, Docker (behind NAT)"]
        C["Caddy<br/>TLS, rate limits"]
        W["Web app<br/>Cinny fork + Element Call fork"]
        M["continuwuity<br/>Matrix server: accounts,<br/>encrypted rooms"]
        J["lk-jwt-service<br/>call tokens"]
        L["LiveKit<br/>call media (SFU)"]
        A["spear-api (Rust)<br/>games, soundboard, GIFs,<br/>link safety, bots"]
        G["Game servers<br/>Minecraft, Terraria, Valheim"]
    end
    B -- "HTTPS 443, call media<br/>7881/tcp + 7882/udp" --> R
    R -- "encrypted tunnel<br/>(home dials out)" --> C
    R -- "UDP media, game ports" --> L
    C --> W
    C --> M
    C --> J
    C --> L
    C --> A
    J -. "checks the user is real" .-> M
    A -- "start / stop" --> G
```

- **Behind a NAT, no open ports at home.** Most apartments block incoming connections, so the home server dials
  *out* to a small relay VM over an encrypted tunnel. The relay forwards traffic without holding any certificates
  or keys: TLS ends at home.
- **Encryption.** Direct messages, new channels (by default) and their calls are end-to-end encrypted; the
  server only stores and forwards ciphertext. spear-api authenticates with the user's Matrix token and never sees message contents.
- **Forks without the pain.** `client/` and `element-call/` store only Spear's own files and a `patches/` folder
  against a pinned upstream commit, so updating Cinny or Element Call is "change the pin, re-apply"
  ([`scripts/fork.sh`](scripts/fork.sh)).
- **Runs itself.** Boot-order and DNS waits, a watchdog with alerts, scheduled local and offsite backups, and a relay
  firewall report ([`server/`](server/), [`relay/`](relay/)).

More: [Architecture](documentation/architecture.md), [Security model](documentation/security.md).

## Stack

| Part | Technology |
|---|---|
| Web client | TypeScript, React, Vite (fork of [Cinny](https://github.com/cinnyapp/cinny)) |
| Calls | [Element Call](https://github.com/element-hq/element-call) fork, [LiveKit](https://livekit.io) SFU, WebRTC, RNNoise noise filter (WebAssembly) |
| Chat server | [Matrix](https://matrix.org) via [continuwuity](https://continuwuity.org) (Rust) |
| Own backend | **spear-api**: Rust, axum, tokio ([`api/`](api/)) |
| Infrastructure | Docker Compose, Caddy (automatic TLS via DuckDNS), HAProxy + nftables relay, WireGuard/Tailscale tunnel, Bash |
| Push | Sygnal (web push for the PWA) |

## Run it

On a Linux machine with Docker and a (free) DuckDNS name:

```bash
git clone https://github.com/longbeoprovjp/Spear ~/Spear && cd ~/Spear/server
./setup.sh                                  # writes .env with fresh secrets
docker compose up -d --build
./go-public.sh chat.example.org <admin>     # certificate, admin account
```

Full steps, including the relay for homes without port forwarding: [Setting up a server](documentation/setup.md).

## How I built it

I built Spear with heavy use of Claude Code, an AI coding agent, which wrote most of the code. My part was the
decisions, the system design and the testing:

- **Building on Matrix and LiveKit** instead of writing a chat server from scratch, and choosing which open-source
  parts to fork (the Cinny web client and Element Call).
- **The relay design for my apartment's NAT:** the home server dials out to a small cloud VM, which passes
  encrypted traffic through without ever holding the TLS keys.
- **The feature list,** from what my friends and family actually asked for: the soundboard, gallery, game
  servers, bots and 1440p120 screen sharing.
- **Testing with real users:** every feature went to my friends and family first, and I tracked down what broke
  for them and got it fixed.

## Documentation

| Page | What's in it |
|---|---|
| [Features](documentation/features.md) | What Spear can do, each feature linked to its code |
| [Architecture](documentation/architecture.md) | How the parts connect: relay, Caddy, chat server, calls, spear-api, ports |
| [Repository map](documentation/repository-map.md) | Where everything lives, folder by folder and file by file |
| [Setting up a server](documentation/setup.md) | Install a new server and make it reachable (port forwarding or a relay VM) |
| [Configuration reference](documentation/configuration.md) | Every `server/.env` setting and what uses it |
| [Running it day to day](documentation/operations.md) | Deploys, invite codes, backups, moving machines, push, monitoring, games, bots |
| [Adding a game](documentation/games.md) | Offer game servers on the Games page: templates, `add-game.sh`, your own games |
| [Security model](documentation/security.md) | What is encrypted, rate limits, the relay firewall, link safety, bots |
| [Troubleshooting](documentation/troubleshooting.md) | Known problems and their fixes |
| [Developing](documentation/development.md) | Building, type checks, tests and code style |

## Quick links

- **Start here:** [Features](documentation/features.md) for what it does, [Architecture](documentation/architecture.md) for how it works.
- **Find code:** [Repository map](documentation/repository-map.md). The forks store only our files and
  `patches/`; `scripts/fork.sh prepare client` builds the full source ([Developing](documentation/development.md)).
- **Run a server:** [Setting up a server](documentation/setup.md) → [Configuration reference](documentation/configuration.md) → [Running it day to day](documentation/operations.md).
- **Something broke:** [Troubleshooting](documentation/troubleshooting.md).
- **Main folders:** [`server/`](server/) · [`api/`](api/) · [`client/`](client/) · [`element-call/`](element-call/) · [`relay/`](relay/)

## Licenses and credits

- Spear's own code (`api/`, `server/`, `relay/`, `scripts/` and the files and patches in the forks) is
  AGPL-3.0 ([`LICENSE`](LICENSE)), the same license as the client it builds on.
- [`client/`](client/) is a fork of [Cinny](https://github.com/cinnyapp/cinny), AGPL-3.0
  ([LICENSE](https://github.com/cinnyapp/cinny/blob/v4.12.8/LICENSE)).
- [`element-call/`](element-call/) is a fork of [Element Call](https://github.com/element-hq/element-call),
  AGPL-3.0 ([LICENSE-AGPL-3.0](https://github.com/element-hq/element-call/blob/v0.20.1/LICENSE-AGPL-3.0)).
- Server components: [continuwuity](https://continuwuity.org) (Apache-2.0),
  [LiveKit server](https://github.com/livekit/livekit) (Apache-2.0),
  [lk-jwt-service](https://github.com/element-hq/lk-jwt-service), [Caddy](https://caddyserver.com) (Apache-2.0)
  with [caddy-dns/duckdns](https://github.com/caddy-dns/duckdns) and
  [mholt/caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) (Apache-2.0).
- Noise filter: [web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor) (MIT), using
  [RNNoise](https://github.com/xiph/rnnoise) (BSD-3-Clause) built by
  [rnnoise-wasm](https://github.com/shiguredo/rnnoise-wasm) (Apache-2.0).
- Quick tour of the left bar: [driver.js](https://github.com/kamranahmedse/driver.js) (MIT).
- Phishing lists: [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database) (MIT) and the
  [OpenPhish community feed](https://openphish.com) (non-commercial use).

Because the client is AGPL-3.0, anyone you serve it to over a network is entitled to its source code. If you run
a modified copy, point the **Source Code** button in Settings → About
([`About.tsx`](client/patches/src/app/features/settings/about/About.tsx.patch)) at your source.

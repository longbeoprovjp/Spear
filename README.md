<p align="center"><img src="assets/spear-icon.svg" width="112" height="112" alt="Spear icon"></p>

# Spear

A self-hosted, end-to-end encrypted, Discord-style chat server for a group of friends: text channels,
voice and video calls, 1440p120 screen sharing, a soundboard, GIFs, a media gallery, game servers and bots.
Friends only need a browser.

It is built from open-source parts: [Matrix](https://matrix.org) (the chat protocol),
[continuwuity](https://continuwuity.org) (the Matrix server), [Cinny](https://github.com/cinnyapp/cinny) (the web
client, forked here), [Element Call](https://github.com/element-hq/element-call) (calls, forked here) and
[LiveKit](https://livekit.io) (call media), plus our own Rust service, **spear-api**, for everything Matrix doesn't do.

## Screenshots

<p align="center"><img src="assets/screenshots/chat.jpg" alt="A text channel: messages, a shared picture with reactions, a reply, and the member list" width="900"></p>

| Voice call | Public rooms |
|:---:|:---:|
| ![Four people in a voice room, cameras off](assets/screenshots/voice-call.jpg) | ![Explore Community: the server's public rooms and spaces, each with View](assets/screenshots/explore.jpg) |
| **Gallery** | **Soundboard** |
| ![Gallery page: every picture shared in the channels, with filters](assets/screenshots/gallery.jpg) | ![Soundboard page with four clips](assets/screenshots/soundboard.jpg) |
| **Game servers** | **Bots** |
| ![Game Servers page: Minecraft, Terraria and Valheim tiles with Start buttons](assets/screenshots/games.jpg) | ![Bots page: add a web page watcher, and a bot someone shared](assets/screenshots/bots.jpg) |

<p align="center"><img src="assets/screenshots/phone.jpg" alt="The same channel on a phone" width="300"><br><b>Phone</b></p>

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
- Phishing lists: [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database) (MIT) and the
  [OpenPhish community feed](https://openphish.com) (non-commercial use).

Because the client is AGPL-3.0, anyone you serve it to over a network is entitled to its source code. If you run
a modified copy, point the **Source Code** button in Settings → About
([`About.tsx`](client/patches/src/app/features/settings/about/About.tsx.patch)) at your source.

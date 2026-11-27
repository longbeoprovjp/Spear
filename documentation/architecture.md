# Architecture

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Developing](development.md)

```
Friends' browsers
      │ HTTPS 443 · call media 7881/tcp + 7882/udp · game ports
      ▼
┌──────────────┐  Tailscale (WireGuard)  ┌────────────────────────── home server (Docker) ──────────────────────────┐
│ relay VM     │ ──────────────────────► │ Caddy ─┬─ /                 Cinny fork (web app) + Element Call fork         │
│ (optional)   │  passes traffic through │ (TLS)  ├─ /_matrix/*        continuwuity   accounts, rooms, encrypted messages│
│ HAProxy +    │  without decrypting it  │        ├─ /sfu/get …        lk-jwt-service call tokens for Matrix users     │
│ nftables     │                         │        ├─ /rtc, /twirp      LiveKit        forwards encrypted call media    │
└──────────────┘                         │        ├─ /api/*            spear-api      games, soundboard, GIFs, links, bots│
                                         │        └─ /test             stream test page                                │
                                         │ LiveKit also listens on 7881/tcp + 7882/udp for media                       │
                                         └─────────────────────────────────────────────────────────────────────────────┘
```

- **Calls:** Cinny → Element Call → `/sfu/get` (lk-jwt-service checks you are a real user here via continuwuity's
  `/openid/userinfo`) → LiveKit. Federation is enabled only for that check; Caddy blocks every other federation
  path, so no outside Matrix server can talk to ours.
- **spear-api** ([`api/src/main.rs`](../api/src/main.rs)) authenticates callers with their Matrix access token
  ([`auth.rs`](../api/src/auth.rs)) and never sees message contents.
- **The relay** exists for homes without port forwarding (apartments, CGNAT). With port forwarding you don't need it.

## Ports

| Port | Proto | Purpose |
|---|---|---|
| 443, 80 | TCP | Web app, Matrix API, call signaling, spear-api (80 only redirects to HTTPS) |
| 7881 | TCP | Call media fallback over TCP |
| 7882 | UDP | Call media |
| 30000 | UDP | Luanti game server (when running) |
| 25565 | TCP | Minecraft game server (when running) |

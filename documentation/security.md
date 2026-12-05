# Security model

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

- **End-to-end encryption is per room.** In encrypted rooms (direct messages, and new channels unless you switch it
  off when creating them), messages, files and call media are encrypted on the sender's device; the server stores
  and forwards ciphertext. Encryption is set by the room, not the server: Cinny asks Element Call for encrypted
  calls only in encrypted rooms. In unencrypted rooms, messages and calls are readable by the server (but still
  encrypted in transit, so the relay, hosting provider and networks can't read them), and newcomers can read the
  full history. People who join an encrypted room later can't read messages sent before they joined. Bot tracker
  rooms are not encrypted (other users can't read private ones, but whoever runs the server could).
- **Signups** need a 2-hour invite code. The first account is created with `go-public.sh` or continuwuity's
  one-time token.
- **Rate limits** ([`Caddyfile`](../server/Caddyfile)), per visitor IP: login 10 per 5 min, signup and code checks
  40 per 10 min, "is this username free?" 15 per 10 min, password change 5 per 10 min, link checks 120 per min, GIF search 60 per 10 min, and 3,000
  requests per minute overall. Over the limit gives HTTP 429, which Cinny shows as "rate-limited".
- **Login guard** ([`login.rs`](../api/src/login.rs)): password logins pass through spear-api. An unknown username
  and a wrong password get the same answer, so bots can't find out which accounts exist. After 5 wrong passwords
  for one username (from any IP), that account refuses logins without checking them for 1 minute, doubling with
  each further miss up to 30 minutes; a correct login resets it. Locks are logged
  (`docker compose logs api | grep login:`). Someone who knows a username can keep it locked by guessing wrong;
  restarting spear-api clears every lock (`docker compose restart api`).
- **Access log** (Settings → Security, admins only): Caddy records requests that don't carry a signed-in session
  (bots, scanners, login attempts) in the `caddy_logs` volume, 20 MiB × 10 files. Friends' chat traffic and call
  connections aren't logged; Caddy leaves out cookies and Authorization headers. The page counts failed and
  blocked logins, scans and server-to-server probes per address.
- **Relay report** ([`relay-report.py`](../relay/relay-report.py)): every 5 minutes the relay sends its failed
  SSH logins (24 h, per address and username), successful SSH logins and its view of the WireGuard tunnel (last
  handshake, data) to the Security page, signed with `SPEAR_RELAY_REPORT_KEY`. No report for 15 minutes shows a
  warning: the relay or the tunnel may be down. Port scans the relay firewall drops aren't counted.
- **Passwords** are stored by continuwuity as Argon2id hashes only. No logins or keys are in the repository.
- **Relay** ([`setup-relay.sh`](../relay/setup-relay.sh)): inbound firewall (only web, call media, game ports,
  Tailscale and rate-limited SSH), per-visitor connection and packet-rate limits. A large DDoS from many machines
  can only be absorbed by the hosting provider.
- **Federation** is blocked except the one endpoint the call service needs.
- **Nothing to see without an account:** the room list and user profiles (names, avatars) need a signed-in user.
  Without one, the only answers are the login and signup flows; "is this username taken" stays open for the
  signup page and is rate-limited.
- **Link safety**: links open only after checks; the phishing lists are downloaded to the server, so clicked links
  never go to a third party.
- **Bots** only see rooms they are in. Only the bot can invite people into tracker rooms, so a private tracker
  contains just its owner and the bot.
- **spear-api** holds the Docker socket (root-equivalent on the host) for game servers; it only acts on games in
  `games.json` and containers named `spear-game-<id>`. Docker-published game ports bypass host firewalls like ufw.
- **Secrets** stay in `server/.env` (mode 600, git-ignored). Backups of `.env` are encrypted before leaving the
  server.

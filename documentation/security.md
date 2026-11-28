# Security model

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Developing](development.md)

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
  40 per 10 min, password change 5 per 10 min, link checks 120 per min, GIF search 60 per 10 min, and 3,000
  requests per minute overall. Over the limit gives HTTP 429, which Cinny shows as "rate-limited".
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

# Troubleshooting

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

| Symptom | Cause and fix |
|---|---|
| "Failed to register. Invalid request." | Cinny shows this for any HTTP 400, usually an expired signup session. Start the signup again. A bad invite code gives a different error |
| Search doesn't find old messages | Server-side search can't read encrypted rooms |
| Images and media don't load | A self-signed certificate stops the service worker. Use a real certificate (`SPEAR_TLS=dns` or `public`) |
| A new feature doesn't appear after a deploy | Close every Spear tab and reopen; the service worker updates on a fresh load |
| "Rate-limited by server" while testing | All devices behind one home IP share the limits; wait 5 minutes |
| Bots page says bots aren't switched on | Check `docker compose logs api \| grep bots:`; the token or key is missing, or the bot account was deactivated |
| Calls connect but there is no audio or video | UDP 7882 isn't reaching the server: check the relay or port forward, and that `SPEAR_RELAY_IP` is the public IP |
| A Caddyfile change has no effect | `docker compose up -d --force-recreate caddy` |
| After a reboot: links never get new phishing lists, GIF/Steam lookups fail, Caddy logs `lookup acme-v02... connection refused` | Containers started before the DNS settings were written (e.g. by Tailscale) and have no DNS server. Now: `docker compose up -d --force-recreate`. For good: `sudo bash server/setup-boot-order.sh` (Docker then waits for DNS at boot, and for the relay tunnel if the machine has one) |
| Adding a sound says "permission denied" | The sounds volume is owned by root (e.g. after copying volumes to a new machine): `docker run --rm -v server_spear_sounds:/s caddy:2.11.9 chown -R 65534:65534 /s` |
| "Too many wrong passwords for this account" | The login guard locked it after 5 misses (up to 30 min). To unlock everyone now: `docker compose restart api`; see who tried with `docker compose logs api \| grep login:` |

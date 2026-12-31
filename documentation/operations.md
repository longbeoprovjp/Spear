# Running it day to day

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

## Deploying an update

```bash
cd ~/Spear && git pull
cd server
docker compose build cinny api caddy   # only what changed
docker compose up -d
```

- If the [`Caddyfile`](../server/Caddyfile) changed, run `docker compose up -d --force-recreate caddy`. It is
  mounted from the host, and `git pull` replaces the file, which the running container doesn't notice.
- Restarting `continuwuity` drops anyone halfway through signing up; avoid it while friends are registering.
- After a client update, people may need to close every Spear tab once so the new service worker takes over.

## Invite codes and accounts

- Settings → Account → **Invite codes** (admins only) makes a code that works for 2 hours, for any number of
  signups, then is deleted. **Copy signup link** gives a link with the code filled in.
- Without a valid code, the server refuses every signup.
- Admin commands are typed in the server's admin room, e.g. `!admin users list`,
  `!admin users reset-password <user> <password>`, `!admin token issue --max-age 2h`.

## Backups

[`backup.sh`](../server/backup.sh) stops continuwuity for a few seconds, archives the database, soundboard clips,
bot trackers, `.env` and the game worlds into `~/spear-backups`, keeps the newest `KEEP` of each (`KEEP_GAMES`,
2, for the worlds), then runs
[`offsite-backup.sh`](../server/offsite-backup.sh), which encrypts new archives with age and uploads them with rsync.

```cron
30 2 * * 0 cd $HOME/Spear/server && KEEP=3 ./backup.sh >> $HOME/spear-backups/backup.log 2>&1
```

- Every run is noted in `~/spear-backups/backup.log`, also when you run `./backup.sh` by hand (it copies its
  output there unless cron already does). A run that stops partway or encounters a game backup
  error exits nonzero and ends with a `backup FAILED` line. A game error still allows the remaining worlds
  and any scheduled offsite copy to run.
- `./backup.sh games` saves only the game worlds, without stopping the chat server (e.g. before a game update).
  A running game may write while it is copied: stop it first to be sure.
- Use a dedicated SSH key restricted on the receiving machine to write-only uploads (`rrsync -wo` in its
  `authorized_keys`), so a compromised server can't read or delete old backups. Prune old files on the receiver.
- Keep the age **private** key off the server, and keep a second copy of it somewhere safe. Without it the
  backups can't be restored.
- Restore steps are in the header of [`backup.sh`](../server/backup.sh); decrypt first with
  `age -d -i <private-key-file> <file>.age > <file>`.

## Moving to a new machine

The data is small (tens of MB for a friend group), so a move takes under a minute of downtime:

1. On the new machine: Docker, Tailscale, clone the repository, copy `.env` (adjust `DOCKER_GID`), run
   `docker compose build`.
2. On the old machine: `docker compose stop`.
3. Copy the volumes `server_continuwuity_data`, `server_spear_sounds`, `server_spear_bots`, `server_caddy_data`
   and `server_caddy_config`, e.g. `docker run --rm -v <vol>:/d caddy:2.11.9 tar c -C /d .` piped into the same
   command with `tar x` on the new machine.
   Copying as root leaves the sounds and bots volumes owned by root, and spear-api (user 65534) then can't save
   ("permission denied" when adding a sound). Give them back afterwards:
   `docker run --rm -v server_spear_sounds:/s -v server_spear_bots:/b caddy:2.11.9 chown -R 65534:65534 /s /b`
4. On the new machine: `docker compose up -d`.
5. Re-run [`setup-relay.sh`](../relay/setup-relay.sh) with the new machine's Tailscale IP (or update your port
   forwards).
6. Move the backup cron job and the offsite SSH key. Keep the old machine's data until the new one has run for a
   while.

## Push notifications

1. Generate the Web Push key pair on the server (the private key never leaves it; `server/push/` is git-ignored):
   ```bash
   cd ~/Spear/server && mkdir -p push && chmod 700 push
   openssl ecparam -name prime256v1 -genkey -noout -out push/vapid_private.pem && chmod 644 push/vapid_private.pem
   echo "SPEAR_VAPID_PUBLIC=$(openssl ec -in push/vapid_private.pem -pubout -outform DER | tail -c 65 | base64 -w0 | tr '+/' '-_' | tr -d '=')" >> .env
   docker compose up -d sygnal caddy
   ```
2. Each person turns on **Push notifications** per device. continuwuity sends notifications to
   `https://<domain>/_matrix/push/v1/notify` (Caddy routes only that path to Sygnal), and Sygnal delivers them only to
   the big push services listed in [`sygnal.yaml`](../server/sygnal.yaml). Push payloads are encrypted for the device;
   in encrypted rooms they contain who wrote where, not the message.

Changing the key pair invalidates every device's subscription; people turn push off and on again.

## Monitoring and alerts

[`watchdog.sh`](../server/watchdog.sh) runs every minute from cron on both the server and the relay, so each watches
the other. After `FAIL_AFTER` failed runs in a row it sends one alert, and one when the check recovers, to a
Telegram bot (and/or an [ntfy](https://ntfy.sh) topic):

1. In Telegram, send `/newbot` to **@BotFather** and keep the token it gives you.
2. Open your new bot and tap **Start**.
3. Find your chat ID: open `https://api.telegram.org/bot<token>/getUpdates` and look for `"chat":{"id":...}`.
4. Put `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in the config below, then run `server/watchdog.sh --test`.

- **Relay checks:** the chat server and the call service through the same path friends use.
- **Server checks:** the public address (DNS, relay and back), that every Compose service is running, disk space,
  and that the newest backup is at most 8 days old.

Configuration goes in `~/.config/spear-watchdog.conf` on each machine (mode 600); the format is in the script's
header. Treat the bot token (and the ntfy topic name) like a password.

## Game servers

Members start and stop games on the **Games** page; none are set up at first. Describe a game in
`server/game-templates/` and add it with `server/add-game.sh <id>`: see [Adding a game](games.md). Each runs as a
container named `spear-game-<id>` with its world in a Docker volume of the same name. spear-api only ever runs what
[`games.json`](../server/games.json) lists. Game ports must be forwarded (relay argument or router) to be reachable
from outside.

## Bots

The Bots page needs a bot account and, for the Steam bot, a Steam Web API key:

1. Make an invite code and register a normal account for the bot (e.g. `steambot`).
2. Put its access token in `SPEAR_STEAMBOT_TOKEN` and the Steam key in `SPEAR_STEAM_KEY`, then
   `docker compose up -d api`. The log should show `bots: signed in as @steambot:…`.
3. The **Bots** space is created the first time someone opens the Bots page.

The web page watcher needs only the bot account. It reads a page's text without running its scripts, so pages that
load their content with JavaScript, need a login, or block bots won't work; the bot says so in its first message when
the page has almost no text. It refuses links to private and local addresses (this machine, the LAN, Tailscale).

Tracked Steam profiles need **My profile** and **Game details** set to Public in Steam's privacy settings. Lobby
links appear only in games that use Steam's own lobby system; in-game room codes can't be detected.

## Watch Together cleanup

Watch Together rooms are temporary. A bot account with server-admin rights deletes them once their call is empty:

1. In the admin room: `!admin users create-user watchbot` (the reply shows the password), then
   `!admin users make-user-admin @watchbot:<your server>`.
2. Log in as the bot to get an access token, put it in `SPEAR_WATCHBOT_TOKEN`, then `docker compose up -d api`.
   The log should show `watch: signed in as @watchbot:…`.

The Watch page invites the bot into each watch room it opens. Every 20 seconds the bot checks its rooms; when a call
has been empty for 2 minutes (or nobody joined within 30 minutes of creation) it makes each member leave
(`!admin users force-leave-room`), bans the room 15 seconds later (`!admin rooms moderation ban-room`) and deletes
the videos uploaded to it (`!admin media delete`). continuwuity has no command that erases a room, so the room's
encrypted history stays in the database. If the room belongs to a space, invite the bot to the space and make it a
moderator so it can also take the room out of the space's room list.

The token belongs to a server admin: keep `.env` private.

## Relay report (Security page)

The relay sends its SSH login attempts and WireGuard tunnel status to Settings → Security every 5 minutes.
Set it up once: put a random key in `server/.env` as `SPEAR_RELAY_REPORT_KEY` (`openssl rand -hex 32`),
`docker compose up -d api`, then on the relay:
`sudo relay/install-relay-report.sh https://<SPEAR_HOST>/api/relay/report <the key>`.
Check it there with `systemctl list-timers spear-relay-report.timer` and `journalctl -u spear-relay-report`.

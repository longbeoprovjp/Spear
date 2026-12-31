# Setting up a server

[← README](../README.md) · [Features](features.md) · [Architecture](architecture.md) · [Repository map](repository-map.md) · [Setting up a server](setup.md) · [Configuration reference](configuration.md) · [Running it day to day](operations.md) · [Security model](security.md) · [Troubleshooting](troubleshooting.md) · [Adding a game](games.md) · [Developing](development.md)

## Setting up a server

### What you need

- A Linux machine that stays on, wired to the network. No graphics card is needed.
  4 cores and 8 GB of RAM run the chat and calls comfortably; 16 GB leaves room for large uploads and game servers.
- Debian 13 or Ubuntu Server 24.04/26.04 (no desktop). Install Docker from
  [Docker's apt repository](https://docs.docker.com/engine/install/), not the snap package.
- A domain name. A free [DuckDNS](https://www.duckdns.org) name works and lets you get a real certificate without
  opening any ports. A real certificate is required: with a self-signed one, browsers refuse to run the service
  worker and images and media won't load.

### Install

```bash
git clone <this repository> ~/Spear
cd ~/Spear/server
./setup.sh                       # writes .env with fresh secrets
docker compose up -d --build     # first start (self-signed certificate for now)
# add DUCKDNS_TOKEN=<token from duckdns.org> to .env
./go-public.sh chat.example.org <admin-username>
```

[`go-public.sh`](../server/go-public.sh) points the domain at the server, gets a Let's Encrypt certificate through
DuckDNS, creates the admin account and prints its temporary password. Log in at `https://chat.example.org`, change
the password under Settings → Account, then make invite codes for your friends there.

The domain becomes part of every account (`@name:chat.example.org`) and **can't be changed later** without starting
a fresh database, so pick it once.

Add your admin's Matrix ID to `SPEAR_ADMINS` in `.env` (comma-separated) and run `docker compose up -d api`; that
lets you delete anyone's soundboard clip or tracker.

## Making it reachable from the internet

Until this step the server only works at home and over [Tailscale](https://tailscale.com).

### Option 1: port forwarding

Forward TCP 80, 443, 7881 and UDP 7882 (plus game ports) from your router to the server, point the domain at your
public IP, and set `SPEAR_RELAY_IP=<your public IP>` in `.env` so LiveKit advertises it.

### Option 2: a relay VM (no port forwarding possible)

A small cloud VM receives the traffic and passes it to the home server over Tailscale. It never decrypts anything:
HTTPS ends at the home server's Caddy, and call media is end-to-end encrypted. Your home IP is never published.

1. Rent a small VM with unmetered traffic (a 2-core / 4 GB VPS is plenty; peak call traffic is roughly 300 Mbps
   when one person streams 1440p120 to nine viewers). Pick the region between you and most of your friends.
2. Put the home server and the VM on the same Tailscale network.
3. Copy [`relay/setup-relay.sh`](../relay/setup-relay.sh) to the VM and run
   `sudo ./setup-relay.sh <home-server-tailscale-ip>` (game ports go behind it, e.g. `udp:27015`). It installs Tailscale, HAProxy and
   nftables, adds a firewall and per-visitor limits, and prints the VM's public and Tailscale IPs.
4. On the home server, set in `.env`: `SPEAR_RELAY_IP=<VM public IP>` and `SPEAR_PROXY_ALLOW=<VM tailscale IP>/32`,
   then `docker compose up -d livekit caddy`.
5. Point the domain at the VM's public IP.
6. In the Tailscale admin console, disable key expiry for the server and the VM, or the connection stops after
   180 days.

The script is safe to re-run: it rewrites its own configuration, which is also how you point the relay at a new
home server.

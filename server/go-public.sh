#!/usr/bin/env bash
# Moves the server from IP testing (self-signed cert) to a real domain. One-way step:
#
#   * The server name is baked into every account and room, so this STARTS A FRESH DATABASE.
#     The old one is backed up first (./backup.sh) and its volume is kept until you delete it.
#   * Caddy gets a real Let's Encrypt certificate: no browser warnings, images load.
#   * The first account (server admin) is created directly, with a random password printed
#     at the end. Log in with it and change it under Settings.
#
# Two ways to run it:
#
#   Home only (no relay yet), DuckDNS domain:
#     ./go-public.sh <domain> <admin-username>
#     The domain is pointed at this machine's LAN address and the certificate is issued
#     through DuckDNS (needs DUCKDNS_TOKEN in .env). Nothing is opened to the internet;
#     it works at home and over Tailscale (subnet route).
#
#   Behind the relay (relay/setup-relay.sh):
#     ./go-public.sh <domain> <admin-username> <relay-public-ip> <relay-tailscale-ip>
#     LiveKit advertises the relay's IP. With DUCKDNS_TOKEN set, the certificate still comes
#     through DuckDNS; otherwise through ports 80/443 on the relay.
#
#   e.g. ./go-public.sh myfriends.duckdns.org alice
set -euo pipefail
cd "$(dirname "$0")"

if [[ $# -ne 2 && $# -ne 4 ]]; then
  sed -n '2,24p' "$0"; exit 1
fi
DOMAIN=$1 ADMIN=$2 RELAY_IP=${3:-} RELAY_TS_IP=${4:-}
ip_re='^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'
[[ $DOMAIN =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Domain looks wrong: $DOMAIN"; exit 1; }
[[ $ADMIN =~ ^[a-z0-9._=-]+$ ]] || { echo "Admin username: lowercase letters, digits, . _ = - only"; exit 1; }
if [[ -n $RELAY_IP ]]; then
  [[ $RELAY_IP =~ $ip_re ]] || { echo "Relay public IP looks wrong: $RELAY_IP"; exit 1; }
  [[ $RELAY_TS_IP =~ ^100\. ]] || { echo "Relay Tailscale IP should start with 100.: $RELAY_TS_IP"; exit 1; }
fi
[[ -f .env ]] || { echo "No .env here; run ./setup.sh first."; exit 1; }

DUCKDNS_TOKEN=$(grep -E '^DUCKDNS_TOKEN=' .env | cut -d= -f2- | tr -d "'\"" || true)
if [[ -n $DUCKDNS_TOKEN ]]; then
  TLS_MODE=dns
elif [[ -n $RELAY_IP ]]; then
  TLS_MODE=public
else
  echo "Home-only mode needs DUCKDNS_TOKEN in .env (from duckdns.org) for the certificate."; exit 1
fi

if [[ -n $RELAY_IP ]]; then
  TARGET_IP=$RELAY_IP
else
  TARGET_IP=$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
fi

echo "==> Checks"
if [[ -n $DUCKDNS_TOKEN && $DOMAIN == *.duckdns.org ]]; then
  sub=${DOMAIN%.duckdns.org}
  answer=$(curl -fsS -m 10 "https://www.duckdns.org/update?domains=${sub}&token=${DUCKDNS_TOKEN}&ip=${TARGET_IP}" || true)
  [[ $answer == OK ]] || { echo "    DuckDNS refused the update (wrong token or subdomain?)"; exit 1; }
  echo "    DuckDNS: $DOMAIN -> $TARGET_IP"
fi
resolved=""
for _ in $(seq 1 20); do
  resolved=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')
  [[ $resolved == "$TARGET_IP" ]] && break
  sleep 3
done
if [[ $resolved != "$TARGET_IP" ]]; then
  echo "    $DOMAIN resolves to '${resolved:-nothing}' here, not $TARGET_IP."
  echo "    If the domain is right on duckdns.org, your router/DNS may block public names that point"
  echo "    at private addresses (DNS rebinding protection). Fix that first, then retry."
  exit 1
fi
echo "    $DOMAIN -> $TARGET_IP ok"
if [[ -n $RELAY_IP ]]; then
  if curl -s -m 8 -o /dev/null "http://$DOMAIN/"; then
    echo "    relay answers on port 80 ok"
  else
    echo "    WARNING: http://$DOMAIN/ did not answer. Check the relay and the cloud firewall (TCP 80/443)."
  fi
fi

current=$(grep -E '^SPEAR_HOST=' .env | cut -d= -f2-)
cat <<EOF

This switches the server name from '$current' to '$DOMAIN' and starts a FRESH database.
Every account and message on '$current' stays in the backup but will not be usable.
EOF
read -rp "Type the domain to continue: " confirm
[[ $confirm == "$DOMAIN" ]] || { echo "Cancelled."; exit 1; }

echo "==> Backing up the current database"
./backup.sh

echo "==> Updating .env (old copy: .env.before-public)"
cp -p .env .env.before-public
setvar() {
  local key=$1 val=$2
  if grep -qE "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=${val}|" .env
  else
    printf '%s=%s\n' "$key" "$val" >> .env
  fi
}
setvar SPEAR_HOST "$DOMAIN"
setvar SPEAR_TLS "$TLS_MODE"
setvar SPEAR_INSECURE_TLS ""
setvar SPEAR_RELAY_IP "$RELAY_IP"
setvar SPEAR_PROXY_ALLOW "${RELAY_TS_IP:+$RELAY_TS_IP/32}"
setvar SPEAR_BIND 0.0.0.0
setvar SPEAR_AUTO_JOIN '[]'   # old room addresses belong to the old server name

project=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
old_volume="${project}_continuwuity_data"
keep_volume="${project}_continuwuity_data_before_public_$(date +%Y%m%d)"

echo "==> Keeping the old database as volume $keep_volume"
docker compose stop continuwuity >/dev/null
docker compose rm -f continuwuity >/dev/null
docker volume create "$keep_volume" >/dev/null
docker run --rm -v "$old_volume":/from -v "$keep_volume":/to caddy:2.11.9 sh -c 'cp -a /from/. /to/'
docker volume rm "$old_volume" >/dev/null

echo "==> Creating the admin account @$ADMIN:$DOMAIN"
docker compose run -d --name spear-admin-init continuwuity \
  /sbin/conduwuit --execute "users create-user $ADMIN" >/dev/null
password=""
for _ in $(seq 1 30); do
  sleep 1
  # continuwuity prints "Created user @name:host with password" and the password on the next line.
  password=$(docker logs spear-admin-init 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -A1 "Created user" \
    | grep -oE '[A-Za-z0-9]{16,}' | tail -1 || true)
  [[ -n $password ]] && break
done
docker stop spear-admin-init >/dev/null; docker rm spear-admin-init >/dev/null
[[ -n $password ]] || { echo "Could not read the admin password from the logs; see 'docker compose logs continuwuity'."; exit 1; }

echo "==> Restarting the stack with the new settings"
docker compose up -d --build caddy
docker compose up -d

echo "==> Waiting for the certificate"
for _ in $(seq 1 60); do
  if curl -fsS -m 5 -o /dev/null "https://$DOMAIN/_matrix/client/versions" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
[[ ${ok:-0} == 1 ]] && echo "    https://$DOMAIN is up with a valid certificate" \
  || echo "    Not reachable with a valid cert yet; check 'docker compose logs caddy'."

cat <<EOF

Done.
  Open:          https://$DOMAIN
  Admin login:   $ADMIN
  Temp password: $password      (change it under Settings -> Account)
  Invite codes:  Settings -> Account -> Invite codes (2-hour codes; admins only)
Old database kept as Docker volume '$keep_volume' (delete with: docker volume rm $keep_volume).
EOF

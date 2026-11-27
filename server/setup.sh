#!/usr/bin/env bash
# Creates server/.env with fresh secrets. Safe to re-run: it refuses to overwrite.
set -euo pipefail
cd "$(dirname "$0")"

if [[ -f .env ]]; then
  echo ".env already exists; delete it first if you want new secrets."
  exit 1
fi

detected_ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
read -rp "Server LAN IP or hostname [${detected_ip}]: " host
host=${host:-$detected_ip}

read -rp "Code for the /test stream page [random]: " invite
invite=${invite:-$(openssl rand -hex 4)}

cat > .env <<EOF
SPEAR_HOST=${host}
SPEAR_INVITE=${invite}
LIVEKIT_API_KEY=spear$(openssl rand -hex 4)
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
# Group that owns the Docker socket, so spear-api can start game servers.
DOCKER_GID=$(stat -c %g /var/run/docker.sock 2>/dev/null || echo 999)
# Set to TRUE to accept the Minecraft EULA (https://aka.ms/MinecraftEULA) and allow Minecraft.
SPEAR_MINECRAFT_EULA=
EOF
chmod 600 .env

echo
echo "Wrote server/.env"
echo "  Open:        https://${host}"
echo "  /test code:   ${invite}"
echo "  Signups: the first account uses the one-time token continuwuity prints at first start;"
echo "  after that admins make 2-hour codes in Settings -> Account -> Invite codes."
echo "Next: docker compose up -d --build"

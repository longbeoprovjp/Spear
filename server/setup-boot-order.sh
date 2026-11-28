#!/usr/bin/env bash
# Boot order for Docker on the chat server (or any machine that runs containers). Docker
# starts only after
#   1. /etc/resolv.conf has a DNS server. Tools like Tailscale write that file a few seconds into boot; containers
#      started before it get no usable DNS until they are recreated or restarted: certificate renewal,
#      phishing-list updates, Steam and GIF lookups all fail. Happens with network_mode: host and normal networks.
#   2. the WireGuard tunnel to the relay, on machines that have it (otherwise calls don't work after a reboot).
# Takes effect at the next boot; restarts nothing now.   sudo bash ~/Spear/server/setup-boot-order.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run it with sudo."; exit 1; }
d=/etc/systemd/system/docker.service.d
install -d "$d"
cat > "$d/wait-for-dns.conf" <<'EOF'
[Unit]
After=tailscaled.service network-online.target
Wants=network-online.target
[Service]
# Wait up to 60 s for a nameserver line; start anyway after that so a DNS problem never keeps the services down.
ExecStartPre=/bin/sh -c 'for i in $(seq 60); do grep -q "^nameserver" /etc/resolv.conf && exit 0; sleep 1; done; echo "no DNS server yet, starting anyway"'
EOF
if systemctl cat wg-quick@wg-relay.service >/dev/null 2>&1 && [[ -f /etc/wireguard/wg-relay.conf ]]; then
  printf '[Unit]\nWants=wg-quick@wg-relay.service\nAfter=wg-quick@wg-relay.service\n' > "$d/wait-for-tunnel.conf"
  echo "This machine has the relay tunnel: Docker also waits for it."
fi
systemctl daemon-reload
systemctl show docker -p After | grep -oE 'wg-quick@wg-relay.service|tailscaled.service' | sort -u
echo "Done. Applies from the next boot."

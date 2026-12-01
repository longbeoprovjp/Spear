#!/usr/bin/env bash
# Installs the relay report (relay-report.py) on the relay VPS: every 5 minutes it sends SSH login
# attempts and the WireGuard tunnel status to Spear's Security page.
#   sudo ./install-relay-report.sh https://<your Spear host>/api/relay/report <key>
# <key> = SPEAR_RELAY_REPORT_KEY from server/.env on the Spear server.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run with sudo."; exit 1; }
url=${1:?report URL}; key=${2:?key}
install -d -m 700 /etc/spear
install -m 755 "$(dirname "$0")/relay-report.py" /usr/local/bin/spear-relay-report
printf 'REPORT_URL=%s\n' "$url" > /etc/spear/relay-report.conf
umask 077; printf '%s\n' "$key" > /etc/spear/relay-report.key
cat > /etc/systemd/system/spear-relay-report.service <<'UNIT'
[Unit]
Description=Send SSH and WireGuard status to Spear's Security page
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/spear-relay-report
UNIT
cat > /etc/systemd/system/spear-relay-report.timer <<'UNIT'
[Unit]
Description=Relay report every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now spear-relay-report.timer
systemctl start spear-relay-report.service && echo "Sent the first report."

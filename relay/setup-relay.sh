#!/usr/bin/env bash
# Turns a small cloud VM into the internet entrance for a Spear server that sits behind NAT
# (no port forwarding at home). Friends connect to the VM's public IP; the VM passes traffic
# through to the home server over Tailscale. It never decrypts anything: HTTPS ends at the
# home server's Caddy, and calls are end-to-end encrypted on top of that.
#
#   TCP 443        -> home :443 via HAProxy with a PROXY v2 header (keeps visitors' real IPs)
#   TCP 80         -> home :80  via HAProxy, plain (Let's Encrypt checks and http->https)
#   TCP 7881, UDP 7882 -> home LiveKit (call media), kernel forwarding (nftables DNAT)
#   extra ports    -> home game servers, same way (default: udp:30000 Luanti, tcp:25565 Minecraft)
#
# Abuse protection (one attacker; a large DDoS from many machines needs the provider's protection):
#   firewall: inbound only 80/443, Tailscale, and SSH limited to 4 new connections/min per address
#   HAProxy: per-address limits on new and open connections
#   forwarded ports: per-address packet-rate caps (call media ~5x a 1440p120 stream)
#   LLMNR (systemd-resolved, port 5355) switched off
#
# Usage (Ubuntu 22.04+/Debian 12+, as root):
#   sudo ./setup-relay.sh <home-server-tailscale-ip> [proto:port ...]
#   e.g. sudo ./setup-relay.sh 100.101.102.103 udp:30000 tcp:25565
# Optional: TS_AUTHKEY=tskey-... to join the tailnet without the browser login.
# Safe to re-run: it rewrites its own config each time.
#
# Then, on the home server: SPEAR_PROXY_ALLOW=<this VM's tailscale IP>/32 and
# SPEAR_RELAY_IP=<this VM's public IP> in server/.env (server/go-public.sh does this).
# Cloud firewall (provider's web console) must allow inbound TCP 80, 443, 7881, UDP 7882
# and the game ports.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run as root (sudo)."; exit 1; fi
HOME_IP=${1:-}
if [[ ! $HOME_IP =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: sudo $0 <home-server-tailscale-ip (100.x.y.z)> [proto:port ...]"; exit 1
fi
shift
EXTRA=("$@")
[[ ${#EXTRA[@]} -eq 0 ]] && EXTRA=(udp:30000 tcp:25565)

export DEBIAN_FRONTEND=noninteractive
echo "==> Packages"
apt-get update -q
apt-get install -y -q curl haproxy nftables

echo "==> Tailscale"
if ! command -v tailscale >/dev/null; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
systemctl enable --now tailscaled
if ! tailscale status >/dev/null 2>&1; then
  if [[ -n ${TS_AUTHKEY:-} ]]; then
    tailscale up --hostname=spear-relay --authkey="$TS_AUTHKEY"
  else
    echo "Open the login link below to add this VM to your tailnet:"
    tailscale up --hostname=spear-relay
  fi
fi
RELAY_TS_IP=$(tailscale ip -4)

echo "==> IP forwarding"
cat > /etc/sysctl.d/90-spear-relay.conf <<'EOF'
net.ipv4.ip_forward = 1
EOF
sysctl -q -p /etc/sysctl.d/90-spear-relay.conf

echo "==> HAProxy (TCP 80/443)"
cat > /etc/haproxy/haproxy.cfg <<EOF
# Written by setup-relay.sh. Plain TCP passthrough; TLS is terminated at home.
global
    maxconn 4096
defaults
    mode tcp
    timeout connect 5s
    timeout client 1h
    timeout server 1h
    timeout tunnel 1h
frontend https_in
    bind :443
    # Per-visitor limits: a browser uses a handful of connections; floods get refused here
    # instead of reaching home.
    stick-table type ip size 100k expire 2m store conn_rate(10s),conn_cur
    tcp-request connection track-sc0 src
    tcp-request connection reject if { sc0_conn_rate gt 60 } || { sc0_conn_cur gt 100 }
    default_backend home_https
backend home_https
    server home ${HOME_IP}:443 send-proxy-v2
frontend http_in
    bind :80
    stick-table type ip size 100k expire 2m store conn_rate(10s),conn_cur
    tcp-request connection track-sc0 src
    tcp-request connection reject if { sc0_conn_rate gt 30 } || { sc0_conn_cur gt 20 }
    default_backend home_http
backend home_http
    server home ${HOME_IP}:80
EOF
haproxy -c -q -f /etc/haproxy/haproxy.cfg
systemctl enable -q haproxy
systemctl restart haproxy

echo "==> nftables (LiveKit media + game ports, firewall, rate limits)"
dnat_rules=""
rate_rules=""
for p in tcp:7881 udp:7882 "${EXTRA[@]}"; do
  proto=${p%%:*}; port=${p##*:}
  [[ $proto =~ ^(tcp|udp)$ && $port =~ ^[0-9]+$ ]] || { echo "Bad port spec: $p"; exit 1; }
  dnat_rules+="        iifname != \"tailscale0\" ${proto} dport ${port} dnat to ${HOME_IP}"$'\n'
  # Packets per second per sender. A 1440p120 screen share is ~4000 pps.
  pps=5000; [[ $p == udp:7882 ]] && pps=20000
  rate_rules+="        ${proto} dport ${port} update @fwd_rate { ip saddr . ${proto} dport limit rate over ${pps}/second burst $((pps / 2)) packets } counter drop"$'\n'
done
cat > /etc/spear-relay.nft <<EOF
# Written by setup-relay.sh
table ip spear_relay
delete table ip spear_relay
table ip spear_relay {
    chain prerouting {
        type nat hook prerouting priority dstnat;
${dnat_rules}    }
    chain postrouting {
        type nat hook postrouting priority srcnat;
        # Replies must come back through this VM, so present our tailnet address to home.
        oifname "tailscale0" ip daddr ${HOME_IP} masquerade
    }
    chain forward {
        type filter hook forward priority mangle;
        # Tailscale's MTU is smaller than the internet's; keep TCP segments fitting.
        tcp flags syn tcp option maxseg size set rt mtu
    }
}

table inet spear_guard
delete table inet spear_guard
table inet spear_guard {
    set fwd_rate {
        type ipv4_addr . inet_service; flags dynamic; timeout 1m; size 65536;
    }
    chain input {
        # Runs before Tailscale's own rules; anything not allowed here is dropped.
        type filter hook input priority filter - 10; policy drop;
        ct state established,related accept
        ct state invalid drop
        iif "lo" accept
        iifname "tailscale0" accept
        meta l4proto ipv6-icmp accept
        icmp type echo-request limit rate 10/second accept
        icmp type { destination-unreachable, time-exceeded, parameter-problem } accept
        udp sport 67 udp dport 68 accept
        udp dport 41641 accept
        tcp dport { 80, 443 } accept
        tcp dport 22 ct state new meter ssh4 { ip saddr limit rate 4/minute burst 4 packets } accept
        tcp dport 22 ct state new meter ssh6 { ip6 saddr limit rate 4/minute burst 4 packets } accept
    }
    chain forward {
        type filter hook forward priority filter - 10; policy accept;
        iifname "tailscale0" accept
${rate_rules}    }
}
EOF
nft -c -f /etc/spear-relay.nft
nft -f /etc/spear-relay.nft
cat > /etc/systemd/system/spear-relay.service <<'EOF'
[Unit]
Description=Spear relay port forwarding
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/spear-relay.nft

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q spear-relay.service

# Some cloud images (notably Oracle's Ubuntu) ship iptables rules that REJECT everything
# but SSH. Those would still block us, so open exactly what we need.
if command -v iptables >/dev/null && iptables -S 2>/dev/null | grep -q -- '-j REJECT'; then
  echo "==> Opening the image's built-in iptables firewall"
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $port -j ACCEPT
  done
  iptables -C FORWARD -o tailscale0 -j ACCEPT 2>/dev/null || iptables -I FORWARD -o tailscale0 -j ACCEPT
  iptables -C FORWARD -i tailscale0 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null \
    || iptables -I FORWARD -i tailscale0 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null 2>&1 || true
fi
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  echo "WARNING: ufw is active. Allow 80/tcp, 443/tcp, 7881/tcp, 7882/udp and the game ports, and set"
  echo "         DEFAULT_FORWARD_POLICY=\"ACCEPT\" in /etc/default/ufw, then 'ufw reload'."
fi

echo "==> LLMNR off (systemd-resolved would answer name lookups from the internet)"
if systemctl is-active -q systemd-resolved; then
  mkdir -p /etc/systemd/resolved.conf.d
  printf '[Resolve]\nLLMNR=no\nMulticastDNS=no\n' > /etc/systemd/resolved.conf.d/90-spear.conf
  systemctl restart systemd-resolved
fi

echo "==> Checking the home server is reachable over Tailscale"
if timeout 5 bash -c "exec 3<>/dev/tcp/${HOME_IP}/443" 2>/dev/null; then
  echo "    home :443 reachable"
else
  echo "    WARNING: can't reach ${HOME_IP}:443. Is the home server on the same tailnet and running?"
fi

PUBLIC_IP=$(curl -fsS -4 --max-time 5 https://ifconfig.me 2>/dev/null || echo "<unknown>")
cat <<EOF

Relay ready.
  Public IP:         ${PUBLIC_IP}   (point your DuckDNS/domain here)
  Tailscale IP:      ${RELAY_TS_IP}
  Forwarding to:     ${HOME_IP}  (443 with real-IP header, 80, 7881/tcp, 7882/udp, ${EXTRA[*]})
On the home server: cd server && ./go-public.sh <domain> <admin-username> ${PUBLIC_IP} ${RELAY_TS_IP}
EOF

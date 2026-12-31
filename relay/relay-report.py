#!/usr/bin/env python3
"""Relay report for Spear's Security page (Settings -> Security, admins only).

Runs on the relay VPS every 5 minutes (spear-relay-report.timer, as root: it reads the SSH
journal and `wg show`). Sends a summary to spear-api over HTTPS:
  * SSH: failed logins in the last 24 h, per address and username (bots trying passwords; the
    relay accepts keys only), plus successful logins
  * WireGuard: the tunnel to the Spear server as the relay sees it (last handshake, data)

Config: /etc/spear/relay-report.conf with REPORT_URL=https://<host>/api/relay/report and
/etc/spear/relay-report.key (the same value as SPEAR_RELAY_REPORT_KEY in server/.env).
Install: relay/install-relay-report.sh. Nothing is sent but counts, addresses and usernames.
"""

import json
import re
import subprocess
import sys
import time
import urllib.request
from collections import Counter

CONF = "/etc/spear/relay-report.conf"
KEY = "/etc/spear/relay-report.key"
WG_IF = "wg-relay"
TOP = 25

FAIL_PATTERNS = [
    re.compile(r"Invalid user (?P<user>\S*) from (?P<ip>[0-9a-fA-F.:]+)"),
    re.compile(r"Failed \S+ for (?:invalid user )?(?P<user>\S+) from (?P<ip>[0-9a-fA-F.:]+)"),
    re.compile(r"Connection closed by (?:invalid|authenticating) user (?P<user>\S*) (?P<ip>[0-9a-fA-F.:]+)"),
    re.compile(r"Disconnected from (?:invalid|authenticating) user (?P<user>\S*) (?P<ip>[0-9a-fA-F.:]+)"),
    re.compile(r"(?:Connection closed|Disconnected) by (?P<ip>[0-9a-fA-F.:]+) port \d+ \[preauth\]"),
]
OK_PATTERN = re.compile(r"Accepted (?P<method>\S+) for (?P<user>\S+) from (?P<ip>[0-9a-fA-F.:]+)")


def read_conf():
    conf = {}
    with open(CONF) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                conf[k.strip()] = v.strip()
    with open(KEY) as f:
        conf["KEY"] = f.read().strip()
    return conf


def ssh_summary(now):
    run = subprocess.run(
        ["journalctl", "-u", "ssh", "-u", "sshd", "--since", "24 hours ago", "-o", "json", "--no-pager"],
        capture_output=True, text=True, check=False,
    )
    out = run.stdout
    # One sshd process per connection: count each failed connection once.
    fails = {}  # pid -> (ts, ip, user)
    accepted = []
    for line in out.splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        msg = e.get("MESSAGE")
        if not isinstance(msg, str):
            continue
        ts = int(e.get("__REALTIME_TIMESTAMP", "0")) / 1e6
        pid = e.get("_PID", "")
        m = OK_PATTERN.search(msg)
        if m:
            accepted.append({"ts": ts, "user": m["user"], "ip": m["ip"], "method": m["method"]})
            fails.pop(pid, None)
            continue
        for p in FAIL_PATTERNS:
            m = p.search(msg)
            if m:
                prev = fails.get(pid)
                user = m.groupdict().get("user") or (prev[2] if prev else "")
                fails[pid] = (ts, m["ip"], user)
                break

    ips, users, last_hour = Counter(), Counter(), 0
    first_last = {}
    for ts, ip, user in fails.values():
        ips[ip] += 1
        if user:
            users[user] += 1
        if now - ts < 3600:
            last_hour += 1
        f, l = first_last.get(ip, (ts, ts))
        first_last[ip] = (min(f, ts), max(l, ts))
    return {
        # The rest of the report still counts, so say that the numbers can't be trusted.
        **({"error": (run.stderr.strip() or f"journalctl exit code {run.returncode}")[:200]} if run.returncode else {}),
        "failed_24h": len(fails),
        "failed_last_hour": last_hour,
        "addresses": len(ips),
        "top_addresses": [
            {"ip": ip, "count": n, "first": first_last[ip][0], "last": first_last[ip][1]}
            for ip, n in ips.most_common(TOP)
        ],
        "top_usernames": [{"username": u, "count": n} for u, n in users.most_common(TOP)],
        "accepted": accepted[-10:],
    }


def wg_summary():
    out = subprocess.run(["wg", "show", WG_IF, "dump"], capture_output=True, text=True, check=False)
    lines = out.stdout.strip().splitlines()
    if out.returncode != 0 or len(lines) < 2:
        return {"up": False, "error": (out.stderr or "interface not found").strip()[:200]}
    peers = []
    for line in lines[1:]:  # first line is the interface itself
        f = line.split("\t")
        if len(f) < 8:
            continue
        peers.append({
            "endpoint": f[2] if f[2] != "(none)" else None,
            "allowed_ips": f[3],
            "latest_handshake": int(f[4]) or None,
            "rx_bytes": int(f[5]),
            "tx_bytes": int(f[6]),
        })
    return {"up": True, "interface": WG_IF, "peers": peers}


def main():
    conf = read_conf()
    now = time.time()
    report = {"generated": now, "ssh": ssh_summary(now), "wireguard": wg_summary()}
    req = urllib.request.Request(
        conf["REPORT_URL"],
        data=json.dumps(report).encode(),
        headers={"Content-Type": "application/json", "X-Relay-Key": conf["KEY"]},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
    except Exception as e:  # noqa: BLE001 - report and exit non-zero so systemd shows it
        print(f"relay report not sent: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()

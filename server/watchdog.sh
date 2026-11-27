#!/usr/bin/env bash
# Spear watchdog: runs a few health checks and sends a phone alert through ntfy (ntfy.sh or your
# own ntfy server) when one keeps failing, and again when it recovers. Run it every minute from
# cron on the home server AND on the relay, so each machine watches the other:
#
#   * * * * * $HOME/Spear/server/watchdog.sh >/dev/null 2>&1
#
# Configuration: ~/.config/spear-watchdog.conf (mode 600), for example:
#
#   NTFY_URL=https://ntfy.sh/spear-<long random name>   # the "topic" you subscribe to in the ntfy app
#   ROLE=server                                           # server or relay
#   DOMAIN=chat.example.org
#   FAIL_AFTER=3                                          # consecutive failed runs before alerting
#
# The topic name works like a password: anyone who knows it can read or send alerts.
set -uo pipefail

CONF=${SPEAR_WATCHDOG_CONF:-$HOME/.config/spear-watchdog.conf}
[[ -f $CONF ]] || { echo "no config at $CONF"; exit 1; }
# shellcheck disable=SC1090
source "$CONF"
: "${NTFY_URL:?set NTFY_URL in $CONF}" "${ROLE:?set ROLE}" "${DOMAIN:?set DOMAIN}"
FAIL_AFTER=${FAIL_AFTER:-3}
STATE=${XDG_STATE_HOME:-$HOME/.local/state}/spear-watchdog
mkdir -p "$STATE"

notify() { # title, message, priority, tags
  curl -fsS -m 15 -H "Title: $1" -H "Priority: $3" -H "Tags: $4" -d "$2" "$NTFY_URL" >/dev/null 2>&1 || true
}

# check <name> <description> <command...>
check() {
  local name=$1 what=$2; shift 2
  local file="$STATE/$name" fails detail
  fails=$(cat "$file" 2>/dev/null || echo 0)
  if detail=$("$@" 2>&1); then
    if (( fails >= FAIL_AFTER )); then
      notify "Spear: $what is back" "Recovered after $fails failed checks (checked from the $ROLE)." default white_check_mark
    fi
    echo 0 > "$file"
  else
    fails=$((fails + 1))
    echo "$fails" > "$file"
    if (( fails == FAIL_AFTER )); then
      notify "Spear: $what is DOWN" "Failed $fails checks in a row (checked from the $ROLE). ${detail:0:300}" urgent rotating_light
    fi
  fi
}

https_ok() { # url [extra curl args...]
  local url=$1; shift
  curl -fsS -o /dev/null -m 10 "$@" "$url"
}

case $ROLE in
  relay)
    # The same path friends use: HAProxy here -> Tailscale -> Caddy -> continuwuity / call service.
    check home-chat "the chat server" https_ok "https://$DOMAIN/_matrix/client/versions" --resolve "$DOMAIN:443:127.0.0.1"
    check home-calls "the call service" https_ok "https://$DOMAIN/healthz" --resolve "$DOMAIN:443:127.0.0.1"
    ;;
  server)
    # From home through the public address: proves DNS, the relay and the way back all work.
    check public "the public address (relay or DNS)" https_ok "https://$DOMAIN/_matrix/client/versions"
    check containers "a server container" bash -c '
      cd "$HOME/Spear/server" || exit 1
      down=$(docker compose ps --all --format "{{.Service}} {{.State}}" | awk "\$2 != \"running\" {print \$1}")
      [[ -z $down ]] || { echo "not running: $down"; exit 1; }'
    check disk "disk space" bash -c '
      used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
      (( used < 90 )) || { echo "root disk ${used}% full"; exit 1; }'
    check backups "the weekly backup" bash -c '
      newest=$(ls -t "$HOME"/spear-backups/continuwuity-*.tar.gz 2>/dev/null | head -1)
      [[ -n $newest ]] || { echo "no backups found"; exit 1; }
      age=$(( ($(date +%s) - $(stat -c %Y "$newest")) / 86400 ))
      (( age <= 8 )) || { echo "newest backup is $age days old"; exit 1; }'
    ;;
  *)
    echo "ROLE must be server or relay"; exit 1 ;;
esac

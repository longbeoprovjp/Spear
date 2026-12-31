#!/usr/bin/env bash
# Spear watchdog: runs a few health checks and sends a phone alert through a Telegram bot (and/or ntfy)
# when one keeps failing, and again when it recovers. Run it every minute from cron on the home server AND
# on the relay, so each machine watches the other:
#
#   * * * * * $HOME/Spear/server/watchdog.sh >/dev/null 2>&1
#
# Configuration: ~/.config/spear-watchdog.conf (mode 600), for example:
#
#   TELEGRAM_BOT_TOKEN=123456789:AA...                    # from @BotFather (/newbot)
#   TELEGRAM_CHAT_ID=123456789                            # your chat with the bot (see documentation/operations.md)
#   NTFY_URL=https://ntfy.sh/spear-<long random name>   # optional, instead of or as well as Telegram
#   ROLE=server                                           # server or relay
#   DOMAIN=chat.example.org
#   FAIL_AFTER=3                                          # consecutive failed runs before alerting
#
# The bot token and the ntfy topic name work like passwords: anyone who knows them can send alerts.
#
#   watchdog.sh --test   sends one test alert and exits
set -uo pipefail

CONF=${SPEAR_WATCHDOG_CONF:-$HOME/.config/spear-watchdog.conf}
[[ -f $CONF ]] || { echo "no config at $CONF"; exit 1; }
# shellcheck disable=SC1090
source "$CONF"
: "${ROLE:?set ROLE}" "${DOMAIN:?set DOMAIN}"
TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN:-} TELEGRAM_CHAT_ID=${TELEGRAM_CHAT_ID:-} NTFY_URL=${NTFY_URL:-}
[[ ( -n $TELEGRAM_BOT_TOKEN && -n $TELEGRAM_CHAT_ID ) || -n $NTFY_URL ]] ||
  { echo "set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (or NTFY_URL) in $CONF"; exit 1; }
FAIL_AFTER=${FAIL_AFTER:-3}
STATE=${XDG_STATE_HOME:-$HOME/.local/state}/spear-watchdog
mkdir -p "$STATE"

# Returns 0 when every configured channel took the message, 2 when only one of them did, 1 when none did.
notify() { # title, message, priority, tags
  local sent=0 failed=0 icon=""
  [[ $4 == rotating_light ]] && icon="🚨 "
  [[ $4 == white_check_mark ]] && icon="✅ "
  if [[ -n $TELEGRAM_BOT_TOKEN && -n $TELEGRAM_CHAT_ID ]]; then
    # The URL (with the token) goes in through stdin, so it never shows in the process list.
    curl -fsS -m 15 -K - --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$icon$1"$'\n'"$2" \
      -d disable_web_page_preview=true >/dev/null 2>&1 \
      <<<"url = \"https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage\"" && sent=1 || failed=1
  fi
  if [[ -n $NTFY_URL ]]; then
    curl -fsS -m 15 -H "Title: $1" -H "Priority: $3" -H "Tags: $4" -d "$2" "$NTFY_URL" >/dev/null 2>&1 && sent=1 || failed=1
  fi
  (( failed )) || return 0
  (( sent )) && return 2
  return 1
}

if [[ ${1:-} == --test ]]; then
  notify "Spear watchdog: test" "Alerts from the $ROLE reach this phone." default white_check_mark \
    && echo sent || { echo "sending failed"; exit 1; }
  exit 0
fi

# check <name> <description> <command...>
# State per check: the number of failed runs, plus ".alerted" (this outage was reported) or ".pending"
# (it should have been, but no channel took the message: try again on the next run).
check() {
  local name=$1 what=$2; shift 2
  local file="$STATE/$name" alerted="$STATE/$name.alerted" pending="$STATE/$name.pending" fails detail
  fails=$(cat "$file" 2>/dev/null || echo 0)
  # An outage that began before these two files existed: its alert went out at FAIL_AFTER.
  if (( fails >= FAIL_AFTER )) && [[ ! -e $alerted && ! -e $pending ]]; then
    : > "$alerted"
  fi
  if detail=$("$@" 2>&1); then
    if [[ -e $alerted ]]; then
      notify "Spear: $what is back" "Recovered after $fails failed checks (checked from the $ROLE)." default white_check_mark
    fi
    rm -f "$alerted" "$pending"
    echo 0 > "$file"
  else
    fails=$((fails + 1))
    echo "$fails" > "$file"
    if (( fails >= FAIL_AFTER )) && [[ ! -e $alerted ]]; then
      : > "$pending"
      notify "Spear: $what is DOWN" "Failed $fails checks in a row (checked from the $ROLE). ${detail:0:300}" urgent rotating_light
      if (( $? != 1 )); then
        : > "$alerted"
        rm -f "$pending"
      fi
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
      ps=$(docker compose ps --all --format "{{.Service}} {{.State}} {{.ExitCode}}") || { echo "docker compose ps failed"; exit 1; }
      # An "-init" service runs once and ends by itself: only a failed one counts.
      down=$(printf "%s\n" "$ps" | awk "\$1 ~ /-init\$/ && \$2 == \"exited\" && \$3 == \"0\" {next} \$2 != \"running\" {print \$1}")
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

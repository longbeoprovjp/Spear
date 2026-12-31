#!/usr/bin/env bash
# Add a game server to the Games page from a template you wrote, or remove one.
#
#   cp server/game-templates/example.json server/game-templates/mygame.json
#                                      then fill it in: the Docker image, ports, how to join
#   server/add-game.sh                 list your templates in server/game-templates/
#   server/add-game.sh mygame          add it: asks for its settings, then restarts spear-api
#   server/add-game.sh --remove mygame take it off the Games page (its world is kept)
#
# What adding does:
#   1. Asks for the settings the template needs (a join password, accepting a licence) and saves
#      them in server/games.env (git-ignored, readable only by you). Settings already there are kept.
#   2. Adds the game to server/games.json, the only list of games spear-api will ever run.
#   3. Restarts spear-api so the game shows up, and tells you which ports to forward.
#
# See documentation/games.md for every field. Needs python3 (for the JSON) and Docker Compose.

set -euo pipefail
cd "$(dirname "$0")"

TEMPLATES=game-templates
GAMES=games.json
ENVFILE=games.env

command -v python3 >/dev/null || { echo "This script needs python3." >&2; exit 1; }

list_templates() {
  echo "Your templates (server/$TEMPLATES/):"
  local found=0
  for f in "$TEMPLATES"/*.json; do
    [ -e "$f" ] && [ "$f" != "$TEMPLATES/example.json" ] || continue
    found=1
    python3 -c 'import json,sys; g=json.load(open(sys.argv[1])); print("  %-12s %s" % (g["id"], g["name"]))' "$f"
  done
  if [ $found = 0 ]; then echo "  none yet: copy example.json to <id>.json there and fill it in"; fi
  echo
  echo "Add one with: server/add-game.sh <id>"
}

# Prints the value of NAME from games.env, or nothing.
env_value() {
  [ -f "$ENVFILE" ] || return 0
  grep -E "^$1=" "$ENVFILE" | tail -n1 | cut -d= -f2- || true
}

save_env() {
  local name=$1 value=$2
  (umask 077; touch "$ENVFILE")
  chmod 600 "$ENVFILE"
  # Drop an old line for this name, then append the new one.
  python3 - "$ENVFILE" "$name" "$value" <<'PY'
import sys
path, name, value = sys.argv[1:4]
lines = [l for l in open(path).read().splitlines() if not l.startswith(name + "=")]
lines.append(f"{name}={value}")
open(path, "w").write("\n".join(lines) + "\n")
PY
}

restart_api() {
  if ! command -v docker >/dev/null; then
    echo "Docker isn't installed here. On the server, run: cd server && docker compose up -d --force-recreate api"
    return
  fi
  read -r -p "Restart spear-api now so the change shows up? [Y/n] " answer
  case ${answer:-y} in
    [Yy]*) docker compose up -d --force-recreate api ;;
    *) echo "Later, run: cd server && docker compose up -d --force-recreate api" ;;
  esac
}

remove_game() {
  local id=$1
  python3 - "$GAMES" "$id" <<'PY'
import json, sys
path, gid = sys.argv[1:3]
data = json.load(open(path))
before = len(data["games"])
data["games"] = [g for g in data["games"] if g.get("id") != gid]
if len(data["games"]) == before:
    sys.exit(f"{gid} isn't in {path}.")
# Write in place (same file), so the copy mounted into spear-api stays the same file.
with open(path, "r+") as f:
    f.seek(0); f.truncate(); json.dump(data, f, indent=2, ensure_ascii=False); f.write("\n")
PY
  echo "Removed $id from the Games page. Its world is kept in the Docker volume spear-game-$id;"
  echo "delete it with: docker volume rm spear-game-$id"
  restart_api
}

add_game() {
  local id=$1 tpl="$TEMPLATES/$1.json"
  [ "$id" != example ] || { echo "example.json is a pattern: copy it to $TEMPLATES/<id>.json and fill it in." >&2; exit 1; }
  [ -f "$tpl" ] || { echo "No template named '$id'." >&2; echo >&2; list_templates >&2; exit 1; }
  if python3 -c 'import json,sys; sys.exit(0 if any(g.get("id")==sys.argv[2] for g in json.load(open(sys.argv[1]))["games"]) else 1)' "$GAMES" "$id"; then
    echo "$id is already on the Games page. To start over: server/add-game.sh --remove $id" >&2
    exit 1
  fi

  # The id names the container, the volume and the picture, so it has to match the file.
  python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("id")==sys.argv[2] else 1)' "$tpl" "$id" ||
    { echo "The \"id\" in server/$tpl must be \"$id\", like its file name." >&2; exit 1; }

  local name
  name=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["name"])' "$tpl")
  echo "Adding $name."

  # 1. Settings the template asks for: one line per setting, fields split by the \x1f character
  #    (not tabs: bash would merge empty fields between tabs).
  local settings line env ask accept secret min_length value answer
  mapfile -t settings < <(python3 - "$tpl" <<'PY'
import json, sys
for s in json.load(open(sys.argv[1])).get("settings", []):
    print("\x1f".join([s["env"], s.get("ask", s["env"]), s.get("accept", ""), str(s.get("secret", False)), str(s.get("min_length", 1))]))
PY
  )
  for line in "${settings[@]}"; do
    IFS=$'\x1f' read -r env ask accept secret min_length <<<"$line"
    [ -n "$env" ] || continue
    if [ -n "$(env_value "$env")" ]; then
      echo "  $env is already set in server/$ENVFILE; keeping it."
      continue
    fi
    if [ -n "$accept" ]; then
      echo "  $ask Read it at: $accept"
      read -r -p "  Type yes to accept: " answer
      [ "$answer" = yes ] || { echo "Not accepted; $name was not added." >&2; exit 1; }
      save_env "$env" TRUE
      continue
    fi
    while true; do
      if [ "$secret" = True ]; then
        read -r -s -p "  $ask (Enter = make one up): " value; echo
        [ -n "$value" ] || { value=$(python3 -c 'import secrets; print(secrets.token_urlsafe(9))'); echo "  Made one up; it's shown to signed-in members on the Games page."; }
      else
        read -r -p "  $ask: " value
      fi
      if [ "${#value}" -lt "${min_length:-1}" ]; then
        echo "  That's too short (at least ${min_length:-1} characters)."
      elif [[ $value == *$'\n'* || $value == *'"'* ]]; then
        echo "  Please leave out quotes."
      else
        break
      fi
    done
    save_env "$env" "$value"
  done

  # 2. Add the game (without the template-only "settings") to games.json, in place.
  python3 - "$GAMES" "$tpl" <<'PY'
import json, sys
games_path, tpl_path = sys.argv[1:3]
game = json.load(open(tpl_path))
game.pop("settings", None)
data = json.load(open(games_path))
data["games"].append(game)
with open(games_path, "r+") as f:
    f.seek(0); f.truncate(); json.dump(data, f, indent=2, ensure_ascii=False); f.write("\n")
PY

  # 3. Ports to forward and the optional picture.
  echo
  echo "Added $name to the Games page."
  python3 - "$tpl" <<'PY'
import json, sys
g = json.load(open(sys.argv[1]))
ports = ", ".join(f"{p['port']}/{p.get('proto', 'tcp')}" for p in g.get("ports", []))
if ports:
    print(f"Players outside your home network need these ports forwarded to this server: {ports}")
    print("(router port forwarding, or add them to the relay: see documentation/setup.md).")
print(f"Optional: put a square picture at server/game-pictures/{g['id']}.jpg (or .webp/.png) for its tile.")
PY
  restart_api
}

case ${1:-} in
  "" | -h | --help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; echo; list_templates ;;
  --list) list_templates ;;
  --remove) [ -n "${2:-}" ] || { echo "Usage: server/add-game.sh --remove <id>" >&2; exit 2; }; remove_game "$2" ;;
  -*) echo "Unknown option $1 (try --help)" >&2; exit 2 ;;
  *) add_game "$1" ;;
esac

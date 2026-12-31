#!/usr/bin/env bash
# Backs up the chat database (accounts, rooms, messages, encrypted key backups), the
# soundboard clips, bot trackers, .env and the game servers' worlds.
# continuwuity is stopped for a few seconds so the copy is consistent; anyone online just
# sees a brief reconnect. Keeps the newest $KEEP backups.
#
# Run by hand or weekly from cron, e.g. (crontab -e):
#   30 2 * * 0 cd $HOME/Spear/server && KEEP=3 ./backup.sh >> $HOME/spear-backups/backup.log 2>&1
# Every run is noted in $BACKUP_DIR/backup.log (for monitoring), however it was
# started: by cron as above, or by hand / over SSH (copied there and still shown on screen).
# A sounds, bots, changedetection or game error exits nonzero and ends with "backup FAILED",
# but still lets the rest of the run and the offsite copy go on.
#
#   ./backup.sh games    only the game worlds, on this disk only (e.g. before an update). The
#                        chat server keeps running; the next full run uploads them.
#                        A running game may write while it is copied: stop it first to be sure.
#
# Restore (wipes the current database!):
#   docker compose stop continuwuity
#   docker run --rm -v <project>_continuwuity_data:/data -v $BACKUP_DIR:/b:ro caddy:2.11.9 \
#     sh -c 'rm -rf /data/* && tar xzf /b/continuwuity-<time>.tar.gz -C /data'
#   docker compose start continuwuity
# Restore a game (press Stop on the Games page first; wipes its current world!):
#   docker run --rm -v spear-game-<id>:/data -v $BACKUP_DIR:/b:ro caddy:2.11.9 \
#     sh -c 'rm -rf /data/* && tar xzf /b/game-<id>-<time>.tar.gz -C /data'
#
# The backups live on the same disk by default. Copy $BACKUP_DIR somewhere else too
# (another PC, a USB drive) so a dead SSD doesn't take them with it.
set -euo pipefail
cd "$(dirname "$0")"

BACKUP_DIR=${BACKUP_DIR:-$HOME/spear-backups}
KEEP=${KEEP:-14}
# Worlds can be big, so fewer of them stay on this disk.
KEEP_GAMES=${KEEP_GAMES:-2}
if [[ ! $KEEP =~ ^[1-9][0-9]*$ || ! $KEEP_GAMES =~ ^[1-9][0-9]*$ ]]; then
  echo "KEEP and KEEP_GAMES must be positive integers" >&2
  exit 1
fi
# Any small image with tar + gzip works; caddy is already pulled for the stack.
TAR_IMAGE=caddy:2.11.9
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Note this run in the log unless cron already writes our output there (same file = same device:inode).
LOG=$BACKUP_DIR/backup.log
touch "$LOG"
if [[ $(stat -L -c %d:%i "/proc/$$/fd/1" 2>/dev/null) != "$(stat -L -c %d:%i "$LOG")" ]]; then
  exec > >(tee -a "$LOG") 2>&1
fi

# On any exit: start the chat server again if we stopped it, and log a failure.
restart_needed=0
finish() {
  local rc=$?
  if [[ $restart_needed == 1 ]]; then
    docker compose start continuwuity >/dev/null || echo "$(date -Is) Could not restart continuwuity"
  fi
  if [[ $rc != 0 ]]; then echo "$(date -Is) backup FAILED (exit $rc, see the lines above)"; fi
}
trap finish EXIT

# The timestamp sorts oldest first. Keep each path intact and skip empty categories.
prune() (
  local kind=$1 suffix=$2 keep=$3
  shopt -s nullglob
  local files=() file stamp_part
  for file in "$BACKUP_DIR/$kind"-????????-??????"$suffix"; do
    stamp_part=${file#"$BACKUP_DIR/$kind-"}
    [[ ${stamp_part%"$suffix"} =~ ^[0-9]{8}-[0-9]{6}$ ]] || continue
    [[ -f $file && ! -L $file ]] || continue
    files+=("$file")
  done
  if (( ${#files[@]} > keep )); then
    rm -f -- "${files[@]:0:${#files[@]}-keep}"
  fi
)

# Read the archive before publishing or pruning. Drain any tar padding so gzip
# always checks the trailer, even if tar stops at its end marker.
publish_archive() {
  local file=$1
  if ! gzip -dc -- "$BACKUP_DIR/$file.part" | { tar -tf - >/dev/null && cat >/dev/null; }; then
    echo "$(date -Is) archive verification failed: $file" >&2
    rm -f -- "$BACKUP_DIR/$file.part"
    return 1
  fi
  mv -- "$BACKUP_DIR/$file.part" "$BACKUP_DIR/$file"
}

# One archive per game in games.json that has a world here.
backup_game() {
  local id=$1 volumes=$2 file="game-$1-$stamp.tar.gz"
  grep -Fxq "spear-game-$id" <<< "$volumes" || return 0
  write_volume_part "spear-game-$id" "game-$id" || return 1
  publish_archive "$file" || return 1
  prune "game-$id" .tar.gz "$KEEP_GAMES" || return 1
  echo "$(date -Is) game world: $(du -h "$BACKUP_DIR/$file" | cut -f1) $file"
}

# A problem with a game never stops the rest of the backup; it's reported.
backup_games() {
  local id ids volumes failed=0
  ids=$(python3 -c 'import json; print(*(g["id"] for g in json.load(open("games.json"))["games"]))') && volumes=$(docker volume ls -q) || {
    echo "$(date -Is) games backup FAILED (check games.json and Docker volumes)"
    return 1
  }
  for id in $ids; do
    if ! backup_game "$id" "$volumes"; then
      echo "$(date -Is) games backup FAILED ($id, see the lines above)"
      failed=1
    fi
  done
  return "$failed"
}

write_volume_part() {
  local source_volume=$1 file="$2-$stamp.tar.gz"
  # Only completed archives may match the restore and offsite backup glob.
  if ! docker run --rm -v "$source_volume":/data:ro -v "$BACKUP_DIR":/backup "$TAR_IMAGE" \
      tar czf "/backup/$file.part" -C /data .; then
    rm -f -- "$BACKUP_DIR/$file.part"
    return 1
  fi
}

stamp=$(date +%Y%m%d-%H%M%S)
if [[ ${1:-} == games ]]; then
  backup_games
  exit 0
fi

project=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
volume="${project}_continuwuity_data"

docker volume inspect "$volume" >/dev/null

echo "$(date -Is) backup start ($volume)"
# A failed status check must not look like a stopped server.
running=$(docker compose ps -q --status running continuwuity)
if [[ -n $running ]]; then
  docker compose stop -t 20 continuwuity >/dev/null
  restart_needed=1
fi

write_volume_part "$volume" continuwuity
if [[ $restart_needed == 1 ]]; then
  docker compose start continuwuity >/dev/null
  restart_needed=0
fi

publish_archive "continuwuity-$stamp.tar.gz"
install -m 600 .env "$BACKUP_DIR/env-$stamp"

# A missing optional volume is fine. A failed Docker query is not.
volumes=$(docker volume ls -q)
optional_status=0
for kind in sounds bots changedetection; do
  optional="${project}_spear_$kind"
  if grep -Fxq "$optional" <<< "$volumes"; then
    if ! { write_volume_part "$optional" "$kind" && publish_archive "$kind-$stamp.tar.gz"; }; then
      echo "$(date -Is) $kind backup FAILED (see the lines above)"
      optional_status=1
    fi
  fi
done

for kind in continuwuity sounds bots changedetection; do
  prune "$kind" .tar.gz "$KEEP"
done
prune env "" "$KEEP"

echo "$(date -Is) backup done: $(du -h "$BACKUP_DIR/continuwuity-$stamp.tar.gz" | cut -f1) -> $BACKUP_DIR"

games_status=0
backup_games || games_status=$?

# Encrypted copy to another machine, if configured in .env (see offsite-backup.sh).
# A failure here is reported but doesn't undo the local backup.
./offsite-backup.sh || echo "$(date -Is) offsite copy FAILED (see local backup results above)"
exit "$(( games_status || optional_status ))"

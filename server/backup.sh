#!/usr/bin/env bash
# Backs up the chat database (accounts, rooms, messages, encrypted key backups), the
# soundboard clips and .env.
# continuwuity is stopped for a few seconds so the copy is consistent; anyone online just
# sees a brief reconnect. Keeps the newest $KEEP backups.
#
# Run by hand or nightly from cron, e.g. (crontab -e):
#   30 4 * * * cd $HOME/Spear/server && ./backup.sh >> $HOME/spear-backups/backup.log 2>&1
#
# Restore (wipes the current database!):
#   docker compose stop continuwuity
#   docker run --rm -v <project>_continuwuity_data:/data -v $BACKUP_DIR:/b:ro caddy:2.11.9 \
#     sh -c 'rm -rf /data/* && tar xzf /b/continuwuity-<time>.tar.gz -C /data'
#   docker compose start continuwuity
#
# The backups live on the same disk by default. Copy $BACKUP_DIR somewhere else too
# (another PC, a USB drive) so a dead SSD doesn't take them with it.
set -euo pipefail
cd "$(dirname "$0")"

BACKUP_DIR=${BACKUP_DIR:-$HOME/spear-backups}
KEEP=${KEEP:-14}
# Any small image with tar + gzip works; caddy is already pulled for the stack.
TAR_IMAGE=caddy:2.11.9

project=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
volume="${project}_continuwuity_data"
stamp=$(date +%Y%m%d-%H%M%S)
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

docker volume inspect "$volume" >/dev/null

echo "$(date -Is) backup start ($volume)"
restart_needed=0
if [[ -n $(docker compose ps -q --status running continuwuity) ]]; then
  docker compose stop -t 20 continuwuity >/dev/null
  restart_needed=1
fi
trap '[[ $restart_needed == 1 ]] && docker compose start continuwuity >/dev/null' EXIT

docker run --rm -v "$volume":/data:ro -v "$BACKUP_DIR":/backup "$TAR_IMAGE" \
  tar czf "/backup/continuwuity-$stamp.tar.gz" -C /data .
docker compose start continuwuity >/dev/null
restart_needed=0

install -m 600 .env "$BACKUP_DIR/env-$stamp"

# Soundboard clips: plain files, safe to copy while running.
sounds_volume="${project}_spear_sounds"
if docker volume inspect "$sounds_volume" >/dev/null 2>&1; then
  docker run --rm -v "$sounds_volume":/data:ro -v "$BACKUP_DIR":/backup "$TAR_IMAGE" \
    tar czf "/backup/sounds-$stamp.tar.gz" -C /data .
fi

# Bots page trackers (small JSON file).
bots_volume="${project}_spear_bots"
if docker volume inspect "$bots_volume" >/dev/null 2>&1; then
  docker run --rm -v "$bots_volume":/data:ro -v "$BACKUP_DIR":/backup "$TAR_IMAGE" \
    tar czf "/backup/bots-$stamp.tar.gz" -C /data .
fi

# Prune: keep the newest $KEEP of each kind.
ls -1t "$BACKUP_DIR"/continuwuity-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
ls -1t "$BACKUP_DIR"/env-* 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
ls -1t "$BACKUP_DIR"/sounds-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
ls -1t "$BACKUP_DIR"/bots-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

echo "$(date -Is) backup done: $(du -h "$BACKUP_DIR/continuwuity-$stamp.tar.gz" | cut -f1) -> $BACKUP_DIR"

# Encrypted copy to another machine, if configured in .env (see offsite-backup.sh).
# A failure here is reported but doesn't undo the local backup.
./offsite-backup.sh || echo "$(date -Is) offsite copy FAILED (local backup is fine)"

#!/usr/bin/env bash
# Copies the local backups (./backup.sh) to another machine, ENCRYPTED, so a dead disk here
# doesn't take the backups with it. backup.sh runs this automatically when it's configured.
#
# Settings in server/.env:
#   BACKUP_OFFSITE_DEST=user@host            (e.g. a machine on your tailnet)
#   BACKUP_AGE_RECIPIENT=age1...             (public key; the private key is kept elsewhere)
#   BACKUP_OFFSITE_KEY=~/.ssh/spear_offsite (optional, SSH key used to upload)
#
# Files are encrypted with age (https://age-encryption.org) for BACKUP_AGE_RECIPIENT, so the
# other machine only ever stores unreadable *.age files, and this server can't decrypt them
# either. On the other machine, restrict the key to write-only into one folder, e.g. in
# ~/.ssh/authorized_keys:
#   command="/usr/bin/rrsync -wo /path/to/spear-backups",restrict ssh-ed25519 AAAA...
# That host can't be told to delete anything, so prune old copies there (e.g. a cron job:
#   find /path/to/spear-backups -name '*.age' -mtime +60 -delete).
#
# Restore: copy the .age file back and run
#   age -d -i spear-backup-key.txt continuwuity-<time>.tar.gz.age > continuwuity-<time>.tar.gz
# then follow the restore steps in backup.sh.
set -euo pipefail
cd "$(dirname "$0")"

env_get() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d "'\"" || true; }
DEST=${BACKUP_OFFSITE_DEST:-$(env_get BACKUP_OFFSITE_DEST)}
RECIPIENT=${BACKUP_AGE_RECIPIENT:-$(env_get BACKUP_AGE_RECIPIENT)}
KEY=${BACKUP_OFFSITE_KEY:-$(env_get BACKUP_OFFSITE_KEY)}
KEY=${KEY:-$HOME/.ssh/spear_offsite}
KEY=${KEY/#\~/$HOME}
BACKUP_DIR=${BACKUP_DIR:-$HOME/spear-backups}
KEEP=${KEEP:-14}
KEEP_GAMES=${KEEP_GAMES:-2}

if [[ -z $DEST || -z $RECIPIENT ]]; then
  echo "$(date -Is) offsite: not configured (BACKUP_OFFSITE_DEST / BACKUP_AGE_RECIPIENT), skipping"
  exit 0
fi
command -v age >/dev/null || { echo "offsite: 'age' is not installed (apt install age)"; exit 1; }
[[ $RECIPIENT == age1* ]] || { echo "offsite: BACKUP_AGE_RECIPIENT must be an age public key (age1...)"; exit 1; }

staging="$BACKUP_DIR/offsite"
mkdir -p "$staging"
chmod 700 "$staging"

# Encrypt anything not encrypted yet.
shopt -s nullglob
new=0
for f in "$BACKUP_DIR"/continuwuity-*.tar.gz "$BACKUP_DIR"/sounds-*.tar.gz "$BACKUP_DIR"/bots-*.tar.gz "$BACKUP_DIR"/changedetection-*.tar.gz "$BACKUP_DIR"/env-* "$BACKUP_DIR"/game-*.tar.gz; do
  out="$staging/$(basename "$f").age"
  [[ -e $out ]] && continue
  age -r "$RECIPIENT" -o "$out.tmp" "$f"
  mv "$out.tmp" "$out"
  new=$((new + 1))
done

# Keep the local encrypted copies in step with the local backups.
# Group actual files only. An empty glob must never turn into a listing of the server directory.
python3 - "$staging" "$KEEP" "$KEEP_GAMES" <<'PYTHON'
from pathlib import Path
import re
import sys

folder, keep, keep_games = sys.argv[1:]
keep, keep_games = int(keep), int(keep_games)
if min(keep, keep_games) < 1:
    sys.exit("KEEP and KEEP_GAMES must be positive")
groups = {}
for path in Path(folder).glob("*.age"):
    if path.is_symlink() or not path.is_file():
        continue
    if re.fullmatch(r"env-[0-9]{8}-[0-9]{6}\.age", path.name):
        groups.setdefault("env", []).append(path)
        continue
    match = re.fullmatch(r"(continuwuity|sounds|bots|changedetection|game-.+)-[0-9]{8}-[0-9]{6}\.tar\.gz\.age", path.name)
    if match:
        groups.setdefault(match[1], []).append(path)
for kind, files in groups.items():
    count = keep_games if kind.startswith("game-") else keep
    # Within a group the filename sorts by backup time, even after re-encryption.
    files.sort(key=lambda p: p.name, reverse=True)
    for old in files[count:]:
        old.unlink()
PYTHON

# Upload finished copies only: an interrupted run can leave a partial *.age.tmp behind.
# --ignore-existing: never rewrite files already there.
rsync -a --ignore-existing --include='/*.age' --exclude='*' \
  -e "ssh -i $KEY -o BatchMode=yes -o ConnectTimeout=20" \
  "$staging"/ "$DEST":

echo "$(date -Is) offsite: encrypted $new new file(s), uploaded to $DEST"

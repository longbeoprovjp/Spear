"""Run a full backup in a temporary directory with no Docker or offsite access."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class FullBackup(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.out = self.root / "out"
        shutil.copy(Path(__file__).resolve().parents[1] / "backup.sh", self.root)
        (self.root / "games.json").write_text('{"games":[{"id":"demo"}]}')
        self.stub("install", 'touch "$4"')
        self.stub("offsite-backup.sh", "echo offsite >> trace")
        self.stub("docker", r"""
echo "$1 $2" >> trace
case "$1 $2" in
  'compose config') echo '{"name":"fixture"}' ;;
  'compose ps')
    [ "$MODE" != ps_error ] || exit 1
    if [ "$MODE" != stopped ]; then echo running; fi ;;
  'compose stop'|'compose start') exit 0 ;;
  'volume inspect') [ "$3" = fixture_continuwuity_data ] || [ "$MODE" != missing ] ;;
  'volume ls')
    [ "$MODE" != volume_error ] || exit 1
    echo spear-game-demo
    if [ "$MODE" != missing ]; then
      echo fixture_spear_sounds
      echo fixture_spear_bots
      echo fixture_spear_changedetection
    fi ;;
  'run --rm')
    for arg; do
      case "$arg" in
        /backup/*)
          archive="$BACKUP_DIR/${arg##*/}"
          tar czf "$archive" games.json
          case "$MODE:$arg" in
            bad_crc:/backup/continuwuity-*) truncate -s -4 "$archive" ;;
            bad_tar:/backup/sounds-*) echo invalid | gzip > "$archive" ;;
            bad_game:/backup/game-demo-*) echo invalid > "$archive" ;;
          esac
          case "$arg" in
            /backup/continuwuity-*) [ "$MODE" != tar_error ] || exit 1 ;;
            /backup/sounds-*) [ "$MODE" != sounds_error ] || exit 1 ;;
          esac ;;
      esac
    done ;;
  *) exit 2 ;;
esac
""")

    def stub(self, name, body):
        path = self.root / name
        path.write_text("#!/bin/sh\nset -e\n" + body + "\n")
        path.chmod(0o700)

    def backup(self, mode):
        env = dict(PATH=f"{self.root}:{os.environ['PATH']}", HOME=str(self.root),
                   BACKUP_DIR=str(self.out), MODE=mode, KEEP="2")
        result = subprocess.run(["bash", "backup.sh"], cwd=self.root, env=env, capture_output=True)
        self.trace = (self.root / "trace").read_text().splitlines()
        return result.returncode

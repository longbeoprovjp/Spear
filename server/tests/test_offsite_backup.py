import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class OffsiteBackupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.out = self.root / "backup copies"
        self.staging = self.out / "offsite"
        self.staging.mkdir(parents=True)
        shutil.copy(Path(__file__).resolve().parents[1] / "offsite-backup.sh", self.root)
        for name, command in [("age", "exit 1"), ("rsync", "printf '%s\\n' \"$@\" > uploaded")]:
            tool = self.root / name
            tool.write_text(f"#!/bin/sh\n{command}\n")
            tool.chmod(0o700)

    def run_backup(self):
        env = dict(PATH=f"{self.root}:{os.environ['PATH']}", HOME=str(self.root),
                   BACKUP_DIR=str(self.out), BACKUP_OFFSITE_DEST="fixture",
                   BACKUP_AGE_RECIPIENT="age1fixture", KEEP="2", KEEP_GAMES="1")
        subprocess.run(["bash", "offsite-backup.sh"], cwd=self.root, env=env,
                       capture_output=True, check=True)
        self.assertTrue((self.root / "uploaded").exists())

    def test_missing_categories_never_prune_the_working_directory(self):
        marker = self.root / "keep-me"
        marker.touch()
        os.utime(marker, (1, 1))
        self.run_backup()
        self.assertTrue(marker.exists())

    def test_keep_counts_are_independent_even_for_similar_game_names(self):
        for kind in ("bots", "game-demo", "game-demo-two"):
            for day in range(1, 4):
                path = self.staging / f"{kind}-2026120{day}-120000.tar.gz.age"
                path.touch()
                # Older backups were encrypted more recently.
                os.utime(path, (4 - day, 4 - day))
        self.run_backup()
        self.assertEqual(sorted(p.name for p in self.staging.iterdir()), [
            "bots-20261202-120000.tar.gz.age", "bots-20261203-120000.tar.gz.age",
            "game-demo-20261203-120000.tar.gz.age", "game-demo-two-20261203-120000.tar.gz.age",
        ])

    @unittest.skipUnless(shutil.which("rsync"), "rsync is not installed")
    def test_only_completed_archives_are_uploaded(self):
        archive = "bots-20261203-120000.tar.gz.age"
        names = [archive, "bots-20261201-120000.tar.gz.age.tmp", "keep-me"]
        for name in names:
            (self.staging / name).write_text(name)
        self.run_backup()
        # Replay the recorded transfer with the real rsync, into a local folder instead of the remote.
        *args, remote = (self.root / "uploaded").read_text().splitlines()
        self.assertEqual(remote, "fixture:")
        target = self.root / "received"
        target.mkdir()
        subprocess.run([shutil.which("rsync"), *args, str(target)], capture_output=True, check=True)
        self.assertEqual([p.name for p in target.iterdir()], [archive])
        self.assertEqual(sorted(p.name for p in self.staging.iterdir()), sorted(names))

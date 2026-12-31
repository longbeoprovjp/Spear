from backup_fixture import FullBackup


class IntegrityTests(FullBackup):
    def test_missing_gzip_trailer_is_rejected_after_chat_restarts(self):
        self.stub("gzip", 'if [ "$1" = -dc ]; then echo verify >> trace; fi\nexec /usr/bin/gzip "$@"')
        self.assertNotEqual(self.backup("bad_crc"), 0)
        self.assertLess(self.trace.index("compose start"), self.trace.index("verify"))
        self.assertFalse(list(self.out.glob("continuwuity-*")))
        self.assertNotIn("offsite", self.trace)

    def test_valid_gzip_with_invalid_tar_never_reaches_offsite(self):
        self.stub("offsite-backup.sh", 'echo offsite >> trace\nls "$BACKUP_DIR" > offered')
        self.assertNotEqual(self.backup("bad_tar"), 0)
        self.assertIn("offsite", self.trace)
        offered = (self.root / "offered").read_text()
        self.assertIn("continuwuity-", offered)
        self.assertNotIn("sounds-", offered)

    def test_corrupt_world_does_not_displace_older_backups(self):
        self.out.mkdir()
        previous = [self.out / f"game-demo-2026010{day}-000000.tar.gz" for day in (1, 2)]
        for path in previous:
            path.touch()
        self.assertNotEqual(self.backup("bad_game"), 0)
        self.assertEqual(sorted(self.out.glob("game-demo-*")), previous)
        self.assertIn("offsite", self.trace)

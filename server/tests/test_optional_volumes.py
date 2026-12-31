from backup_fixture import FullBackup


class OptionalVolumeTests(FullBackup):
    def test_missing_volumes_allow_game_and_offsite_backups(self):
        self.assertEqual(self.backup("missing"), 0)
        self.assertTrue(list(self.out.glob("game-demo-*.tar.gz")))
        self.assertFalse(list(self.out.glob("sounds-*.tar.gz")))
        self.assertIn("offsite", self.trace)

    def test_retention_works_in_paths_with_spaces(self):
        self.out = self.root / "backup copies"
        self.out.mkdir()
        for day in range(1, 4):
            (self.out / f"sounds-2026010{day}-000000.tar.gz").touch()
        self.assertEqual(self.backup("ok"), 0)
        self.assertEqual(len(list(self.out.glob("sounds-*.tar.gz"))), 2)
        self.assertIn("offsite", self.trace)

    def test_retention_ignores_other_files_and_similar_game_ids(self):
        self.out.mkdir()
        keep = ["game-demo-two-20260101-000000.tar.gz", "env-aaaaaaaa-bbbbbb"]
        for name in keep:
            (self.out / name).touch()
        for day in range(1, 4):
            (self.out / f"game-demo-2026010{day}-000000.tar.gz").touch()
            (self.out / f"env-2026010{day}-000000").touch()
        self.assertEqual(self.backup("ok"), 0)
        for name in keep:
            self.assertTrue((self.out / name).exists())
        self.assertEqual(len(list(self.out.glob("game-demo-[0-9]*.tar.gz"))), 2)
        self.assertEqual(len(list(self.out.glob("env-[0-9]*"))), 2)

    def test_failed_volume_listing_is_reported(self):
        self.assertNotEqual(self.backup("volume_error"), 0)
        self.assertNotIn("offsite", self.trace)

    def test_failed_sounds_archive_does_not_stop_the_rest(self):
        self.out.mkdir()
        previous = self.out / "sounds-20260101-000000.tar.gz"
        previous.touch()
        self.assertNotEqual(self.backup("sounds_error"), 0)
        self.assertEqual(list(self.out.glob("sounds-*")), [previous])
        self.assertTrue(list(self.out.glob("bots-*.tar.gz")))
        self.assertTrue(list(self.out.glob("game-demo-*.tar.gz")))
        self.assertIn("offsite", self.trace)

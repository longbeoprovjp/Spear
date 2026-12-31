from backup_fixture import FullBackup


class DatabaseArchiveTests(FullBackup):
    def test_failed_tar_leaves_only_previous_archive(self):
        self.out.mkdir()
        previous = self.out / "continuwuity-20260101-000000.tar.gz"
        previous.write_text("previous")
        self.assertNotEqual(self.backup("tar_error"), 0)
        self.assertEqual(list(self.out.glob("continuwuity-*")), [previous])
        self.assertEqual(previous.read_text(), "previous")
        self.assertIn("compose start", self.trace)
        self.assertNotIn("offsite", self.trace)

    def test_finished_archive_has_normal_name(self):
        self.assertEqual(self.backup("ok"), 0)
        self.assertEqual(len(list(self.out.glob("continuwuity-*.tar.gz"))), 1)
        self.assertFalse(list(self.out.glob("*.part")))
        self.assertIn("offsite", self.trace)

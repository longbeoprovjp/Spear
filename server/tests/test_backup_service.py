from backup_fixture import FullBackup


class BackupServiceTests(FullBackup):
    def test_stopped_service_stays_stopped(self):
        self.assertEqual(self.backup("stopped"), 0)
        self.assertNotIn("compose stop", self.trace)
        self.assertNotIn("compose start", self.trace)
        self.assertIn("offsite", self.trace)

    def test_unknown_state_aborts_before_copy(self):
        self.assertNotEqual(self.backup("ps_error"), 0)
        self.assertNotIn("run --rm", self.trace)
        self.assertNotIn("compose start", self.trace)

    def test_running_service_restarts_once(self):
        self.assertEqual(self.backup("ok"), 0)
        self.assertEqual(self.trace.count("compose start"), 1)
        self.assertLess(self.trace.index("compose stop"), self.trace.index("run --rm"))
        self.assertLess(self.trace.index("run --rm"), self.trace.index("compose start"))

    def test_failed_archive_restarts_service(self):
        self.assertNotEqual(self.backup("tar_error"), 0)
        self.assertEqual(self.trace.count("compose start"), 1)

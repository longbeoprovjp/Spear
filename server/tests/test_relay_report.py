"""Tests for the SSH part of the relay's report."""

import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest import mock

PATH = Path(__file__).resolve().parents[2] / "relay" / "relay-report.py"
spec = importlib.util.spec_from_file_location("relay_report", PATH)
relay_report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay_report)

NOW = 1_800_000_000
FAILED = json.dumps({
    "MESSAGE": "Invalid user admin from 192.0.2.7 port 4242",
    "__REALTIME_TIMESTAMP": str((NOW - 60) * 1_000_000),
    "_PID": "7",
}) + "\n"


class SshSummaryTests(unittest.TestCase):
    def summary(self, code, stdout="", stderr=""):
        done = subprocess.CompletedProcess([], code, stdout, stderr)
        with mock.patch.object(relay_report.subprocess, "run", return_value=done):
            return relay_report.ssh_summary(NOW)

    def test_log_without_attempts_is_not_an_error(self):
        summary = self.summary(0)
        self.assertNotIn("error", summary)
        self.assertEqual(summary["failed_24h"], 0)

    def test_attempts_are_counted(self):
        summary = self.summary(0, FAILED)
        self.assertNotIn("error", summary)
        self.assertEqual((summary["failed_24h"], summary["failed_last_hour"]), (1, 1))

    def test_unreadable_log_is_reported(self):
        self.assertEqual(self.summary(1, stderr="No journal files\n")["error"], "No journal files")
        self.assertEqual(self.summary(1)["error"], "journalctl exit code 1")

    def test_partly_read_log_is_reported_with_its_numbers(self):
        summary = self.summary(1, FAILED, "x" * 500)
        self.assertEqual(len(summary["error"]), 200)
        self.assertEqual(summary["failed_24h"], 1)


if __name__ == "__main__":
    unittest.main()

"""Tests for watchdog alert state and delivery."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class WatchdogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / "home"
        self.bin = self.root / "bin"
        self.home.mkdir()
        self.bin.mkdir()
        (self.home / "Spear" / "server").mkdir(parents=True)
        (self.home / "spear-backups").mkdir()
        (self.home / "spear-backups" / "continuwuity-1.tar.gz").touch()
        self.state = self.root / "state"
        self.log = self.root / "alerts.log"
        self.write_file(self.bin / "curl", """#!/bin/bash
if [[ " $* " == *" -K "* ]]; then
  cat >/dev/null
  echo telegram >> "$TEST_LOG"
  exit "$(cat "$TEST_ROOT/telegram_exit" 2>/dev/null || echo 0)"
fi
if [[ " $* " == *"ntfy.invalid"* ]]; then
  title=
  while (($#)); do
    if [[ $1 == "Title: "* ]]; then title=${1#Title: }; fi
    shift
  done
  code=$(cat "$TEST_ROOT/ntfy_exit" 2>/dev/null || echo 0)
  if ((code != 0)); then
    echo "FAILED $title" >> "$TEST_LOG"
    exit "$code"
  else
    echo "$title" >> "$TEST_LOG"
  fi
fi
exit 0
""")
        self.write_file(self.bin / "docker", """#!/bin/bash
cat "$TEST_ROOT/ps_out" 2>/dev/null || true
exit "$(cat "$TEST_ROOT/ps_exit" 2>/dev/null || echo 0)"
""")
        self.write_file(self.bin / "df", """#!/bin/bash
echo "Use%"
echo " 10%"
""")
        self.write_file(self.root / "ntfy_exit", "0\n")
        self.write_file(self.root / "telegram_exit", "0\n")
        self.write_file(self.root / "ps_out", "web running\n")
        self.config()

    def write_file(self, path, content):
        path.write_text(content)
        if path.parent == self.bin:
            path.chmod(0o755)

    def config(self, telegram=False):
        contents = (
            "ROLE=server\n"
            "DOMAIN=chat.example.invalid\n"
            "NTFY_URL=https://ntfy.invalid/x\n"
            "FAIL_AFTER=3\n"
        )
        if telegram:
            contents += "TELEGRAM_BOT_TOKEN=1:x\nTELEGRAM_CHAT_ID=1\n"
        config = self.home / ".config" / "spear-watchdog.conf"
        config.parent.mkdir(exist_ok=True)
        self.write_file(config, contents)

    def run_watchdog(self):
        env = os.environ.copy()
        env.update({
            "HOME": str(self.home),
            "PATH": f"{self.bin}:{env['PATH']}",
            "XDG_STATE_HOME": str(self.state),
            "TEST_ROOT": str(self.root),
            "TEST_LOG": str(self.log),
        })
        env.pop("SPEAR_WATCHDOG_CONF", None)
        script = Path(__file__).resolve().parents[1] / "watchdog.sh"
        subprocess.run(
            ["bash", str(script)],
            env=env,
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    def run_many(self, count):
        for _ in range(count):
            self.run_watchdog()

    def alerts(self):
        if not self.log.exists():
            return []
        return self.log.read_text().splitlines()

    def fail_docker(self):
        self.write_file(self.root / "ps_out", "")
        self.write_file(self.root / "ps_exit", "1\n")

    def recover_docker(self):
        self.write_file(self.root / "ps_out", "web running\n")
        self.write_file(self.root / "ps_exit", "0\n")

    def test_docker_failure_alerts_once(self):
        self.fail_docker()
        self.run_many(3)
        self.assertEqual(len(self.alerts()), 1)
        self.assertIn("a server container is DOWN", self.alerts()[0])

    def test_running_and_exited_services(self):
        self.recover_docker()
        self.run_many(3)
        self.assertEqual(self.alerts(), [])
        self.write_file(self.root / "ps_out", "web running\ndb exited\n")
        self.run_many(3)
        self.assertEqual(len(self.alerts()), 1)

    def test_finished_init_service_is_not_down(self):
        self.write_file(self.root / "ps_out", "web running 0\nweb-init exited 0\n")
        self.run_many(3)
        self.assertEqual(self.alerts(), [])
        self.write_file(self.root / "ps_out", "web exited 0\nweb-init exited 0\n")
        self.run_many(3)
        self.assertEqual(len(self.alerts()), 1)

    def test_failed_init_service_is_down(self):
        self.write_file(self.root / "ps_out", "web running 0\nweb-init exited 1\n")
        self.run_many(3)
        self.assertEqual(len(self.alerts()), 1)

    def test_delivery_retry_and_recovery(self):
        self.fail_docker()
        self.write_file(self.root / "ntfy_exit", "1\n")
        self.run_many(2)
        self.run_watchdog()
        self.run_watchdog()
        self.write_file(self.root / "ntfy_exit", "0\n")
        self.run_watchdog()
        sent = [line for line in self.alerts() if not line.startswith("FAILED ")]
        self.assertEqual(len(sent), 1)
        self.run_many(2)
        self.assertEqual(len([line for line in self.alerts() if not line.startswith("FAILED ")]), 1)
        self.recover_docker()
        self.run_watchdog()
        self.assertEqual(sum("is back" in line for line in self.alerts()), 1)

    def test_failed_outage_alert_does_not_report_recovery(self):
        self.fail_docker()
        self.write_file(self.root / "ntfy_exit", "1\n")
        self.run_many(3)
        self.recover_docker()
        self.run_watchdog()
        self.assertFalse(any("is back" in line for line in self.alerts()))

    def test_existing_failure_count_is_already_alerted(self):
        self.fail_docker()
        containers = self.state / "spear-watchdog" / "containers"
        containers.parent.mkdir(parents=True)
        self.write_file(containers, "5\n")
        self.run_watchdog()
        self.assertEqual(self.alerts(), [])
        self.recover_docker()
        self.run_watchdog()
        self.assertEqual(sum("is back" in line for line in self.alerts()), 1)

    def test_ntfy_success_is_enough_when_telegram_fails(self):
        self.config(telegram=True)
        self.fail_docker()
        self.write_file(self.root / "telegram_exit", "1\n")
        self.run_many(5)
        self.assertEqual(sum("a server container is DOWN" in line for line in self.alerts()), 1)

    def test_container_count_file_is_numeric_after_each_run(self):
        self.fail_docker()
        for expected in range(1, 4):
            self.run_watchdog()
            content = (self.state / "spear-watchdog" / "containers").read_text()
            self.assertRegex(content, r"^\d+\n$")
            self.assertEqual(int(content), expected)


if __name__ == "__main__":
    unittest.main()

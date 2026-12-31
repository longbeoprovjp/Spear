"""Tests that scripts/fork.sh never saves an unfinished checkout over our patches."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "fork.sh"


class ForkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "spear"
        self.work = self.root / ".forks" / "client"
        self.client = self.root / "client"
        (self.root / "scripts").mkdir(parents=True)
        shutil.copy(SCRIPT, self.root / "scripts")
        self.upstream = Path(temp.name) / "upstream"
        self.upstream.mkdir()
        self.git(self.upstream, "init", "-q")
        for name in ("package.json", "a.txt", "b.txt"):
            (self.upstream / name).write_text("one\n")
        self.git(self.upstream, "add", ".")
        self.git(self.upstream, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x")
        self.commit = self.git(self.upstream, "rev-parse", "HEAD").strip()
        self.client.mkdir()
        self.pin(self.commit)
        self.assertEqual(self.fork("prepare"), 0)
        (self.work / "a.txt").write_text("two\n")
        (self.work / "new.txt").write_text("ours\n")
        self.assertEqual(self.fork("save"), 0)
        self.saved = self.files()
        self.assertEqual(set(self.saved), {"UPSTREAM", "new.txt", "patches/a.txt.patch"})

    def git(self, where, *args):
        return subprocess.run(["git", "-C", str(where), *args], check=True, capture_output=True, text=True).stdout

    def pin(self, commit):
        (self.client / "UPSTREAM").write_text(f"REPO={self.upstream}\nTAG=v1\nCOMMIT={commit}\n")

    def fork(self, command):
        script = str(self.root / "scripts" / "fork.sh")
        return subprocess.run(["sh", script, command, "client"], capture_output=True).returncode

    def files(self):
        return {str(p.relative_to(self.client)): p.read_text() for p in self.client.rglob("*") if p.is_file()}

    def test_prepare_brings_saved_changes_back(self):
        shutil.rmtree(self.work)
        self.assertEqual(self.fork("prepare"), 0)
        self.assertEqual((self.work / "a.txt").read_text(), "two\n")
        self.assertEqual(self.fork("status"), 0)

    def test_failed_prepare_cannot_be_saved(self):
        shutil.rmtree(self.work)
        self.upstream.rename(self.upstream.with_name("away"))
        self.assertNotEqual(self.fork("prepare"), 0)
        self.assertEqual(list(self.work.parent.iterdir()), [])
        self.assertNotEqual(self.fork("save"), 0)
        self.assertEqual(self.files(), self.saved)
        self.upstream.with_name("away").rename(self.upstream)
        self.assertEqual(self.fork("prepare"), 0)

    def test_failed_patch_cannot_be_saved(self):
        shutil.rmtree(self.work)
        patch = self.client / "patches" / "a.txt.patch"
        patch.write_text(patch.read_text().replace("-one", "-other"))
        broken = self.files()
        self.assertNotEqual(self.fork("prepare"), 0)
        self.assertNotEqual(self.fork("save"), 0)
        self.assertEqual(self.files(), broken)

    def test_checkout_without_a_commit_is_refused(self):
        shutil.rmtree(self.work)
        self.work.mkdir()
        self.git(self.work, "init", "-q")
        self.assertNotEqual(self.fork("save"), 0)
        self.assertEqual(self.files(), self.saved)

    def test_checkout_of_another_version_is_refused(self):
        self.pin("0" * 40)
        before = self.files()
        self.assertNotEqual(self.fork("save"), 0)
        self.assertEqual(self.files(), before)

    def test_deleted_files_are_saved(self):
        (self.work / "new.txt").unlink()
        (self.work / "b.txt").unlink()
        self.assertEqual(self.fork("save"), 0)
        self.assertEqual(set(self.files()), {"UPSTREAM", "patches/a.txt.patch", "patches/b.txt.patch"})


if __name__ == "__main__":
    unittest.main()

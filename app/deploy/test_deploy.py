"""Local-only checks; never invoke a real package manager, sudo or installer."""
import importlib.util
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest

APP = Path(__file__).resolve().parents[1]


class DeploymentTests(unittest.TestCase):
    def run_script(self, *args, mocks=None):
        # Fake external tools fail noisily if a dry run accidentally reaches them.
        with tempfile.TemporaryDirectory() as directory:
            for name in ("ssh", "scp", "npm", "sudo", "tar", "git"):
                tool = Path(directory) / name
                tool.write_text("#!/bin/sh\necho UNEXPECTED_EXTERNAL_TOOL >&2\nexit 91\n")
                tool.chmod(0o755)
            for name, body in (mocks or {}).items():
                tool = Path(directory) / name
                tool.write_text("#!/bin/sh\n" + body + "\n")
                tool.chmod(0o755)
            env = dict(os.environ, PATH=directory + os.pathsep + os.environ["PATH"])
            return subprocess.run(
                ["/bin/bash", str(APP / "deploy.sh"), *args],
                env=env, text=True, capture_output=True,
            )

    def test_default_is_offline_dry_run(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("DRY RUN ONLY", result.stdout)
        self.assertIn("/etc/nginx/sites-available/cook.huckaby.family", result.stdout)
        self.assertNotIn("UNEXPECTED_EXTERNAL_TOOL", result.stderr)

    def test_apply_requires_private_ingress_confirmation(self):
        result = self.run_script("--apply")
        self.assertEqual(result.returncode, 2)
        self.assertIn("--private-network-confirmed", result.stderr)
        self.assertNotIn("UNEXPECTED_EXTERNAL_TOOL", result.stderr)

    def test_rejects_removed_remote_target_option(self):
        result = self.run_script("--target", "user@host;id")
        self.assertEqual(result.returncode, 2)

    def test_rejects_missing_flag_values(self):
        self.assertEqual(self.run_script("--seed-database").returncode, 2)
        self.assertEqual(self.run_script("--seed-database", "--apply").returncode, 2)

    def test_seed_must_exist(self):
        result = self.run_script("--seed-database", "/definitely-not-a-cook-database.sqlite")
        self.assertEqual(result.returncode, 2)

    def test_apply_refuses_wrong_os_before_sudo_or_build(self):
        result = self.run_script("--apply", "--private-network-confirmed", mocks={"uname": "echo Darwin"})
        self.assertEqual(result.returncode, 2)
        self.assertIn("not the Mac", result.stderr)
        self.assertNotIn("UNEXPECTED_EXTERNAL_TOOL", result.stderr)

    def test_apply_refuses_dirty_checkout_before_sudo_or_build(self):
        mocks = {
            "uname": 'case "$1" in -s) echo Linux;; -m) echo x86_64;; esac',
            "id": "echo 1000",
            "git": (
                'case "$3" in\n'
                f' rev-parse) if [ "$4" = --show-toplevel ]; then echo "{APP.parent}"; else printf "%040d\\n" 1; fi;;\n'
                ' status) echo " M app/deploy.sh";;\n'
                ' *) echo UNEXPECTED_EXTERNAL_TOOL >&2; exit 91;;\nesac'
            ),
        }
        result = self.run_script("--apply", "--private-network-confirmed", mocks=mocks)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("Checkout is dirty", result.stderr)
        self.assertNotIn("UNEXPECTED_EXTERNAL_TOOL", result.stderr)

    def test_shell_scripts_parse(self):
        for file in (APP / "deploy.sh", APP / "deploy/install.sh", APP / "deploy/backup.sh"):
            result = subprocess.run(["/bin/bash", "-n", str(file)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_nginx_targets_only_loopback_and_correct_hostname(self):
        config = (APP / "deploy/cook.huckaby.family").read_text()
        self.assertIn("server_name cook.huckaby.family;", config)
        self.assertIn("proxy_pass http://127.0.0.1:3104;", config)
        self.assertIn("include /etc/cook/nginx-access.conf;", config)
        self.assertNotIn("proxy_pass http://0.0.0.0", config)


class SnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("seed_snapshot", APP / "deploy/seed_snapshot.py")
        cls.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.module)

    def test_snapshot_includes_committed_wal_and_preserves_source(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.sqlite"
            destination = Path(directory) / "seed.sqlite"
            original = sqlite3.connect(source)
            try:
                original.execute("PRAGMA journal_mode=WAL")
                original.execute("CREATE TABLE recipes (recipe_id TEXT PRIMARY KEY)")
                original.execute("INSERT INTO recipes VALUES ('R0001')")
                original.commit()
                before = source.read_bytes()
                self.assertEqual(self.module.snapshot(source, destination), 1)
                self.assertEqual(source.read_bytes(), before)
                with sqlite3.connect(destination) as result:
                    self.assertEqual(result.execute("SELECT recipe_id FROM recipes").fetchall(), [("R0001",)])
                self.assertEqual(destination.stat().st_mode & 0o777, 0o600)
            finally:
                original.close()

    def test_never_overwrites_existing_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.sqlite"
            source.write_bytes(b"keep me")
            with self.assertRaises(FileExistsError):
                self.module.snapshot(source, source)
            self.assertEqual(source.read_bytes(), b"keep me")

    def test_missing_or_empty_catalog_is_not_a_valid_seed(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.sqlite"
            destination = Path(directory) / "seed.sqlite"
            with self.assertRaises(FileNotFoundError):
                self.module.snapshot(source, destination)
            self.assertFalse(destination.exists())
            with sqlite3.connect(source) as original:
                original.execute("CREATE TABLE recipes (recipe_id TEXT PRIMARY KEY)")
            with self.assertRaises(ValueError):
                self.module.snapshot(source, destination)
            self.assertFalse(destination.exists())

    def test_foreign_key_failures_reject_seed_without_changing_source(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.sqlite"
            destination = Path(directory) / "seed.sqlite"
            with sqlite3.connect(source) as original:
                original.executescript(
                    "CREATE TABLE recipes (recipe_id TEXT PRIMARY KEY);"
                    "CREATE TABLE uses (recipe_id TEXT REFERENCES recipes(recipe_id));"
                    "INSERT INTO recipes VALUES ('R0001');"
                    "INSERT INTO uses VALUES ('missing');"
                )
            before = source.read_bytes()
            with self.assertRaisesRegex(ValueError, "foreign-key"):
                self.module.snapshot(source, destination)
            self.assertFalse(destination.exists())
            self.assertEqual(source.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()

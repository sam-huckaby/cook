"""Local-only safety/contract checks; no SSH or privileged installer invocation."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

APP = Path(__file__).resolve().parents[1]


class DeploymentTests(unittest.TestCase):
    def run_script(self, *args):
        # Fake external tools fail noisily if a dry run accidentally reaches them.
        with tempfile.TemporaryDirectory() as directory:
            for name in ("ssh", "scp", "npm", "sudo", "tar"):
                tool = Path(directory) / name
                tool.write_text("#!/bin/sh\necho UNEXPECTED_EXTERNAL_TOOL >&2\nexit 91\n")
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

    def test_rejects_shell_injection_in_target(self):
        result = self.run_script("--target", "user@host;id")
        self.assertEqual(result.returncode, 2)

    def test_rejects_missing_flag_values(self):
        self.assertEqual(self.run_script("--target").returncode, 2)
        self.assertEqual(self.run_script("--seed-database", "--apply").returncode, 2)

    def test_seed_must_exist(self):
        result = self.run_script("--seed-database", "/definitely-not-a-cook-database.sqlite")
        self.assertEqual(result.returncode, 2)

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


if __name__ == "__main__":
    unittest.main()

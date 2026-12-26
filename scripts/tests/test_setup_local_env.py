"""Tests for the .env.local that setup.sh writes.

setup.sh works in its own directory, so each test runs a copy of it in a
temporary directory that holds only the seed template beside it. supabase,
docker, node and npm are replaced by fakes on a PATH that holds nothing else
but the system programs the script is expected to use, so these tests need no
Supabase stack, Docker daemon or network, and can touch neither a running
stack nor this checkout's .env.local.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "setup.sh"
EXAMPLE = ROOT / ".env.local.example"
SEED_TEMPLATE = "supabase/migrations/00003_seed.sql.template"
MAIL_NAMES = ("MGM_SMTP_URL", "MGM_MAIL_FROM")
SYSTEM_TOOLS = ["awk", "bash", "cat", "cp", "cut", "dirname", "grep", "head", "rm"]

# Each fake appends {"tool", "argv", "env"} to FAKE_LOG. supabase answers
# `--version` and `status -o env` as the CLI does (values in double quotes).
FAKE = f"""#!{sys.executable}
import json, os, sys
tool = os.path.basename(sys.argv[0])
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(json.dumps({{
        "tool": tool,
        "argv": args,
        "env": {{k: os.environ[k] for k in ["MGM_ALLOW_DEV_CREDENTIAL_KEY"] if k in os.environ}},
    }}) + "\\n")
if tool == "supabase":
    if args == ["--version"]:
        print("3.4.0")
    elif args[:1] == ["status"]:
        print('API_URL="http://127.0.0.1:54321"')
        print('DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"')
        print('ANON_KEY="fake-anon-key"')
        print('SERVICE_ROLE_KEY="fake-service-role-key"')
"""


def settings(text):
    """The NAME=value lines of an env file, comments and blank lines aside."""
    pairs = {}
    for line in text.splitlines():
        if line and not line.startswith("#") and "=" in line:
            name, _, value = line.partition("=")
            pairs[name] = value
    return pairs


class SetupEnvLocalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="mgm-setup-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.checkout = self.tmp / "checkout"
        self.fake_bin = self.tmp / "fake-bin"
        self.system_bin = self.tmp / "system-bin"
        for directory in (self.checkout, self.fake_bin, self.system_bin):
            directory.mkdir()
        shutil.copy(SCRIPT, self.checkout / "setup.sh")
        (self.checkout / SEED_TEMPLATE).parent.mkdir(parents=True)
        (self.checkout / SEED_TEMPLATE).write_text("-- synthetic seed\n")
        for tool in SYSTEM_TOOLS:
            found = shutil.which(tool)
            if found:
                (self.system_bin / tool).symlink_to(found)
        for tool in ("supabase", "docker", "node", "npm"):
            path = self.fake_bin / tool
            path.write_text(FAKE)
            path.chmod(0o755)
        self.log = self.tmp / "calls.jsonl"
        self.env_local = self.checkout / ".env.local"
        self.example = settings(EXAMPLE.read_text())

    def run_script(self, *args):
        result = subprocess.run(
            [str(self.checkout / "setup.sh"), *args],
            capture_output=True,
            text=True,
            timeout=60,
            cwd=self.tmp,
            env={
                "PATH": f"{self.fake_bin}{os.pathsep}{self.system_bin}",
                "HOME": str(self.tmp),
                "LC_ALL": "C",
                "FAKE_LOG": str(self.log),
            },
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def calls(self, tool):
        if not self.log.exists():
            return []
        entries = [json.loads(line) for line in self.log.read_text().splitlines()]
        return [e["argv"] for e in entries if e["tool"] == tool]

    def assert_local_env(self):
        written = settings(self.env_local.read_text())
        # The mail catcher's two settings, with .env.local.example's values.
        for name in MAIL_NAMES:
            self.assertIn(name, self.example)
            self.assertEqual(written.get(name), self.example[name], name)
        self.assertEqual(written["MGM_SMTP_URL"], "smtp://127.0.0.1:54325")
        # The lines the script wrote before are still there.
        self.assertEqual(written["MGM_PUBLIC_SUPABASE_URL"], '"http://127.0.0.1:54321"')
        self.assertEqual(written["MGM_PUBLIC_SUPABASE_ANON_KEY"], '"fake-anon-key"')
        self.assertEqual(written["SUPABASE_SERVICE_ROLE_KEY"], '"fake-service-role-key"')
        self.assertEqual(written["MGM_APP_URL"], "http://localhost:3000")
        self.assertEqual(written["OPENEMS_B2B_URL"], "http://localhost:8075")
        # The seed stores a localhost OpenEMS backend URL, accepted only with this.
        self.assertEqual(written["MGM_OPENEMS_ALLOW_LOCALHOST"], "1")

    def test_local_mode_writes_the_mail_catcher_settings(self):
        for args in ([], ["--local"]):
            with self.subTest(args=args):
                self.env_local.unlink(missing_ok=True)
                self.run_script(*args)
                self.assert_local_env()
        self.assertIn(["db", "reset", "--yes"], self.calls("supabase"))

    def test_force_keeps_the_mail_catcher_settings(self):
        # A file from before the script wrote the mail settings.
        self.env_local.write_text("MGM_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nEXTRA=1\n")
        self.run_script("--force")
        self.assert_local_env()
        self.assertNotIn("EXTRA", settings(self.env_local.read_text()))
        # And again over a file the script itself wrote.
        self.run_script("--force")
        self.assert_local_env()

    def test_an_existing_file_is_left_alone_without_force(self):
        before = "MGM_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nEXTRA=1\n"
        self.env_local.write_text(before)
        result = self.run_script()
        self.assertEqual(self.env_local.read_text(), before)
        self.assertIn("Use --force to overwrite", result.stdout)
        self.assertNotIn(["db", "reset", "--yes"], self.calls("supabase"))

    def test_cloud_mode_does_not_get_the_local_mail_catcher(self):
        self.run_script(
            "--cloud",
            "--url=https://synthetic.supabase.co",
            "--anon-key=fake-anon-key",
            "--service-role-key=fake-service-role-key",
        )
        written = settings(self.env_local.read_text())
        self.assertEqual(written["MGM_PUBLIC_SUPABASE_URL"], "https://synthetic.supabase.co")
        for name in MAIL_NAMES:
            self.assertNotIn(name, written)
        self.assertNotIn("MGM_OPENEMS_ALLOW_LOCALHOST", written)
        self.assertEqual(self.calls("supabase"), [])
        self.assertEqual(self.calls("docker"), [])


if __name__ == "__main__":
    unittest.main()

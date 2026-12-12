"""Exercise private key entry with a Linux/macOS pseudo-terminal and fake keys."""
import json
import os
from pathlib import Path
import select
import subprocess
import tempfile
import unittest

CLI = Path(__file__).resolve().parents[1] / "bin" / "free-sidekick.mjs"


@unittest.skipUnless(os.name == "posix", "POSIX terminal")
class PrivateEntryTest(unittest.TestCase):
    def enter(self, data, expected_code, expected_key=None):
        import pty
        import termios

        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "XDG_CONFIG_HOME": home, "PATH": os.environ["PATH"]}
            master, slave = pty.openpty()
            self.addCleanup(os.close, master)
            self.addCleanup(os.close, slave)
            original_flags = termios.tcgetattr(slave)
            with subprocess.Popen(["node", CLI, "keys", "set", "groq"], cwd=home,
                                  env=env, stdin=slave, stdout=slave, stderr=slave) as child:
                try:
                    transcript = b""
                    while b"free-tier key: " not in transcript:
                        self.assertTrue(select.select([master], [], [], 5)[0], "missing prompt")
                        transcript += os.read(master, 4096)
                    self.assertFalse(termios.tcgetattr(slave)[3] & termios.ECHO)
                    os.write(master, data)
                    self.assertEqual(child.wait(timeout=5), expected_code)
                    while select.select([master], [], [], 0)[0]:
                        transcript += os.read(master, 4096)
                finally:
                    if child.poll() is None:
                        child.kill()
            self.assertNotIn(b"synthetic-secret", transcript)
            self.assertEqual(termios.tcgetattr(slave), original_flags)
            store = Path(home, "free-sidekick", "keys.json")
            if expected_key is None:
                self.assertFalse(store.exists())
            else:
                self.assertEqual(json.loads(store.read_text()), {"groq": expected_key})
                self.assertEqual(store.stat().st_mode & 0o777, 0o600)

    def test_paste_and_return(self):
        self.enter(b"synthetic-secret-X\x7fY\r", 0, "synthetic-secret-Y")

    def test_piped_input(self):
        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "XDG_CONFIG_HOME": home, "PATH": os.environ["PATH"]}
            run = subprocess.run(["node", CLI, "keys", "set", "groq"], cwd=home, env=env,
                                 input=b"synthetic-secret-pipe\n", capture_output=True, timeout=5)
            self.assertEqual(run.returncode, 0)
            self.assertNotIn(b"synthetic-secret", run.stdout + run.stderr)
            store = Path(home, "free-sidekick", "keys.json")
            self.assertEqual(json.loads(store.read_text()), {"groq": "synthetic-secret-pipe"})

    def test_add_provider_to_existing_store(self):
        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "XDG_CONFIG_HOME": home, "PATH": os.environ["PATH"]}
            store = Path(home, "free-sidekick", "keys.json")
            store.parent.mkdir()

            def add_key():
                return subprocess.run(["node", CLI, "keys", "set", "gemini"], cwd=home, env=env,
                                      input=b"synthetic-new-key", capture_output=True, timeout=5)

            for original in [b'{"groq":"synthetic-old-key"', b'["synthetic-old-key"]',
                             b'null', b'{"groq":"synthetic-\xff"}', b'{"groq":{"nested":"synthetic-old-key"}}']:
                with self.subTest(original=original):
                    store.write_bytes(original)
                    run = add_key()
                    self.assertEqual(run.returncode, 1)
                    self.assertEqual(store.read_bytes(), original)
                    self.assertIn(b"saved key store is unreadable", run.stderr)
                    self.assertNotIn(b"synthetic-", run.stdout + run.stderr)

            store.write_text('{"groq":"synthetic-old-key"}')
            self.assertEqual(add_key().returncode, 0)
            self.assertEqual(json.loads(store.read_text()),
                             {"groq": "synthetic-old-key", "gemini": "synthetic-new-key"})

    def test_coverage_distinguishes_unreadable_and_absent(self):
        with tempfile.TemporaryDirectory() as home:
            env = {"HOME": home, "XDG_CONFIG_HOME": home, "PATH": os.environ["PATH"],
                   "SIDEKICK_OPENCODE_CLI": "0", "SIDEKICK_ENV_FILE": str(Path(home, "empty.env")),
                   "SIDEKICK_GROQ_FREE_KEY": "synthetic-env-key"}
            def coverage():
                result = subprocess.run(["node", CLI, "providers", "coverage"], cwd=home,
                                        env=env, capture_output=True, timeout=5, check=True)
                self.assertNotIn(b"synthetic-", result.stdout + result.stderr)
                return {row["provider"]: row for row in json.loads(result.stdout)["providers"]}

            self.assertEqual(coverage()["gemini"]["state"], "key_missing")
            store = Path(home, "free-sidekick", "keys.json")
            store.parent.mkdir(exist_ok=True)
            original = b'{"gemini":"synthetic-truncated'
            store.write_bytes(original)
            rows = coverage()
            self.assertEqual(rows["groq"]["state"], "configured")
            self.assertEqual(rows["gemini"]["state"], "store_unavailable")
            self.assertNotIn("keys set", rows["gemini"]["setup"])
            self.assertEqual(store.read_bytes(), original)

    def test_cancel_paste(self):
        self.enter(b"synthetic-secret\x03", 130)


if __name__ == "__main__":
    unittest.main()

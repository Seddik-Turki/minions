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

    def test_cancel_paste(self):
        self.enter(b"synthetic-secret\x03", 130)


if __name__ == "__main__":
    unittest.main()

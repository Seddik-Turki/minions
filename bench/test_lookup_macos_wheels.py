import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


TOOL = Path(__file__).with_name("lookup-macos-wheels.py")
FLAGS = ["--python", "3.11", "--macos", "12.0", "--arch", "arm64"]


class WheelRosterTests(unittest.TestCase):
    def lookup(self, data, *flags):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "wheels.txt"
            path.write_bytes(data)
            return subprocess.run([sys.executable, TOOL, *FLAGS, "--roster", path, *flags],
                                  capture_output=True)

    def test_digest_covers_bytes_and_ties_use_tag_rank(self):
        names = ["demo-1-2-py3-none-any.whl", "demo-1-1-py3-none-any.whl"]
        body = ("\ufeff" + "\r\n".join(names) + "\r\n").encode()
        digest = hashlib.sha256(body).hexdigest()
        ok = self.lookup(body, "--expect-roster-sha256", digest.upper(), "--require-compatible")
        self.assertEqual(ok.returncode, 0, ok.stderr)
        report = json.loads(ok.stdout)
        self.assertEqual(report["rosterSha256"], digest)
        self.assertEqual(report["releases"], [{"release": "demo==1", "compatible": 2,
                                               "preferred": sorted(names)}])
        stale = self.lookup(body.replace(b"\r", b""), "--expect-roster-sha256", digest)
        self.assertEqual((stale.returncode, stale.stdout), (1, b""))

    def test_reject_bad_rows(self):
        name = b"demo-1-py3-none-any.whl"
        for data in [name + b"\n" + name, b"dir/" + name, b"dir\\" + name,
                     b"\xff", b"not-a-wheel", b"\n"]:
            with self.subTest(data=data):
                result = self.lookup(data)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertNotIn(b"Traceback", result.stderr)

    def test_empty_and_unavailable(self):
        for data in (b"", b"demo-1-cp39-cp39-win_amd64.whl"):
            plain = self.lookup(data)
            gated = self.lookup(data, "--require-compatible")
            self.assertEqual((plain.returncode, gated.returncode), (0, 3))
            self.assertEqual(plain.stdout, gated.stdout)
        missing = self.lookup(b"", "--release", "demo==1")
        self.assertEqual((missing.returncode, missing.stdout), (2, b""))

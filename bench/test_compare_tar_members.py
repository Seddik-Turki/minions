import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

CLI = Path(__file__).with_name("compare-tar-members.py")


class TarQueueTests(unittest.TestCase):
    def test_changes_and_duplicate_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            old, new = (Path(tmp) / name for name in ("old.tar", "new.tar"))
            def write(path, members):
                with tarfile.open(path, "w") as archive:
                    for name, mode, body in members:
                        info = tarfile.TarInfo(name)
                        info.mode = mode
                        if isinstance(body, str):
                            info.type = tarfile.SYMTYPE
                            info.linkname = body
                            archive.addfile(info)
                        else:
                            info.size = len(body)
                            archive.addfile(info, io.BytesIO(body))
            def compare(*args):
                return subprocess.run([sys.executable, CLI, old, new, "--prefix", "pkg/", *args],
                                      capture_output=True, text=True)
            write(old, [("pkg/run", 0o644, b"x"), ("pkg/link", 0o777, "a"), ("pkg/gone", 0, b"")])
            rows = [("pkg/run", 0o755, b"x"), ("pkg/link", 0o777, "b"), ("pkg/new", 0, b""),
                    ("other", 0, b"")]
            write(new, rows)
            result = compare()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"prefix":"pkg/", "beforeCount":3, "afterCount":3,
                "added":["pkg/new"], "removed":["pkg/gone"], "changed":[
                    {"name":"pkg/link","fields":["target"]}, {"name":"pkg/run","fields":["mode"]}]})
            result = compare("--changed-values")
            self.assertEqual(result.returncode, 0, result.stderr)
            link, mode = json.loads(result.stdout)["changed"]
            self.assertEqual((link["before"], link["after"]), ({"target": "a"}, {"target": "b"}))
            self.assertEqual((mode["before"], mode["after"]), ({"mode": 0o644}, {"mode": 0o755}))
            write(new, [("pkg/run", 0o644, "dest")])
            result = compare("--changed-values")
            self.assertEqual(result.returncode, 0, result.stderr)
            change, = json.loads(result.stdout)["changed"]
            self.assertEqual(set(change["before"]), {"kind", "sha256"})
            self.assertEqual(change["after"], {"kind": "symlink", "target": "dest"})
            write(new, rows + rows[:1])
            result = compare()
            self.assertEqual((result.returncode, result.stdout), (1, ""))
            self.assertIn("repeated member 'pkg/run'", result.stderr)

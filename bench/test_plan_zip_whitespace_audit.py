import json
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from zipfile import ZipFile


class WhitespaceQueueTests(unittest.TestCase):
    def test_queue_contains_added_and_changed_current_paths(self):
        script = Path(__file__).with_name("plan-zip-whitespace-audit.py")
        with tempfile.TemporaryDirectory() as tmp:
            before, after = Path(tmp, "a.zip"), Path(tmp, "b.zip")
            with ZipFile(before, "w") as archive:
                archive.writestr("pkg/endings.py", b"x \r\ny\r\n")
                archive.writestr("pkg/fixed.py", b"x \n")
                archive.writestr("pkg/moved.py", b"x \n")
                archive.writestr("pkg/deleted.py", b"gone")
            with ZipFile(after, "w") as archive:
                archive.writestr("pkg/endings.py", b"x \ny\n")
                archive.writestr("pkg/fixed.py", b"x\n")
                archive.writestr("pkg/moved.py", b"\nx \n")
                archive.writestr("pkg/empty.py", b"")
                archive.writestr("unrelated.py", b"")
            cmd = [sys.executable, str(script), str(before), str(after), "--members", "pkg/*.py"]
            result = subprocess.run(cmd, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), {"ids": ["pkg/empty.py", "pkg/fixed.py", "pkg/moved.py"],
                                                        "labels": ["clear", "finding"]})
            for path in (before, after):
                with warnings.catch_warnings(), ZipFile(path, "a") as archive:
                    warnings.simplefilter("ignore", UserWarning)
                    archive.writestr("pkg/endings.py", b"duplicate")
                result = subprocess.run([*cmd[:2], str(path), str(path), *cmd[-2:]], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"duplicate member name", result.stderr)

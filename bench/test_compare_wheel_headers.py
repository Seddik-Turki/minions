import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class MetadataDeltaTest(unittest.TestCase):
    def test_repeated_folded_and_absent_headers(self):
        with tempfile.TemporaryDirectory() as tmp:
            previous, target = (Path(tmp) / n for n in ("previous.whl", "target.whl"))
            for path, fields in [(previous, "Tag: A\nTag: A\nTag: B\nGone: yes"),
                                 (target, "tag: B\nTag: A\nNew: some\n value")]:
                with ZipFile(path, "w") as z:
                    z.writestr("demo.dist-info/METADATA", fields + "\n\nTag: body\n")
            cmd = [sys.executable, str(Path(__file__).with_name("compare-wheel-headers.py")), str(previous), str(target)]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result, {"tag": {"removed": ["A"], "added": []},
                                      "gone": {"removed": ["yes"], "added": []},
                                      "new": {"removed": [], "added": ["some value"]}})
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["--field", "TAG"])), {"tag": result["tag"]})
            with ZipFile(target, "a") as z:
                z.writestr("other.dist-info/METADATA", "Name: other\n")
            bad = subprocess.run(cmd, capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (1, b""))
            self.assertIn(b"found 2", bad.stderr)

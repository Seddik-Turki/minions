import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class OverloadLookupTest(unittest.TestCase):
    def test_relocation_missing_and_duplicate(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        header = "class A:\n    class B:\n"
        decl = "        @overload\n        def f(self, x: int) -> str: ...\n"
        changed = decl.replace("-> str", "-> bytes")
        with TemporaryDirectory() as directory:
            before = Path(directory) / "old.pyi"
            after = Path(directory) / "new.pyi"
            before.write_text(header + decl)
            for body, status, matches in [
                (changed + decl, 0, [{"ordinal": 2, "line": 6}]),
                (changed, 3, []),
                (decl * 2, 3, [{"ordinal": 1, "line": 4}, {"ordinal": 2, "line": 6}]),
            ]:
                after.write_text(header + body)
                cmd = [sys.executable, str(tool), str(before), str(after), "A.B.f"]
                run = subprocess.run(cmd + ["1"], capture_output=True, text=True)
                self.assertEqual(run.returncode, status, run.stderr)
                self.assertEqual(json.loads(run.stdout)["matches"], matches)
            bad = subprocess.run(cmd + ["0"], capture_output=True, text=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, ""))


if __name__ == "__main__":
    unittest.main()

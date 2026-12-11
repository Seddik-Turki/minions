import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.implementation.name == "cpython" and sys.version_info[:2] == (3, 12), "CPython 3.12")
class TracebackRelocationTest(unittest.TestCase):
    def test_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            old = Path(directory) / "old.py"
            new = Path(directory) / "new.py"
            old.write_text("def f(x):\n    return x + 1\nraise RuntimeError()\n")
            new.write_text("def f(x):\n    return (x\n            + 1)\nraise RuntimeError()\n")
            command = [sys.executable, str(Path(__file__).with_name("relocate-python-line.py")),
                       str(old), str(new), "f", "2"]
            for options, lines in [([], [2, 3]), (["--offset", "4"], [3])]:
                result = subprocess.run(command + options, capture_output=True, text=True, check=True)
                self.assertEqual(json.loads(result.stdout), {"candidateLines": lines, "missingTargetLine": False,
                                                            "unique": len(lines) == 1})
            for source, options, error in [(new.read_text(), ["--offset", "3"], "No instruction"),
                                           ("def f(x): return -x\n", [], "Instruction bytes differ"),
                                           ("def f(x): return x + 1\ndef f(x): return x - 1\n", [], "found 2")]:
                new.write_text(source)
                result = subprocess.run(command + options, capture_output=True, text=True)
                self.assertEqual((result.returncode, result.stdout), (1, ""))
                self.assertIn(error, result.stderr)

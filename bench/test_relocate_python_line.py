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

    def test_first_lines_disambiguate_each_revision(self):
        with tempfile.TemporaryDirectory() as folder:
            old, new = [Path(folder) / p for p in ("old.py", "new.py")]
            old.write_text("a = lambda: 1\nb = lambda: 2\n")
            new.write_text("\n" + old.read_text())
            cli = [sys.executable, str(Path(__file__).with_name("relocate-python-line.py")),
                   str(old), str(new), "<lambda>", "2", "--old-first-line", "2"]
            good = subprocess.run(cli + ["--new-first-line", "3"], capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(good.stdout)["candidateLines"], [3])
            for extra, diagnostic in [([], "found 2"), (["--new-first-line", "1"], "found 0")]:
                bad = subprocess.run(cli + extra, capture_output=True, text=True)
                self.assertEqual((bad.returncode, bad.stdout), (1, ""))
                self.assertIn(diagnostic, bad.stderr)
            new.write_text("a, b = lambda: 1, lambda: 2\n")
            tied = subprocess.run(cli + ["--new-first-line", "1"], capture_output=True, text=True)
            self.assertEqual((tied.returncode, tied.stdout), (1, ""))
            self.assertIn("found 2", tied.stderr)

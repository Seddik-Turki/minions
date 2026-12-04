import codecs
import json
import runpy
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


line_counts = runpy.run_path(str(Path(__file__).with_name("compare-diagnostic-lines.py")))["line_counts"]


class DiagnosticEncodingTest(unittest.TestCase):
    def test_endian_signatures_and_unmarked_override(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "capture"
            for encoding, bom in (("utf-16-le", codecs.BOM_UTF16_LE), ("utf-16-be", codecs.BOM_UTF16_BE),
                                  ("utf-32-le", codecs.BOM_UTF32_LE), ("utf-32-be", codecs.BOM_UTF32_BE)):
                with self.subTest(encoding=encoding):
                    data = "error\r\nerror\n".encode(encoding)
                    path.write_bytes(bom + data)
                    self.assertEqual(line_counts(path), {"error": 2})
                    path.write_bytes(data)
                    with self.assertRaises(UnicodeError):
                        line_counts(path)
                    self.assertEqual(line_counts(path, encoding), {"error": 2})

    def test_explicit_utf8_keeps_literal_nul(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "capture"
            path.write_bytes(b"before\x00after\n")
            self.assertEqual(line_counts(path, "utf-8"), {"before\x00after": 1})

class DiagnosticGateTest(unittest.TestCase):
    def test_gate_counts_every_occurrence_before_limiting_output(self):
        with TemporaryDirectory() as directory:
            before = Path(directory) / "before"
            after = Path(directory) / "after"
            before.write_bytes(b"a\nb\n")
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--limit", "0"]
            for content, expected in [(b"b\na\n", 0), (b"a\n", 0), (b"a\na\n", 3)]:
                with self.subTest(content=content):
                    after.write_bytes(content)
                    result = subprocess.run(command + ["--fail-on-added"], capture_output=True)
                    self.assertEqual(result.returncode, expected)
                    report = json.loads(result.stdout)
                    self.assertEqual(report["added"], [])
                    self.assertEqual(report["addedSummary"]["occurrences"], int(expected == 3))
                    default = subprocess.run(command, capture_output=True, check=True)
                    self.assertEqual(default.stdout, result.stdout)
            after.write_bytes(b"\xff")
            result = subprocess.run(command + ["--fail-on-added"], capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (1, b""))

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
    def test_first_position_with_equal_counts_blank_or_missing(self):
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("before", "after"))
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--first-difference", "--fail-on-added"]
            before.write_bytes(b"a\nb\n")
            after.write_bytes(b"b\na\n")
            report = json.loads(subprocess.check_output(command))
            self.assertEqual((report["added"], report["removed"]), ([], []))
            self.assertEqual(report["firstDifference"], {"line": 1, "before": {"text": "a"}, "after": {"text": "b"}})
            after.write_bytes(b"a\r\nb")
            self.assertIsNone(json.loads(subprocess.check_output(command))["firstDifference"])
            before.write_bytes(b"a\nb\n\n")
            self.assertEqual(json.loads(subprocess.check_output(command))["firstDifference"],
                             {"line": 3, "before": {"text": ""}, "after": None})
            after.write_bytes(b"x\n" * 5000 + b"\xff")
            result = subprocess.run(command, capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (1, b""))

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


class CitationLookupTest(unittest.TestCase):
    def test_lookup_preserves_repeated_lines_and_file_edges(self):
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("before", "after"))
            before.write_bytes(b"a\n\nb")
            after.write_bytes("a\r\n\r\nb\ra\r\rwrong".encode("utf-16"))
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--locate-line"]
            for number, exact, contextual in [(1, [1, 4], [1, 4]), (2, [2, 5], [2]), (3, [3], [3])]:
                report = json.loads(subprocess.check_output(command + [str(number)]))
                self.assertEqual(report, {"beforeLine": number, "exactLines": exact, "contextLines": contextual})
            after.write_bytes(b"other\n\nwrong\na\n\nb\na\n\nb")
            for limit, exact, context in [(0, [], []), (1, [2], [5]), (5, [2, 5, 8], [5, 8])]:
                result = subprocess.check_output(command + ["2", "--limit", str(limit)])
                self.assertEqual(json.loads(result), {"beforeLine": 2, "exactLines": exact,
                                 "contextLines": context, "exactCount": 3, "contextCount": 2})
            invalid = subprocess.run(command + ["4"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (1, b""))
            after.write_bytes(b"x\n")
            self.assertEqual(json.loads(subprocess.check_output(command + ["2"]))["exactLines"], [])

    def test_same_line_gate_is_independent_of_display_limit(self):
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("before", "after"))
            before.write_bytes(b"a\na\n")
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--require-same-line"]
            for target, code, failure in [(b"a\na", 0, None), (b"a\nb\na", 3, "text_changed"),
                                          (b"a", 3, "outside_target")]:
                after.write_bytes(target)
                result = subprocess.run(command + ["--locate-line", "2", "--limit", "0"], capture_output=True)
                self.assertEqual(result.returncode, code, result.stderr)
                report = json.loads(result.stdout)
                self.assertEqual(report["originalLineMatches"], code == 0)
                self.assertEqual(report.get("originalLineFailure"), failure)
                self.assertEqual(report["exactLines"], [])
            misuse = subprocess.run(command, capture_output=True)
            self.assertEqual((misuse.returncode, misuse.stdout), (2, b""))

    def test_lookup_scoped_to_nested_definition(self):
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("before.py", "after.py"))
            body = "    async def fetch(self):\n        return 1\n"
            before.write_text("class A:\n" + body + "class B:\n" + body, encoding="utf8")
            after.write_text("class B:\n" + body + "class A:\n" + body, encoding="utf8")
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--python-definition"]
            result = subprocess.run(command, capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (2, b""))
            command += ["--locate-line", "3", "--limit", "1"]
            report = json.loads(subprocess.check_output(command))
            self.assertEqual(report, {"beforeLine": 3, "definitionPath": ["A", "fetch"],
                                      "exactLines": [6], "contextLines": [], "exactCount": 1, "contextCount": 0})
            gated = subprocess.run(command + ["--require-same-line"], capture_output=True)
            self.assertEqual(gated.returncode, 3)
            self.assertEqual(json.loads(gated.stdout)["originalLineFailure"], "definition_changed")
            after.write_text("class B:\n" + body, encoding="utf8")
            self.assertEqual(json.loads(subprocess.check_output(command))["exactCount"], 0)
            after.write_text("class B(\n", encoding="utf8")
            invalid = subprocess.run(command, capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (1, b""))
            self.assertIn(b"after.py", invalid.stderr)

    def test_decorators_follow_the_named_definition(self):
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / name for name in ("old.py", "new.py"))
            first = "    @property\n    def x(self): return 1\n"
            second = "    @(\n        wrap\n    )\n    @property\n    async def y(self): return 2\n"
            before.write_text("class C:\n" + first + second)
            after.write_text("class C:\n" + second + first)
            command = [sys.executable, str(Path(__file__).with_name("compare-diagnostic-lines.py")),
                       str(before), str(after), "--python-definition", "--locate-line"]
            for old, new, name in [(2, 7, "x"), (4, 2, "y"), (7, 5, "y")]:
                report = json.loads(subprocess.check_output(command + [str(old)]))
                self.assertEqual(report["definitionPath"], ["C", name])
                self.assertEqual(report["exactLines"], [new])

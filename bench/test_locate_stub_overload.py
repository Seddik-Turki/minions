import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class OverloadLookupTest(unittest.TestCase):
    def test_show_source_preserves_decorators_encoding_and_line_endings(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        excerpt = "@(\r\n    overload\r\n)\r\n@extra(a @ b)\r\ndef f(x: int) -> str: ...  # caf\xe9"
        with TemporaryDirectory() as directory:
            stub = Path(directory) / "demo.pyi"
            stub.write_bytes(("# coding: latin-1\r\n" + excerpt).encode("latin-1"))
            cmd = [sys.executable, str(tool), str(stub), str(stub), "f", "1", "--show-source"]
            result = json.loads(subprocess.check_output(cmd))
            expected = {"ordinal": 1, "line": 6, "startLine": 2, "endLine": 6, "source": excerpt}
            self.assertEqual(result, {"name": "f", "before": expected, "matches": [expected]})

    def test_conditional_class_and_opposite_branches(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        decl = "        @overload\n        def f(self) -> str: ...\n"
        old = "if available:\n    class C:\n" + decl + "else:\n    class C:\n" + decl
        with TemporaryDirectory() as directory:
            before, after = (Path(directory) / f for f in ("before.pyi", "after.pyi"))
            before.write_text(old)
            cmd = [sys.executable, str(tool), str(before), str(after), "C.f", "2", "--include-conditions"]
            for source, expected in [(old, [{"ordinal": 2, "line": 8}]),
                                     (old.replace("if available:", "if other:"), [])]:
                after.write_text(source)
                run = subprocess.run(cmd, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0 if expected else 3, run.stderr)
                reply = json.loads(run.stdout)
                self.assertEqual(reply["before"]["conditions"], [{"test": "available", "taken": False}])
                self.assertEqual(reply["matches"], expected)
            self.assertEqual(subprocess.run(cmd[:-1], capture_output=True).returncode, 2)

    def test_stricter_lookup_checks_kind_and_decorators(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        with TemporaryDirectory() as directory:
            before = Path(directory) / "before.pyi"
            after = Path(directory) / "after.pyi"
            decl = "@overload\ndef f(x: int) -> str: ...\n"
            before.write_text(decl)
            variants = [decl.replace("def f", "async def f"), "@extra\n" + decl]
            if sys.version_info >= (3, 12):
                variants.append(decl.replace("def f(", "def f[T]("))
            for variant in variants:
                after.write_text(variant)
                command = [sys.executable, str(tool), str(before), str(after), "f", "1"]
                default = subprocess.run(command, capture_output=True, text=True)
                strict = subprocess.run(command + ["--match-declaration"], capture_output=True, text=True)
                self.assertEqual(default.returncode, 0, default.stderr)
                self.assertEqual(strict.returncode, 3, strict.stderr)
                self.assertEqual(json.loads(strict.stdout)["matches"], [])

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

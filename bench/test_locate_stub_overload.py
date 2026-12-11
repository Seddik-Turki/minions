import json
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class OverloadLookupTest(unittest.TestCase):
    def test_batch_preserves_individual_results_in_request_order(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        with TemporaryDirectory() as directory:
            old, new = (Path(directory) / f for f in ("old.pyi", "new.pyi"))
            decl = "@overload\ndef f(x: int) -> str: ...\n"
            old.write_text(decl + decl.replace("x: int", "x: float"))
            new.write_text(decl)
            cmd = [sys.executable, str(tool), str(old), str(new), "f"]
            flags = ["--show-source", "--show-return-changes"]
            results = []
            for ordinal in ("2", "1", "2"):
                run = subprocess.run(cmd + [ordinal] + flags, capture_output=True)
                results.append(json.loads(run.stdout))
            batch = subprocess.run(cmd + ["2", "1", "2"] + flags, capture_output=True)
            self.assertEqual(batch.returncode, 3)
            self.assertEqual(json.loads(batch.stdout), results)
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["1", "1"] + flags)), [results[1]] * 2)
            invalid = subprocess.run(cmd + ["1", "3"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))

    def test_return_change_is_a_review_lead_and_respects_matching_mode(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        old_decl = "@overload\ndef f(x: int) -> str: ...\n"
        changed = old_decl.replace("-> str", "-> bytes")
        with TemporaryDirectory() as directory:
            old, new = (Path(directory) / f for f in ("old.pyi", "new.pyi"))
            old.write_text(old_decl)
            new.write_text(changed + "@extra\n" + changed + changed.replace("x: int", "x: bool")
                           + "if enabled:\n" + "".join("    " + s for s in changed.splitlines(True)))
            cmd = [sys.executable, str(tool), str(old), str(new), "f", "1", "--include-conditions",
                   "--show-return-changes", "--show-source"]
            for flags, ordinals in [([], [1, 2]), (["--match-declaration"], [1])]:
                run = subprocess.run(cmd + flags, capture_output=True)
                self.assertEqual(run.returncode, 3, run.stderr)
                result = json.loads(run.stdout)
                self.assertEqual(result["matches"], [])
                self.assertEqual([r["ordinal"] for r in result["returnChanges"]], ordinals)
                self.assertIn("-> bytes", result["returnChanges"][0]["source"])
            with new.open("a") as stream:
                stream.write(old_decl)
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual([r["ordinal"] for r in result["matches"]], [5])
            self.assertEqual([r["ordinal"] for r in result["returnChanges"]], [1, 2])

    def test_snapshot_pins_reject_stale_files_before_returning_matches(self):
        tool = Path(__file__).with_name("locate-stub-overload.py")
        with TemporaryDirectory() as directory:
            old, new = (Path(directory) / f for f in ("old.pyi", "new.pyi"))
            old.write_bytes(b"@overload\ndef f() -> int: ...\n")
            new.write_bytes(b"# relocated\r\n" + old.read_bytes())
            cmd = [sys.executable, str(tool), str(old), str(new), "f", "1", "--show-source"]
            pins = [sha256(p.read_bytes()).hexdigest().upper() for p in (old, new)]
            expected = subprocess.check_output(cmd)
            self.assertEqual(subprocess.check_output(cmd + ["--expect-sha256", *pins]), expected)
            for pair in (pins[::-1], [pins[1], pins[1]], [pins[0], "x" * 64]):
                run = subprocess.run(cmd + ["--expect-sha256", *pair], capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (2, b""))
            new.write_bytes(new.read_bytes().replace(b"\r\n", b"\n"))
            run = subprocess.run(cmd + ["--expect-sha256", *pins], capture_output=True)
            self.assertEqual((run.returncode, run.stdout), (2, b""))
            self.assertIn(b"SHA-256 differs", run.stderr)
            self.assertEqual(subprocess.check_output(cmd), expected)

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

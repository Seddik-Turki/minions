"""Exercise source import lookups through the single-wheel CLI."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class WheelImportPathTest(unittest.TestCase):
    def test_citation_can_require_exact_member_bytes(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "source.whl"
            source = b"import sys\r\n"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("a.py", source)
            cmd = [sys.executable, script, wheel, "--locate-module-imports", "sys"]
            args = [*cmd, "--import-member", "a.py"]
            digest = hashlib.sha256(source).hexdigest().upper()
            expected = subprocess.check_output(args)
            self.assertEqual(subprocess.check_output([*args, "--expect-member-sha256", digest]), expected)
            changed = hashlib.sha256(source.replace(b"\r\n", b"\n")).hexdigest()
            for prefix, value, error in [(args, changed, b"mismatch for a.py"), (args, "x", b"64 hexadecimal"),
                                          (cmd, digest, b"requires --locate-module-imports and --import-member")]:
                run = subprocess.run([*prefix, "--expect-member-sha256", value], capture_output=True)
                self.assertEqual(run.returncode, 2)
                self.assertEqual(run.stdout, b"")
                self.assertIn(error, run.stderr)

    def test_absolute_inventory_keeps_empty_paths_and_rejects_incomplete_scans(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("z.py", "from . import nearby\n")
                archive.writestr("a.py", "import os.path as p, sys\nfrom os.path import join\n")
                archive.writestr("café.py", "import été\n")
            cmd = [sys.executable, script, wheel, "--absolute-import-inventory"]
            run = subprocess.run(cmd, check=True, capture_output=True)
            expected = '{"a.py":["os.path","sys"],"café.py":["été"],"z.py":[]}\n'
            self.assertEqual(run.stdout, expected.encode("utf-8"))
            digest = hashlib.sha256(expected.encode("utf-8")).hexdigest()
            gated = [*cmd, "--expect-inventory-sha256"]
            self.assertEqual(subprocess.check_output([*gated, digest.upper()]), run.stdout)
            for flags in ([], ["--expect-inventory-sha256", digest.upper()]):
                raw = subprocess.check_output([*cmd, "--digest-only", *flags])
                self.assertEqual(raw, (digest + "\n").encode("ascii"))
            with ZipFile(wheel, "a") as archive:
                archive.writestr("empty.py", "")
            mismatch = subprocess.run([*gated, digest, "--digest-only"], capture_output=True, text=True)
            self.assertEqual(mismatch.returncode, 2)
            self.assertEqual(mismatch.stdout, "")
            self.assertIn("Absolute-import inventory SHA-256 mismatch", mismatch.stderr)
            with ZipFile(wheel, "a") as archive:
                archive.writestr("bad.py", "def (")
            run = subprocess.run(cmd, capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(run.stdout, "")
            self.assertIn("bad.py", run.stderr)
            for member in ["café.py", "empty.py"]:
                scoped = [*cmd, "--import-member", member]
                body = subprocess.check_output(scoped)
                self.assertEqual(json.loads(body), {member: json.loads(expected).get(member, [])})
                digest = hashlib.sha256(body).hexdigest()
                self.assertEqual(subprocess.check_output([*scoped, "--digest-only", "--expect-inventory-sha256", digest]),
                                 (digest + "\n").encode("ascii"))
            missing = subprocess.run([*cmd, "--import-member", "absent.py"], capture_output=True)
            self.assertEqual(missing.returncode, 2)
            self.assertEqual(missing.stdout, b"")

    def test_locate_unicode_module_from_inventory_across_source_encodings(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("latin.py", "# coding: latin-1\nfrom été.météo import pluie\n".encode("latin-1"))
                archive.writestr("utf.py", "import été.météo as weather\nfrom .été.météo import vent\n")
            cmd = [sys.executable, script, wheel]
            inventory = json.loads(subprocess.check_output([*cmd, "--absolute-import-inventory"]))
            module, = inventory["latin.py"]
            report = json.loads(subprocess.check_output([*cmd, "--locate-module-imports", module]))
            self.assertEqual(report["module"], "été.météo")
            self.assertEqual(report["matches"], [{"path": "latin.py", "lines": [2]},
                                                 {"path": "utf.py", "lines": [1]}])
            self.assertEqual(report["unparsed"], [])

    def test_from_symbol_reports_grouped_name_and_excludes_other_bindings(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("review.py", "from m import (\n    a,\n    b as c,\n)\n"
                                 "from .m import b\nfrom other import b\nimport m as b\nfrom m import a as b\n")
            cmd = [sys.executable, script, wheel, "--locate-module-imports", "m", "--from-symbol"]
            report = json.loads(subprocess.check_output([*cmd, "b"]))
            self.assertEqual(report["matches"], [{"path": "review.py", "citations": [
                {"statementLine": 1, "symbolLine": 3, "asName": "c"}]}])
            self.assertEqual(json.loads(subprocess.check_output([*cmd, "c"]))["matches"], [])

    def test_import_member_scopes_citations_to_one_file(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("first/source.py", "from m import symbol")
                archive.writestr("other/source.py", "from m import symbol as local")
                archive.writestr("broken.py", "def (")
            cmd = [sys.executable, script, wheel, "--locate-module-imports", "m",
                   "--from-symbol", "symbol", "--import-member"]
            path = "other/source.py"
            report = json.loads(subprocess.check_output([*cmd, path]))
            self.assertEqual(report["memberPath"], path)
            self.assertEqual(report["pythonMembers"], 1)
            self.assertEqual(report["unparsed"], [])
            self.assertEqual(report["matches"], [{"path": path, "citations": [
                {"statementLine": 1, "symbolLine": 1, "asName": "local"}]}])
            missing = subprocess.run([*cmd, "source.py"], capture_output=True, text=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertEqual(missing.stdout, "")
            self.assertIn("source.py", missing.stderr)

    def test_inventory_directory_is_recursive_and_component_bounded(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "tree.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("lib/__init__.py", "")
                archive.writestr("lib/nested/work.py", "import os")
                archive.writestr("library/other.py", "def (")
            cmd = [sys.executable, script, wheel, "--absolute-import-inventory", "--import-directory"]
            body = subprocess.check_output([*cmd, "lib"])
            self.assertEqual(json.loads(body), {"lib/__init__.py": [], "lib/nested/work.py": ["os"]})
            self.assertEqual(subprocess.check_output([*cmd, "lib/"]), body)
            self.assertEqual(subprocess.check_output([*cmd, "lib", "--digest-only"]).strip().decode(),
                             hashlib.sha256(body).hexdigest())
            for args in (["li"], ["."], ["library"], ["lib", "--import-member", "lib/__init__.py"]):
                result = subprocess.run([*cmd, *args], capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b"")

    def test_scope_uses_full_owner_and_preserves_ambiguity(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            source = ("from m import x\nclass A:\n    async def read(self):\n"
                      "        if ready:\n            from m import x\n"
                      "        def nested():\n            from m import x\n"
                      "class B:\n    def read(self):\n        from m import x, x as y\n")
            with ZipFile(wheel, "w") as archive:
                archive.writestr("code.py", source)
            cmd = [sys.executable, script, wheel, "--locate-module-imports", "m",
                   "--from-symbol", "x", "--require-one-citation", "--import-scope"]
            for scope, lines in [("<module>", [1]), ("A.read", [5]), ("A.read.nested", [7]),
                                 ("B.read", [10, 10]), ("read", [])]:
                run = subprocess.run([*cmd, scope], capture_output=True, text=True)
                self.assertEqual(run.returncode, 0 if len(lines) == 1 else 3, run.stderr)
                report = json.loads(run.stdout)
                self.assertEqual(report["importScope"], scope)
                self.assertEqual([c["symbolLine"] for m in report["matches"] for c in m["citations"]], lines)

    def test_one_citation_gate_needs_one_occurrence_and_complete_scope(self):
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "example.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("a.py", "from m import x, y, y as z")
                archive.writestr("b.py", "from m import x")
            cmd = [sys.executable, script, wheel, "--locate-module-imports", "m", "--from-symbol"]
            def check(args, code):
                plain = subprocess.check_output([*cmd, *args])
                gated = subprocess.run([*cmd, *args, "--require-one-citation"], capture_output=True)
                self.assertEqual(gated.returncode, code, gated.stderr)
                self.assertEqual(gated.stdout, plain)
            check(["x", "--import-member", "a.py"], 0)
            check(["x"], 3)
            check(["y", "--import-member", "a.py"], 3)
            check(["absent"], 3)
            with ZipFile(wheel, "a") as archive:
                archive.writestr("broken.py", "def (")
            check(["x", "--import-member", "a.py"], 0)
            with ZipFile(wheel, "a") as archive:
                archive.writestr("c.py", "from m import only")
            check(["only"], 3)
            cmd.pop()  # Scan module import lines without selecting an alias.
            check(["--import-member", "a.py"], 0)
            check([], 3)
            cmd[-1] = "absent"
            check(["--import-member", "a.py"], 3)
            cmd[-1] = "unique_module"
            with ZipFile(wheel, "a") as archive:
                archive.writestr("unique.py", "import unique_module")
            check([], 3)
            check(["--import-member", "unique.py"], 0)

    def test_each_candidate_must_have_one_source_body(self):
        module = "demo/item.py"
        package = "demo/item/__init__.py"
        script = Path(__file__).with_name("survey-pip-vendoring.py")
        with tempfile.TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "build.whl"
            for repeated in (None, module, package):
                with self.subTest(repeated=repeated):
                    with ZipFile(wheel, "w") as archive:
                        archive.writestr(module, "class Original: pass")
                        archive.writestr(package, "raise RuntimeError('must never execute')")
                        if repeated:
                            with self.assertWarns(UserWarning):
                                archive.writestr(repeated, "class Replacement: pass")
                    result = subprocess.run(
                        [sys.executable, script, wheel, "--compare-import-paths"],
                        capture_output=True, text=True)
                    if repeated:
                        self.assertEqual(result.returncode, 2)
                        self.assertEqual(result.stdout, "")
                        self.assertIn("duplicate wheel member " + repeated, result.stderr)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        row, = json.loads(result.stdout)
                        pair, = row["collisions"]
                        self.assertEqual(pair["archiveSelected"], package)
                        self.assertEqual(pair["selected"], package)
                        self.assertEqual(pair["topLevelClasses"], {module: ["Original"], package: []})

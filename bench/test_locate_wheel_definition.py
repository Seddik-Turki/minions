from hashlib import sha256
from pathlib import Path
import runpy
import tempfile
import unittest
from zipfile import ZipFile

locate = runpy.run_path(str(Path(__file__).with_name("locate-wheel-definition.py")))["locate"]


class WheelDefinitionTest(unittest.TestCase):
    def test_destination_text_uses_python_physical_lines_and_encoding(self):
        with tempfile.TemporaryDirectory() as root:
            wheel = Path(root)/"source.whl"
            body = b"# coding: latin-1\r\n# page\fbreak\rclass A:\r    def f(self): return 1  # caf\xe9\r"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("p/a.py", body)
            report = locate(wheel, wheel, "p/a.py", 4, include_line_text=True)
            self.assertEqual(report["matches"], [{"path": "p/a.py", "line": 4, "class": "A",
                                                  "lineText": "    def f(self): return 1  # caf\u00e9"}])
            self.assertNotIn("lineText", locate(wheel, wheel, "p/a.py", 4)["matches"][0])

    def test_parameter_excerpt_stops_at_matching_parenthesis(self):
        with tempfile.TemporaryDirectory() as root:
            wheel = Path(root)/"source.whl"
            declaration = "async def f(\n    x=(1, (2,)),  # )\n    label='x)',\n)"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("p/a.py", "@decorator\n" + declaration + " -> str: return label\n")
            match, = locate(wheel, wheel, "p/a.py", 2, include_parameters=True)["matches"]
            self.assertEqual(match["declarationThroughParameters"], {"endLine": 5, "text": declaration})
            self.assertNotIn("lineText", match)

    def test_declaration_comparison_keeps_redefinitions_and_excludes_other_owners(self):
        with tempfile.TemporaryDirectory() as root:
            old, new = Path(root)/"old.whl", Path(root)/"new.whl"
            with ZipFile(old, "w") as archive:
                archive.writestr("p/a.py", "class A:\n    def f(self): return 1\n")
            with ZipFile(new, "w") as archive:
                archive.writestr("p/a.py", "class A:\n    def f(self): return 2\n"
                                 "    @wrap\n    async def f(self, x) -> int: return x\n"
                                 "class B:\n    def f(self): return 1\n")
                archive.writestr("p/b.py", "class A:\n    def f(self): return 1\n")
            report = locate(old, new, "p/a.py", 2, compare_declaration=True)
            self.assertEqual([(m["line"], m["changedFields"]) for m in report["matches"]],
                             [(2, []), (4, ["kind", "parameters", "decorators", "returnAnnotation"])])
            with self.assertRaisesRegex(ValueError, "different matching modes"):
                locate(old, new, "p/a.py", 2, compare_declaration=True, include_docstring_changes=True)

    def test_shortlist_only_uses_parameters_to_break_decorator_ties(self):
        with tempfile.TemporaryDirectory() as root:
            old, new = Path(root)/"old.whl", Path(root)/"new.whl"
            with ZipFile(old, "w") as archive:
                archive.writestr("p/a.py", "@tag\ndef f(x): pass\n")
            for dest, expected in [
                ("@tag\ndef f(y): pass\ndef f(x): pass", [2]),
                ("@tag\ndef f(y): pass\n@tag\ndef f(x): pass", [4]),
                ("@tag\ndef f(x): pass\n@tag\ndef f(x): pass", [2, 4]),
                ("@tag\ndef f(y): pass\n@tag\ndef f(z): pass", []),
                ("def f(x): pass", []), ("def other(x): pass", []),
            ]:
                with ZipFile(new, "w") as archive:
                    archive.writestr("p/a.py", dest)
                base = locate(old, new, "p/a.py", 2, compare_declaration=True)
                report = locate(old, new, "p/a.py", 2, compare_declaration=True, shortlist=True)
                self.assertEqual(report.pop("shortlistedLines"), expected)
                self.assertEqual(report, base)
            with self.assertRaisesRegex(ValueError, "requires --compare-declaration"):
                locate(old, new, "p/a.py", 2, shortlist=True)

    def test_each_method_location_keeps_its_class(self):
        with tempfile.TemporaryDirectory() as root:
            before, after = Path(root)/"old.whl", Path(root)/"new.whl"
            with ZipFile(before, "w") as archive:
                archive.writestr("p/a.py", "class Old:\n    def read(self): return 1\n")
            with ZipFile(after, "w") as archive:
                archive.writestr("p/b.py", "class B:\n    def read(self):\n        return 1\n"
                                 "class C:\n    def read(self): return 1\ndef read(self): return 1\n")
                archive.writestr("q/c.py", "class Old:\n    def read(self): return 1\n")
            self.assertEqual(locate(before, after, "p/a.py", 2), {
                "name": "read", "class": "Old", "matches": [
                    {"path": "p/b.py", "line": 2, "class": "B"},
                    {"path": "p/b.py", "line": 5, "class": "C"}]})
            with self.assertRaisesRegex(ValueError, "No supported definition"):
                locate(before, after, "p/a.py", 1)

    def test_source_digest_binds_line_to_original_bytes(self):
        with tempfile.TemporaryDirectory() as root:
            wheel = Path(root)/"source.whl"
            body = b"def first(): return 1\r\n"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("p/a.py", body)
            pin = sha256(body).hexdigest()
            self.assertEqual(locate(wheel, wheel, "p/a.py", 1, pin.upper()),
                             locate(wheel, wheel, "p/a.py", 1))
            with ZipFile(wheel, "w") as archive:
                archive.writestr("p/a.py", body.replace(b"first", b"other"))
            with self.assertRaisesRegex(ValueError, "Source SHA-256 differs"):
                locate(wheel, Path(root)/"absent.whl", "p/a.py", 1, pin)
            with self.assertRaisesRegex(ValueError, "64-digit"):
                locate(wheel, wheel, "p/a.py", 1, "abcd")

    def test_same_file_excludes_other_members(self):
        with tempfile.TemporaryDirectory() as root:
            before, after = Path(root)/"old.whl", Path(root)/"new.whl"
            body = "def f(): return 1\n"
            with ZipFile(before, "w") as archive:
                archive.writestr("p/a.py", body)
            with ZipFile(after, "w") as archive:
                archive.writestr("p/b.py", body)
            self.assertEqual(locate(before, after, "p/a.py", 1, same_file=True)["matches"], [])
            with ZipFile(after, "a") as archive:
                archive.writestr("p/a.py", "\n" + body)
            local = locate(before, after, "p/a.py", 1, same_file=True)
            self.assertEqual(local["matches"], [{"path":"p/a.py", "line":2, "class":None}])
            self.assertEqual(len(locate(before, after, "p/a.py", 1)["matches"]), 2)

    def test_docstring_only_leads(self):
        with tempfile.TemporaryDirectory() as root:
            before, after = Path(root)/"old.whl", Path(root)/"new.whl"
            source = "def f():\n    'old'\n    def inner():\n        'nested'\n        return 1\n    return inner()\n"
            with ZipFile(before, "w") as archive:
                archive.writestr("p/a.py", source)
            with ZipFile(after, "w") as archive:
                for name, content in {
                    "exact": source, "edited": source.replace("'old'", "'new'"),
                    "removed": source.replace("    'old'\n", ""), "decorated": "@cached\n" + source,
                    "nested": source.replace("'nested'", "'changed'"), "body": source.replace("return 1", "return 2"),
                }.items():
                    archive.writestr(f"p/{name}.py", content)
            strict = locate(before, after, "p/a.py", 1)["matches"]
            self.assertEqual(strict, [{"path": "p/exact.py", "line": 1, "class": None}])
            leads = locate(before, after, "p/a.py", 1, include_docstring_changes=True)["matches"]
            self.assertEqual([(m["path"], m["matchKind"]) for m in leads], [
                ("p/edited.py", "outer-docstring-only"), ("p/exact.py", "exact"),
                ("p/removed.py", "outer-docstring-only")])

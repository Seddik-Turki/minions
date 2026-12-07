import runpy
import unittest
from pathlib import Path


survey = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))
coverage_directives = survey["coverage_directives"]


class CoverageLinesTest(unittest.TestCase):
    def test_scoped_rows_use_outer_to_inner_definition_spans(self):
        source = (b"class Service:\n    async def fetch(self):\n"
                  b"        def inner():\n            return 1  # pragma: no cover\n"
                  b"        return inner()  # pragma: no cover\n"
                  b"fallback = None  # pragma: no cover\n")
        rows = survey["scoped_coverage_directives"](source, "example.py")
        scopes = [(row["line"], [(s["name"], s["line"], s["endLine"]) for s in row["definitionSpans"]])
                  for row in rows]
        self.assertEqual(scopes, [(4, [("Service", 1, 5), ("fetch", 2, 5), ("inner", 3, 4)]),
                                  (5, [("Service", 1, 5), ("fetch", 2, 5)]), (6, [])])

    def test_pinned_docstrings_keep_each_scoped_occurrence(self):
        from hashlib import sha256
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        source = b"# coding: latin-1\r\n'module'\r\nclass A:\r\n    async def f(self):\r\n        'caf\xe9'\r\n    def f(self): 'again'"
        lookup = survey["docstring_lines"]
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "pip-1-test.whl"
            with ZipFile(path, "w") as archive:
                archive.writestr("example.py", source)
            with patch.dict(survey["PUBLISHED"], {path.name: sha256(path.read_bytes()).hexdigest()}):
                def rows(owner):
                    return lookup(path.parent, "1", "example.py", owner)["matches"]
                self.assertEqual([r["line"] for r in rows("<module>")], [2])
                self.assertEqual(rows("f"), [])
                self.assertEqual(rows("A.f"), [
                    {"line": 5, "endLine": 5, "sourceLines": ["        'caf\u00e9'"]},
                    {"line": 6, "endLine": 6, "sourceLines": ["    def f(self): 'again'"]}])

    def test_doctest_examples_preserve_order_and_inline_flags(self):
        from hashlib import sha256
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from zipfile import ZipFile

        source = b'"""\n>>> state = []\n>>> print(state)  # doctest: +ELLIPSIS, -SKIP\n[...]\n"""'
        with TemporaryDirectory() as tmp:
            wheel = Path(tmp) / "pip-1-test.whl"
            with ZipFile(wheel, "w") as archive:
                archive.writestr("example.py", source)
            with patch.dict(survey["PUBLISHED"], {wheel.name: sha256(wheel.read_bytes()).hexdigest()}):
                result = survey["docstring_lines"](wheel.parent, "1", "example.py", "<module>", examples=True)
        match, = result["matches"]
        first, second = match["examples"]
        self.assertEqual((match["line"], match["endLine"]), (1, 5))
        self.assertEqual(first, {"source": "state = []\n", "expectedOutput": "", "expectedException": None,
                                 "inlineOptions": {}})
        self.assertEqual(second["expectedOutput"], "[...]\n")
        self.assertEqual(second["inlineOptions"], {"ELLIPSIS": True, "SKIP": False})

    def test_directives_follow_physical_lines_and_keep_original_text(self):
        lines = [b"# coding: latin-1", b'label = "# pragma: no cover"',
                 b"if label:  # pragma: no cover caf\xe9  ", b"    pass"]
        expected = [{"line": 3, "source": lines[2].decode("latin-1")}]
        for endings in [(b"\n",) * 3, (b"\r\n",) * 3, (b"\r",) * 3, (b"\r", b"\r\n", b"\n")]:
            with self.subTest(endings=endings):
                source = b"".join(line + end for line, end in zip(lines[:-1], endings)) + lines[-1]
                self.assertEqual(coverage_directives(source, "example.py"), expected)

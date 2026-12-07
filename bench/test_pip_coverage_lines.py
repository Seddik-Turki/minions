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

    def test_directives_follow_physical_lines_and_keep_original_text(self):
        lines = [b"# coding: latin-1", b'label = "# pragma: no cover"',
                 b"if label:  # pragma: no cover caf\xe9  ", b"    pass"]
        expected = [{"line": 3, "source": lines[2].decode("latin-1")}]
        for endings in [(b"\n",) * 3, (b"\r\n",) * 3, (b"\r",) * 3, (b"\r", b"\r\n", b"\n")]:
            with self.subTest(endings=endings):
                source = b"".join(line + end for line, end in zip(lines[:-1], endings)) + lines[-1]
                self.assertEqual(coverage_directives(source, "example.py"), expected)

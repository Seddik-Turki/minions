import runpy
import unittest
from pathlib import Path


coverage_directives = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["coverage_directives"]


class CoverageLinesTest(unittest.TestCase):
    def test_directives_follow_physical_lines_and_keep_original_text(self):
        lines = [b"# coding: latin-1", b'label = "# pragma: no cover"',
                 b"if label:  # pragma: no cover caf\xe9  ", b"    pass"]
        expected = [{"line": 3, "source": lines[2].decode("latin-1")}]
        for endings in [(b"\n",) * 3, (b"\r\n",) * 3, (b"\r",) * 3, (b"\r", b"\r\n", b"\n")]:
            with self.subTest(endings=endings):
                source = b"".join(line + end for line, end in zip(lines[:-1], endings)) + lines[-1]
                self.assertEqual(coverage_directives(source, "example.py"), expected)

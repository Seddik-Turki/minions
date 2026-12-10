import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class HeadingAuditTest(unittest.TestCase):
    def test_article_and_navigation_on_one_page(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            page.write_text('<main><h1>A</h1><nav><h5>B</h5></nav>\n'
                            'é<h3>C</h3></main><div role="main"><h6>D</h6></div>',
                            encoding="utf-8")
            for scope, expected in [("page", [(1, 5), (3, 6)]), ("main", [(1, 3)])]:
                output = subprocess.check_output([sys.executable, script, page, "--scope", scope])
                report = json.loads(output)
                self.assertEqual(report["mainLandmarks"], 2)
                self.assertEqual([(p["from"]["level"], p["to"]["level"])
                                  for p in report["jumps"]], expected)
                if scope == "main":
                    self.assertEqual(report["jumps"][0]["to"], {"line": 2, "column": 2, "level": 3})

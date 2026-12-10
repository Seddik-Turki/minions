import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path
import runpy
import unittest
import warnings
from zipfile import ZipFile

check = runpy.run_path(str(Path(__file__).with_name("check-saved-html-citations.py")))["check"]


class SavedCitationsTest(unittest.TestCase):
    def test_evidence_per_citation(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr("v/page", '<a id="x"></a><i id="x"></i><p id="a&amp;b"><a name="old">')
            archive.writestr("other/page", '<p id="old">')
            archive.writestr("unrelated", b"\xff")
            pairs = [["page", key] for key in ["x", "missing", "a&b", "old", "x"]] + [["gone", "x"]]
            rows = check(archive, pairs, "v/")
            self.assertEqual([[r["page"], r["id"]] for r in rows], pairs)
            self.assertEqual([r["matches"] for r in rows], [2, 0, 1, 0, 2, None])

    def test_lead_lookup(self):
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr("page", '<section id="release"><section id="a"><p>same '
                             '<i>text</i></p><p>later</p></section></section>'
                             '<section id="b"><p>same text</p></section>'
                             '<section id="dup"><p>same text</p></section><i id="dup"></i>')
            rows = [["page", "old", "same\ntext"], ["page", "old", "same text", "release"],
                    ["page", "a", "later"], ["gone", "old", "same text"]]
            actual = check(archive, rows, "", True)
            self.assertEqual([r["candidateIds"] for r in actual], [["a", "b"], ["a"], [], []])
            self.assertEqual([r["matches"] for r in actual], [0, 0, 1, None])
            with self.assertRaisesRegex(ValueError, "empty normalized quote"):
                check(archive, [["page", "old", "   "]], "", True)

    def test_require_original_leads(self):
        cli = Path(__file__).with_name("check-saved-html-citations.py")
        with tempfile.TemporaryDirectory() as folder:
            archive_path = Path(folder) / "manual.zip"
            roster = Path(folder) / "quotes.json"
            with ZipFile(archive_path, "w") as archive:
                archive.writestr("p", '<section id="rel"><section id="a"><p>same</p></section>'
                                 '<section id="b"><p>same</p></section></section>'
                                 '<section id="old"><p>changed</p></section>')
            for row, status in ((["p", "a", "same", "rel"], 0), (["p", "old", "same"], 3),
                                (["p", "a", "same", "wrong"], 3), (["gone", "a", "same"], 3)):
                with self.subTest(row=row):
                    roster.write_text(json.dumps([["p", "b", "same"], row]), encoding="utf-8")
                    args = [sys.executable, "-I", str(cli), str(archive_path), str(roster)]
                    lookup = subprocess.run(args + ["--locate-leads"], capture_output=True, check=True)
                    gated = subprocess.run(args + ["--require-original-leads"], capture_output=True)
                    self.assertEqual(gated.returncode, status, gated.stderr)
                    self.assertEqual(gated.stdout, lookup.stdout)

    def test_bad_roster_and_ambiguous_page(self):
        with ZipFile(io.BytesIO(), "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("page", "")
            archive.writestr("page", "")
            self.assertEqual(check(archive, [], ""), [])
            for value in (None, {}, ["xy"], [["page", ""]], [[1, "x"]], [["page", "x"]]):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    check(archive, value, "")

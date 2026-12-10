import io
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

    def test_bad_roster_and_ambiguous_page(self):
        with ZipFile(io.BytesIO(), "w") as archive, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            archive.writestr("page", "")
            archive.writestr("page", "")
            self.assertEqual(check(archive, [], ""), [])
            for value in (None, {}, ["xy"], [["page", ""]], [[1, "x"]], [["page", "x"]]):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    check(archive, value, "")

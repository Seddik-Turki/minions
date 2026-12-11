import hashlib
import runpy
import unittest
from pathlib import Path

assemble = runpy.run_path(str(Path(__file__).with_name("reassemble-passage-pages.py")))["reassemble"]


class PassagePagesTest(unittest.TestCase):
    text = "a😀bcdef"
    key = "p/S1P1"

    def page(self, start, end):
        return {"id": self.key, "length": len(self.text), "start": start, "end": end,
                "text": self.text[start:end]}

    def test_reordered_overlaps_and_duplicates(self):
        tail = self.page(2, 7)
        pages = [tail, self.page(0, 3), tail, self.page(1, 2)]
        digest = hashlib.sha256(self.text.encode()).hexdigest()
        self.assertEqual(assemble(self.key, 7, pages, digest.upper()), {"id": self.key, "text": self.text})
        with self.assertRaisesRegex(ValueError, "SHA-256 differs"):
            assemble(self.key, 7, pages, "0" * 64)

    def test_gaps_and_conflicts_inside_partial_result(self):
        pages = [self.page(1, 3), self.page(4, 6)]
        self.assertEqual(assemble(self.key, 7, pages)["missingRanges"], [[0, 1], [3, 4], [6, 7]])
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            assemble(self.key, 7, pages + [dict(self.page(5, 7), text="XX")])

    def test_expected_shape(self):
        for changes in ({"id": "other"}, {"start": False}, {"end": 1.0}, {"length": 8}, {"text": ""}):
            with self.assertRaises(ValueError):
                assemble(self.key, 7, [dict(self.page(0, 1), **changes)])
        self.assertEqual(assemble(self.key, 0, []), {"id": self.key, "text": ""})

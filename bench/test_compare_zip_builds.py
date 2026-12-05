import runpy
import unittest
import warnings
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

compare = runpy.run_path(str(Path(__file__).with_name("compare-zip-builds.py")))["compare"]


def archive(rows, method):
    stream = BytesIO()
    with ZipFile(stream, "w", compression=method) as book, warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Duplicate name:")
        for name, payload in rows:
            book.writestr(name, payload)
    return stream


class ZipComparisonTest(unittest.TestCase):
    def test_duplicate_occurrences_and_order_ignore_unpaired_members(self):
        old = archive([("x", "old"), ("obsolete", ""), ("y", ""), ("x", "same")], ZIP_STORED)
        new = archive([("added", ""), ("x", "new"), ("y", ""), ("x", "same")], ZIP_DEFLATED)
        report = compare(old, new)
        self.assertEqual(report["pairedByNameAndOccurrence"], 3)
        self.assertEqual((report["addedEntries"], report["removedEntries"]), (1, 1))
        self.assertEqual(report["changedPayloads"], 1)
        self.assertEqual(report["changedCompressionMethods"], 3)
        self.assertFalse(report["sharedOrderChanged"])
        moved = archive([("x", "old"), ("x", "same"), ("y", "")], ZIP_STORED)
        self.assertTrue(compare(old, moved)["sharedOrderChanged"])

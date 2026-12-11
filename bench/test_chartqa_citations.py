"""Exercise local chart citations through the same CLI a worker invokes."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).with_name("survey-chartqa-tables.py").resolve()


class ChartCitationTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.table = Path(temp.name) / "series.csv"
        # A BOM, blank line and multiline entity distinguish data records from physical lines.
        self.raw = b'\xef\xbb\xbfYear,Year,A,A\r\n\r\n"two\nlines",001,2,3\r\nGood,75,,N/A\r\nGood,475,4,5\r\n'
        self.table.write_bytes(self.raw)
        self.pin = hashlib.sha256(self.raw).hexdigest()

    def invoke(self, *args):
        return subprocess.run([sys.executable, SCRIPT, *args], cwd=self.table.parent, capture_output=True)

    def read(self, *args):
        result = self.invoke("--read-row", self.table, *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_labels_and_record_positions(self):
        cell = self.read("two\nlines", "--series", "Year")
        self.assertEqual(cell, {"table": "series.csv", "dataRow": 1, "column": 2,
                                "entity": "two\nlines", "series": "Year", "raw": "001"})
        self.assertEqual(cell, self.read("two\nlines", "--column", "2", "--expect-table-sha256", self.pin.upper()))
        self.assertEqual(self.read("Good", "--at-data-row", "2")["values"], ["Good", "75", "", "N/A"])
        self.assertEqual(self.read("Good", "--at-data-row", "3", "--column", "4")["raw"], "5")

    def test_invalid_citations_return_no_partial_answer(self):
        for args, message in [
            (["Good"], b"Multiple rows"), (["two\nlines", "--series", "A"], b"Multiple series"),
            (["two\nlines", "--series", "year"], b"No series"),
            (["Good", "--at-data-row", "1"], b"expected"), (["Good", "--at-data-row", "4"], b"outside"),
            (["two\nlines", "--column", "5"], b"exceeds"),
        ]:
            with self.subTest(args=args):
                result = self.invoke("--read-row", self.table, *args)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(message, result.stderr)

    def test_pin_rejects_reordered_equal_keys_in_both_modes(self):
        first, second = b"Good,75,,N/A", b"Good,475,4,5"
        self.table.write_bytes(self.raw.replace(first + b"\r\n" + second, second + b"\r\n" + first))
        self.assertEqual(self.read("Good", "--at-data-row", "2")["values"][1], "475")
        for mode in [("--read-row", self.table, "Good", "--at-data-row", "2"), ("--cell-review-queue", self.table)]:
            result = self.invoke(*mode, "--expect-table-sha256", self.pin)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")
            self.assertIn(b"Table SHA-256 differs", result.stderr)

"""Regression checks for quoted CSV and TSV record coordinates."""
import csv
import io
import runpy
import unittest
from pathlib import Path


module = runpy.run_path(str(Path(__file__).with_name("locate-csv-records.py")))
locate = module["locate"]


class RecordSpanTest(unittest.TestCase):
    def test_chunk_ranges_cover_complete_records(self):
        text = '"two\nline",v\na,1\n\nb,"start\nend"\nc,3\n'
        self.assertEqual(module["plan_chunks"](io.StringIO(text), 2), {
            "headerLastLine": 2, "records": 3,
            "chunks": [{"firstLine": 3, "lastLine": 6, "records": 2},
                       {"firstLine": 7, "lastLine": 7, "records": 1}],
        })
        with self.assertRaisesRegex(ValueError, "expected 2"):
            module["plan_chunks"](io.StringIO("a,b\n1,2\n3\n"), 1)

    def test_counts_need_only_the_matching_field(self):
        text = "status,note\npending,one\ndone,two\npending,three\n"
        self.assertEqual(locate(io.StringIO(text), "status", "pending", None, 0),
                         {"records": 3, "matches": 2, "omitted": 2, "items": []})
        with self.assertRaisesRegex(ValueError, "--id-field is required"):
            locate(io.StringIO(text), "status", "pending", None, 1)
        with self.assertRaisesRegex(ValueError, "exactly one header"):
            locate(io.StringIO(text), "status", "pending", "missing", 0)

    def test_multiline_decoy_and_quoted_identifier(self):
        for delimiter in (",", "\t"):
            for ending in ("\n", "\r\n", "\r"):
                with self.subTest(delimiter=delimiter, ending=repr(ending)):
                    stream = io.StringIO(newline="")
                    rows = [
                        ["id", "status", "note"],
                        ["R,1", "done", ending.join(["begin", "X\tfailed\tfake", "end"])],
                        ["R\t2", "failed", 'a "quote", punctuation' + ending + "more"],
                        ["R3", "failed", "ok"],
                    ]
                    csv.writer(stream, delimiter=delimiter, lineterminator=ending,
                               quoting=csv.QUOTE_ALL).writerows(rows)
                    stream.seek(0)
                    report = locate(stream, "status", "failed", "id", 1, delimiter=delimiter)
                    self.assertEqual(report, {
                        "records": 3, "matches": 2, "omitted": 1,
                        "items": [{"id": "R\t2", "firstLine": 5, "lastLine": 6}],
                    })


if __name__ == "__main__":
    unittest.main()

import io
from pathlib import Path
import runpy
import unittest

audit = runpy.run_path(str(Path(__file__).with_name("check-csv-joint-rate.py")))["audit"]


class JointRateTests(unittest.TestCase):
    def test_missing_and_exact_boundary(self):
        csv = "g,a,b\nx,0.10,2\nx,,1\ny,0,\ny,,2\n"
        result = audit(io.StringIO(csv), [("a", ".1"), ("b", "2")], 50, ["g"])
        self.assertEqual((result["confirmedYes"], result["confirmedNo"], result["unknown"]), (1, 2, 1))
        self.assertEqual(result["verdict"], "unresolved")
        self.assertEqual([g["verdict"] for g in result["groups"]], ["pass", "unresolved"])

    def test_bad_evidence_after_settled_field(self):
        for value in ["NaN", "Infinity", "bad"]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Line 2, column 'b'"):
                audit(io.StringIO("a,b\n0," + value), [("a","1"), ("b","1")], 50, [])

    def test_empty_and_missing_column(self):
        self.assertEqual(audit(io.StringIO("a\n"), [("a","1")], 0, [])["verdict"], "empty")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            audit(io.StringIO("a,a\n"), [("a","1")], 0, [])

import runpy
import tempfile
import unittest
from pathlib import Path


audit = runpy.run_path(str(Path(__file__).with_name("check-csv-lookup.py")))["audit"]


class LookupTest(unittest.TestCase):
    def test_rank_complete_composite_keys_only_when_requested(self):
        with tempfile.TemporaryDirectory() as root:
            queue, lookup = Path(root) / "queue.csv", Path(root) / "lookup.csv"
            queue.write_text("a,b\nB,C\nA,D\nB,C\nA,D\nA,C\n,D\nX,Y\n")
            lookup.write_text("c,d\nX,Y\nX,Y\n")
            args = queue, lookup, ["a", "b"], ["c", "d"]
            baseline = audit(*args)
            self.assertEqual(baseline["zeroMatches"], 5)
            self.assertEqual(baseline["incompleteQueueKeys"], 1)
            self.assertNotIn("topUnmatched", baseline)
            ranked = audit(*args, top_unmatched=1)
            self.assertEqual(ranked.pop("distinctUnmatchedKeys"), 3)
            self.assertEqual(ranked.pop("topUnmatched"), [{"key": ["A", "D"], "rows": 2}])
            self.assertEqual(ranked, baseline)
            with self.assertRaisesRegex(ValueError, "nonnegative"):
                audit(*args, top_unmatched=-1)

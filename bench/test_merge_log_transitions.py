import json
from pathlib import Path
import runpy
import unittest


merge = runpy.run_path(str(Path(__file__).with_name("merge-log-transitions.py")))["merge"]


class MergeTests(unittest.TestCase):
    def test_empty_reply_bridges_but_missing_reply_breaks(self):
        packets = [[2, ["C", "D"], [["C", "D", 1]]], [0, ["A", "B"]]]
        partial = merge(map(json.dumps, packets), 3)
        self.assertEqual(partial, {"status": "lower_bound", "missingSlices": [1],
                                   "transitions": [["A", "B", 1], ["C", "D", 1]]})
        packets.append([1, []])
        exact = merge(map(json.dumps, packets), 3)
        self.assertEqual(exact["status"], "exact")
        self.assertEqual(exact["transitions"], [["A", "B", 1], ["B", "C", 1], ["C", "D", 1]])

    def test_rejects_repeated_ids_and_impossible_counts(self):
        for packets in ([[0, []], [0, []]], [[True, []]], [[1, ["x"]]],
                        [[0, ["A", "A"]]], [[0, ["A", "B"], []]],
                        [[0, ["A", "A"], [["B", "C", 2], ["C", "B", 2]]]],
                        [[0, ["A", "B"], [["A", "B", True]]]]):
            with self.subTest(packets=packets), self.assertRaisesRegex(ValueError, "reply line"):
                merge(map(json.dumps, packets), 1)

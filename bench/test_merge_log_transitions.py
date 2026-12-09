import json
from pathlib import Path
import runpy
import unittest


merger = runpy.run_path(str(Path(__file__).with_name("merge-log-transitions.py")))
merge = merger["merge"]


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

    def test_tagged_headers_keep_boundaries_and_identify_incomplete_counts(self):
        rows = [["full", [0, ["A"]]], ["header", [1, ["B", "C", 1]]],
                ["header", [2, ["C", "D", 3]]], ["full", [3, ["E"]]]]
        result = merge(map(json.dumps, reversed(rows)), 4)
        self.assertEqual(result, {"status": "lower_bound", "missingSlices": [],
                                  "unresolvedSliceChanges": [(2, 3)],
                                  "transitions": [["A", "B", 1], ["B", "C", 1], ["D", "E", 1]]})
        rows[2] = ["header", [2, ["C", "C", 0]]]
        self.assertEqual(merge(map(json.dumps, rows), 4)["status"], "exact")
        for invalid in (["A", "A", 1], ["A", "B", 0], ["A", "A", True]):
            with self.assertRaises(ValueError):
                merge([json.dumps(["header", [0, invalid]])], 1)

    def test_two_headers_resolve_to_tied_leaders_in_reverse_reply_order(self):
        rows = [[0, list("AB" * 5 + "A")], ["header", [1, ["A", "A", 2]]],
                ["header", [2, ["A", "A", 2]]]]
        result = merge(map(json.dumps, rows), 3)
        plan = merger["leader_plan"](result)
        pairs = [["A", "B"], ["B", "A"]]
        self.assertEqual(plan, {"status": "need_counts", "requests": [[1, pairs], [2, pairs]]})
        replies = [[2, [0, 0]], [1, [1, 1]]]
        self.assertEqual(merger["resolve_leader"](result, plan, map(json.dumps, replies)),
                         {"status": "exact", "leaders": pairs, "count": 6})
        for invalid in (replies[:1], replies + replies[:1], [[1, [True, 1]], replies[0]],
                        [[1, [2, 0]], replies[0]], [[1, [1]], replies[0]]):
            with self.subTest(replies=invalid), self.assertRaises(ValueError):
                merger["resolve_leader"](result, plan, map(json.dumps, invalid))

    def test_rejects_repeated_ids_and_impossible_counts(self):
        for packets in ([[0, []], [0, []]], [[True, []]], [[1, ["x"]]],
                        [[0, ["A", "A"]]], [[0, ["A", "B"], []]],
                        [[0, ["A", "A"], [["B", "C", 2], ["C", "B", 2]]]],
                        [[0, ["A", "B"], [["A", "B", True]]]]):
            with self.subTest(packets=packets), self.assertRaisesRegex(ValueError, "reply line"):
                merge(map(json.dumps, packets), 1)

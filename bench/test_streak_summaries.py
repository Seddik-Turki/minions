import itertools
import runpy
import unittest
from pathlib import Path

checker = runpy.run_path(str(Path(__file__).with_name("check-streak-summaries.py")))


class StreakTests(unittest.TestCase):
    def test_possible_matches_every_short_binary_string(self):
        for n in range(9):
            feasible = set()
            for bits in itertools.product("01", repeat=n):
                s = "".join(bits)
                feasible.add((len(s) - len(s.lstrip("1")), len(s) - len(s.rstrip("1")),
                              max(map(len, s.split("0")))))
            for triple in itertools.product(range(n + 1), repeat=3):
                self.assertEqual(checker["possible"](n, *triple), triple in feasible, (n, triple))

    def test_keyed_replies_follow_assignment_order_and_preserve_gaps(self):
        roster = [["a", 3], ["b", 2], ["c", 2]]
        a, b, c = ["a", 3, 0, 2, 2], ["b", 2, 2, 2, 2], ["c", 2, 1, 0, 1]
        ordered = checker["order_replies"]
        for replies in itertools.permutations([a, b, c]):
            self.assertEqual(checker["bounds"](ordered(roster, list(replies))), (5, 5))
        self.assertEqual(checker["bounds"](ordered(roster, [c, a])), (2, 5))
        self.assertEqual(checker["bounds"](ordered(roster, [])), (0, 7))
        for assignments, replies in [(roster + [roster[0]], []), (roster, [c, c]),
                                    (roster, [["x", *a[1:]]]), (roster, [["a", 2, 0, 0, 0]]),
                                    ([["a", True]], []), (roster, [["b", 2, 0, 0, 2]])]:
            with self.assertRaises(ValueError):
                checker["bounds"](ordered(assignments, replies))

    def test_retry_candidates_span_adjacent_unknowns_and_skip_empty_slices(self):
        rows = [[1], [2, 0, 0, 0], [2], [0], [1, 1, 1, 1], [2]]
        self.assertEqual(checker["candidate_retries"](rows, 5), [2, 5])
        self.assertEqual(checker["candidate_retries"](rows[::-1], 5), [0, 3])

    def test_next_retry_matches_recomputing_each_candidate(self):
        options = ([0], [1], [3], [2, 2, 2, 2], [3, 0, 1, 1], [2, 1, 0, 1])
        for rows in itertools.product(options, repeat=4):
            lower, upper = checker["bounds"](list(rows))
            for threshold in range(lower + 1, upper + 1):
                candidates = checker["candidate_retries"](rows, threshold)
                def score(i):
                    trial = list(rows)
                    trial[i] = [rows[i][0], 0, 0, 0]
                    return checker["bounds"](trial)[1], i
                self.assertEqual(checker["next_retry"](rows, candidates), min(candidates, key=score))

    def test_retry_outcomes_match_every_possible_reply(self):
        for size in range(1, 5):
            for left, right in itertools.product([[2], [3, 0, 1, 1], [3, 3, 3, 3]], repeat=2):
                rows = [left, [size], right]
                for threshold in range(1, 9):
                    verdicts = set()
                    for bits in itertools.product("01", repeat=size):
                        s = "".join(bits)
                        reply = [size, size - len(s.lstrip("1")), size - len(s.rstrip("1")),
                                 max(map(len, s.split("0")))]
                        lo, hi = checker["bounds"]([left, reply, right])
                        verdicts.add("pass" if lo >= threshold else "fail" if hi < threshold else "unknown")
                    self.assertEqual(checker["retry_outcomes"](rows, 1, threshold),
                                     {"canConfirm": "pass" in verdicts, "canClear": "fail" in verdicts})

    def test_missing_slices_and_empty_slices(self):
        self.assertEqual(checker["bounds"]([[3, 0, 2, 2], [2], [0], [1], [2, 1, 0, 1]]), (2, 6))
        self.assertEqual(checker["bounds"]([]), (0, 0))
        for bad in ([[True]], [[-1]], [[5, 2, 2, 3]], [[1, 0]], {}):
            with self.assertRaises(ValueError):
                checker["bounds"](bad)

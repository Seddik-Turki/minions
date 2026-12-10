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

    def test_missing_slices_and_empty_slices(self):
        self.assertEqual(checker["bounds"]([[3, 0, 2, 2], [2], [0], [1], [2, 1, 0, 1]]), (2, 6))
        self.assertEqual(checker["bounds"]([]), (0, 0))
        for bad in ([[True]], [[-1]], [[5, 2, 2, 3]], [[1, 0]], {}):
            with self.assertRaises(ValueError):
                checker["bounds"](bad)

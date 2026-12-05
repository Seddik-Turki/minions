"""Compare streaming percentile decisions against small sorted samples."""
import itertools
from pathlib import Path
import runpy
import unittest


Counts = runpy.run_path(str(Path(__file__).with_name("check-percentile-limit.py")))["Counts"]


class LimitTest(unittest.TestCase):
    def test_both_conventions(self):
        for size in (1, 2, 3, 19, 20, 21, 22):
            for sample in itertools.combinations_with_replacement((-8, 0, 5), size):
                for limit in (-9, -1, 0, 3, 5):
                    counts = Counts()
                    for value in reversed(sample):
                        counts.add(value, limit)
                    result = counts.report(limit)
                    self.assertEqual(result["nearestRankPass"], sample[(95 * size - 1) // 100] <= limit)
                    pos, rem = divmod(95 * (size - 1), 100)
                    delta = sample[min(pos + 1, size - 1)] - sample[pos]
                    self.assertEqual(result["linearPass"], 100 * sample[pos] + rem * delta <= 100 * limit)

    def test_missing_group(self):
        result = Counts(missing=2).report(0)
        self.assertEqual(result["missing"], 2)
        self.assertIsNone(result["nearestRankPass"])
        self.assertIsNone(result["linearPass"])

from itertools import combinations
from pathlib import Path
import runpy
import unittest


minimum_checks = runpy.run_path(str(Path(__file__).with_name("size-review-sample.py")))["minimum_checks"]


class ReviewSampleTests(unittest.TestCase):
    def test_every_subset_on_small_populations(self):
        for n in range(1, 9):
            for errors in range(1, n + 1):
                affected = set(range(errors))
                rates = []
                for size in range(n + 1):
                    samples = list(combinations(range(n), size))
                    hits = sum(not affected.isdisjoint(s) for s in samples)
                    rates.append((hits, len(samples)))
                for confidence in range(1, 101):
                    expected = next(i for i, (hits, total) in enumerate(rates)
                                    if 100 * hits >= confidence * total)
                    self.assertEqual(minimum_checks(n, errors, confidence), expected)

    def test_invalid_and_corpus_boundaries(self):
        for args in [(0, 1, 95), (3, 0, 95), (3, 4, 95), (3, 1, 0), (3, 1, 101)]:
            with self.assertRaises(ValueError):
                minimum_checks(*args)
        self.assertEqual(minimum_checks(2500, 25, 95), 281)
        self.assertEqual(minimum_checks(2500, 25, 100), 2476)

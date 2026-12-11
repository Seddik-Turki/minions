import itertools
import runpy
from pathlib import Path
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-rolling-exports.py")))["plan"]


class RollingExportsTest(unittest.TestCase):
    def test_all_contiguous_partitions(self):
        for sizes in itertools.product((0, 1, 3), repeat=5):
            for width in range(1, 6):
                n = 6-width
                for workers in range(1, n+2):
                    expected = []
                    for cuts in itertools.combinations(range(1, n), min(workers, n)-1):
                        bounds = (0, *cuts, n)
                        costs = [sum(sizes[a:b+width-1]) for a,b in zip(bounds,bounds[1:])]
                        expected.append((max(costs), sum(costs)))
                    got = plan(list(sizes), width, workers)
                    self.assertEqual((got["peakBytes"], got["totalBytes"]), min(expected))
                    groups = got["assignments"]
                    self.assertEqual(len(groups), min(workers,n))
                    self.assertEqual([i for g in groups for i in range(g["start"],g["end"])], list(range(n)))
                    for g in groups:
                        self.assertEqual(g["sourceBytes"], sum(sizes[g["start"]:g["end"]+width-1]))

    def test_empty_and_invalid(self):
        self.assertEqual(plan([1], 2, 2)["assignments"], [])
        for sizes in ([-1], [True], [1.0], {}):
            with self.assertRaises(ValueError):
                plan(sizes, 1, 1)
        for width, workers in ((0,1), (1,0)):
            with self.assertRaises(ValueError):
                plan([], width, workers)

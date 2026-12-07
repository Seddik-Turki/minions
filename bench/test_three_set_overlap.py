import itertools
import runpy
import unittest
from collections import defaultdict
from pathlib import Path

bounds = runpy.run_path(str(Path(__file__).with_name("check-three-set-overlap.py")))["overlap_bounds"]


class OverlapTest(unittest.TestCase):
    def test_all_four_member_fleets(self):
        possible = defaultdict(set)
        for a, b, c in itertools.product(range(16), repeat=3):
            counts = tuple(mask.bit_count() for mask in (a, b, c, a & b, a & c, b & c))
            possible[counts].add((a | b | c).bit_count())
        for counts in itertools.product(range(5), repeat=6):
            if counts not in possible:
                with self.assertRaises(ValueError):
                    bounds(counts[:3], counts[3:], 4)
                continue
            report = bounds(counts[:3], counts[3:], 4)
            low, high = (report[key]["union"] for key in ("minimum", "maximum"))
            self.assertEqual(set(range(low, high + 1)), possible[counts])
            for row in report.values():
                a, b, c = (row[key] for key in ("onlyA", "onlyB", "onlyC"))
                ab, ac, bc, t = (row[key] for key in ("onlyAB", "onlyAC", "onlyBC", "allThree"))
                self.assertGreaterEqual(min(a, b, c, ab, ac, bc, t), 0)
                self.assertEqual(a+b+c+ab+ac+bc+t, row["union"])
                self.assertEqual((a+ab+ac+t, b+ab+bc+t, c+ac+bc+t, ab+t, ac+t, bc+t), counts)

    def test_airport_reports_without_population_limit(self):
        report = bounds((3040, 1957, 2944), (1320, 2316, 1310))
        self.assertEqual((report["minimum"]["union"], report["maximum"]["union"]), (3677, 4305))

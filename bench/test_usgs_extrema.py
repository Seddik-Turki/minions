import runpy
import unittest
from decimal import Decimal
from pathlib import Path

depth_candidates = runpy.run_path(str(Path(__file__).with_name("replay-usgs-extrema.py")))["depth_candidates"]


class DepthCandidateTest(unittest.TestCase):
    def test_retains_all_ties_at_each_depth(self):
        events = {key: (Decimal(mag), Decimal(depth)) for key, mag, depth in [
            ("a", "7.1", "60"), ("b", "7.4", "50"), ("c", "7.4", "40"),
            ("d", "7.4", "40"), ("e", "7.2", "40"), ("f", "7.3", "30"), ("g", "7.5", "10")]}
        kept = [row["id"] for row in depth_candidates(events)]
        self.assertEqual(kept, ["a", "b", "c", "d", "g"])
        for cutoff in (0, 10, 11, 30, 40, 41, 50, 60, 61):
            eligible = [k for k in events if events[k][1] >= cutoff]
            peak = max((events[k][0] for k in eligible), default=None)
            expected = {k for k in eligible if events[k][0] == peak}
            self.assertEqual(expected, {k for k in kept if events[k][1] >= cutoff and events[k][0] == peak})
        self.assertEqual(list(depth_candidates({})), [])

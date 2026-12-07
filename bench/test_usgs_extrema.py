import io
import runpy
import unittest
from decimal import Decimal
from pathlib import Path

api = runpy.run_path(str(Path(__file__).with_name("replay-usgs-extrema.py")))
depth_candidates = api["depth_candidates"]


class DepthCandidateTest(unittest.TestCase):
    def test_map_label_boundaries_and_civil_time(self):
        text = ("id,time,latitude,longitude,mag\n"
                "a,2024-03-30T00:10:12+02:00,-1.25,0.0049,5\n"
                "b,2024-03-30T03:11:00Z,-1.349,0,4\n"
                "c,2024-03-29T22:10:00Z,-1.35,0,4\n"
                "d,2024-03-29T22:10:00Z,-1.26,-0.005,4\n")
        lookup = api["map_matches"]
        for stamp, ids in [(None, ["a", "b"]), ("2024-03-29", ["a"]), ("2024-03-29T22:10", ["a"]),
                           ("2024-03-29T22:11", [])]:
            packet = lookup(io.StringIO(text), ["-1.3", "0.00"], stamp)
            self.assertEqual([r[1] for r in packet["rows"]], ids)
        with self.assertRaises(ValueError):
            lookup(io.StringIO(text), ["-1.3", "0.00"], "2024-03-29T22:0")

    def test_half_even_map_accepts_both_endpoints_only_for_even_digit(self):
        text = ("id,time,latitude,longitude,mag\n"
                "a,2024-01-01T00:00Z,-1.25,0.005,5\n"
                "b,2024-01-01T00:01Z,-1.15,-0.005,4\n")
        lookup = api["map_matches"]
        for lat, ids in [("-1.2", ["a", "b"]), ("-1.1", []), ("-1.3", [])]:
            packet = lookup(io.StringIO(text), [lat, "0.00"], half_even=True)
            self.assertEqual([r[1] for r in packet["rows"]], ids)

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

    def test_depth_counts_include_nonwinning_events(self):
        text = "id,mag,depth\na,5,40\nb,5,41\nc,4,40.5\n"
        events = api["qualifying_events"](text, minimum_magnitude=None)
        rows = api["depth_summaries"](events, [40, 42, 41, 40])
        self.assertEqual([r["eligible"] for r in rows], [3, 0, 1, 3])
        self.assertEqual([r["eventIds"] for r in rows], [["a", "b"], [], ["b"], ["a", "b"]])
        self.assertIsNone(rows[1]["maxMagnitude"])
        for extra in ("a,3,99", "d,NaN,5", "d,5,Infinity", "d,5,", "d,4,40,extra", "d,4"):
            with self.assertRaises(ValueError):
                api["qualifying_events"](text + extra, minimum_magnitude=None)

    def test_review_preserves_edge_cases_and_citations(self):
        header = "id,depth,depthError,place\n"
        body = 'a,41,1,x\nb,39,1,"two\nlines"\nc,39,0,x\nd,40,,x\n'
        review = api["depth_review"]
        packet = review(io.StringIO(header + body), Decimal(40))
        self.assertEqual((packet["always"], packet["never"]), (1, 1))
        self.assertEqual(packet["rows"], [[4, "b", "39", "1"]])
        self.assertEqual(packet["missingErrorRows"], [[6, "d", "40", ""]])
        for bad in ("e,40,-1,x", "a,40,1,x", "e,40,NaN,x", "e,40,1"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                review(io.StringIO(header + body + bad), Decimal(40))

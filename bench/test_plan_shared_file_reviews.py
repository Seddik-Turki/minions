from pathlib import Path
import runpy
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-shared-file-reviews.py")))["plan"]


class SharedFilesTest(unittest.TestCase):
    def test_overlapping_reports(self):
        reports = {"d": ["y"], "c": ["y"], "b": ["x", "x"], "a": ["x"]}
        result = plan({"sizes": {"x": 20, "y": 10}, "reports": reports}, 2)
        self.assertEqual(result["totalBytes"], 30)
        self.assertEqual(result["peakBytes"], 20)
        self.assertEqual(result["assignments"], [
            {"worker": 1, "bytes": 20, "reports": ["a", "b"]},
            {"worker": 2, "bytes": 10, "reports": ["c", "d"]}])

    def test_balancing_peak_can_duplicate_shared_bytes(self):
        spec = {"sizes": {"common": 10, "a": 10, "b": 8},
                "reports": {"A": ["common", "a"], "B": ["common", "b"], "C": [], "D": []}}
        locality = plan(spec, 2)
        balanced = plan(spec, 2, balance_bytes=True)
        self.assertEqual((locality["totalBytes"], locality["peakBytes"]), (28, 28))
        self.assertEqual((balanced["totalBytes"], balanced["peakBytes"]), (38, 20))
        self.assertEqual([len(a["reports"]) for a in balanced["assignments"]], [2, 2])

    def test_capacity_bounds(self):
        spec = {"sizes": {"core": 10, "heavy": 100},
                "reports": {"a": ["core", "core"], "b": ["core"], "c": ["core"], "d": ["heavy"]}}
        result = plan(spec, 2, include_bounds=True)
        self.assertEqual(result["lowerBounds"], {"totalBytes": 120, "peakBytes": 110})
        self.assertNotIn("lowerBounds", plan(spec, 2))
        spec["reports"] = {}
        self.assertEqual(plan(spec, 7, include_bounds=True)["lowerBounds"], {"totalBytes": 0, "peakBytes": 0})

    def test_empty_idle_and_invalid(self):
        spec = {"sizes": {}, "reports": {}}
        self.assertEqual(plan(spec, 4)["assignments"], [])
        spec["reports"]["a"] = []
        self.assertEqual(plan(spec, 4)["assignments"], [{"worker": 1, "bytes": 0, "reports": ["a"]}])
        with self.assertRaises(ValueError):
            plan(spec, 0)
        spec["reports"]["a"] = ["missing"]
        with self.assertRaisesRegex(ValueError, "Unknown file"):
            plan(spec, 1)
        spec["sizes"]["missing"] = True
        with self.assertRaisesRegex(ValueError, "integers"):
            plan(spec, 1)

import csv
import runpy
import tempfile
import unittest
from pathlib import Path

rank_hours = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["rank_hours"]


class HourlyAlertTest(unittest.TestCase):
    def test_merge_before_filter_and_exact_share_ties(self):
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / name for name in ("a.csv", "b.csv")]
            for path, rows in zip(paths, [
                [(0, 5, 5), (3600, 12, 15), (7200, 10, 10), (10800, 0, 0)],
                [(0, 5, 5), (14400, 1, 2)]
            ]):
                with path.open("w", newline="") as f:
                    writer = csv.writer(f)
                    writer.writerow(("hourStart", "alerts", "records"))
                    writer.writerows(rows)
            result = rank_hours(paths, 10, 2)
            self.assertEqual((result["observedHours"], result["eligibleHours"]), (5, 3))
            self.assertEqual([r["hourStart"] for r in result["byAlertCount"]], [3600, 0])
            self.assertEqual(result["byAlertShare"], [
                {"hourStart": h, "alerts": 10, "records": 10} for h in (0, 7200)])
            with self.assertRaisesRegex(ValueError, "repeated input"):
                rank_hours([paths[0], paths[0]], 1, 1)

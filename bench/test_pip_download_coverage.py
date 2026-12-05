import json
from pathlib import Path
import runpy
import unittest
from collections import Counter


BENCH = Path(__file__).resolve().parent
compare = runpy.run_path(str(BENCH / "compare-pip-downloads.py"))["compare"]


class MigrationCoverageTest(unittest.TestCase):
    def test_missing_after_rows_bound_losses_from_the_observed_baseline(self):
        receipt = json.loads((BENCH / "receipts/pip-download-migration.json").read_text(encoding="utf-8"))
        reports = {}
        for line in receipt["raw"]["terminalOutput"].splitlines()[1:]:
            version, release, startup, download = line.split()
            run = {"release": release, "exitCode": int(startup)}
            if download != "unrun":
                run["download"] = {"exitCode": int(download)}
            reports.setdefault(version, {"python": version, "runs": []})["runs"].append(run)
        before, after = reports["3.11.18"], reports["3.12.16"]
        observed = Counter()
        for omitted in after["runs"]:
            remaining = [row for row in after["runs"] if row["release"] != omitted["release"]]
            result = compare(before, dict(after, runs=remaining))
            self.assertEqual(result["baselinePasses"], 26)
            self.assertEqual(result["pairedReleases"], 26)
            bounds = result["lostBaselinePasses"]
            expected_missing = [] if omitted["release"] == "20.0" else [omitted["release"]]
            self.assertEqual(bounds["missingAfter"], expected_missing)
            observed[bounds["minimum"], bounds["maximum"]] += 1
        self.assertEqual(observed, {(11, 12): 12, (12, 13): 14, (12, 12): 1})


if __name__ == "__main__":
    unittest.main()

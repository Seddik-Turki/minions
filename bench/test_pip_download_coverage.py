import json
from pathlib import Path
import runpy
import unittest
from tempfile import TemporaryDirectory
from collections import Counter


BENCH = Path(__file__).resolve().parent
module = runpy.run_path(str(BENCH / "compare-pip-downloads.py"))
compare = module["compare"]


class MigrationCoverageTest(unittest.TestCase):
    def test_duplicate_fields_cannot_replace_a_failed_download(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "after.json"
            for outcomes in ("1,0", "0,1"):
                first, second = outcomes.split(",")
                row = ('{"release":"A","exitCode":0,"download":{"exitCode":'
                       + first + ',"exitCode":' + second + '}}')
                path.write_text('{"python":"3.12","runs":[' + row + ']}', encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "duplicate JSON field 'exitCode'"):
                    module["read_report"](path)

    def test_note_for_partial_complete_and_empty_reports(self):
        receipt = json.loads((BENCH / "receipts/migration-coverage-bounds.json").read_text(encoding="utf-8"))
        partial = module["release_note"](json.loads(receipt["terminalOutput"]))
        for evidence in ["Confirmed losses among baseline passes: 1.", "download_failed: A.",
                         "1 through 3 inclusive", "new interpreter: B, E.", "absent afterward: D.",
                         "outside the baseline cohort: F."]:
            self.assertIn(evidence, partial)
        empty = {"python": "3.12", "runs": []}
        self.assertEqual(module["loss_decision"](compare(empty, empty), 0), "no_baseline_passes")
        self.assertIn("no passing releases", module["release_note"](compare(empty, empty)))
        complete = dict(empty, runs=[{"release": "A", "exitCode": 0, "download": {"exitCode": 0}}])
        note = module["release_note"](compare(complete, complete))
        self.assertIn("Confirmed losses among baseline passes: 0.", note)
        self.assertNotIn("Rerun", note)

    def test_release_note_identifies_the_missing_comparison_evidence(self):
        def report(*releases):
            return {"python": "3.12", "runs": [{"release": name, "exitCode": 1} for name in releases]}

        baseline_empty = "The baseline report recorded zero releases."
        after_empty = "The new interpreter report recorded zero releases."
        disjoint = "The reports cover disjoint release IDs."
        cases = [
            ((), (), {baseline_empty, after_empty}),
            ((), ("A",), {baseline_empty}),
            (("A",), (), {after_empty}),
            (("A",), ("B",), {disjoint}),
            (("A",), ("A",), set()),
        ]
        for before, after, expected in cases:
            with self.subTest(before=before, after=after):
                note = module["release_note"](compare(report(*before), report(*after)))
                self.assertEqual({baseline_empty, after_empty, disjoint}.intersection(note.splitlines()), expected)

    def test_rerun_thresholds_match_every_small_outcome_sequence(self):
        from itertools import product
        for missing in range(1, 6):
            for allowance in range(1, 1 + missing):
                report = {"baselinePasses": 1 + missing,
                          "lostBaselinePasses": {"minimum": 1, "maximum": 1 + missing}}
                thresholds = module["loss_allowance"](report, allowance)
                for outcomes in product((0, 1), repeat=missing):
                    for length in range(missing + 1):
                        losses = sum(outcomes[:length])
                        passes = length - losses
                        self.assertEqual(losses >= thresholds["additionalFailuresToExceed"],
                                         1 + losses > allowance)
                        self.assertEqual(passes >= thresholds["additionalPassesToStayWithin"],
                                         1 + losses + missing - length <= allowance)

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
        decisions = {limit: Counter() for limit in (11, 12)}
        for omitted in after["runs"]:
            remaining = [row for row in after["runs"] if row["release"] != omitted["release"]]
            result = compare(before, dict(after, runs=remaining))
            self.assertEqual(result["baselinePasses"], 26)
            self.assertEqual(result["pairedReleases"], 26)
            bounds = result["lostBaselinePasses"]
            expected_missing = [] if omitted["release"] == "20.0" else [omitted["release"]]
            self.assertEqual(bounds["missingAfter"], expected_missing)
            observed[bounds["minimum"], bounds["maximum"]] += 1
            for limit, counts in decisions.items():
                counts[module["loss_decision"](result, limit)] += 1
        self.assertEqual(decisions[11], {"exceeded": 15, "unresolved": 12})
        self.assertEqual(decisions[12], {"within": 13, "unresolved": 14})
        self.assertEqual(observed, {(11, 12): 12, (12, 13): 14, (12, 12): 1})


if __name__ == "__main__":
    unittest.main()

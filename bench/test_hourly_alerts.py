import csv
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

rank_hours = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["rank_hours"]


class HourlyAlertTest(unittest.TestCase):
    def test_separate_hours_stop_at_threshold_and_merge_adjacent_ranges(self):
        select = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["half_alert_hours"]
        for counts in [{}, {0: (0, 10)}]:
            self.assertEqual(select(counts)["ranges"], [])
        counts = {h * 3600: (1, 4) for h in [8, 7, 4, 1, 0]}
        self.assertEqual(select(counts), {"totalAlerts": 5, "requiredAlerts": 3, "coveredAlerts": 3,
                         "selectedRecords": 12, "hourStarts": [0, 3600, 14400],
                         "ranges": [{"start": 0, "endExclusive": 7200}, {"start": 14400, "endExclusive": 18000}]})

    def test_internal_missing_hours_ignore_empty_buckets_and_rank_before_limiting(self):
        find = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["missing_hour_gaps"]
        counts = {h * 3600: (0, int(h in {-3, 0, 3, 7})) for h in range(-5, 10)}
        self.assertEqual(find(counts, 2), {
            "observedHours": 4, "gapCount": 3, "totalMissingHours": 7,
            "gaps": [{"firstMissing": 4 * 3600, "endExclusive": 7 * 3600, "missingHours": 3},
                     {"firstMissing": -2 * 3600, "endExclusive": 0, "missingHours": 2}]})
        for hours in ([], [0], [0, 3600]):
            self.assertEqual(find({h: (0, 1) for h in hours}, 1)["gapCount"], 0)

    def test_gap_boundaries_use_observations_even_when_no_gap_is_returned(self):
        find = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["missing_hour_gaps"]
        for counts, bounds in [({}, (None, None)), ({0: (0, 0)}, (None, None)),
                               ({0: (0, 1)}, (0, 0)),
                               ({-3600: (0, 1), 0: (1, 1), 3600: (0, 0)}, (-3600, 0))]:
            report = find(counts, 1, include_boundaries=True)
            self.assertEqual(report["gaps"], [])
            self.assertEqual((report.pop("firstObservedHour"), report.pop("lastObservedHour")), bounds)
            self.assertEqual(report, find(counts, 1))

    def test_notification_policy_includes_gaps_outside_display_limit(self):
        find = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["missing_hour_gaps"]
        counts = {h * 3600: (0, 1) for h in (0, 4, 10, 12)}
        report = find(counts, 1, notify_after=3)
        self.assertEqual(len(report["gaps"]), 1)
        self.assertEqual(report["notificationPolicy"], {
            "afterMissingHours": 3, "notifications": 2, "hoursInFlaggedGaps": 8,
            "hoursAfterNotification": 2, "gapsEndingAtThreshold": 1})
        self.assertEqual(find(counts, 1, notify_after=6)["notificationPolicy"]["notifications"], 0)

    def test_spaced_hours_against_all_subsets(self):
        from itertools import combinations

        select = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["spaced_review_hours"]
        counts = {h * 3600: (a, a + 1) for h, a in [(-1, 4), (0, 7), (1, 4), (2, 0), (5, 2)]}
        for gap in (1, 2, 4, 20):
            for limit in (1, 2, 8):
                for minimum in (1, 5, 20):
                    hours = [h for h in counts if counts[h][1] >= minimum]
                    valid = [s for k in range(min(limit, len(hours)) + 1) for s in combinations(hours, k)
                             if all(b - a >= gap * 3600 for a, b in zip(s, s[1:]))]
                    result = select(counts, minimum, limit, gap)
                    chosen = tuple(result["hourStarts"])
                    self.assertIn(chosen, valid)
                    optimum = max(sum(counts[h][0] for h in s) for s in valid)
                    self.assertEqual(sum(counts[h][0] for h in chosen), optimum)
                    self.assertEqual(result["coveredAlerts"], optimum)
                    self.assertEqual(result["selectedRecords"], sum(counts[h][1] for h in chosen))

    def test_bundled_bgl_review_window(self):
        root = Path(__file__).resolve().parents[1]
        report = subprocess.check_output(
            [sys.executable, "bench/rank-hourly-alerts.py", "--half-alert-window", "demo/bgl-hourly-counts.csv"],
            cwd=root, text=True)
        self.assertEqual(json.loads(report), {
            "totalAlerts": 348460, "totalRecords": 4747963, "requiredAlerts": 174230,
            "window": {"start": 1118538000, "endExclusive": 1118768400, "elapsedHours": 64,
                       "alerts": 192925, "records": 279481},
        })

    def test_half_alert_window_elapsed_time_and_ties(self):
        window = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["half_alert_window"]
        self.assertIsNone(window({0: (0, 10)})["window"])
        hours = {h * 3600: (n, n) for h, n in [(0, 3), (2, 3), (100, 3), (102, 2)]}
        hours[3600] = (0, 50)
        hours[10800] = (0, 75)
        self.assertEqual(window(hours), {"totalAlerts": 11, "totalRecords": 136, "requiredAlerts": 6,
                         "window": {"start": 0, "endExclusive": 10800, "elapsedHours": 3, "alerts": 6, "records": 56}})
        hours[102 * 3600] = (3, 3)
        self.assertEqual(window(hours)["window"]["start"], 0)

    def test_require_certified_exit_codes(self):
        script = Path(__file__).with_name("rank-hourly-alerts.py")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "packets.jsonl"
            command = [sys.executable, str(script), str(path), "--top", "1"]

            def run(*flags):
                return subprocess.run(command + list(flags), capture_output=True, text=True)

            for cap, expected in [(6, 3), (5, 0)]:
                path.write_text(json.dumps(dict(hours=[[0, 6]], maxOmitted=cap, minHour=0, maxHour=3600)))
                plain = run("--verify-shortlists")
                gated = run("--verify-shortlists", "--require-certified")
                self.assertEqual(plain.returncode, 0, plain.stderr)
                self.assertEqual(gated.returncode, expected, gated.stderr)
                self.assertEqual(plain.stdout, gated.stdout)
                self.assertEqual(json.loads(gated.stdout)["certified"], expected == 0)
            complete = dict(hours=[[0, 6]], maxOmitted=0, minHour=0, maxHour=0)
            for field in complete:
                with self.subTest(missing_field=field):
                    partial = complete.copy()
                    del partial[field]
                    path.write_text(json.dumps(complete) + "\n" + json.dumps(partial))
                    invalid = run("--verify-shortlists")
                    self.assertEqual((invalid.returncode, invalid.stdout), (1, ""))
                    self.assertIn(f"{path}:2: missing required packet field {field}", invalid.stderr)
            path.write_text("{}")
            malformed = run("--verify-shortlists", "--require-certified")
            self.assertEqual((malformed.returncode, malformed.stdout), (1, ""))
            self.assertEqual(run("--require-certified").returncode, 2)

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

    def test_unique_hours_per_file_checks_normalized_hours_within_each_export(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b = (Path(directory) / name for name in ("a.csv", "b.csv"))
            header = "hourStart,alerts,records\n"
            a.write_text(header + "0,1,2\n")
            b.write_text(header + "0,2,3\n3600,0,5\n")
            report = rank_hours([a, b], 1, 1, unique_hours_per_file=True)
            self.assertEqual(report["byAlertCount"], [{"hourStart": 0, "alerts": 3, "records": 5}])
            with b.open("a") as stream:
                stream.write("-0,3,4\n")
            with self.assertRaisesRegex(ValueError, r"b\.csv:4: repeated hourStart 0 .*line 2"):
                rank_hours([a, b], 1, 1, unique_hours_per_file=True)

    def test_verify_shortlists_counts_named_and_shared_unseen_challengers(self):
        verify = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["verify_shortlists"]
        left = {"hours": [[3600, 8]], "minHour": 0, "maxHour": 7200, "maxOmitted": 6}
        right = {"hours": [[10800, 7]], "minHour": 10800, "maxHour": 18000, "maxOmitted": 6}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "counts.jsonl"
            for start, cap, expected, certified in [(10800, 6, 7, True), (7200, 6, 12, False),
                                                    (7200, 2, 8, False)]:
                right.update(minHour=start, maxOmitted=cap)
                path.write_text(json.dumps(left) + "\n" + json.dumps(right) + "\n")
                report = verify(path, 1)
                self.assertEqual(report, {"selected": [{"hourStart": 3600, "lowerBound": 8, "upperBound": 8}],
                                          "outsiderUpperBound": expected, "certified": certified, "orderCertified": certified})
                self.assertFalse(verify(path, 3)["certified"])
            path.write_text(json.dumps(dict(left, hours=left["hours"] * 2)))
            with self.assertRaisesRegex(ValueError, "repeated"):
                verify(path, 1)

    def test_membership_can_be_certain_while_order_is_open(self):
        verify = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["verify_shortlists"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "packets.jsonl"
            for leader, challenger, count, ordered in [(0, 3600, 10, False), (0, 3600, 11, True),
                                                      (3600, 0, 11, False)]:
                packets = [
                    dict(hours=[[leader, count], [challenger, 9]], minHour=0, maxHour=3600, maxOmitted=0),
                    dict(hours=[[7200, 3]], minHour=challenger, maxHour=10800, maxOmitted=2),
                ]
                path.write_text("\n".join(map(json.dumps, packets)))
                report = verify(path, 2)
                self.assertTrue(report["certified"])
                self.assertEqual(report["selected"][1]["upperBound"], 11)
                self.assertEqual(report["orderCertified"], ordered)

    def test_conflicting_omission_caps_cannot_certify_a_winner(self):
        verify = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["verify_shortlists"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "counts.jsonl"
            path.write_text('{"hours":[[0,8]],"minHour":0,"maxHour":3600,"maxOmitted":8,"maxOmitted":0}')
            with self.assertRaisesRegex(ValueError, r"counts[.]jsonl:1: repeated packet field maxOmitted"):
                verify(path, 1)

    def test_export_keeps_observed_bounds_and_next_count(self):
        emit = runpy.run_path(str(Path(__file__).with_name("rank-hourly-alerts.py")))["shortlist_packet"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "slice.csv"
            header = "hourStart,alerts,records\n"
            path.write_text(header + "-3600,0,0\n0,0,1\n3600,3,4\n7200,3,5\n10800,0,1\n")
            self.assertEqual(emit(path, 1), {"hours": [[3600, 3]], "maxOmitted": 3,
                                             "minHour": 0, "maxHour": 10800})
            self.assertEqual(emit(path, 9)["maxOmitted"], 0)
            path.write_text(header)
            with self.assertRaisesRegex(ValueError, "without observed records"):
                emit(path, 1)

    def test_cutoff_ties_use_the_metric_before_the_hour_tiebreak(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "hours.csv"
            path.write_text("hourStart,alerts,records\n0,1,2\n3600,2,4\n7200,2,8\n")
            result = rank_hours([path], 1, 1)
            self.assertEqual(result["byAlertShare"][0]["hourStart"], 0)
            self.assertEqual(result["byAlertCount"][0]["hourStart"], 3600)
            self.assertEqual(result["omittedAtCutoff"], {"byAlertCount": 1, "byAlertShare": 1})
            for minimum, limit in ((1, 3), (10, 1)):
                self.assertEqual(rank_hours([path], minimum, limit)["omittedAtCutoff"],
                                 {"byAlertCount": 0, "byAlertShare": 0})

    def test_distinct_shares_that_round_to_the_same_float(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "near-ties.csv"
            # The middle hour exceeds one third. Both other hours equal one third.
            path.write_text("hourStart,alerts,records\n"
                            "0,1,3\n"
                            "3600,333333333333333333,999999999999999998\n"
                            "7200,333333333333333333,999999999999999999\n")
            for limit, expected_hours, omitted in ((1, [3600], 0), (2, [3600, 0], 1)):
                with self.subTest(limit=limit):
                    report = rank_hours([path], 1, limit)
                    self.assertEqual([row["hourStart"] for row in report["byAlertShare"]], expected_hours)
                    self.assertEqual(report["omittedAtCutoff"]["byAlertShare"], omitted)

    def test_disjoint_slices_in_one_file_and_invalid_api_limits(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "combined.csv"
            path.write_text("hourStart,alerts,records\n0,0,0\n3600,2,5\n3600,2,5\n")
            self.assertEqual(rank_hours([path], 10, 1)["byAlertCount"],
                             [{"hourStart": 3600, "alerts": 4, "records": 10}])
            for minimum, limit in ((0, 1), (1, 0), (-1, 1), (1, 1.5), (True, 1)):
                with self.assertRaisesRegex(ValueError, "positive integers"):
                    rank_hours([path], minimum, limit)

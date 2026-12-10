"""Compare streaming percentile decisions against small sorted samples."""
from collections import Counter
import itertools
from pathlib import Path
import runpy
import tempfile
import unittest


checker = runpy.run_path(str(Path(__file__).with_name("check-percentile-limit.py")))
Counts = checker["Counts"]


class LimitTest(unittest.TestCase):
    def test_frequency_table_matches_cutoff_sort(self):
        for raw in itertools.combinations_with_replacement([None, -8, 0, 4], 5):
            full = Counts(values=[], missing=raw.count(None))
            counted = Counts(values=Counter(), missing=raw.count(None))
            for value in raw:
                if value is not None:
                    full.add(value, 0)
                    counted.add(value, 0)
            for percent in (1, 20, 21, 50, 75, 99, 100):
                self.assertEqual(counted.cutoff_bounds(percent, False),
                                 full.cutoff_bounds(percent, False))

    def test_reusable_cutoffs_with_missing_rows(self):
        counts = Counts(missing=2, values=[])
        for value in (-3, 8):
            counts.add(value, 0)
        self.assertEqual(counts.cutoff_bounds(75, False),
                         {"percent": 75, "possibleAt": -3, "certainAt": None})
        self.assertEqual(counts.cutoff_bounds(50, False),
                         {"percent": 50, "possibleAt": None, "certainAt": 8})
        absolute = Counts(missing=3, values=[])
        self.assertEqual(absolute.cutoff_bounds(100, True),
                         {"percent": 100, "possibleAt": 0, "certainAt": None})

    def test_absolute_tolerance_applies_after_subtraction(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pairs.csv"
            path.write_text("g,end,start\nA,-16,0\nA,-15,0\nA,20,4\nA,1,20\nA,,5\n")
            check = checker["check"]
            for baseline, expected in [(None, (2, 15, 16)), ("start", (1, 15, 16))]:
                result = check(path, ["g"], "end", 15, subtract=baseline, absolute=True)
                group = result["groups"][0]
                self.assertTrue(result["absolute"])
                self.assertEqual(group["missing"], 1)
                self.assertEqual((group["atOrBelow"], group["largestAtOrBelow"], group["smallestAbove"]), expected)
            signed = check(path, ["g"], "end", 15, subtract="start")
            self.assertNotIn("absolute", signed)
            self.assertEqual(signed["groups"][0]["atOrBelow"], 3)

    def test_observed_failure_filter_separates_unknowns(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sample.csv"
            path.write_text("g,v\nA,5\nB,6\nC,\n" + "B,\n" * 19)
            check = checker["check"]
            for unresolved in (False, True):
                report = check(path, ["g"], "v", 5, observed_failures_only=True, unresolved_only=unresolved)
                self.assertEqual(report["groupsChecked"], 3)
                self.assertEqual(report["groupsWithoutObservations"], 1)
                self.assertEqual([list(row["key"]) for row in report["groups"]], [["B"]])

    def test_strict_comparison_preserves_inclusive_verdict(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "threshold.csv"
            path.write_text("g,v\n" + "A,-5\n" * 19 + "A,6\nB,\nC,0\n")
            check = checker["check"]
            rows = check(path, ["g"], "v", 5, absolute=True, compare_strict=True)["groups"]
            for row, expected in zip(rows, [(True, 19, 0, False), (None, 0, 0, None), (True, 0, 1, True)], strict=True):
                comp = row["strictComparison"]
                self.assertEqual((row["nearestRankPass"], comp["atLimit"], comp["belowLimit"], comp["nearestRankPass"]), expected)
            self.assertNotIn("strictComparison", check(path, ["g"], "v", 5)["groups"][0])

    def test_fixed_sample_margins(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "counts.csv"
            path.write_text("g,v\n" + "A,0\n" * 19 + "A,1\nB,1\nB,\nC,\n")
            check = checker["check"]
            rows = check(path, ["g"], "v", 0, fixed_sample_margins=True)["groups"]
            for row, (to_pass, to_fail) in zip(rows, [(0, 1), (1, 0), (None, None)], strict=True):
                self.assertEqual(row["fixedSampleMargins"], {
                    "aboveToWithinNeededToPass": to_pass, "withinToAboveNeededToFail": to_fail})
            impossible = check(path, ["g"], "v", -1, absolute=True, fixed_sample_margins=True)["groups"][0]
            self.assertIsNone(impossible["fixedSampleMargins"]["aboveToWithinNeededToPass"])
            self.assertNotIn("fixedSampleMargins", check(path, ["g"], "v", 0)["groups"][0])

    def test_signed_paired_measurements(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pairs.csv"
            path.write_text("g,after,before\nA,-5,-8\nA,-3,5\nA,10,6\nA,,4\nA,2,\nA,,\n")
            report = checker["check"](path, ["g"], "after", 3, subtract="before")
            self.assertEqual(report["subtractColumn"], "before")
            group = report["groups"][0]
            self.assertEqual((group["observed"], group["atOrBelow"], group["missing"]), (3, 2, 3))
            self.assertEqual((group["largestAtOrBelow"], group["smallestAbove"]), (3, 4))
            for row, column in ((",bad", "before"), ("bad,", "after")):
                path.write_text(f"g,after,before\nA,{row}\n")
                with self.assertRaisesRegex(ValueError, f"CSV line 2: .* in {column}"):
                    checker["check"](path, ["g"], "after", 3, subtract="before")

    def test_both_conventions(self):
        for size in (1, 2, 3, 19, 20, 21, 22):
            for sample in itertools.combinations_with_replacement((-8, 0, 5), size):
                for limit in (-9, -1, 0, 3, 5):
                    counts = Counts()
                    for value in reversed(sample):
                        counts.add(value, limit)
                    result = counts.report(limit, compare_strict=True)
                    self.assertEqual(result["nearestRankPass"], sample[(95 * size - 1) // 100] <= limit)
                    pos, rem = divmod(95 * (size - 1), 100)
                    delta = sample[min(pos + 1, size - 1)] - sample[pos]
                    self.assertEqual(result["linearPass"], 100 * sample[pos] + rem * delta <= 100 * limit)
                    self.assertEqual(result["strictComparison"]["linearPass"], 100 * sample[pos] + rem * delta < 100 * limit)

    def test_strict_linear_equality_between_observations(self):
        counts = Counts()
        self.assertIsNone(counts.report(19, compare_strict=True)["strictComparison"]["linearPass"])
        for value in (0, 20):
            counts.add(value, 19)
        result = counts.report(19, compare_strict=True)
        self.assertTrue(result["linearPass"])
        self.assertEqual(result["strictComparison"]["atLimit"], 0)
        self.assertFalse(result["strictComparison"]["linearPass"])


    def test_appended_observations_change_the_denominator(self):
        for n in (0, 1, 17, 19, 20, 21, 40):
            for k in range(n + 1):
                counts = Counts(observed=n, qualifying=k, missing=3, largest_within=0, smallest_above=1)
                margins = counts.report(0, append_margins=True)["observedAppendMargins"]
                first_pass = next(x for x in range(20*n + 2) if n+x and 100*(k+x) >= 95*(n+x))
                first_fail = next(x for x in range(n + 2) if n+x and 100*k < 95*(n+x))
                self.assertEqual(margins, {"newWithinNeededToPass": first_pass, "newAboveNeededToFail": first_fail})

    def test_unresolved_groups_keep_bounds_and_population(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "data.csv"
            path.write_text("g,v,present\npass,0,y\nfail,1,y\nopen,,y\nexcluded,,\n")
            check = checker["check"]
            result = check(path, ["g"], "v", 0, where_present="present", unresolved_only=True)
            full = check(path, ["g"], "v", 0, where_present="present", missing_bounds=True)
            self.assertEqual(result["groupsChecked"], 3)
            self.assertEqual(result["population"], full["population"])
            self.assertEqual(result["groups"], [r for r in full["groups"] if r["key"] == ("open",)])
            path.write_text("g,v,present\npass,0,y\n")
            settled = check(path, ["g"], "v", 0, unresolved_only=True)
            self.assertEqual((settled["groupsChecked"], settled["groups"]), (1, []))

    def test_one_recovered_measurement(self):
        for missing in range(1, 6):
            for qualifying in range(21):
                counts = Counts(missing=missing)
                for index in range(20):
                    counts.add(int(index >= qualifying), 0)
                bounds = counts.report(0, missing_bounds=True)["allRowsNearestRank"]
                required = (95 * (20 + missing) + 99) // 100
                if qualifying < required <= qualifying + missing:
                    expected = []
                    if qualifying + 1 >= required:
                        expected.append("pass")
                    if qualifying + missing - 1 < required:
                        expected.append("fail")
                    self.assertEqual(bounds["oneMissingValueCanEstablish"], expected)
                else:
                    self.assertNotIn("oneMissingValueCanEstablish", bounds)

    def test_missing_group(self):
        result = Counts(missing=2).report(0)
        self.assertEqual(result["missing"], 2)
        self.assertIsNone(result["nearestRankPass"])
        self.assertIsNone(result["linearPass"])

    def test_shards_and_reordered_columns(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b, pooled = (Path(folder) / name for name in ("a.csv", "b.csv", "pooled.csv"))
            a.write_text("id,v\nx,1\ny,\n")
            b.write_text("v,id\n10,x\n-1,z\n")
            pooled.write_text("id,v\nx,1\ny,\nx,10\nz,-1\n")
            check = checker["check"]
            self.assertEqual(check([b, a], ["id"], "v", 4), check(pooled, ["id"], "v", 4))
            with self.assertRaisesRegex(ValueError, "Repeated input file"):
                check([a, a], ["id"], "v", 4)
            b.write_text("v,id\ninvalid,x\n")
            with self.assertRaisesRegex(ValueError, r"b\.csv: CSV line 2"):
                check([a, b], ["id"], "v", 4)

    def test_global_observation_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.csv", "b.csv"))
            a.write_text("id,g,v\n01,x,\n")
            b.write_text("g,v,id\ny,3,1\n")
            check = checker["check"]
            result = check([a, b], ["g"], "v", 4, "id")
            self.assertEqual(result["identityCheck"], {"column": "id", "uniqueRows": 2})
            for key, reason in [("01", r"b\.csv: CSV line 2: repeated observation ID .*a\.csv: CSV line 2"), (" ", "blank observation ID")]:
                b.write_text(f"g,v,id\ny,3,{key}\n")
                with self.assertRaisesRegex(ValueError, reason):
                    check([a, b], ["g"], "v", 4, "id")

    def test_ids_and_groups_preserve_surrounding_spaces(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.csv", "b.csv"))
            a.write_text("id,g,v\nk,A,1\n")
            b.write_text("id,g,v\n k, A,9\n")
            result = checker["check"]([a, b], ["g"], "v", 4, "id")
            self.assertEqual(result["identityCheck"]["uniqueRows"], 2)
            self.assertEqual([(group["key"], group["nearestRankPass"]) for group in result["groups"]],
                             [((" A",), False), (("A",), True)])

    def test_all_row_bounds_include_every_completion(self):
        for observed in (0, 1, 18, 19, 20, 21):
            for qualifying in range(observed + 1):
                for missing in (0, 1, 2, 4):
                    counts = Counts()
                    for v in [0] * qualifying + [1] * (observed - qualifying):
                        counts.add(v, 0)
                    counts.missing = missing
                    bounds = counts.report(0, missing_bounds=True)["allRowsNearestRank"]
                    if not (observed or missing):
                        self.assertIsNone(bounds["missingWithinNeededToPass"])
                        self.assertIsNone(bounds["missingAboveNeededToFail"])
                        continue
                    outcomes = []
                    for k in range(missing + 1):
                        sample = sorted([0] * (qualifying + k) + [1] * (observed - qualifying + missing - k))
                        outcomes.append(sample[(95 * len(sample) - 1) // 100] <= 0)
                    self.assertEqual(bounds["missingWithinNeededToPass"], next((k for k, ok in enumerate(outcomes) if ok), None))
                    self.assertEqual(bounds["missingAboveNeededToFail"], next((k for k, ok in enumerate(reversed(outcomes)) if not ok), None))
                    self.assertEqual(bounds["passIfAllMissingAbove"], all(outcomes))
                    self.assertEqual(bounds["passIfAllMissingWithin"], any(outcomes))

    def test_population_selection_across_exports(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.csv", "b.csv"))
            a.write_text("id,g,v,time\nx,A,9,0\ny,B,7, \n")
            b.write_text("time,id,g,v\n12,z,A,\n")
            check = checker["check"]
            result = check([a, b], ["g"], "v", 5, "id", True, "time")
            self.assertEqual(result["population"], {"wherePresent": "time", "excludedRows": 1})
            self.assertEqual(result["identityCheck"]["uniqueRows"], 3)
            group, = result["groups"]
            self.assertEqual((group["key"], group["observed"], group["missing"]), (("A",), 1, 1))
            b.write_text("time,id,g,v\n12,y,A,4\n")
            with self.assertRaisesRegex(ValueError, "repeated observation ID"):
                check([a, b], ["g"], "v", 5, "id", where_present="time")
            with self.assertRaisesRegex(ValueError, "column must appear exactly once"):
                check(a, ["g"], "v", 5, where_present="unknown")

    def test_run_scoped_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "requests.csv"
            header = "run,id,v\n"
            rows = "A,1,2\nB,1,4\nA|B,C,3\nA,B|C,5\n"
            path.write_text(header + rows)
            check = checker["check"]
            result = check(path, ["run"], "v", 4, ["run", "id"])
            self.assertEqual(result["identityCheck"], {"columns": ["run", "id"], "uniqueRows": 4})
            for tail, reason in [("B,1,\n", "repeated observation ID"), (",1,4\n", "blank observation ID")]:
                path.write_text(header + rows + tail)
                with self.assertRaisesRegex(ValueError, reason):
                    check(path, ["run"], "v", 4, ["run", "id"])

    def test_multiline_duplicate_record_locations(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.csv", "b.csv"))
            for newline in ("\n", "\r\n", "\r"):
                with self.subTest(newline=newline):
                    first = 'id,v,"extra\nfield"\nx,7,"first\nrecord"\n'
                    second = 'id,v,extra\ny,5,ok\nx,9,"repeat\nof original\nrow"\n'
                    a.write_bytes(first.replace("\n", newline).encode())
                    b.write_bytes(second.replace("\n", newline).encode())
                    with self.assertRaisesRegex(ValueError, r"b[.]csv: CSV lines 3-5: repeated .*a[.]csv: CSV lines 3-4"):
                        checker["check"]([a, b], ["id"], "v", 5, "id")

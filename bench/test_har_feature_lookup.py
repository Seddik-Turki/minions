import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


SCRIPT = Path(__file__).with_name("survey-har-overlap.py")


class SplitManifestTest(unittest.TestCase):
    def test_manifest_only_archive_and_mismatched_labels(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "download.zip"
            for labels in ("1 2 2", "2 2 1", "1"):
                inner = io.BytesIO()
                with ZipFile(inner, "w") as data:
                    for split, subjects, activities in (("train", "7 8", "1 1"), ("test", "7 9 7", labels)):
                        data.writestr(f"UCI HAR Dataset/{split}/subject_{split}.txt", subjects)
                        data.writestr(f"UCI HAR Dataset/{split}/y_{split}.txt", activities)
                with ZipFile(archive, "w") as outer:
                    outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
                run = subprocess.run([sys.executable, SCRIPT, archive, "--split-manifest"],
                                     capture_output=True, text=True)
                if labels == "1":
                    self.assertEqual(run.returncode, 2)
                    self.assertEqual(run.stdout, "")
                    self.assertIn("test manifest length mismatch", run.stderr)
                else:
                    self.assertEqual(run.returncode, 0, run.stderr)
                    report = json.loads(run.stdout)
                    self.assertEqual(report["sharedParticipantIds"], [7])
                    self.assertEqual(report["testWindowsFromTrainingParticipants"], 2)
                    pairs = b"7,1\n9,2\n7,2\n" if labels.startswith("1") else b"7,2\n9,2\n7,1\n"
                    self.assertEqual(report["test"], {"windows": 3, "participantIds": [7, 9],
                                                      "activityCounts": {"1": 1, "2": 2},
                                                      "orderedSubjectActivitySha256": hashlib.sha256(pairs).hexdigest()})


class GravitySignTest(unittest.TestCase):
    def test_first_unaligned_row_names_exhausted_files(self):
        for split, lengths in (("test", (1, 2, 2)), ("train", (2, 1, 1))):
            with self.subTest(split=split), tempfile.TemporaryDirectory() as tmp:
                inner = io.BytesIO()
                with ZipFile(inner, "w") as data:
                    data.writestr("UCI HAR Dataset/features.txt", "".join(
                        f"{i} tGravityAcc-mean()-{axis}\n" for i, axis in enumerate("XYZ", 1)))
                    for stem, row, count in zip(("subject", "y", "X"), ("7", "1", "1 2 3"), lengths):
                        data.writestr(f"UCI HAR Dataset/{split}/{stem}_{split}.txt", (row + "\n") * count)
                archive = Path(tmp) / "download.zip"
                with ZipFile(archive, "w") as outer:
                    outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
                result = subprocess.run([sys.executable, SCRIPT, archive, "--gravity-sign-changes", split],
                                        capture_output=True, text=True)
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                ended = ", ".join(f"{stem}_{split}.txt" for stem, n in zip(("subject", "y", "X"), lengths) if n == 1)
                self.assertIn(f"{split} row 2 missing from {ended}", result.stderr)

    def test_opposing_group_means_and_constant_axis(self):
        inner = io.BytesIO()
        with ZipFile(inner, "w") as data:
            base = "UCI HAR Dataset/"
            data.writestr(base+"features.txt", "1 tGravityAcc-mean()-Z\n2 tGravityAcc-mean()-X\n3 tGravityAcc-mean()-Y\n")
            data.writestr(base+"test/X_test.txt", "0 0 10\n0 1 11\n0 10 0\n0 11 1\n")
            data.writestr(base+"test/subject_test.txt", "7\n"*4)
            data.writestr(base+"test/y_test.txt", "1\n1\n2\n2\n")
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "download.zip"
            with ZipFile(archive, "w") as outer:
                outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
            pairs = json.loads(subprocess.check_output(
                [sys.executable, SCRIPT, archive, "--gravity-sign-changes", "test"]))["pairs"]
            for minimum in (1, 2):
                queue = json.loads(subprocess.check_output(
                    [sys.executable, SCRIPT, archive, "--gravity-sign-changes", "test",
                     "--min-changed-pairs", str(minimum)]))
                ticket = {"participantId": 7, "changedPairs": ["XY"]}
                self.assertEqual(queue["tickets"], [ticket] if minimum == 1 else [])
                self.assertEqual(queue["unresolved"], [] if minimum == 1 else
                                 [dict(ticket, excludedPairs=["XZ", "YZ"])])
        self.assertEqual(pairs["XY"]["changedParticipantIds"], [7])
        self.assertEqual((pairs["XY"]["positiveBefore"], pairs["XY"]["positiveAfter"]), (0, 1))
        for pair in ("XZ", "YZ"):
            self.assertEqual(pairs[pair]["eligible"], 0)
            self.assertEqual(pairs[pair]["zeroCrossProductParticipantIds"], [7])


class IndividualReviewQueueTest(unittest.TestCase):
    def test_tied_participant_rates_and_one_based_test_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "download.zip"
            inner = io.BytesIO()
            vector = " ".join(["0"] * 561) + "\n"
            with ZipFile(inner, "w") as data:
                # The sole training class predicts 1 for all eight test rows.
                data.writestr("UCI HAR Dataset/train/y_train.txt", "1\n")
                data.writestr("UCI HAR Dataset/train/X_train.txt", vector)
                data.writestr("UCI HAR Dataset/test/y_test.txt", "2 2 2 2 2 1 1 1")
                data.writestr("UCI HAR Dataset/test/subject_test.txt", "1 2 1 2 1 2 1 2")
                data.writestr("UCI HAR Dataset/test/X_test.txt", vector * 8)
            with ZipFile(archive, "w") as outer:
                outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
            cmd = [sys.executable, SCRIPT, archive, "--centroid-errors", "--individual-review-budget"]
            cases = [(0, [], [3, 4]), (1, [1], [1, 2]), (2, [1], [1, 2]),
                     (3, [1, 2, 3], [1, 4]), (20, [1, 2, 3, 4, 5], [0, 1])]
            for budget, rows, rate in cases:
                with self.subTest(budget=budget):
                    report = json.loads(subprocess.check_output([*cmd, str(budget)]))
                    self.assertEqual(report, dict(split="test", budget=budget, selected=len(rows),
                                                  rows=rows, worstRemainingRate=rate))


class FeatureLookupTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.archive = Path(directory.name) / "download.zip"
        inner = io.BytesIO()
        with ZipFile(inner, "w") as data:
            data.writestr("UCI HAR Dataset/features.txt", "1 band\n2 Band\n3 band\n")
            data.writestr("UCI HAR Dataset/train/subject_train.txt", "1\n1\n")
            data.writestr("UCI HAR Dataset/train/y_train.txt", "2\n2\n")
            data.writestr("UCI HAR Dataset/train/X_train.txt", "0 1 2\n-0.000 4 5.00e-03\n")
            data.writestr("UCI HAR Dataset/test/X_test.txt", "7 8 9\n0 3 2\n")
        with ZipFile(self.archive, "w") as outer:
            outer.writestr("UCI HAR Dataset.zip", inner.getvalue())

    def lookup(self, split, row, name):
        return subprocess.run(
            [sys.executable, SCRIPT, self.archive, "--feature-values", split, str(row), name],
            capture_output=True, text=True,
        )

    def test_unreadable_download_names_the_failing_archive(self):
        for case, diagnostic in (("absent", "download.zip"), ("invalid outer", "download.zip"),
                                 ("missing inner", "UCI HAR Dataset.zip"), ("invalid inner", "UCI HAR Dataset.zip")):
            with self.subTest(case=case):
                if case == "absent":
                    self.archive.unlink()
                elif case == "invalid outer":
                    self.archive.write_bytes(b"invalid zip")
                else:
                    with ZipFile(self.archive, "w") as outer:
                        if case == "invalid inner":
                            outer.writestr("UCI HAR Dataset.zip", b"invalid zip")
                result = self.lookup("test", 1, "band")
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertIn(diagnostic, result.stderr)
                self.assertNotIn("Traceback", result.stderr)

    def test_missing_matrix_names_the_archive_member(self):
        inner = io.BytesIO()
        with ZipFile(inner, "w") as data:
            data.writestr("UCI HAR Dataset/features.txt", "1 band\n")
        with ZipFile(self.archive, "w") as outer:
            outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
        result = self.lookup("test", 1, "band")
        self.assertEqual((result.returncode, result.stdout), (2, ""))
        self.assertIn("UCI HAR Dataset/test/X_test.txt", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_exact_magnitude_preserves_source_values_and_ties(self):
        inner = io.BytesIO()
        with ZipFile(inner, "w") as data:
            data.writestr("UCI HAR Dataset/features.txt", "1 band\n2 band\n3 other\n")
            data.writestr("UCI HAR Dataset/test/X_test.txt",
                          "0.99999999999999999999999999999 -1.00 1e0\n-0 0.0 +0\n0 NaN 1\n")
        with ZipFile(self.archive, "w") as outer:
            outer.writestr("UCI HAR Dataset.zip", inner.getvalue())
        cmd = [sys.executable, SCRIPT, self.archive, "--feature-maximum", "test"]
        first = json.loads(subprocess.check_output([*cmd, "1"]))
        self.assertEqual(first, dict(split="test", row=1, selectedColumn=2, ties=[
            dict(column=2, feature="band", value="-1.00"), dict(column=3, feature="other", value="1e0")]))
        zero = json.loads(subprocess.check_output([*cmd, "2"]))
        self.assertEqual(zero["selectedColumn"], 1)
        self.assertEqual([r["value"] for r in zero["ties"]], ["-0", "0.0", "+0"])
        invalid = subprocess.run([*cmd, "3"], capture_output=True, text=True)
        self.assertEqual((invalid.returncode, invalid.stdout), (2, ""))
        self.assertIn("Expected a finite decimal", invalid.stderr)

    def test_rounded_evidence_precision_and_half_even(self):
        cmd = [sys.executable, SCRIPT, self.archive, "--find-feature-rows", "train", "1",
               "--printed-value=-0.000", "--also-rounded"]
        for label, rows in [("3=0.00", [2]), ("3=-0.00", [2]), ("3=0.01", []),
                            ("3=0.000", []), ("3=0.005", [2])]:
            result = json.loads(subprocess.check_output([*cmd, label]))
            self.assertEqual(result["rows"], rows)
            self.assertEqual(result["alsoRounded"], [{"column": 3, "value": label[2:]}])
        for label in ("3=1e-2", "4=0", "3=NaN"):
            result = subprocess.run([*cmd, label], capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_training_range_witness(self):
        cmd = [sys.executable, SCRIPT, self.archive, "--training-range-exceptions"]
        row = json.loads(subprocess.check_output([*cmd, "1"]))["exceptions"]
        self.assertEqual([(e["column"], e["value"], e["trainingLimit"], e["trainingRow"]) for e in row],
                         [(1, "7", "0", 1), (2, "8", "4", 2), (3, "9", "2", 1)])
        self.assertTrue(all(e["direction"] == "above" for e in row))
        for invalid in ("0", "3"):
            result = subprocess.run([*cmd, invalid], capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_batch_matches_single_rows_in_request_order(self):
        cmd = [sys.executable, SCRIPT, self.archive, "--training-range-exceptions"]
        first = json.loads(subprocess.check_output([*cmd, "1"]))
        second = dict(split="test", row=2, exceptions=[])
        self.assertEqual(json.loads(subprocess.check_output([*cmd, "2", "1", "2"])), [second, first, second])
        invalid = subprocess.run([*cmd, "1", "3"], capture_output=True)
        self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))

    def test_strict_feature_changes(self):
        cmd = [sys.executable, SCRIPT, self.archive, "--feature-changes", "train", "2"]
        for threshold, rows in [("3", []), ("2.999999999999999999999999999999", [2])]:
            result = subprocess.run([*cmd, threshold], capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(result.stdout), dict(split="train", column=2, feature="Band",
                             thresholdExclusive=threshold, eligiblePairs=1, rows=rows))
        for threshold in ("-1", "NaN"):
            result = subprocess.run([*cmd, threshold], capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_exact_columns_and_decimal_text(self):
        for split, row, name, expected in [
            ("train", 2, "band", [(1, "-0.000"), (3, "5.00e-03")]),
            ("test", 1, "Band", [(2, "8")]),
            ("train", 1, "BAND", []),
        ]:
            with self.subTest(split=split, row=row, name=name):
                result = self.lookup(split, row, name)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), {
                    "split": split, "row": row, "feature": name,
                    "matches": [{"column": c, "value": v} for c, v in expected],
                })

    def test_mistyped_row_reports_expected_input(self):
        result = self.lookup("train", "x", "band")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("positive one-based row number", result.stderr)

    def test_absent_feature_still_requires_valid_row(self):
        for split, row in [("train", 0), ("train", 3), ("test", 3)]:
            with self.subTest(split=split, row=row):
                result = self.lookup(split, row, "absent")
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")

    def test_interval_at_original_precision(self):
        for lower, upper, expected in [
            ("0", "0.005", [1]), ("0.005", "4", [3]), ("4", "4.000000000000000001", [2]),
            ("0.0050000000000000001", "4", []),
        ]:
            result = subprocess.run([sys.executable, SCRIPT, self.archive, "--feature-interval",
                                     "train", "2", lower, upper], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), dict(split="train", row=2,
                             lowerInclusive=lower, upperExclusive=upper, columns=expected))

    def test_interval_query_columns(self):
        cmd = [sys.executable, SCRIPT, self.archive, "--feature-interval", "train", "2", "0", "1", "--columns"]
        result = subprocess.run([*cmd, "3", "2", "3"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["requestedColumns"], [2, 3])
        self.assertEqual(json.loads(result.stdout)["columns"], [3])
        for invalid in ("0", "4"):
            result = subprocess.run([*cmd, invalid], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, "")

    def test_interval_rejects_invalid_bounds(self):
        for lower, upper in [("5", "5"), ("6", "5"), ("NaN", "5"), ("0", "Infinity"), ("x", "2")]:
            result = subprocess.run([sys.executable, SCRIPT, self.archive, "--feature-interval",
                                     "test", "1", lower, upper], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)

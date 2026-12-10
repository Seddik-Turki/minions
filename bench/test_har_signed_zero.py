import unittest
from io import BytesIO
from pathlib import Path
from runpy import run_path
from zipfile import ZipFile


summarize = run_path(str(Path(__file__).with_name("replay-har-signed-zero.py")))["summarize"]


class FollowupTests(unittest.TestCase):
    def test_source_rows_and_signed_zero(self):
        readings = ["-0.005", "1", "+0", "0.005", "-0", "-1"]
        subjects = ["1", "2", "1", "1", "1", "1"]
        with ZipFile(BytesIO(), "w") as archive:
            archive.writestr("UCI HAR Dataset/test/subject_test.txt", "\n".join(subjects))
            archive.writestr("UCI HAR Dataset/test/X_test.txt",
                             "\n".join(" ".join([value] + ["1"] * 560) for value in readings))
            for mode, known, rows in [("signed", 3, [3, 4]), ("unsigned", 1, [1, 3, 4, 5])]:
                with self.subTest(mode=mode):
                    plan = summarize(archive, "test", plan_followup=mode, locate_cells=True)
                    request, = plan["followup"]["requests"]
                    self.assertEqual((request["participant"], request["feature"]), (1, 1))
                    self.assertEqual(request["sourceRows"], rows)
                    self.assertEqual(request["knownAtOrBelowZero"], known)
                    self.assertEqual(request["windowCount"], 5)
                    self.assertEqual(known + sum(float(readings[i - 1]) <= 0 for i in rows), 4)

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RollingWindowEvidenceTest(unittest.TestCase):
    def test_changed_keys_have_one_source_record_per_observed_month(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.csv"
            path.write_bytes(b'year,month,key\r\n2025,12,A\r\n2026,1,A\r\n'
                             b'2026,1,"B\r\nC"\r\n2026,1,"B\r\nC"\r\n2026,2,"B\r\nC"\r\n')
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "year", "--month", "month", "--key", "key", "--start", "2025-12",
                   "--months", "2", "--min-active-months", "2"]
            plain = json.loads(subprocess.check_output(cmd))
            report = json.loads(subprocess.check_output(cmd + ["--evidence"]))
            self.assertEqual(report.pop("activeMonthEvidence"), {
                "A": [{"month": "2025-12", "csvEndLine": 2}, {"month": "2026-01", "csvEndLine": 3}],
                "B\r\nC": [{"month": "2026-01", "csvEndLine": 5}, {"month": "2026-02", "csvEndLine": 9}],
            })
            self.assertEqual(report, plain)
            self.assertEqual((plain["added"], plain["removed"]), (["B\r\nC"], ["A"]))

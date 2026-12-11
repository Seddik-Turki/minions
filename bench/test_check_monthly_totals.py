import calendar
import json
import subprocess
import sys
import tempfile
import unittest
from itertools import accumulate
from pathlib import Path


class MonthlyTotalsTest(unittest.TestCase):
    def call(self, report, expected_exit, *options, raw=False):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "report.json"
            path.write_text(report if raw else json.dumps(report), encoding="utf8")
            command = Path(__file__).with_name("check-monthly-totals.py")
            result = subprocess.run([sys.executable, command, path, *options], capture_output=True, text=True)
        self.assertEqual(result.returncode, expected_exit, result.stderr)
        if expected_exit == 1:
            self.assertEqual(result.stdout, "")
            return result.stderr
        return json.loads(result.stdout)

    def test_corrects_each_report(self):
        for year in (2000, 2100):
            bounds = [0, *accumulate(calendar.monthrange(year, m)[1] for m in range(1, 13))]
            days = [(i*i + 11*i) % 23 + 2 for i in range(bounds[-1])]
            check = sum(days[1:5] if calendar.isleap(year) else days[2:4])
            monthly = [sum(days[a:b]) for a, b in zip(bounds, bounds[1:])]
            report = dict(year=year, weekly=[sum(days[i:i+7]) for i in range(len(days)-6)],
                          monthly=monthly, check=check)
            self.assertEqual(self.call(report, 0)["status"], "consistent")
            for i in range(13):
                altered = dict(report, monthly=monthly.copy())
                if i == 12:
                    altered["check"] -= 2
                    label, value = "check", check
                else:
                    altered["monthly"][i] -= 2
                    label, value = f"{year}-{i+1:02}", monthly[i]
                self.assertEqual(self.call(altered, 0), {"status": "unique", "repairs": [
                    {"report": label, "observed": value-2, "corrected": value}]})

    def test_ambiguous_and_invalid(self):
        monthly = [10 * calendar.monthrange(2013, m)[1] for m in range(1, 13)]
        report = dict(year=2013, weekly=[70]*359, monthly=monthly)
        monthly[4] += 1
        self.assertEqual([r["report"] for r in self.call(report, 3)["repairs"]],
                         ["2013-05", "2013-06"])
        monthly[1] += 1
        self.assertEqual(self.call(report, 3)["status"], "inconsistent")
        self.call(dict(report, check=True), 1)
        self.call(dict(report, weekly=[0]*360), 1)

    def test_invalid_wire_format(self):
        clean = json.dumps(dict(year=2013, weekly=[0]*359, monthly=[0]*12))
        duplicate = r'{"y\u0065ar":0,' + clean[1:]
        self.assertEqual(self.call(duplicate, 1, raw=True).strip(), "Repeated report field: year")
        nested = "[" * 100000 + "]" * 100000
        self.assertEqual(self.call(nested, 1, raw=True).strip(), "Report JSON is nested too deeply")

    def test_trusted_annual_total(self):
        monthly = [calendar.monthrange(2013, m)[1] for m in range(1, 13)]
        report = dict(year=2013, weekly=[7]*359, monthly=monthly, check=2, annual=365)
        self.assertEqual(self.call(report, 0)["status"], "consistent")
        self.assertEqual(self.call(dict(report, annual=364), 3)["status"], "inconsistent")
        self.assertEqual(self.call(dict(report, check=3), 0)["repairs"],
                         [{"report": "check", "observed": 3, "corrected": 2}])
        monthly[0] += 1
        self.assertEqual(self.call(report, 0)["repairs"],
                         [{"report": "2013-01", "observed": 32, "corrected": 31}])
        monthly[9] += 1
        self.assertEqual(self.call(report, 3), {"status": "inconsistent", "repairs": []})
        for value in (True, None, -1, 365.0):
            self.call(dict(report, annual=value), 1)

    def test_month_swap_cli(self):
        monthly = [calendar.monthrange(2013, m)[1] for m in range(1, 13)]
        report = dict(year=2013, weekly=[7]*359, monthly=monthly, check=2, annual=365)
        self.assertEqual(self.call(report, 0, "--month-swap"), {"status": "consistent", "swaps": []})
        monthly[0], monthly[1] = monthly[1], monthly[0]
        self.assertEqual(self.call(report, 0, "--month-swap"), {"status": "unique", "swaps": [[1, 2]]})
        monthly[0] += 1
        self.assertEqual(self.call(report, 3, "--month-swap"), {"status": "inconsistent", "swaps": []})
        self.call(dict(report, year=False), 1, "--month-swap")

    def test_weighted_swap_cli(self):
        n = 10**30
        report = {"monthly": [0]*11 + [n], "weighted": [12*n, 144*n, 1728*n]}
        self.assertEqual(self.call(report, 0, "--weighted-swap")["status"], "consistent")
        report["monthly"] = [n] + [0]*11
        self.assertEqual(self.call(report, 0, "--weighted-swap"), {"status": "unique", "swaps": [[1, 12]]})
        report["weighted"][2] += 1
        self.assertEqual(self.call(report, 3, "--weighted-swap")["status"], "inconsistent")
        self.call(dict(report, weighted=[True, 0, 0]), 1, "--weighted-swap")

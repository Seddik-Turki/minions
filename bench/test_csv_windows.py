import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RollingWindowEvidenceTest(unittest.TestCase):
    def test_arrival_last_seen_is_scoped_to_observed_range(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.csv"
            path.write_text("y,m,k\n2025,12,A\n2026,2,A\n2026,1,B\n2026,2,A\n")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "y", "--month", "m", "--key", "k", "--start", "2025-12",
                   "--through", "2026-02", "--arrivals"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result.pop("events"), [
                {"month": "2026-01", "key": "B", "lastSeen": None},
                {"month": "2026-02", "key": "A", "lastSeen": "2025-12"}])
            self.assertEqual((result["firstSeen"], result["returning"]), (1, 1))
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["--summary"])), result)
            self.assertEqual(subprocess.run(cmd + ["--absent-months", "1"], capture_output=True).returncode, 2)

    def test_arrival_cites_first_qualifying_record_end_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.csv"
            path.write_bytes(b'y,m,k,ok\r\n2025,12,"A\r\nB",\r\n2026,2,"A\r\nB",1\r\n'
                             b'2026,1,C,1\r\n2025,12,"A\r\nB",1\r\n2026,2,"A\r\nB",2\r\n')
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "y", "--month", "m", "--key", "k", "--require-nonblank", "ok",
                   "--start", "2025-12", "--through", "2026-02", "--arrivals", "--evidence"]
            events = json.loads(subprocess.check_output(cmd))["events"]
            self.assertEqual([(e["key"], e["csvEndLine"], e["lastSeenCsvEndLine"]) for e in events],
                             [("C", 6, None), ("A\r\nB", 5, 8)])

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

    def test_observed_month_with_no_qualifying_rows_is_distinct_from_missing_month(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "flights.csv"
            path.write_text("year,month,dest,dep\n2026,1,A, \n2026,2,B,\n2026,2,B,0\n", encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "year", "--month", "month", "--key", "dest", "--months", "1",
                   "--require-nonblank", "dep", "--evidence", "--start"]
            report = json.loads(subprocess.check_output(cmd + ["2026-01"]))
            self.assertEqual((report["oldDistinct"], report["added"], report["requiredNonblank"]), (0, ["B"], "dep"))
            self.assertEqual(report["activeMonthEvidence"]["B"], [{"month": "2026-02", "csvEndLine": 4}])
            missing = subprocess.run(cmd + ["2026-02"], capture_output=True, text=True)
            self.assertEqual((missing.returncode, missing.stdout), (1, ""))
            self.assertIn("2026-03", missing.stderr)

    def test_composite_keys_preserve_component_boundaries_in_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairs.csv"
            path.write_text("year,m,left,right\n2026,1,A-B,C\n2026,2,A,B-C\n", encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "year", "--month", "m", "--key", "left", "--key", "right",
                   "--start", "2026-01", "--months", "1", "--evidence"]
            report = json.loads(subprocess.check_output(cmd))
            self.assertEqual(report["keyColumns"], ["left", "right"])
            self.assertEqual(report["added"], [["A", "B-C"]])
            self.assertEqual(report["removed"], [["A-B", "C"]])
            self.assertEqual(report["activeMonthEvidence"], [
                {"key": ["A", "B-C"], "months": [{"month": "2026-02", "csvEndLine": 3}]},
                {"key": ["A-B", "C"], "months": [{"month": "2026-01", "csvEndLine": 2}]}])

    def test_project_only_after_intersecting_complete_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "alerts.csv"
            path.write_text("y,m,node,tag\n2026,1,A,X\n2026,1,A,Y\n2026,1,B,P\n"
                            "2026,2,A,X\n2026,2,A,Y\n2026,2,B,Q\n", encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "y", "--month", "m", "--key", "tag", "--key", "node",
                   "--start", "2026-01", "--months", "1"]
            groups = json.loads(subprocess.check_output(cmd + ["--member-changes-by", "node"]))
            self.assertEqual(groups["windowMonths"], 1)
            self.assertEqual(groups["continuingGroups"], 2)
            self.assertEqual(groups["memberColumns"], ["tag"])
            self.assertEqual(groups["changedGroups"], [
                {"group": "B", "oldCount": 1, "newCount": 1, "removed": [["P"]], "added": [["Q"]]}])
            for column, expected in (("node", 1), ("tag", 2)):
                report = json.loads(subprocess.check_output(cmd + ["--summary", "--count-continuing-by", column]))
                self.assertEqual(report["continuingCount"], 2)
                self.assertEqual(report["continuingDistinct"], {"column": column, "count": expected})
            for args in (["--count-continuing-by", "node"], ["--summary", "--count-continuing-by", "m"]):
                failed = subprocess.run(cmd + args, capture_output=True, text=True)
                self.assertEqual((failed.returncode, failed.stdout), (1, ""))
                self.assertIn("--count-continuing-by", failed.stderr)

    def test_group_option_diagnostics_identify_the_missing_argument(self):
        cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), "unused.csv",
               "--year", "y", "--month", "m", "--start", "2026-01", "--months", "1", "--key", "site"]
        cases = [
            (["--member-changes-by", "site"], "at least two --key columns"),
            (["--key", "node", "--member-changes-by", "area"], "column 'area' must be selected with --key"),
            (["--count-continuing-by", "site"], "--count-continuing-by requires --summary"),
            (["--summary", "--count-continuing-by", "area"], "column 'area' must be selected with --key"),
        ]
        for options, diagnostic in cases:
            with self.subTest(options=options):
                result = subprocess.run(cmd + options, capture_output=True, text=True)
                self.assertEqual((result.returncode, result.stdout), (1, ""))
                self.assertIn(diagnostic, result.stderr)

    def test_alert_cutoff_deadline_and_late_return(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.csv"
            path.write_text("y,m,k\n2025,11,A\n2025,11,A\n2025,11,B\n2025,12,C\n"
                            "2026,1,A\n2026,2,B\n", encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "y", "--month", "m", "--key", "k", "--start", "2025-11",
                   "--absent-months", "1", "--followup-months", "1", "--through"]
            jan = json.loads(subprocess.check_output(cmd + ["2026-01"]))
            self.assertEqual((jan["alerts"], jan["returned"], jan["expired"], jan["unresolved"]), (3, 1, 1, 1))
            self.assertEqual([(e["key"], e["alert"], e["deadline"], e["nextActive"], e["outcome"])
                              for e in jan["events"]], [
                ("A", "2025-12", "2026-01", "2026-01", "returned"),
                ("B", "2025-12", "2026-01", None, "expired"),
                ("C", "2026-01", "2026-02", None, "unresolved")])
            summary = json.loads(subprocess.check_output(cmd + ["2026-01", "--summary"]))
            self.assertEqual(summary, {k: v for k, v in jan.items() if k != "events"})
            feb = json.loads(subprocess.check_output(cmd + ["2026-02"]))
            later = next(e for e in feb["events"] if e["key"] == "B")
            self.assertEqual((later["nextActive"], later["outcome"]), ("2026-02", "expired"))
            missing = subprocess.run(cmd + ["2026-03"], capture_output=True, text=True)
            self.assertEqual((missing.returncode, missing.stdout), (1, ""))
            self.assertIn("2026-03", missing.stderr)

    def test_distinct_alert_keys_across_repeated_and_different_outcomes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nodes.csv"
            rows = ["y,m,site,node"]
            for month in range(1, 7):
                rows.append(f"2026,{month},A,steady")
                if month in (1, 3, 5):
                    rows.append(f"2026,{month},A,n")
                if month == 1:
                    rows.append(f"2026,{month},B,n")
            path.write_text("\n".join(rows), encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-csv-windows.py"), path,
                   "--year", "y", "--month", "m", "--key", "site", "--key", "node",
                   "--start", "2026-01", "--absent-months", "1", "--followup-months", "1",
                   "--summary", "--count-alert-keys", "--through"]
            result = json.loads(subprocess.check_output(cmd + ["2026-06"]))
            self.assertEqual(result["alerts"], 4)
            self.assertEqual(result["returned"], 2)
            self.assertEqual(result["distinctKeys"], {"any": 2, "returned": 1, "expired": 1, "unresolved": 1})
            empty = json.loads(subprocess.check_output(cmd + ["2026-01"]))
            self.assertEqual(empty["distinctKeys"], dict.fromkeys(result["distinctKeys"], 0))

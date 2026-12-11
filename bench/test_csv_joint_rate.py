import io
from pathlib import Path
import runpy
import unittest

checker = runpy.run_path(str(Path(__file__).with_name("check-csv-joint-rate.py")))
audit = checker["audit"]


class JointRateTests(unittest.TestCase):
    def test_export_group_roster(self):
        export = checker["export_group_roster"]
        data = 'carrier,month\n"two,parts",02\nA,2\n"two,parts",02\n'
        self.assertEqual(export(io.StringIO(data), ["month", "carrier"]),
                         [(("02", "two,parts"), 2), (("2", "A"), 1)])
        self.assertEqual(export(io.StringIO("g\n\n"), ["g"]), [(("",), 1)])
        self.assertEqual(export(io.StringIO("g\n"), ["g"]), [])
        for data, keys in [("g\n", []), ("g\n", ["g", "g"]), ("g,g\n", ["g"]),
                           ("a,b\nx\n", ["a"]), ("a,b\n", ["c"])]:
            with self.subTest(data=data, keys=keys), self.assertRaises(ValueError):
                export(io.StringIO(data), keys)

    def test_missing_and_exact_boundary(self):
        csv = "g,a,b\nx,0.10,2\nx,,1\ny,0,\ny,,2\n"
        result = audit(io.StringIO(csv), [("a", ".1"), ("b", "2")], 50, ["g"])
        self.assertEqual((result["confirmedYes"], result["confirmedNo"], result["unknown"]), (1, 2, 1))
        self.assertEqual(result["verdict"], "unresolved")
        self.assertEqual([g["verdict"] for g in result["groups"]], ["pass", "unresolved"])

    def test_bad_evidence_after_settled_field(self):
        for value in ["NaN", "Infinity", "bad"]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Line 2, column 'b'"):
                audit(io.StringIO("a,b\n0," + value), [("a","1"), ("b","1")], 50, [])

    def test_empty_and_missing_column(self):
        self.assertEqual(audit(io.StringIO("a\n"), [("a","1")], 0, [])["verdict"], "empty")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            audit(io.StringIO("a,a\n"), [("a","1")], 0, [])


    def test_followup_questions(self):
        data = "group,score\nx,1\nx,1\ny,0\ny,\ny,\ny,\n"
        def plan(group_by, pct):
            report = audit(io.StringIO(data), [("score", "1")], pct, group_by)
            return checker["followup_plan"](report)["questions"]

        self.assertEqual(plan(["group"], 50), [
            {"key": ("y",), "unknown": 3, "yesToPass": 2, "noToFail": 2}])
        self.assertEqual(plan([], 50), [
            {"key": [], "unknown": 3, "yesToPass": 1, "noToFail": 3}])
        self.assertEqual(plan([], 0), [])

    def test_batch_cap_stops_at_earliest_possible_verdict(self):
        plan = checker["followup_plan"]
        for rows in range(1, 9):
            for required in range(1, rows + 1):
                group = {"verdict": "unresolved", "unknown": rows, "required": required,
                         "confirmedYes": 0, "upper": rows}
                for cap in (1, 3, 16):
                    width = plan(group, cap)["questions"][0]["nextBatchRows"]
                    earliest = min(required, rows - required + 1)
                    self.assertEqual(width, min(cap, earliest))
        self.assertEqual(plan({"verdict": "pass"}, 1)["questions"], [])
        with self.assertRaises(ValueError):
            plan({"verdict": "pass"}, 0)

    def test_fractional_target(self):
        data = "a\n" + "1\n" * 999 + "0\n"
        for pct, required, verdict in [("99.9", 999, "pass"), ("99.9000", 999, "pass"),
                                       ("99.91", 1000, "fail"), ("0.01", 1, "pass")]:
            with self.subTest(pct=pct):
                result = audit(io.StringIO(data), [("a", "1")], pct, [])
                self.assertEqual((result["required"], result["verdict"]), (required, verdict))
        for pct in ("99.90000000000000000000000000001", "1e-1000000", "100.01", "NaN"):
            with self.subTest(pct=pct), self.assertRaises(ValueError):
                audit(io.StringIO(data), [("a", "1")], pct, [])

    def test_inclusive_ranges_and_upper_only(self):
        def run(low, high):
            return audit(io.StringIO("a,b\n1,\n2,0\n3,-1\n4,1\n"), low, 50, [], at_most=high)

        ranged = run([("a", "1")], [("a", "3"), ("b", "0")])
        self.assertEqual((ranged["confirmedYes"], ranged["confirmedNo"], ranged["unknown"]), (2, 1, 1))
        self.assertEqual(run([], [("a", "1")])["confirmedYes"], 1)
        self.assertEqual(run([("a", "2")], [("a", "2")])["confirmedYes"], 1)
        with self.assertRaisesRegex(ValueError, "Lower cutoff exceeds"):
            run([("a", "3")], [("a", "2")])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            run([], [("a", "2"), ("a", "3")])

    def test_partial_roster(self):
        def partial(data, expected, groups=()):
            return audit(io.StringIO(data), [("a", "1")], 50, groups, expected_rows=expected)

        report = partial('a\n1\n""\n0\n', 5)
        self.assertEqual((report["receivedRows"], report["missingRows"], report["unknown"]), (3, 2, 3))
        self.assertEqual(checker["followup_plan"](report)["questions"][0]["yesToPass"], 2)
        self.assertEqual(partial("a\n", 4)["verdict"], "unresolved")
        self.assertEqual(partial("a\n", 0)["verdict"], "empty")
        for data, expected, groups in [("a\n1\n", 0, []), ("a\n", -1, []), ("a\n", 2, ["a"])]:
            with self.subTest(expected=expected, groups=groups), self.assertRaises(ValueError):
                partial(data, expected, groups)

    def test_group_roster(self):
        def run(roster, **options):
            return audit(io.StringIO("id,g,a\n1,A,1\n2,A,0\n"), [("a","1")], 80, ["g"],
                         expected_groups=roster, **options)

        roster = [[["A"], 2], [["B"], 3], [["C"], 0]]
        result = run(roster, review_id="id", bind_review=True)
        self.assertEqual((result["receivedRows"], result["missingRows"]), (2, 3))
        self.assertEqual([(g["rows"], g["unknown"], g["verdict"]) for g in result["groups"]],
                         [(2, 0, "fail"), (3, 3, "unresolved"), (0, 0, "empty")])
        self.assertEqual(result["reviewSha256"], run(roster[::-1], review_id="id", bind_review=True)["reviewSha256"])
        self.assertNotEqual(result["reviewSha256"], run(roster[:1], review_id="id", bind_review=True)["reviewSha256"])
        for invalid in ([], roster * 2, [[["A"], 1]], [[["A"], True]], [[["A","B"], 2]]):
            with self.subTest(roster=invalid), self.assertRaises(ValueError):
                run(invalid)

    def test_followup_separates_absent_and_received_unknown(self):
        report = audit(io.StringIO("g,a\nA,\nA,1\n"), [("a","1")], 75, ["g"],
                       expected_groups=[[["A"], 4], [["B"], 1], [["C"], 0]])
        self.assertEqual([(g["receivedRows"], g["missingRows"]) for g in report["groups"]],
                         [(2, 2), (0, 1), (0, 0)])
        questions = checker["followup_plan"](report)["questions"]
        self.assertEqual([(q["key"], q["missingRows"], q["receivedUnknownRows"]) for q in questions],
                         [(("A",), 2, 1), (("B",), 1, 0)])

    def test_worker_batch(self):
        data = "id,g,a\n1,A,\n2,B,\n3,A,\n4,A,\n5,C,1\n"
        roster = [[["A"], 3], [["B"], 1], [["C"], 1], [["D"], 1]]
        def run(width, replies=None):
            return audit(io.StringIO(data), [("a","1")], 50, ["g"], review_id="id",
                         worker_batch=width, expected_groups=roster, field_replies=replies)
        self.assertEqual(run(3)["batches"], [
            {"key": ("A",), "packet": [2, 2, ["1","3","4"]], "missingRows": 0},
            {"key": ("B",), "packet": ["2"], "missingRows": 0},
            {"key": ("D",), "packet": [], "missingRows": 1}])
        self.assertEqual(run(2)["batches"][0]["packet"], ["1","3"])
        self.assertEqual(run(2, [["1","a",True]])["batches"][0]["packet"], [1,2,["3","4"]])

    def test_signed_zero_requires_explicit_rounding_contract(self):
        def run(signed, low=(), high=()):
            return audit(io.StringIO("id,v,r\na,-0.00,0.005\nb,0.00,0.005\nc,,0.005\n"),
                         low, 50, [], at_most=high, error_columns=[("v","r")],
                         signed_zero=signed, review_id="id", bind_review=True)
        high = [("v","0")]
        unsigned = run([], high=high)
        signed = run(["v"], high=high)
        self.assertEqual(unsigned["unknown"], 3)
        self.assertEqual([r["id"] for r in signed["reviewRows"]], ["b","c"])
        self.assertEqual([r["id"] for r in run(["v"], low=high)["reviewRows"]], ["a","c"])
        self.assertEqual(run(["v"], low=high, high=high)["unknown"], 3)
        self.assertNotEqual(unsigned["reviewSha256"], signed["reviewSha256"])
        for fields in (["v","v"], ["r"]):
            with self.assertRaises(ValueError):
                run(fields, high=high)

    def test_single_column_blank_records(self):
        for newline in ("\n", "\r\n"):
            for empty in ("", '""'):
                data = newline.join(["a", "1", empty, empty, "0", ""])
                report = audit(io.StringIO(data), [("a", "1")], 50, [], expected_rows=4)
                self.assertEqual((report["receivedRows"], report["missingRows"]), (4, 0))
                self.assertEqual((report["unknown"], report["required"], report["verdict"]), (2, 2, "unresolved"))
                self.assertEqual(checker["followup_plan"](report)["questions"][0]["yesToPass"], 1)
        multi = audit(io.StringIO("a,b\n1,x\n\n0,x\n"), [("a", "1")], 50, [])
        self.assertEqual(multi["rows"], 2)

    def test_strict_width_refuses_to_drop_blank_records(self):
        for newline in ("\n", "\r\n"):
            stream = lambda rows: io.StringIO(newline.join(rows) + newline)
            for read in (lambda f: audit(f, [("a", "1")], 50, [], strict_width=True),
                         lambda f: checker["export_group_roster"](f, ["a"], strict_width=True)):
                with self.assertRaises(ValueError):
                    read(stream(["a,b", "1,x", "", "0,x"]))
                read(stream(["a,b", "1,x", ",", "0,x"]))
                read(stream(["a,b", '1,"first', '', 'last"']))
            result = audit(stream(["a", "1", "", "", "0"]), [("a", "1")], 50, [], strict_width=True)
            self.assertEqual((result["rows"], result["unknown"], result["verdict"]), (4, 2, "unresolved"))

    def test_error_intervals(self):
        data = "v,e\n5,0\n4,1\n6,1\n8,0.999999999999999999999999999999\n5,\n,2\n"
        report = audit(io.StringIO(data), [("v","5")], 50, [], at_most=[("v","7")], error_columns=[("v","e")])
        self.assertEqual((report["confirmedYes"], report["confirmedNo"], report["unknown"]), (2, 1, 3))
        for data in ("v,e\n,-1\n", "v,e\n0,NaN\n"):
            with self.assertRaisesRegex(ValueError, "[Ll]ine 2"):
                audit(io.StringIO(data), [("v","5")], 50, [], error_columns=[("v","e")])
        with self.assertRaisesRegex(ValueError, "cutoff field"):
            audit(io.StringIO("v,e\n"), [("v","5")], 50, [], error_columns=[("bad","e")])

    def test_decision_rows_after_replies(self):
        data = "id,g,v\n1,A,1\n2,B,\n3,A,\n4,B,\n"
        def run(groups, **kwargs):
            return audit(io.StringIO(data), [("v", "1")], 50, groups, review_id="id", **kwargs)

        full = run(["g"], bind_review=True)
        filtered = run(["g"], bind_review=True, decision_rows=True)
        self.assertEqual(filtered["reviewSha256"], full["reviewSha256"])
        self.assertEqual([row["id"] for row in full["reviewRows"]], ["2", "3", "4"])
        self.assertEqual([row["id"] for row in filtered["reviewRows"]], ["2", "4"])
        for groups in ([], ["g"]):
            settled = run(groups, field_replies=[["2", "v", True]], decision_rows=True)
            self.assertEqual(settled["reviewRows"], [])

    def test_review_ids(self):
        data = "id,x,y\n01,,1\n1,,0\n3,,\n"
        def run(text):
            return audit(io.StringIO(text), [("x","1"), ("y","1")], 50, [],
                         review_id="id", expected_rows=4)
        report = run(data)
        expected = [{"id":"01", "fields":["x"]}, {"id":"3", "fields":["x","y"]}]
        self.assertEqual(report["reviewRows"], expected)
        self.assertEqual(checker["followup_plan"](report)["reviewRows"], expected)
        self.assertEqual(report["unknown"], 3)
        for extra in ("1,1,1\n", ",1,1\n"):
            with self.assertRaisesRegex(ValueError, "Empty or repeated review ID"):
                run(data + extra)

    def test_partial_field_replies(self):
        def run(entries):
            return audit(io.StringIO("id,a,b\nx,,\ny,,\nz,0,\n"), [("a","1"),("b","1")], 50, [],
                         review_id="id", field_replies=entries)
        entries = [["x","b",True], ["y","a",False]]
        result = run(entries + entries)
        self.assertEqual(result["reviewRows"], [{"id":"x","fields":["a"]}])
        self.assertEqual(result["confirmedNo"], 2)
        complete = run([["x","a",True]] + entries[::-1])
        self.assertEqual((complete["confirmedYes"], complete["unknown"]), (1, 0))
        for extra in (["y","a",True], ["z","b",True], ["x","c",False], ["foreign","b",True], ["x","a",1]):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                run(entries + [extra])

    def test_bound_field_replies(self):
        def run(text="id,v\na,\n", cutoff="1", replies=None):
            return audit(io.StringIO(text), [("v",cutoff)], 50, [],
                         review_id="id", bind_review=True, field_replies=replies)
        tag = run()["reviewSha256"]
        packet = {"reviewSha256":tag, "replies":[["a","v",True]]}
        self.assertEqual(run(replies=packet)["confirmedYes"], 1)
        self.assertEqual(checker["followup_plan"](run())["reviewSha256"], tag)
        for text, cutoff in [("id,v\na,\n","2"), ("id,v\na,\nb,2\n","1")]:
            with self.assertRaisesRegex(ValueError, "digest differs"):
                run(text, cutoff, packet)
        with self.assertRaisesRegex(ValueError, "bound reply"):
            run(replies=packet["replies"])

    def test_passing_group_targets(self):
        data = "m,d,v\nA,1,1\nA,2,\nA,2,\nA,3,0\nB,1,1\n"
        report = audit(io.StringIO(data), [("v", "1")], 100, ["m", "d"])
        a, b = checker["passing_group_targets"](report, 2, 2)
        self.assertEqual((a["key"], a["verdict"], a["minimumYesRows"], a["minimumNoRows"]),
                         (("A",), "unresolved", 2, 1))
        self.assertEqual((b["key"], b["verdict"]), (("B",), "fail"))
        for required, verdict in [(0, "pass"), (1, "fail")]:
            target, = checker["passing_group_targets"]({"groups": []}, required, 1)
            self.assertEqual(target["verdict"], verdict)

    def test_group_target_plan_ties(self):
        data = "m,d,v\nM,c,\nM,b,\nM,a,\n"
        report = audit(io.StringIO(data), [("v", "1")], 100, ["m", "d"])
        target, = checker["passing_group_targets"](report, 1, 2, include_plan=True)
        rows = [{"key": ("M", day), "rows": 1} for day in "abc"]
        self.assertEqual(target.pop("passPlan"), rows[:1])
        self.assertEqual(target.pop("failPlan"), rows)
        self.assertEqual([target], checker["passing_group_targets"](report, 1, 2))

    def test_group_targets_only_cli(self):
        import json
        import subprocess
        import sys
        import tempfile

        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "audit.csv"
            source.write_text("id,day,value\na,1,\nb,2,1\n", encoding="utf-8")
            command = [sys.executable, str(Path(__file__).with_name("check-csv-joint-rate.py")),
                       str(source), "--at-most", "value", "1", "--percent", "100",
                       "--group-by", "day", "--review-id", "id", "--bind-review"]
            flags = ["--min-passing-groups", "2", "--group-target-plan"]
            full = json.loads(subprocess.check_output(command + flags))
            compact = json.loads(subprocess.check_output(command + flags + ["--group-targets-only"]))
            self.assertEqual(compact, {key: full[key] for key in ("groupTargets", "reviewSha256")})
            missing = subprocess.run(command + ["--group-targets-only"], capture_output=True)
            self.assertEqual((missing.returncode, missing.stdout), (2, b""))

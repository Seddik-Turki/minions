"""Offline CLI checks for ranking redacted event exports."""
from itertools import product
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class EventLookupTest(unittest.TestCase):
    def test_wording_cache_refreshes_hits_and_counts_evicted_repeats(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts"
            header = b"A 1 date X time X RAS KERNEL INFO "
            short = b"B 2 date Y time RAS KERNEL FATAL "
            path.write_bytes(b"skipped\n" + header + b"x y\r\n" + short + b"b\n" +
                             short + b"x y\n" + header + b"c\n" + short + b"b\n")
            cmd = [sys.executable, script, path, "--wording-cache", "2", "--after-row", "1"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result, dict(capacity=2, afterRow=1, inputRows=6, taggedRows=5,
                                          distinctBodies=3, hits=1, reviews=4, repeatReviews=1))
            for suffix in (["--after-row", "7"], ["--after-row", "0"]):
                run = subprocess.run(cmd + suffix, capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (2, b""))

    def test_distinct_node_examples_reassign_and_keep_unavoidable_repeats(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts"
            path.write_bytes(b"A 0 date X first\r\nA 1 date Y alternate\nB 2 date X only\n"
                             b"C 3 date X shared\nD 4 date NULL missing\n- 5 date Z ignored")
            cmd = [sys.executable, script, path, "--distinct-node-examples"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result["distinctNodes"], 2)
            self.assertEqual([(r["tag"], r["count"], r["line"], r["node"]) for r in result["examples"]],
                             [("A", 2, 2, "Y"), ("B", 1, 3, "X"), ("C", 1, 4, "X"), ("D", 1, 5, None)])
            for r in result["examples"]:
                self.assertEqual(r["text"], path.read_text().splitlines()[r["line"]-1])
            path.write_bytes(b"malformed")
            run = subprocess.run(cmd, capture_output=True)
            self.assertEqual((run.returncode, run.stdout), (2, b""))

    def test_repeat_lookup_distinguishes_witness_from_missing_coverage(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts"
            cmd = [sys.executable, str(script), str(path), "--repeat-for-row", "1"]
            prefix = "A 100 date X\nA 100 date X\nA 101 date Y\nB 101 date X\n"
            for tail, status in [("- 160 date X", "incomplete_window"), ("- 161 date X", "no_repeat"),
                                 ("A 160 date X", "matched")]:
                path.write_text(prefix + tail)
                result = json.loads(subprocess.check_output(cmd))
                self.assertEqual(result["sameNode"], {"status": "matched", "row": 4, "epoch": 101, "elapsedSeconds": 1})
                self.assertEqual(result["sameNodeAndTag"]["status"], status)
                if status == "matched":
                    self.assertEqual(result["sameNodeAndTag"]["row"], 5)
                    self.assertEqual(result["sameNodeAndTag"]["elapsedSeconds"], 60)

    def test_capture_coverage_on_local_export(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "redacted.log"
            cmd = [sys.executable, str(script), str(path), "--capture-context-coverage"]
            path.write_bytes(b"A 100 date X\r\nA 160 date X\n-\t220 date Y")
            counts = json.loads(subprocess.check_output(cmd))["sameNodeRepeatWithin60Seconds"]
            self.assertEqual(counts, dict(knownNodeAlerts=2, withinNextThreeRows=1, laterInCapture=0,
                                          laterCapture=0, noRepeatThroughDeadline=0, noRepeatBeforeCaptureEnd=1))
            path.write_bytes(b"A 100 date X\nB 101 date X\nA 160 date X\n- 221 date Y")
            report = json.loads(subprocess.check_output(cmd))
            self.assertEqual(report["sameNodeRepeatWithin60Seconds"]["withinNextThreeRows"], 2)
            self.assertEqual(report["sameNodeAndTagRepeatWithin60Seconds"]["withinNextThreeRows"], 1)
            self.assertEqual(report["sameNodeAndTagRepeatWithin60Seconds"]["noRepeatThroughDeadline"], 2)
            for bad in (b"A 100 date X\n- 99 date Y", b"A 100 date X\ninvalid"):
                path.write_bytes(bad)
                run = subprocess.run(cmd, capture_output=True)
                self.assertEqual(run.returncode, 2)
                self.assertFalse(run.stdout)
                self.assertIn(b"row 2", run.stderr)

    def test_threshold_periods_on_local_export(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts.log"
            path.write_text("A 0 date X\nA 1 date X\nA 59 date Y\nB 60 date NULL\n- 61 date Z\n")
            cmd = [sys.executable, str(script), str(path), "--minute-alert-threshold", "2", "--evaluation-step", "4"]
            report = json.loads(subprocess.check_output(cmd))
            self.assertEqual(report["coverage"], {"inputRows": 5, "taggedRows": 4, "missingNodeRows": 1})
            self.assertEqual(report["periods"], [{"firstEnd": 59, "lastEnd": 60}])
            self.assertEqual(report["polling"], {"stepSeconds": 4, "epochAlignedPeriodsSeen": 1,
                                                "phaseCountsByPeriodsSeen": {"0": 2, "1": 2}})
            for last in ("- 58 date Z", "bad row"):
                path.write_text("A 59 date X\n" + last + "\n")
                run = subprocess.run(cmd, capture_output=True, text=True)
                self.assertEqual(run.returncode, 2)
                self.assertEqual(run.stdout, "")
                self.assertIn("row 2", run.stderr)

    def test_recorded_polling_with_skips_duplicates_and_boundaries(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            alerts = Path(folder) / "alerts"
            alerts.write_text("A 0 date X\nA 100 date X\nA 200 date X\n")
            times = Path(folder) / "polls"
            times.write_text("59\n59\n60\n99\n160\n200\n205\n")
            cmd = [sys.executable, str(script), str(alerts), "--minute-alert-threshold", "1",
                   "--evaluation-times", str(times)]
            report = json.loads(subprocess.check_output(cmd))
            self.assertEqual(report["recordedPolling"], {"rows": 7, "distinctEvaluationSeconds": 6,
                             "qualifyingEvaluationSeconds": 3, "periodsSeen": 2, "periodsWithoutEvaluation": 1})
            self.assertEqual([p.get("firstEvaluationDelaySeconds") for p in report["periods"]], [59, None, 0])
            for text in ("2\n1\n", "2\n1.5\n", "2\n\n"):
                times.write_text(text)
                result = subprocess.run(cmd, capture_output=True, text=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertIn("row 2", result.stderr)
            times.write_text("")
            self.assertEqual(json.loads(subprocess.check_output(cmd))["recordedPolling"]["periodsWithoutEvaluation"], 3)

    def test_rolling_bounds_against_missing_id_assignments(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts"
            path.write_text("A 0 date X\nA 58 date NULL\nB 58 date -\nA 65 date X\n")
            result = json.loads(subprocess.check_output([sys.executable, str(script), str(path),
                                "--minute-alert-threshold", "2", "--missing-node-bounds"]))
        assignments = []
        for first, second in product(("X", "Y", "Z"), repeat=2):
            rows = [(0, "X"), (58, first), (58, second), (65, "X")]
            assignments.append({t for t in range(125)
                                if len({node for epoch, node in rows if t - 59 <= epoch <= t}) >= 2})
        def ends(periods):
            return {t for p in periods for t in range(p["firstEnd"], p["lastEnd"] + 1)}
        lower = set.intersection(*assignments)
        upper = set.union(*assignments)
        self.assertEqual(ends(result["periods"]), lower)
        self.assertEqual(ends(result["missingNodeBounds"]["upperPeriods"]), upper)
        self.assertEqual(result["missingNodeBounds"]["additionalPossibleWindows"], len(upper - lower))

    def test_required_duration_resets_across_one_second_gap(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            alerts = Path(folder) / "alerts"
            alerts.write_text("A 0 date X\nA 60 date NULL\nA 61 date Y\n")
            times = Path(folder) / "times"
            times.write_text("59\n61\n120\n")
            cmd = [sys.executable, str(script), str(alerts), "--minute-alert-threshold", "1",
                   "--evaluation-times", str(times), "--missing-node-bounds", "--consecutive-seconds"]
            report = json.loads(subprocess.check_output(cmd + ["60"]))
            self.assertEqual([p["firstEnd"] for p in report["periods"]], [59, 120])
            self.assertEqual(report["recordedPolling"]["qualifyingEvaluationSeconds"], 2)
            self.assertEqual(report["missingNodeBounds"]["upperPeriods"], [{"firstEnd": 59, "lastEnd": 120}])
            self.assertEqual(report["missingNodeBounds"]["additionalPossibleWindows"], 60)
            longer = json.loads(subprocess.check_output(cmd + ["61"]))
            self.assertEqual(longer["qualifyingWindows"], 0)
            self.assertEqual(longer["missingNodeBounds"]["upperQualifyingWindows"], 61)
            invalid = subprocess.run(cmd + ["0"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))

    def test_missing_node_coverage(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "alerts.log"
            source.write_bytes(b"- 0 date X\nA 1 date NULL\nB 1 date -\nA 2 date X\nB 2 date NULL\nC 2 date X\n")
            report = json.loads(subprocess.check_output([sys.executable, str(script), str(source), "--tag-cooccurrence"]))
        self.assertEqual(report["coverage"], {
            "inputRows": 6, "taggedRows": 5, "missingNodeRows": 3,
            "secondsWithMissingNode": 2, "secondsWithOnlyMissingNodes": 1})
        self.assertEqual(report["seconds"], 1)
        self.assertEqual(report["mixedNodeSecondsWithAdjacentAlerts"], 1)
        self.assertEqual(report["mixedNodeSecondsWithAdjacentArchiveRows"], 0)

    def test_bounds_against_all_missing_node_assignments(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        rows = []
        lower = upper = 0
        tags_and_nodes = list(product("AB", ("X", "Y", "NULL")))
        for second, events in enumerate(product(tags_and_nodes, repeat=3)):
            rows.extend(f"{tag} {second} date {node}" for tag, node in events)
            missing = sum(node == "NULL" for _, node in events)
            outcomes = []
            for assignment in product("XYZUV", repeat=missing):
                replacements = iter(assignment)
                grouped = {}
                for tag, node in events:
                    key = next(replacements) if node == "NULL" else node
                    grouped.setdefault(key, set()).add(tag)
                outcomes.append(any(len(tags) > 1 for tags in grouped.values()))
            lower += all(outcomes)
            upper += any(outcomes)
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "alerts.log"
            source.write_text("\n".join(rows), encoding="ascii")
            report = json.loads(subprocess.check_output([sys.executable, str(script), str(source), "--tag-cooccurrence"]))
        self.assertEqual(report["secondsWithMixedNodeBounds"], {"minimum": lower, "maximum": upper})

    def test_levels_in_a_redacted_export(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "events.csv"
            source.write_text("EventId,LineId,Level\nE,10,FATAL\nF,11,INFO\nE,20,\nE,30,FATAL\n", encoding="utf8")
            command = [sys.executable, str(script), str(source), "--by-level", "--event-id"]
            report = json.loads(subprocess.check_output(command + ["E"]))
            self.assertEqual(report["levels"], [
                {"level": "FATAL", "matches": 2, "firstLineId": "10", "lastLineId": "30"},
                {"level": None, "matches": 1, "firstLineId": "20", "lastLineId": "20"}])
            self.assertNotIn("examples", report)
            self.assertEqual(json.loads(subprocess.check_output(command + ["absent"]))["levels"], [])

    def test_id_only_export_supports_counts_and_ties(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "events.csv"
            command = [sys.executable, str(script), str(source)]
            source.write_text("EventId\nE2\nE1\nE3\nE1\n", encoding="utf-8-sig")
            report = json.loads(subprocess.check_output(command + ["--top-events", "2"]))
            self.assertEqual(report["events"], [{"eventId": "E1", "matches": 2}, {"eventId": "E2", "matches": 1}])
            self.assertEqual((report["records"], report["distinctEvents"], report["omittedAtCutoff"]), (4, 3, 1))
            lookup = subprocess.run(command + ["--event-id", "E1"], capture_output=True)
            self.assertEqual(lookup.returncode, 2)
            self.assertIn(b"LineId", lookup.stderr)
            self.assertEqual(lookup.stdout, b"")


if __name__ == "__main__":
    unittest.main()

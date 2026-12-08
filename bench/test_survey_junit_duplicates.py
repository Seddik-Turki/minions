"""Offline regression checks for JUnit diagnostic projection in survey-junit-duplicates.py."""
import hashlib
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

SCRIPT = Path(__file__).with_name("survey-junit-duplicates.py")
failure_rows = runpy.run_path(str(SCRIPT))["failure_rows"]

REPORT = """<testsuite name="S">
  <testcase classname="Foo" name="bar">
    <flakyFailure message="boom" type="java.lang.AssertionError"><stackTrace>at Foo.bar(Foo.java:1)</stackTrace><system-out>LOGLINE</system-out><system-err>ERR</system-err></flakyFailure>
  </testcase>
  <testcase classname="Foo" name="baz"><failure message="m" type="t">line one
at Foo.baz(Foo.java:2)</failure></testcase>
  <testcase classname="Foo" name="bar"><error message="e">plain &amp; escaped</error></testcase>
</testsuite>"""


def run(*args, report):
    return subprocess.run([sys.executable, str(SCRIPT), "--report", str(report), *args],
                          capture_output=True, check=True).stdout


class SharedBodiesTest(unittest.TestCase):
    def test_both_report_digests_guard_comparison(self):
        with tempfile.TemporaryDirectory() as folder:
            before, after = Path(folder, "before.xml"), Path(folder, "after.xml")
            before.write_bytes(REPORT.encode())
            after.write_bytes(REPORT.replace("boom", "timeout").encode())
            pin = hashlib.sha256(before.read_bytes()).hexdigest()
            other = hashlib.sha256(after.read_bytes()).hexdigest()
            args = ["--compare-bodies", str(after), "--by-case"]
            self.assertEqual(run(*args, report=before), run(*args, "--expect-report-sha256", pin,
                             "--expect-after-sha256", other.upper(), report=before))
            for target, pins in [(before, [other, other]), (after, [pin, pin])]:
                result = subprocess.run([sys.executable, SCRIPT, "--report", before, *args,
                                         "--expect-report-sha256", pins[0], "--expect-after-sha256", pins[1]],
                                        capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b"")
                self.assertIn(target.name.encode(), result.stderr)

    def test_report_digest_guards_case_coordinates(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "report.xml")
            raw = REPORT.encode()
            digest = hashlib.sha256(raw).hexdigest()
            path.write_bytes(raw)
            args = ["--case", "1", "2", "--diagnostic", "1"]
            self.assertEqual(run(*args, report=path), run(*args, "--expect-report-sha256", digest.upper(), report=path))
            path.write_bytes(raw + b"\n")
            for expected in (digest, "invalid"):
                result = subprocess.run([sys.executable, SCRIPT, "--report", path, *args,
                                         "--expect-report-sha256", expected], capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"SHA-256 differs" if expected == digest else b"64-digit", result.stderr)

    def test_compare_bodies_uses_content_and_multiplicity_across_reports(self):
        with tempfile.TemporaryDirectory() as folder:
            before, after = (Path(folder) / name for name in ("before.xml", "after.xml"))
            def write(path, traces):
                path.write_text('<testsuite>' + ''.join(
                    f'<testcase><error message="same">{trace}</error></testcase>'
                    for trace in traces) + '</testsuite>')
            write(before, "AABX")
            write(after, "BAC")
            cmd = [sys.executable, str(SCRIPT), "--report", str(before),
                   "--compare-bodies", str(after), "--require-complete"]
            self.assertEqual(json.loads(subprocess.check_output(cmd)), {
                "beforeDistinct": 3, "afterDistinct": 3, "changes": [
                    {"beforeBody": 0, "beforeCount": 2, "afterBody": 1, "afterCount": 1},
                    {"beforeBody": 2, "beforeCount": 1, "afterBody": None, "afterCount": 0},
                    {"beforeBody": None, "beforeCount": 0, "afterBody": 2, "afterCount": 1}]})
            write(after, "XBAA")
            self.assertEqual(json.loads(subprocess.check_output(cmd))["changes"], [])
            after.write_text('<testsuite><wrapper><testcase/></wrapper></testsuite>')
            partial = subprocess.run(cmd, capture_output=True)
            self.assertEqual((partial.returncode, partial.stdout), (3, b""))

    def test_digest_identifies_content_after_reordering(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "report.xml"
            def inventory(messages):
                path.write_text("<testsuite>" + "".join(
                    f'<testcase><failure message="same" type="t">{text}</failure></testcase>'
                    for text in messages) + "</testsuite>", encoding="utf-8")
                return list(map(json.loads, run("--body-digests", report=path).splitlines()))
            before = inventory(["caf\u00e9", "caf\u00e9", "other"])
            after = inventory(["other", "caf\u00e9"])
            raw = '{"attributes":{"message":"same","type":"t"},"kind":"failure","text":"caf\u00e9"}'
            digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
            self.assertEqual(before[0], {"body": 0, "sha256": digest, "occurrences": 2})
            self.assertEqual(after[1], {"body": 1, "sha256": digest, "occurrences": 1})
            self.assertNotEqual(after[0]["sha256"], digest)
            self.assertEqual(before[1]["sha256"], after[0]["sha256"])

    def test_by_case_exposes_a_swap_with_equal_body_counts(self):
        with tempfile.TemporaryDirectory() as folder:
            before, after = (Path(folder) / name for name in ("before.xml", "after.xml"))
            def write(path, labels):
                path.write_text('<testsuite name="export">' + ''.join(
                    f'<testcase classname="{cls}" name="{name}"><failure>timeout</failure></testcase>'
                    for cls, name in labels) + '</testsuite>')
            write(before, [("A", "csv"), ("A", "csv"), ("B", "csv")])
            write(after, [("B", "csv"), ("A", "zip"), ("A", "csv")])
            report = json.loads(run("--compare-bodies", str(after), "--by-case", report=before))
            self.assertEqual(report["changes"], [])
            self.assertEqual([(r["suite"], r["classname"], r["name"], r["beforeCount"], r["afterCount"],
                               r["beforeBody"], r["afterBody"]) for r in report["caseChanges"]],
                             [("export", "A", "csv", 2, 1, 0, 0), ("export", "A", "zip", 0, 1, 0, 0)])
            with self.assertRaises(subprocess.CalledProcessError):
                run("--by-case", report=before)

    def test_smallest_bytes_matches_the_shorter_complete_cli_output(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "report.xml"
            cmd = [sys.executable, str(SCRIPT), "--report", str(report), "--require-complete"]
            for copies, expect_grouped in ((0, False), (1, False), (4, True)):
                with self.subTest(copies=copies):
                    diagnostic = '<testcase><error>' + 'trace frame ' * 40 + '</error></testcase>'
                    report.write_text('<testsuite>' + diagnostic * copies + '</testsuite>')
                    flat = subprocess.check_output(cmd)
                    grouped = subprocess.check_output(cmd + ["--shared-bodies"])
                    self.assertEqual(len(grouped) < len(flat), expect_grouped)
                    self.assertEqual(subprocess.check_output(cmd + ["--smallest-bytes"]),
                                     grouped if expect_grouped else flat)

    def test_same_message_preserves_different_bodies_and_repeated_cases(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "report.xml"
            report.write_text('<testsuite>' + ''.join(
                f'<testcase name="dup"><failure message="same">{body}</failure></testcase>'
                for body in ("frame A", "frame B", "frame A")) + '</testsuite>')
            cmd = [sys.executable, str(SCRIPT), "--report", str(report), "--require-complete"]
            flat = [json.loads(line) for line in subprocess.check_output(cmd).splitlines()]
            packet = json.loads(subprocess.check_output(cmd + ["--shared-bodies"]))
            self.assertEqual([row["body"] for row in packet["occurrences"]], [0, 1, 0])
            for index, body in enumerate(packet["bodies"]):
                self.assertEqual(json.loads(subprocess.check_output(cmd + ["--body", str(index)])), body)
            for index in ("-1", "2"):
                bad = subprocess.run(cmd + ["--body", index], capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (2, b""))
                self.assertIn(b"outside selection", bad.stderr)
            conflicts = subprocess.check_output(cmd + ["--ambiguous-messages"])
            self.assertEqual(json.loads(conflicts), {"kind": "failure", "message": "same", "variants": [
                {"body": 0, "occurrences": 2, "suiteIndex": 1, "caseIndex": 1},
                {"body": 1, "occurrences": 1, "suiteIndex": 1, "caseIndex": 2}]})
            report.write_text('<testsuite><testcase><failure>A</failure><failure message="">B</failure>'
                              '<error>C</error></testcase></testsuite>')
            self.assertEqual(subprocess.check_output(cmd + ["--ambiguous-messages"]), b"")
            expanded = [{**{k: v for k, v in row.items() if k != "body"},
                         **packet["bodies"][row["body"]]} for row in packet["occurrences"]]
            self.assertEqual(expanded, flat)


class FailureRowsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.report = Path(self.folder.name) / "results.xml"
        self.report.write_text(REPORT, encoding="utf8")

    def tearDown(self):
        self.folder.cleanup()

    def test_retry_children_keep_separate_bodies(self):
        rows = list(failure_rows(ElementTree.fromstring(REPORT), include_retries=True))
        flaky = rows[0]
        self.assertEqual(flaky["kind"], "flakyFailure")
        self.assertEqual(flaky["parts"], [
            {"kind": "stackTrace", "text": "at Foo.bar(Foo.java:1)"},
            {"kind": "system-out", "text": "LOGLINE"},
            {"kind": "system-err", "text": "ERR"},
        ])
        self.assertNotIn("Foo.java:1)LOGLINE", json.dumps(flaky))
        self.assertEqual(flaky["text"], "")

    def test_mixed_content_keeps_each_tail_after_its_child(self):
        xml = "<testsuite><testcase><error>Start<a>A</a> then <b>B</b> done</error></testcase></testsuite>"
        row = next(failure_rows(ElementTree.fromstring(xml)))
        self.assertEqual(row["text"], "Start")
        self.assertEqual(row["parts"], [{"kind": "a", "text": "A", "tail": " then "},
                                        {"kind": "b", "text": "B", "tail": " done"}])

    def test_namespaced_retry_parts_use_local_names(self):
        xml = REPORT.replace('<testsuite name="S">', '<testsuite xmlns="urn:x" name="S">')
        flaky = next(failure_rows(ElementTree.fromstring(xml), include_retries=True))
        self.assertEqual([part["kind"] for part in flaky["parts"]], ["stackTrace", "system-out", "system-err"])

    def test_partial_coverage_is_visible_without_changing_json_lines(self):
        body = '<testcase><error>hidden</error></testcase>'
        for hidden in [f'<wrapper><testsuite>{body}</testsuite></wrapper>',
                       f'<testsuite xmlns="urn:other">{body}</testsuite>']:
            for visible in ['', '<testsuite><testcase><failure>visible</failure></testcase></testsuite>']:
                self.report.write_text(f'<testsuites>{visible}{hidden}</testsuites>', encoding="utf8")
                result = subprocess.run([sys.executable, str(SCRIPT), "--report", str(self.report)],
                                        capture_output=True, text=True, check=True)
                rows = [json.loads(line) for line in result.stdout.splitlines()]
                self.assertEqual([row["text"] for row in rows], ["visible"] if visible else [])
                self.assertIn("visited 1 of 2" if visible else "visited 0 of 1", result.stderr)

    def test_require_complete_rejects_partial_output_before_emitting_rows(self):
        for hidden in ['<wrapper><testcase/></wrapper>', '<testcase><x:error/></testcase>']:
            self.report.write_text('<testsuite xmlns:x="urn:x"><testcase><error/></testcase>'
                                   + hidden + '</testsuite>', encoding="utf8")
            for view in [[], ["--index"], ["--case", "1", "1"]]:
                result = subprocess.run([sys.executable, str(SCRIPT), "--report", str(self.report),
                                         "--require-complete", *view], capture_output=True)
                self.assertEqual(result.returncode, 3)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"Partial projection", result.stderr)
        for diagnostic in ["", "<error/>"]:
            self.report.write_text(f"<testsuite><testcase>{diagnostic}</testcase></testsuite>", encoding="utf8")
            self.assertEqual(run("--require-complete", report=self.report), run(report=self.report))

        self.report.write_text('<testsuite failures="1"><testcase/></testsuite>', encoding="utf8")
        self.assertEqual(run("--require-complete", report=self.report), b"")
        missing = subprocess.run([sys.executable, str(SCRIPT), "--report", str(self.report),
                                  "--require-complete", "--case", "1", "1"], capture_output=True)
        self.assertEqual(missing.returncode, 2)
        self.assertEqual(missing.stdout, b"")
        self.assertIn(b"no matching diagnostic", missing.stderr)

    def test_foreign_diagnostics_warn_even_when_every_case_was_visited(self):
        self.report.write_text('<testsuite xmlns:x="urn:extension"><testcase><x:failure/>'
                               '<x:rerunError/><error><x:failure/></error></testcase></testsuite>', encoding="utf8")
        for flags, expected in [([], 1), (["--include-retries"], 2)]:
            result = subprocess.run([sys.executable, str(SCRIPT), "--report", str(self.report), *flags],
                                    capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(result.stdout)["kind"], "error")
            self.assertIn(f"{expected} direct diagnostic element(s)", result.stderr)

    def test_case_markup_in_diagnostic_text_is_not_an_extra_case(self):
        self.report.write_text("<testsuite><testcase><error><testcase>sample</testcase></error>"
                               "</testcase></testsuite>", encoding="utf8")
        result = subprocess.run([sys.executable, str(SCRIPT), "--report", str(self.report)],
                                capture_output=True, text=True, check=True)
        self.assertEqual(result.stderr, "")
        self.assertEqual(json.loads(result.stdout)["parts"][0]["text"], "sample")

    def test_skip_audit_distinguishes_zero_from_missing(self):
        xml = "<testsuites>" + "".join(
            f"<testsuite {attr}><testcase><skipped/><skipped/></testcase></testsuite>"
            for attr in ['skipped="0"', "", 'skipped="unknown"', 'skipped="1"']) + "</testsuites>"
        self.report.write_text(xml, encoding="utf8")
        result = subprocess.check_output([sys.executable, str(SCRIPT.with_name("check-junit-counters.py")),
                                          "--skips", str(self.report)])
        audit = json.loads(result)
        self.assertEqual((audit["comparedFields"], audit["withoutNumericCounter"]), (2, 2))
        self.assertEqual([(row["declared"], row["affectedCases"], row["diagnostics"])
                          for row in audit["differences"]], [(0, 1, 2), (None, 1, 2), (None, 1, 2)])

    def test_archived_namespaced_report_agrees_with_extracted_file(self):
        xml = REPORT.replace('<testsuite name="S">', '<testsuite xmlns="urn:junit" name="S" failures="1">')
        self.report.write_text(xml, encoding="utf8")
        archive = self.report.with_suffix(".zip")
        with ZipFile(archive, "w") as output:
            output.writestr("source/results.xml", xml)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        survey = runpy.run_path(str(SCRIPT))["survey"]
        for retries in (False, True):
            archived = survey(archive, digest, "", "results.xml", retries)
            args = ["--include-retries"] if retries else []
            extracted = [json.loads(line) for line in run(*args, report=self.report).splitlines()]
            self.assertEqual(archived["diagnostics"], extracted)
        summary = survey(archive, digest, "")
        self.assertEqual(summary["counts"]["named_cases"], 3)
        self.assertEqual(summary["mixed_reports"][0]["outcomes"], ["pass", "error"])
        self.assertEqual(summary["suiteCounters"]["comparedFields"], 1)
        self.assertEqual(summary["failureProjection"]["diagnostics"], 2)
        self.assertEqual(summary["diagnosticFields"], {"bothDiffer": 2})
        self.assertEqual(summary["diagnosticTypesByKind"], {"failure": {"t": 1}, "error": {"": 1}})

    def test_skip_projection_keeps_source_fields_and_case_positions(self):
        self.report.write_text('<testsuite xmlns="urn:j"><testcase><error/></testcase>'
                               '<testcase><skipped/></testcase><testcase><skipped type="dependency" '
                               'message="offline">service unavailable</skipped></testcase></testsuite>')
        rows = [json.loads(line) for line in run("--skipped-only", report=self.report).splitlines()]
        self.assertEqual([row["caseIndex"] for row in rows], [2, 3])
        self.assertEqual(rows[0]["attributes"], {})
        self.assertEqual(rows[0]["text"], "")
        self.assertEqual(rows[1]["attributes"], {"type": "dependency", "message": "offline"})
        self.assertEqual(rows[1]["text"], "service unavailable")
        self.assertEqual(json.loads(run("--skipped-only", "--case", "1", "3", report=self.report)), rows[1])

    def test_disabled_and_skipped_declarations_remain_separate(self):
        compare = runpy.run_path(str(SCRIPT.with_name("check-junit-counters.py")))["compare"]
        root = ElementTree.fromstring('<testsuites><testsuite disabled="1"/>'
                                      '<testsuite disabled="2" skipped="0"><testcase><skipped/></testcase>'
                                      '<testcase><skipped/></testcase></testsuite></testsuites>')
        report = compare(root, skips=True)
        rows = report["disabledDeclarations"]
        self.assertEqual([(r["disabledAttribute"], r["skippedAttribute"], r["casesWithSkippedElement"])
                          for r in rows], [("1", None, 0), ("2", "0", 2)])
        self.assertEqual([r["suiteIndex"] for r in report["differences"]], [2])

    def test_zero_counter_coverage_counts_each_leaf_once(self):
        self.report.write_text('<testsuites xmlns="urn:j"><testsuite failures="0" errors="0">'
                               '<testsuite failures="00" errors="0"><testcase><failure/><error/></testcase></testsuite>'
                               '<testsuite failures="0"/><testsuite failures="" errors="0"/>'
                               '<testsuite failures="0" errors="0"/></testsuite></testsuites>')
        output = subprocess.check_output([sys.executable, str(SCRIPT.with_name("check-junit-counters.py")),
                                          str(self.report)])
        audit = json.loads(output)
        self.assertEqual((audit["leafSuites"], audit["bothZeroLeafSuites"],
                          audit["bothZeroLeafSuitesWithDiagnostics"]), (4, 2, 1))
        self.assertEqual([row["field"] for row in audit["differences"]], ["failures", "errors"])

    def test_check_xml_requires_conversion(self):
        root = ElementTree.fromstring('<testsuites xmlns="http://check.sourceforge.net/ns"><suite/></testsuites>')
        with self.assertRaisesRegex(ValueError, "Check XML"):
            list(failure_rows(root))
        compare = runpy.run_path(str(SCRIPT.with_name("check-junit-counters.py")))["compare"]
        with self.assertRaisesRegex(ValueError, "Check XML"):
            compare(root)

    def test_plain_failure_text_is_unchanged(self):
        rows = list(failure_rows(ElementTree.fromstring(REPORT)))
        self.assertEqual([row["kind"] for row in rows], ["failure", "error"])
        self.assertEqual(rows[0]["text"], "line one\nat Foo.baz(Foo.java:2)")
        self.assertEqual(rows[1]["text"], "plain & escaped")
        self.assertTrue(all("parts" not in row for row in rows))

    def test_diagnostic_ordinal_uses_selected_case_and_retry_policy(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "case.xml"
            report.write_text('<testsuite><testcase><failure>other</failure></testcase>'
                              '<testcase><flakyFailure>retry</flakyFailure><failure>first</failure>'
                              '<error>second</error></testcase></testsuite>')
            case = ("--case", "1", "2")
            for selection, expected in [((), "second"), (("--include-retries",), "first")]:
                result = run(*selection, *case, "--diagnostic", "2", report=report)
                self.assertEqual(json.loads(result)["text"], expected)
                self.assertEqual(result, run(*selection, *case, report=report).splitlines(keepends=True)[1])
            for args in [("--diagnostic", "1"), (*case, "--diagnostic", "0"), (*case, "--diagnostic", "3")]:
                with self.assertRaises(subprocess.CalledProcessError) as error:
                    run(*args, report=report)
                self.assertEqual(error.exception.stdout, b"")
                self.assertEqual(error.exception.returncode, 2)

    def test_expected_digest_detects_a_shift_with_the_same_failure_message(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "report.xml"
            report.write_text('<testsuite><testcase><rerunFailure message="same"/>'
                              '<failure message="same"/></testcase></testsuite>')
            retry = ("--include-retries",)
            lookup = ("--case", "1", "1", "--diagnostic", "1")
            digest = json.loads(run(*retry, "--body-digests", report=report).splitlines()[0])["sha256"]
            guard = ("--expect-body-sha256", digest.upper())
            self.assertEqual(run(*retry, *lookup, *guard, report=report), run(*retry, *lookup, report=report))
            for args in [(*lookup, *guard), guard, (*lookup, "--expect-body-sha256", "")]:
                with self.assertRaises(subprocess.CalledProcessError) as failed:
                    run(*args, report=report)
                self.assertEqual(failed.exception.stdout, b"")

    def test_diagnostic_index_round_trips_repeated_occurrences(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "report.xml"
            report.write_text('<testsuite><testcase><rerunFailure>retry</rerunFailure>'
                              '<error>final</error><error>final</error></testcase>'
                              '<testcase><error>final</error></testcase></testsuite>')
            options = ("--include-retries", "--require-complete")
            index = [json.loads(line) for line in run(*options, "--diagnostic-index", report=report).splitlines()]
            self.assertEqual([(r["caseIndex"], r["diagnostic"]) for r in index], [(1,1), (1,2), (1,3), (2,1)])
            self.assertEqual(len({r["sha256"] for r in index}), 2)
            rows = run(*options, report=report).splitlines()
            for entry, expected in zip(index, rows, strict=True):
                self.assertEqual(set(entry), {"suiteIndex", "caseIndex", "diagnostic", "kind", "sha256"})
                selected = run(*options, "--case", str(entry["suiteIndex"]), str(entry["caseIndex"]),
                               "--diagnostic", str(entry["diagnostic"]), "--expect-body-sha256",
                               entry["sha256"], report=report)
                self.assertEqual(selected.splitlines(), [expected])

    def test_index_omits_bodies_and_case_matches_full_output(self):
        full = [json.loads(line) for line in run("--include-retries", report=self.report).splitlines()]
        index = run("--include-retries", "--index", report=self.report).decode("utf8")
        for needle in ("LOGLINE", "Foo.java", "escaped", "parts"):
            self.assertNotIn(needle, index)
        for entry in map(json.loads, index.splitlines()):
            position = [entry["suiteIndex"], entry["caseIndex"]]
            selected = [json.loads(line) for line in
                        run("--include-retries", "--case", *map(str, position), report=self.report).splitlines()]
            self.assertEqual(selected, [row for row in full if [row["suiteIndex"], row["caseIndex"]] == position])


if __name__ == "__main__":
    unittest.main()

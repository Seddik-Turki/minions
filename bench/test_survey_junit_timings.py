from collections import Counter
import runpy
import unittest
from pathlib import Path
from xml.etree import ElementTree

survey = runpy.run_path(str(Path(__file__).with_name("survey-junit-timings.py")))
slowest = survey["slowest"]


class TimingCoverageTest(unittest.TestCase):
    def test_top_level_suites_keep_nested_cases_together(self):
        from decimal import Decimal
        plan = survey["two_worker_cut"]
        root = ElementTree.fromstring(
            '<testsuites><testsuite/><testsuite><testcase time="4"/><testcase><skipped/></testcase>'
            '<testsuite><testcase time="3"/></testsuite></testsuite>'
            '<testsuite><testcase time="3"/></testsuite></testsuites>')
        self.assertEqual(plan(root, keep_suites=True)["status"], "unknown")
        self.assertEqual(plan(root, True)["cutAfter"], 1)
        whole = plan(root, True, keep_suites=True)
        self.assertEqual((whole["cutAfter"], whole["firstSeconds"], whole["secondSeconds"]), (2, "7", "3"))
        self.assertEqual(plan(root, True, deadline=Decimal(6), keep_suites=True)["deadlineOutcome"], "unreachable")
        self.assertEqual(plan(root, True, deadline=Decimal(7), keep_suites=True)["latestSecondStartSeconds"], "4")
        self.assertEqual(plan(root, True, second_start=Decimal(7), keep_suites=True)["cutAfter"], 3)
        single = root.findall("testsuite")[1]
        self.assertEqual(plan(single, True, deadline=Decimal(4), keep_suites=True)["deadlineOutcome"], "unreachable")

    def test_deadline_against_all_ordered_cuts(self):
        from decimal import Decimal
        from itertools import product
        for times in product(range(3), repeat=4):
            root = ElementTree.Element("testsuite")
            for value in times:
                ElementTree.SubElement(root, "testcase", time=str(value))
            for limit in range(sum(times) + 2):
                result = survey["two_worker_cut"](root, deadline=Decimal(limit))
                feasible = [(limit - sum(times[i:]), i) for i in range(len(times))
                            if max(sum(times[:i]), sum(times[i:])) <= limit]
                if sum(times) <= limit:
                    self.assertEqual((result["deadlineOutcome"], result["cutAfter"]), ("local", 4))
                elif feasible:
                    self.assertEqual(result["deadlineOutcome"], "dispatch")
                    self.assertEqual((int(result["latestSecondStartSeconds"]), result["cutAfter"]), max(feasible))
                else:
                    self.assertEqual((result["deadlineOutcome"], result["cutAfter"]), ("unreachable", None))

    def test_second_worker_delay_prefers_local_on_tie(self):
        from decimal import Decimal
        root = ElementTree.fromstring('<testsuite><testcase time="0.3"/><testcase time="0.2"/></testsuite>')
        plan = survey["two_worker_cut"]
        self.assertEqual(plan(root, second_start=Decimal("0.1"))["finishSeconds"], "0.3")
        self.assertEqual(plan(root, second_start=Decimal("0.3"))["cutAfter"], 2)
        result = plan(root, second_start=Decimal("0.299999999999999999999999999999"))
        self.assertEqual(result["cutAfter"], 1)
        self.assertEqual(result["finishSeconds"], "0.499999999999999999999999999999")
        only = ElementTree.fromstring('<testsuite><testcase time="1"/></testsuite>')
        self.assertEqual(plan(only)["cutAfter"], 0)
        self.assertEqual(plan(only, second_start=Decimal("0"))["cutAfter"], 1)

    def test_cut_plan_identifies_input_bytes_and_filter(self):
        import hashlib
        import tempfile
        xml = b'<testsuite><testcase time="1"/><testcase time="2"><skipped/></testcase></testsuite>'
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "cases.xml"
            for data in (xml, b" " * 65536 + xml):
                path.write_bytes(data)
                for exclude in (False, True):
                    result = survey["plan_report_file"](path, exclude)
                    self.assertEqual(result["reportSha256"], hashlib.sha256(data).hexdigest())
                    self.assertIs(result["excludeSkipped"], exclude)
                    self.assertEqual(result["timed"], 1 if exclude else 2)

    def test_two_worker_cut_preserves_precision_order_and_earliest_tie(self):
        cut = survey["two_worker_cut"]
        root = ElementTree.fromstring('<testsuite><testcase time="0.1"/><testcase time="0.2"/>'
                                      '<testsuite><testcase time="0"/><testcase time="0.3"/>'
                                      '<testcase><skipped/></testcase></testsuite></testsuite>')
        self.assertEqual(cut(root)["status"], "unknown")
        result = cut(root, True)
        self.assertEqual((result["cutAfter"], result["firstSeconds"], result["secondSeconds"],
                          result["excludedSkipped"]), (2, "0.3", "0.3", 1))
        self.assertEqual(cut(ElementTree.fromstring("<testsuite/>"))["status"], "no_cases")
        self.assertEqual(cut(ElementTree.fromstring('<testsuite><testcase time="0"/></testsuite>'))["cutAfter"], 0)

    def test_test_name_groups_across_classes(self):
        root = ElementTree.fromstring('<testsuites><testsuite><testcase classname="A" name="shared" time="6"/>'
                                      '<testcase classname="A" name="left" time="10"/></testsuite><testsuite>'
                                      '<testcase classname="B" name="shared" time="6"/>'
                                      '<testcase classname="B" name="right" time="10"/></testsuite></testsuites>')
        rank = survey["cumulative_leaders"]
        combined = rank(root, "test-name")
        self.assertEqual((combined["maximumSeconds"], combined["leaders"]),
                         ("12", [{"label": ("shared",), "cases": 2}]))
        self.assertEqual(rank(root, "test")["overallRanking"], "tied")
        del root[0][0].attrib["classname"]
        self.assertEqual(rank(root, "test-name"), combined)
        self.assertEqual(rank(root, "test")["overallRanking"], "unknown")
        del root[0][0].attrib["name"]
        self.assertEqual(rank(root, "test-name")["missingLabels"], 1)

    def test_suite_occurrences_preserve_tied_unnamed_siblings(self):
        root = ElementTree.fromstring('<testsuite name="browser"><testsuite><testcase time="3"/></testsuite>'
                                      '<testsuite><testcase time="3"/><testcase><skipped/></testcase></testsuite></testsuite>')
        rank = survey["cumulative_leaders"]
        self.assertEqual(rank(root, "suite-index")["overallRanking"], "unknown")
        report = rank(root, "suite-index", True)
        self.assertEqual((report["overallRanking"], report["maximumSeconds"]), ("tied", "3"))
        self.assertEqual(report["leaders"], [{"suiteIndex": i, "suite": None, "parentSuiteIndex": 1,
                                             "parentSuite": "browser", "cases": 1} for i in (2, 3)])

    def test_half_time_cases_keep_cutoff_ties_and_original_positions(self):
        root = ElementTree.fromstring('<testsuite><testcase><skipped/></testcase><testcase time=".4"/>'
                                      '<testcase time=".3"/><testcase time=".3"/><testcase time=".3"/>'
                                      '</testsuite>')
        select = survey["half_time_cases"]
        self.assertEqual(select(root)["status"], "unknown")
        packet = select(root, True)
        self.assertEqual(packet["minimumCases"], 2)
        self.assertEqual([c["caseIndex"] for c in packet["cases"]], [2, 3, 4, 5])
        self.assertEqual(packet["excludedSkipped"], 1)
        for case in root:
            case.set("time", "0")
        self.assertEqual(select(root)["status"], "zero_total")
        self.assertEqual(select(ElementTree.fromstring("<testsuite/>"))["status"], "no_cases")

    def test_top_cases_uses_exact_cutoff_and_preserves_original_indexes(self):
        root = ElementTree.fromstring('<testsuites><testsuite><testcase time=".30"/>'
                                      '<testcase><skipped/></testcase><testcase time=".4"/></testsuite>'
                                      '<testsuite><testcase time="3e-1"/><testcase time="0"/></testsuite></testsuites>')
        rank = survey["ranked_cases"]
        self.assertEqual(rank(root, top=2)["status"], "unknown")
        rows = rank(root, exclude_skipped=True, top=2)["cases"]
        self.assertEqual([(r["suiteIndex"], r["caseIndex"]) for r in rows], [(1, 3), (1, 1), (2, 1)])
        self.assertEqual(len(rank(root, True, 10)["cases"]), 4)
        zeros = ElementTree.fromstring('<testsuite><testcase time="0"/><testcase time="0"/></testsuite>')
        self.assertEqual(len(rank(zeros, top=1)["cases"]), 2)
        self.assertEqual(rank(ElementTree.fromstring("<testsuite/>"), top=1)["status"], "no_cases")

    def test_cutoff_range_keeps_incomplete_case_ranking_unknown(self):
        root = ElementTree.fromstring('<testsuite><testcase time="3"/><testcase time="1.5"/>'
                                      '<testcase time="bad"><skipped/></testcase></testsuite>')
        rank = survey["ranked_cases"]
        second = rank(root, top=2, cutoff_bounds=True)
        self.assertEqual((second["status"], second["cases"]), ("unknown", []))
        self.assertEqual(second["cutoffBounds"], dict(status="bounded", lowerSeconds="1.5", upperSeconds="3"))
        self.assertEqual(rank(root, True, 2, True)["cutoffBounds"]["upperSeconds"], "1.5")
        self.assertEqual(rank(root, top=1, cutoff_bounds=True)["cutoffBounds"],
                         dict(status="unbounded_above", lowerSeconds="3", upperSeconds=None))
        self.assertEqual(rank(root, top=3, cutoff_bounds=True)["cutoffBounds"]["lowerSeconds"], "0")
        self.assertEqual(rank(root, top=4, cutoff_bounds=True)["cutoffBounds"], {"status": "fewer_than_requested"})
        ElementTree.SubElement(root, "testcase")
        self.assertEqual(rank(root, top=2, cutoff_bounds=True)["cutoffBounds"]["status"], "unbounded_above")
        ElementTree.SubElement(ElementTree.SubElement(root, "wrapper"), "testcase")
        self.assertEqual(rank(root, top=2, cutoff_bounds=True)["cutoffBounds"], {"status": "unknown_layout"})

    def test_timing_gaps_keep_original_occurrences_and_invalid_tokens(self):
        root = ElementTree.fromstring('<testsuite><testcase time="0"/><testcase name="x"><skipped/></testcase>'
                                      '<testsuite><testcase name="x" time=" "/><testcase name="x" time="-1"/>'
                                      '</testsuite><wrapper><testcase/></wrapper></testsuite>')
        report = slowest(root, timing_gaps=True)
        rows = [(g["suiteIndex"], g["caseIndex"], g["time"], g["reason"]) for g in report["timingGaps"]]
        self.assertEqual(rows, [(1, 2, None, "missing"), (2, 1, " ", "invalid"), (2, 2, "-1", "invalid")])
        self.assertEqual(report["outsideSuiteLayout"], 1)
        self.assertEqual(slowest(root, True, timing_gaps=True)["timingGaps"], report["timingGaps"][1:])

    def test_cumulative_ties_and_incomplete_groups(self):
        root = ElementTree.fromstring('<testsuites><testsuite name="A"><testcase time=".1"/><testcase time=".2"/>'
                                      '</testsuite><testsuite name="B"><testcase time=".3"/></testsuite></testsuites>')
        rank = survey["cumulative_leaders"]
        result = rank(root, "suite")
        self.assertEqual((result["overallRanking"], result["maximumSeconds"]), ("tied", "0.3"))
        self.assertEqual(result["leaders"], [{"label": ("A",), "cases": 2}, {"label": ("B",), "cases": 1}])
        self.assertEqual(rank(root, "test")["missingLabels"], 3)
        root[0][0].set("time", "1e-30")
        self.assertEqual(rank(root, "suite")["overallRanking"], "unique")
        root[0][1].set("time", ".3")
        self.assertEqual(rank(root, "suite")["maximumSeconds"], "0.300000000000000000000000000001")
        case = ElementTree.SubElement(root[1], "testcase")
        self.assertEqual(rank(root, "suite")["leaders"], [])
        ElementTree.SubElement(case, "skipped")
        self.assertEqual(rank(root, "suite", True)["leaders"], [{"label": ("A",), "cases": 2}])

    def test_failure_time_coverage_counts_each_matching_occurrence_once(self):
        root = ElementTree.fromstring('<testsuites><testsuite><testcase time="0"><failure/><error/></testcase>'
                                      '<testcase><error/></testcase><testcase time=""><failure/></testcase>'
                                      '<testcase time="9"><system-out><failure/></system-out></testcase>'
                                      '<testsuite><testcase time=".5"><error/></testcase></testsuite>'
                                      '</testsuite></testsuites>')
        self.assertEqual(survey["failure_times"](root), {"positive": 1, "zero": 1, "missing": 1, "invalid": 1})

    def test_leaf_suite_duration_sum(self):
        root = ElementTree.fromstring('<testsuite time="100"><testcase time="99"/>'
                                      '<testsuite time="0.3"><testcase time=".1"/><testcase time=".2"/></testsuite>'
                                      '<testsuite time="1"><testcase/></testsuite></testsuite>')
        counts = Counter()
        survey["count_leaf_suite_totals"](root, counts)
        self.assertEqual(counts, {"suite_total_equal": 1, "suite_total_incomplete": 1,
                                  "partial_case_sum_inconclusive": 1})

    def test_rounding_bounds_keep_original_decimal_precision(self):
        for reported, values, expected in [
            ("0.1", [".14"], "rounding_overlap"),
            ("0.100", [".14"], "rounding_disjoint"),
            ("5e-3", ["0.004"], "rounding_touch"),
            ("0.092", [".035", ".029", ".029"], "rounding_overlap"),
            ("0.000", [".028"], "rounding_disjoint"),
            (".30", [".1", ".2"], None),
            (".30", ["unknown"], None),
        ]:
            with self.subTest(reported=reported, values=values):
                cases = "".join(f'<testcase time="{value}"/>' for value in values)
                root = ElementTree.fromstring(f'<testsuite time="{reported}">{cases}</testsuite>')
                counts = Counter()
                survey["count_leaf_suite_totals"](root, counts, rounding_bounds=True)
                self.assertEqual({k: v for k, v in counts.items() if k.startswith("rounding_")},
                                 {expected: 1} if expected else {})

    def test_incomplete_suite_sum_uses_recorded_cases_as_lower_bound(self):
        for reported, expected in [(".29", "partial_case_sum_already_exceeds_suite"),
                                   (".30", "partial_case_sum_inconclusive"),
                                   ("invalid", "suite_time_unavailable")]:
            with self.subTest(reported=reported):
                root = ElementTree.fromstring(f'<testsuite time="{reported}"><testcase time=".1"/>'
                                              '<testcase time=".2"/><testcase/></testsuite>')
                counts = Counter()
                survey["count_leaf_suite_totals"](root, counts)
                self.assertEqual(counts, {"suite_total_incomplete": 1, expected: 1})

    def test_overall_ranking_requires_complete_coverage(self):
        tied = '<testcase time="7.2"/><testcase time="7.20"/>'
        for rows, ranking, winner_count in [
            ("", "no_cases", 0),
            ('<testcase time="0"/>', "unique", 1),
            (tied, "tied", 2),
            (tied + "<testcase/>", "unknown", 2),
            (tied + '<testcase time="NaN"/>', "unknown", 2),
            ('<wrapper><testcase time="9"/></wrapper>', "unknown", 0),
        ]:
            with self.subTest(rows=rows):
                result = slowest(ElementTree.fromstring("<testsuite>" + rows + "</testsuite>"))
                self.assertEqual(result["overallRanking"], ranking)
                self.assertEqual(len(result["slowest"]), winner_count)

    def test_python_numeric_extensions_cannot_win(self):
        for value in ("1_000", "\uff19\uff19", "\u0669\u0669"):
            with self.subTest(value=value):
                root = ElementTree.fromstring('<testsuite><testcase time="5"/><testcase/></testsuite>')
                root[1].set("time", value)
                result = slowest(root)
                self.assertEqual(result["overallRanking"], "unknown")
                self.assertEqual(result["invalid"], 1)
                self.assertEqual([row["time"] for row in result["slowest"]], ["5"])

    def test_excluding_direct_skips_preserves_case_indexes_and_unknown_coverage(self):
        root = ElementTree.fromstring('<testsuite><testcase time="9"><skipped/></testcase>'
                                      '<testcase time="3"><system-out><skipped/></system-out></testcase></testsuite>')
        result = slowest(root, exclude_skipped=True)
        self.assertEqual((result["excludedSkipped"], result["overallRanking"]), (1, "unique"))
        self.assertEqual(result["slowest"][0]["caseIndex"], 2)
        root.remove(root[1])
        self.assertEqual(slowest(root, True)["overallRanking"], "no_cases")
        ElementTree.SubElement(ElementTree.SubElement(root, "wrapper"), "testcase")
        self.assertEqual(slowest(root, True)["overallRanking"], "unknown")

    def test_summary_counts_ties_after_a_new_maximum(self):
        root = ElementTree.fromstring('<testsuite><testcase time="1"/><testcase time="2.0"/>'
                                      '<testcase time="2"/><testcase/></testsuite>')
        result = slowest(root, summary=True)
        self.assertEqual((result["overallRanking"], result["timedMaximum"], result["casesAtMaximum"]),
                         ("unknown", "2.0", 2))
        self.assertNotIn("slowest", result)
        empty = slowest(ElementTree.fromstring("<testsuite/>"), summary=True)
        self.assertEqual((empty["timedMaximum"], empty["casesAtMaximum"]), (None, 0))

    def test_ascii_decimal_forms_compare_exactly(self):
        root = ElementTree.fromstring('<testsuite><testcase time=" +1e1 "/><testcase time="10."/><testcase time="-0"/></testsuite>')
        result = slowest(root)
        self.assertEqual(result["overallRanking"], "tied")
        self.assertEqual(result["timed"], 3)


if __name__ == "__main__":
    unittest.main()

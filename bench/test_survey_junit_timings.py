from collections import Counter
import runpy
import unittest
from pathlib import Path
from xml.etree import ElementTree

survey = runpy.run_path(str(Path(__file__).with_name("survey-junit-timings.py")))
slowest = survey["slowest"]


class TimingCoverageTest(unittest.TestCase):
    def test_untimed_failure_rank_bounds(self):
        rank = survey["first_failure_rank"]
        for cases, expected in [
            ('<testcase time="0"/><testcase><error/></testcase>', ("bounded", 1, 2)),
            ('<testcase time="2"/><testcase time="1"><failure/></testcase><testcase/>', ("bounded", 2, 3)),
            ('<testcase/><testcase><failure/></testcase>', ("bounded", 1, 2)),
            ('<testcase/>', ("no_failure", None, None)),
            ('<testcase time="NaN"><error/></testcase>', ("unknown", None, None)),
        ]:
            root = ElementTree.fromstring("<testsuite>" + cases + "</testsuite>")
            result = rank(root, bound_missing=True)
            self.assertEqual((result["status"], result["earliestRank"], result["latestRank"]), expected)

    def test_first_failure_rank_counts_ties_and_skips(self):
        root = ElementTree.fromstring('<testsuite><testcase time="3"/><testcase time=".20"/>'
                                      '<testcase time="2e-1"><error/></testcase><testcase time=".2"><failure/></testcase>'
                                      '<testcase><skipped/></testcase></testsuite>')
        rank = survey["first_failure_rank"]
        self.assertIsNone(rank(root)["earliestRank"])
        result = rank(root, exclude_skipped=True)
        self.assertEqual((result["status"], result["earliestRank"], result["latestRank"]), ("complete", 2, 3))
        self.assertEqual(result["excludedSkipped"], 1)
        for xml, status in [('<testsuite/>', "no_cases"),
                            ('<testsuite><testcase time="0"/></testsuite>', "no_failure"),
                            ('<testsuite><extra><testcase time="1"/></extra></testsuite>', "unknown")]:
            self.assertEqual(rank(ElementTree.fromstring(xml))["status"], status)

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

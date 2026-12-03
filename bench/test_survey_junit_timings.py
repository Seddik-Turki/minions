import runpy
import unittest
from pathlib import Path
from xml.etree import ElementTree

slowest = runpy.run_path(str(Path(__file__).with_name("survey-junit-timings.py")))["slowest"]


class TimingCoverageTest(unittest.TestCase):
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

    def test_ascii_decimal_forms_compare_exactly(self):
        root = ElementTree.fromstring('<testsuite><testcase time=" +1e1 "/><testcase time="10."/><testcase time="-0"/></testsuite>')
        result = slowest(root)
        self.assertEqual(result["overallRanking"], "tied")
        self.assertEqual(result["timed"], 3)


if __name__ == "__main__":
    unittest.main()

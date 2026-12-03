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

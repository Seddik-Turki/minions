import io
from pathlib import Path
import runpy
import unittest

check = runpy.run_path(str(Path(__file__).with_name("check-shard-p95.py")))["check"]
HEADER = "group,shard,limit,observed,atOrBelow,localP95\n"


class PooledSummaryTests(unittest.TestCase):
    def test_expected_roster(self):
        expected = {("g", "1"): 20, ("g", "01"): 0}
        data = HEADER + "g,01,60,0,,\ng,1,60,20,19,\n"
        self.assertEqual(check(io.StringIO(data), 60, expected), check(io.StringIO(data), 60))
        self.assertEqual(len(expected), 2)
        for text, error in [(data.replace("g,01,60,0,,\n", ""), "Missing summary"),
                            (data.replace("g,01,", "h,01,"), "Unexpected shard"),
                            (data.replace("g,1,60,20", "g,1,60,21"), "Observed count differs")]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                check(io.StringIO(text), 60, expected)

    def test_bounds_and_empty_groups(self):
        rows = ("p,a,60,20,19,\np,b,60,20,,60\nf,a,60,20,,61\n"
                "u,a,60,20,,\ne,a,60,0,0,\n")
        result = check(io.StringIO(HEADER + rows), 60)
        self.assertEqual([(r["group"], r["minimumAtOrBelow"], r["maximumAtOrBelow"], r["verdict"])
                          for r in result], [("e",0,0,"undefined"), ("f",0,18,"fail"),
                                             ("p",38,39,"pass"), ("u",0,20,"unresolved")])

    def test_inconsistent_rows(self):
        for row in ("g,a,60,20,19,61", "g,a,60,20,18,60", "g,a,59,20,,",
                    "g,a,60,0,,0", "g,a,60,1,2,", "g,a,60,-1,,", "g,a,60,1,,\ng,a,60,1,,"):
            with self.subTest(row=row), self.assertRaises(ValueError):
                check(io.StringIO(HEADER + row), 60)

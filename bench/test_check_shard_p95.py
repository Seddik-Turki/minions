import io
from pathlib import Path
import runpy
import unittest

check = runpy.run_path(str(Path(__file__).with_name("check-shard-p95.py")))["check"]
HEADER = "group,shard,limit,observed,atOrBelow,localP95\n"


class PooledSummaryTests(unittest.TestCase):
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

import io
from pathlib import Path
import runpy
import unittest

maxima = runpy.run_path(str(Path(__file__).with_name("group-csv-maxima.py")))["maxima"]


class GroupMaximaTests(unittest.TestCase):
    def test_ties_and_empty_groups(self):
        rows = "g,h,v,id\nA,x,-2,1\nA,y,,2\nA,x,-1.20,01\nA,x,-12e-1,3\nA,x,-1.200000000000000000000000000001,4\n"
        self.assertEqual(maxima(io.StringIO(rows), ["g","h"], "v", "id"), [
            {"group": ("A","x"), "maximum": "-1.20", "ids": ["01","3"]},
            {"group": ("A","y"), "maximum": None, "ids": []}])

    def test_bad_rows(self):
        for body in ["A,NaN,1", "A,Infinity,1", "A,1_0,1", "A,2,1\nA,,1", "A,,", "A,3"]:
            with self.subTest(body=body), self.assertRaises(ValueError):
                maxima(io.StringIO("g,v,id\n" + body), ["g"], "v", "id")

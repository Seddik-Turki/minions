import io
from pathlib import Path
import runpy
import unittest

tool = runpy.run_path(str(Path(__file__).with_name("align-csv-columns.py")))


def compare(a, b):
    return tool["align"](*(tool["read_probe"](io.StringIO(x)) for x in (a,b)))


class ColumnAlignmentTests(unittest.TestCase):
    def test_reordered_columns_and_rows(self):
        result = compare('01,x,x,"a,b"\n1,y,z,\n', '1,,z,y\n01,"a,b",x,x\n')
        self.assertEqual(result["receivedToReference"], [3,2,1])
        self.assertEqual(result["ambiguousGroups"], [])

    def test_unresolved(self):
        result = compare("r,x,x,y\n", "r,x,y,x\n")
        self.assertEqual(result["receivedToReference"], [None,3,None])
        self.assertEqual(result["ambiguousGroups"], [{"received":[1,3],"reference":[1,2]}])

    def test_incompatible_probes(self):
        for bad in ["", "s,x,x,y\n", "r,x,y,y\n", "r,x,x,y\nr,x,x,y\n", "r,x,x,y\ns,x\n", ",x,x,y\n"]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                compare("r,x,x,y\n", bad)

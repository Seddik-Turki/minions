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

    def test_next_probe(self):
        ref = tool["read_probe"](io.StringIO("r,x,x,x,z,z\n"))
        received = tool["read_probe"](io.StringIO("r,z,x,z,x,x\n"))
        report = tool["align"](ref, received)
        def plan(text):
            return tool["plan_next"](ref, report, io.StringIO(text))
        self.assertEqual(plan("r,x,x,x,z,z\na,1,1,1,3,4\nb,1,2,3,4,4\nc,4,5,6,7,7\n"),
                         {"rowId":"b","receivedPositions":[2,4,5],"separatedPairs":3})
        self.assertIsNone(plan("a,1,1,1,4,4\n"))
        for bad in ("r,x,x,x,z,wrong\n", "a,1,2\n", "a,1,2,3,4,5\na,1,2,3,4,5\n"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                plan(bad)

    def test_sparse_reply_matches_full_row(self):
        ref = {"s": ["x", "x", "x", "y", "y", "z"]}
        received = {"s": ["y", "x", "z", "y", "x", "x"]}
        report = tool["align"](ref, received)
        plan, values = tool["select_next"](ref, report, io.StringIO("p,a,b,b,,,fixed\n"))
        self.assertEqual(plan["receivedPositions"], [2, 5, 6])
        def apply(text):
            return tool["apply_reply"](ref, received, report, plan, values, io.StringIO(text))
        full = tool["align"]({**ref, "p": values}, {**received, "p": ["", "b", "fixed", "", "a", "b"]})
        self.assertEqual(apply("p,b,a,b\n"), full)
        self.assertEqual(len(full["ambiguousGroups"]), 2)
        for bad in ("", "q,b,a,b\n", "p,a,b\n", "p,a,b,b,b\n", "p,a,a,b\n",
                    "p,b,a,b\nq,b,a,b\n"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                apply(bad)

    def test_infer_last_with_interleaved_groups(self):
        ref = {"s": list("xxxzz")}
        received = {"s": list("zxzxx")}
        report = tool["align"](ref, received)
        plan, values = tool["select_next"](ref, report, io.StringIO("p,a,b,b,,y\n"), infer_last=True)
        self.assertEqual(plan["receivedPositions"], [1, 2, 4])
        def apply(reply):
            return tool["apply_reply"](ref, received, report, plan, values, io.StringIO(reply))
        expected = tool["align"]({**ref, "p": values}, {**received, "p": ["y","b","","a","b"]})
        self.assertEqual(apply("p,y,b,a\n"), expected)
        self.assertEqual(expected["ambiguousGroups"], [{"received":[2,5], "reference":[2,3]}])
        for bad in ("p,y,a,a\n", "p,q,b,a\n", "p,y,b\n"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                apply(bad)

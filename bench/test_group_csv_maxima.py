import io
from itertools import product
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

tool = runpy.run_path(str(Path(__file__).with_name("group-csv-maxima.py")))
maxima = tool["maxima"]


class GroupMaximaTests(unittest.TestCase):
    def test_single_group_ids_only_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data.csv"
            command = [sys.executable, str(Path(__file__).with_name("group-csv-maxima.py")),
                       str(path), "--group-by", "g", "--value", "v", "--id", "id",
                       "--top-with-ties", "2", "--ids-only"]
            for body, expected in [("A,1,1\nA,1.0,01\nA,2,top\nA,0,x\n", '["top","01","1"]'),
                                   ("A,,x\n", "[]"), ("", "[]")]:
                path.write_text("g,v,id\n" + body, encoding="utf-8")
                self.assertEqual(subprocess.check_output(command, text=True).strip(), expected)
            path.write_text("g,v,id\nA,2,x\nB,,y\n", encoding="utf-8")
            rejected = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual((rejected.returncode, rejected.stdout), (1, ""))
            self.assertIn("single group", rejected.stderr)

    def test_ties_and_empty_groups(self):
        rows = "g,h,v,id\nA,x,-2,1\nA,y,,2\nA,x,-1.20,01\nA,x,-12e-1,3\nA,x,-1.200000000000000000000000000001,4\n"
        self.assertEqual(maxima(io.StringIO(rows), ["g","h"], "v", "id"), [
            {"group": ("A","x"), "maximum": "-1.20", "ids": ["01","3"]},
            {"group": ("A","y"), "maximum": None, "ids": []}])

    def test_top_counts_rows_and_includes_all_boundary_ties(self):
        data = "g,v,id\nA,1,low\nA,2.00,01\nB,,blank\nA,3,top\nA,2e0,1\nA,-4,neg\n"
        ranked = tool["top_with_ties"](io.StringIO(data), ["g"], "v", "id", 2)
        self.assertEqual(ranked, [
            {"group": ("A",), "ranked": [{"value": "3", "ids": ["top"]}, {"value": "2.00", "ids": ["01", "1"]}]},
            {"group": ("B",), "ranked": []}])
        self.assertEqual(tool["top_with_ties"](io.StringIO(data), ["g"], "v", "id", 3), ranked)
        with self.assertRaisesRegex(ValueError, "positive"):
            tool["top_with_ties"](io.StringIO(data), ["g"], "v", "id", 0)

    def test_bad_rows(self):
        for body in ["A,NaN,1", "A,Infinity,1", "A,1_0,1", "A,2,1\nA,,1", "A,,", "A,3"]:
            with self.subTest(body=body), self.assertRaises(ValueError):
                maxima(io.StringIO("g,v,id\n" + body), ["g"], "v", "id")

    def test_interval_top_k_matches_all_endpoint_completions(self):
        bounds = [(0, 0), (0, 2), (1, 1), (1, 2), (2, 2)]
        for rows in product(bounds, repeat=3):
            csv_text = "g,lo,hi,id\n" + "".join(f"A,{lo},{hi},{i}\n" for i,(lo,hi) in enumerate(rows))
            for k in (1, 2, 3, 4):
                selected = []
                cuts = []
                for values in product(*rows):
                    cut = sorted(values, reverse=True)[min(k,len(rows))-1]
                    cuts.append(cut)
                    selected.append({str(i) for i,v in enumerate(values) if v >= cut})
                report, = tool["interval_maxima"](io.StringIO(csv_text), ["g"], ["lo","hi"], "id", k)
                self.assertEqual(report["candidateIds"], sorted(set.union(*selected)))
                self.assertEqual(report["guaranteedIds"], sorted(set.intersection(*selected)))
                self.assertEqual((report["cutoffLower"], report["cutoffUpper"]), (str(min(cuts)), str(max(cuts))))

    def test_closed_intervals(self):
        def check(rows):
            return tool["interval_maxima"](io.StringIO("g,lo,hi,id\n" + rows), ["g"], ["lo","hi"], "id")
        self.assertEqual(check("A,1,2,tie\nA,2,3,peak\nA,-4,1.99999999999999999999999999999,out\n"), [
            {"group": ("A",), "maximumLower": "2", "maximumUpper": "3", "candidateIds": ["tie","peak"]}])
        for bad in ("A,,2,x", "A,0,,x", "A,4,3,x", "A,0,NaN,x"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                check(bad)

    def test_one_round_resolves_membership(self):
        def classify(rows, k):
            data = "g,lo,hi,id\n" + "".join(f"A,{lo},{hi},{i}\n" for i, (lo, hi) in enumerate(rows))
            return tool["interval_maxima"](io.StringIO(data), ["g"], ["lo", "hi"], "id", k, True)[0]

        for rows in product([(0, 2), (1, 1), (1, 2), (3, 4)], repeat=3):
            for k in (1, 2, 3):
                requested = classify(rows, k)["requestIds"]
                for values in product(*(range(lo, hi + 1) for lo, hi in rows)):
                    observed = [(v, v) if str(i) in requested else rows[i] for i, v in enumerate(values)]
                    result = classify(observed, k)
                    cutoff = sorted(values, reverse=True)[k - 1]
                    expected = [str(i) for i, v in enumerate(values) if v >= cutoff]
                    self.assertEqual((result["guaranteedIds"], result["candidateIds"], result["requestIds"]),
                                     (expected, expected, []))
        self.assertEqual(classify([(1, 2), (1, 1)], 1)["requestIds"], ["0"])

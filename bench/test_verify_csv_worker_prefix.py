import io
import json
from pathlib import Path
import runpy
import unittest

bench = Path(__file__).parent
verify = runpy.run_path(str(bench / "verify-csv-worker-prefix.py"))["verify"]


class PrefixTests(unittest.TestCase):
    def test_saved_trials(self):
        receipt = json.loads((bench / "receipts/csv-worker-batch-stopping.json").read_text(encoding="utf-8"))
        for run in receipt["runs"]:
            source = io.StringIO(receipt["terminalOutput"])
            if run["verdict"] == "incorrect":
                with self.assertRaises(json.JSONDecodeError):
                    json.loads(run["answer"])
            self.assertEqual(verify(source, run["packet"], run["expected"], "id",
                                    [("dep","15"),("arr","15")]), {"verifiedRows": 3})

    def test_short_failure_needs_verified_evidence(self):
        def run(row, allow=True):
            source = io.StringIO("id,a,b,c\nx,15,16,\n")
            return verify(source, ["x"], [row], "id", [("a","15"),("b","15"),("c","15")],
                          allow_short_failures=allow)
        self.assertEqual(run(["x",15,16]), {"verifiedRows": 1})
        for row in (["x"], ["x",15], ["x",16], ["x",15,True], ["x",15,17]):
            with self.subTest(row=row), self.assertRaises(ValueError):
                run(row)
        with self.assertRaises(ValueError):
            run(["x",15,16], False)

    def test_many_uses_single_pass_and_checks_last_reply(self):
        check = runpy.run_path(str(bench / "verify-csv-worker-prefix.py"))["verify_many"]
        packets = [["a","b"], [1,1,["b","a"]]]
        replies = [[["a",0],["b",1]], [["b",1]]]
        def run(answers):
            source = iter(["id,v\n","a,0\n","b,1\n"])
            return check(source, packets, answers, "id", [("v","0")])
        self.assertEqual(run(replies), [{"verifiedRows": 2}, {"verifiedRows": 1}])
        with self.assertRaisesRegex(ValueError, "Reply 2"):
            run([replies[0], [["a",0]]])
        with self.assertRaisesRegex(ValueError, "equally many"):
            run(replies[:1])

    def test_decisive_prefix(self):
        def check(reply, packet=None):
            if packet is None:
                packet = [1, 2, ["b","a","c"]]
            return verify(io.StringIO("id,v\na,0\nb,1\nc,2\n"), packet, reply, "id", [("v","0")])
        self.assertEqual(check([["b",1],["a",0]]), {"verifiedRows": 2})
        for reply in ([["b",1]], [["a",0],["b",1]], [["b",1],["a",0],["c",2]],
                      [["b",True],["a",0]], [["b","1"],["a",0]], [["b",0],["a",0]]):
            with self.subTest(reply=reply), self.assertRaises(ValueError):
                check(reply)
        self.assertEqual(check([], []), {"verifiedRows": 0})
        with self.assertRaises(ValueError):
            check([["b",1]], ["b","a"])

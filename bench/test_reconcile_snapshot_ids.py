import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class ReconciliationTest(unittest.TestCase):
    def test_snapshot_and_owner_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            def packet(name, value):
                path = Path(tmp) / name
                path.write_text(json.dumps(value), encoding="utf-8")
                return path
            index = packet("index", ["S7", "day", [["A",2], ["B",3], ["C",0], ["D",1]]])
            command = [sys.executable, Path(__file__).with_name("reconcile-snapshot-ids.py"), index]
            a = packet("A", ["S7", "day", "A", ["oak", "elm"]])
            d = packet("D", ["S7", "day", "D", ["ash"]])
            def run(*paths):
                return subprocess.run(command + list(paths), capture_output=True)
            partial = json.loads(run(d,a).stdout)
            self.assertEqual((partial["totalCount"],partial["availableIds"],partial["missingByOwner"]),
                             (6, ["oak","elm","ash"], {"B":3}))
            ids = ["fir","yew","pine"]
            for reply in [["S6","day","B",ids], ["S7","other","B",ids], ["S7","day","Z",ids],
                          ["S7","day","B",ids[:2]], ["S7","day","B",["fir","fir","yew"]],
                          ["S7","day","B",["fir","yew","ash"]], ["S7","day","A",["oak","elm"]]]:
                failure = run(a,d,packet("bad",reply))
                self.assertEqual((failure.returncode, failure.stdout),(1,b""), reply)
            complete = json.loads(run(d,packet("B",["S7","day","B",ids]),a).stdout)
            self.assertEqual((complete["missingCount"],len(complete["availableIds"])), (0,6))

    def test_digest_checks_membership_independently_of_reply_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            index, reply = Path(tmp)/"index", Path(tmp)/"reply"
            digest = hashlib.sha256(b'["ash","oak"]').hexdigest()
            empty = hashlib.sha256(b"[]").hexdigest()
            command = [sys.executable, Path(__file__).with_name("reconcile-snapshot-ids.py"),
                       "--require-id-digests", index, reply]
            def check(roster, ids):
                index.write_text(json.dumps(["S7","day",roster]), encoding="utf-8")
                reply.write_text(json.dumps(["S7","day","A",ids]), encoding="utf-8")
                return subprocess.run(command, capture_output=True)
            roster = [["A",2,digest.upper()],["B",0,empty]]
            good = check(roster, ["oak","ash"])
            self.assertEqual(json.loads(good.stdout)["availableIds"], ["oak","ash"])
            for result in (check(roster, ["oak","elm"]), check([["A",2]], ["oak","ash"]),
                           check([["A",2,"xyz"]], ["oak","ash"]),
                           check([["A",2,digest],["B",0,digest]], ["oak","ash"])):
                self.assertEqual((result.returncode,result.stdout), (1,b""))

    def test_mixed_membership(self):
        with tempfile.TemporaryDirectory() as tmp:
            index, reply = Path(tmp)/"index", Path(tmp)/"reply"
            digest = hashlib.sha256(b'["ash"]').hexdigest()
            command = [sys.executable, Path(__file__).with_name("reconcile-snapshot-ids.py"),
                       "--mixed-membership", index]
            def run(rows, owner=None, ids=None):
                index.write_text(json.dumps(["S","day",rows]))
                if owner is None:
                    return subprocess.run(command, capture_output=True)
                reply.write_text(json.dumps(["S","day",owner,ids]))
                return subprocess.run(command+[reply], capture_output=True)
            rows = [["A",1,["oak"]], ["B",1,digest]]
            self.assertEqual(json.loads(run(rows).stdout)["missingByOwner"], {"B":1})
            self.assertEqual(json.loads(run(rows,"B",["ash"]).stdout)["availableIds"], ["oak","ash"])
            for bad in [run(rows,"B",["oak"]), run(rows,"B",["elm"]), run(rows,"A",["oak"]),
                        run(rows+[["C",1,["oak"]]]), run([["A",2,["oak"]]])]:
                self.assertEqual((bad.returncode,bad.stdout),(1,b""))

    def test_export_size_boundary_and_missing_reply(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index = root / "index"
            index.write_text(json.dumps(["S","day",[["tie",1],["long",1],["empty",0]]]))
            command = [sys.executable, Path(__file__).with_name("reconcile-snapshot-ids.py")]
            replies = []
            for owner, length in [("tie",62),("long",63)]:
                reply = root / owner
                reply.write_text(json.dumps(["S","day",owner,["x"*length]]))
                replies.append(reply)
            incomplete = subprocess.run(command+["--emit-mixed-index",index,replies[0]],capture_output=True)
            self.assertEqual((incomplete.returncode,incomplete.stdout), (1,b""))
            packet = subprocess.check_output(command+["--emit-mixed-index",index,*reversed(replies)])
            long_digest = hashlib.sha256(('["'+'x'*63+'"]').encode()).hexdigest()
            self.assertEqual(json.loads(packet),["S","day",[["tie",1,["x"*62]],["long",1,long_digest],
                                                          ["empty",0,[]]]])
            index.write_bytes(packet)
            result = json.loads(subprocess.check_output(command+["--mixed-membership",index,replies[1]]))
            self.assertEqual(result["availableIds"], ["x"*62,"x"*63])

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

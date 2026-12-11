import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RebuildTest(unittest.TestCase):
    def test_cli(self):
        def manifest(first, last, values):
            digest = lambda value: hashlib.sha256(value.encode()).hexdigest()
            return dict(startDate=first, endDate=last, sha256=digest("file"),
                        headerSha256=digest("header"), dateFields=["Y", "M", "D"],
                        dailySha256=[digest(s) for s in values])

        with tempfile.TemporaryDirectory() as tmp:
            old, new = (Path(tmp)/name for name in ("old", "new"))
            old.write_text(json.dumps(manifest("2024-02-27", "2024-03-02", "abcde")))
            current = manifest("2024-02-28", "2024-03-03", "bcDef")
            command = [sys.executable, Path(__file__).with_name("plan-export-rebuilds.py"), old, new, "--window"]
            def check(width, expected):
                new.write_text(json.dumps(current))
                self.assertEqual(json.loads(subprocess.check_output(command+[str(width)])), expected)
            check(2, {"reusable": 1, "rebuildStarts": ["2024-02-29", "2024-03-01", "2024-03-02"]})
            check(6, {"reusable": 0, "rebuildStarts": []})
            cache = Path(tmp)/"cached.json"
            cached_cmd = command + ["2", "--cached-starts", cache]
            for inventory, reusable in [([], 0), (["2024-02-27"], 0), (["2024-02-28"], 1),
                                        (["2024-02-29"], 0)]:
                cache.write_text(json.dumps(inventory))
                result = json.loads(subprocess.check_output(cached_cmd))
                self.assertEqual(result["reusable"], reusable)
                starts = ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02"]
                self.assertEqual(result["rebuildStarts"], starts[reusable:])
            for bad in [None, ["2024-03-02"], ["2024-02-28"]*2, [7]]:
                cache.write_text(json.dumps(bad))
                result = subprocess.run(cached_cmd, capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
            current["headerSha256"] = "0"*64
            check(2, {"reusable": 0, "rebuildStarts": ["2024-02-28","2024-02-29","2024-03-01","2024-03-02"]})
            for bad in [dict(current, dailySha256=[]), dict(current, sha256=None), {}]:
                new.write_text(json.dumps(bad))
                result = subprocess.run(command+["2"], capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")

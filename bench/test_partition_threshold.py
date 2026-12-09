import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("check-partition-threshold.py")


class PartitionThresholdTest(unittest.TestCase):
    def check_cli(self, size, matched, *args):
        with tempfile.TemporaryDirectory() as directory:
            roster = Path(directory) / "roster.json"
            replies = Path(directory) / "replies.json"
            roster.write_text(json.dumps([["A", size]]), encoding="utf-8")
            replies.write_text(json.dumps([["A", matched]]), encoding="utf-8")
            return subprocess.run([sys.executable, str(SCRIPT), *args, str(roster), str(replies)],
                                  capture_output=True, text=True)

    def test_percentage_boundary_uses_exact_integer_math(self):
        for size in (1251, 10**18 + 1):
            threshold = (40 * size + 99) // 100
            for matched, verdict in ((threshold - 1, "no"), (threshold, "yes")):
                with self.subTest(size=size, matched=matched):
                    run = self.check_cli(size, matched, "--percent", "40")
                    self.assertEqual(run.returncode, 0, run.stderr)
                    report = json.loads(run.stdout)
                    self.assertEqual((report["threshold"], report["population"], report["verdict"]),
                                     (threshold, size, verdict))

    def test_empty_population_and_invalid_targets(self):
        for args, code in ((["--percent", "0"], 1), (["--percent", "101"], 2),
                           (["--percent", "20", "--threshold", "1"], 2)):
            run = self.check_cli(0, 0, *args)
            self.assertEqual((run.returncode, run.stdout), (code, ""))
        run = self.check_cli(0, 0, "--threshold", "0")
        self.assertEqual(json.loads(run.stdout), {"threshold": 0, "lower": 0, "upper": 0,
                                                 "verdict": "yes", "pending": []})

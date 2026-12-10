import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("merge-har-confusion.py")
codec = runpy.run_path(str(SCRIPT))


class ConfusionPacketTest(unittest.TestCase):
    def test_first_and_last_error_bits_keep_direction(self):
        matrix = [[0] * 6 for _ in range(6)]
        matrix[0][0], matrix[0][1] = 7, 2
        matrix[5][4], matrix[5][5] = 3, 11
        expected = ["A", [9, 0, 0, 0, 0, 14], "20000001", [2, 3]]
        self.assertEqual(codec["encode"]("A", matrix), expected)
        self.assertEqual(codec["decode"](expected), ("A", matrix))

    def test_invalid_masks_and_impossible_counts(self):
        totals = [1, 0, 0, 0, 0, 0]
        for mask, counts in [("40000000", [1]), ("00000001", []),
                             ("00000001", [True]), ("00000001", [2])]:
            with self.subTest(mask=mask, counts=counts), self.assertRaises(ValueError):
                codec["decode"](["A", totals, mask, counts])

    def test_same_size_stale_report_fails_before_any_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            packets = Path(tmp) / "reports.jsonl"
            # Both workers submitted two windows; B carries the wrong actual class.
            rows = [[worker, [2, 0, 0, 0, 0, 0], "00000000", []] for worker in ("A", "B")]
            packets.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
            cmd = [sys.executable, "-I", str(SCRIPT), str(packets)]
            roster = subprocess.run(cmd + ["--expect-worker", "A", "--expect-worker", "B"],
                                    capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(roster.stdout)["observations"], 4)
            flags = "--expect-totals A 2 0 0 0 0 0 --expect-totals B 0 2 0 0 0 0".split()
            checked = subprocess.run(cmd + flags, capture_output=True, text=True)
            self.assertEqual((checked.returncode, checked.stdout), (1, ""))
            self.assertIn("line 2: B: expected class totals", checked.stderr)

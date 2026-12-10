import itertools
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-block-reads.py")))["plan"]


class BlockReadPlanTest(unittest.TestCase):
    def test_ranges_match_exhaustive_partitions(self):
        for mask in range(128):
            selected = [b for b in range(7) if mask & (1 << b)]
            for limit in range(1, 5):
                result = plan([7, f"{mask:02x}"], 20, 3, limit)
                ranges = result["dataRowRanges"]
                covered = {i for start, end in ranges for i in range(start, end + 1)}
                required = {i for b in selected for i in range(3*b+1, min(20, 3*b+3)+1)}
                self.assertTrue(required <= covered <= set(range(1, 21)))
                self.assertLessEqual(len(ranges), limit)
                # Split the ordered marked blocks at every possible set of boundaries.
                sizes = []
                if selected:
                    for cuts in itertools.combinations(range(1, len(selected)), min(limit, len(selected)) - 1):
                        bounds = (0, *cuts, len(selected))
                        sizes.append(sum(min(20, 3*selected[j-1]+3) - 3*selected[i]
                                         for i, j in zip(bounds, bounds[1:])))
                self.assertEqual(result["rowsToRead"], min(sizes, default=0))
                self.assertEqual(len(covered), result["rowsToRead"])

    def test_row_budget_exit_preserves_complete_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            packet = Path(tmp, "blocks.json")
            packet.write_text('[3,"05"]', encoding="utf-8")
            cmd = [sys.executable, str(Path(__file__).with_name("plan-block-reads.py")), str(packet),
                   "--rows", "8", "--block-width", "3", "--max-reads", "1"]
            plain = subprocess.check_output(cmd)
            for budget, code in [(8, 0), (7, 3), (0, 3)]:
                run = subprocess.run(cmd + ["--max-rows", str(budget)], capture_output=True)
                self.assertEqual((run.returncode, run.stdout, run.stderr), (code, plain, b""))
            packet.write_text('[3,"00"]', encoding="utf-8")
            subprocess.run(cmd + ["--max-rows", "0"], check=True, capture_output=True)
            bad = subprocess.run(cmd + ["--max-rows", "-1"], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (2, b""))

    def test_row_only_budget_against_all_partitions(self):
        for mask in range(64):
            marked = [i for i in range(6) if mask & (1 << i)]
            candidates = []
            for cuts in range(1 << max(0, len(marked) - 1)):
                ranges = []
                for i, block in enumerate(marked):
                    end = min(17, 3 * block + 3)
                    if i == 0 or cuts & (1 << (i - 1)):
                        ranges.append([3 * block + 1, end])
                    else:
                        ranges[-1][1] = end
                candidates.append((len(ranges), sum(b - a + 1 for a, b in ranges)))
            for budget in range(18):
                result = plan([6, f"{mask:02x}"], 17, 3, max_rows=budget)
                feasible = [pair for pair in candidates if pair[1] <= budget]
                expected = min(feasible) if feasible else min(candidates, key=lambda pair: pair[::-1])
                self.assertEqual((len(result["dataRowRanges"]), result["rowsToRead"]), expected)

    def test_format_and_padding(self):
        self.assertEqual(plan([0, ""], 0, 2, 1)["dataRowRanges"], [])
        self.assertEqual(plan([9, "0101"], 17, 2, 2)["dataRowRanges"], [[1, 2], [17, 17]])
        for packet in ([1, "02"], [1, "0"], [1, " 1"], [True, "01"], [2, "01"], {}, None):
            with self.subTest(packet=packet), self.assertRaises(ValueError):
                plan(packet, 2, 2, 1)

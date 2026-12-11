from itertools import combinations
from pathlib import Path
import random
import runpy
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-review-backups.py")))["plan"]


class BackupPlannerTest(unittest.TestCase):
    def test_small_allocations(self):
        rng = random.Random(729)
        for _ in range(40):
            rows = [[str(i), rng.randrange(4), rng.randrange(8)] for i in range(8)]
            for slots in range(9):
                result = plan(rows, 4, slots)
                copies = {key: (source, backup) for key, source, backup in result["copies"]}
                self.assertLessEqual(len(copies), slots)
                def losses(selected):
                    amounts = [0]*4
                    for key, worker, size in rows:
                        if key not in selected:
                            amounts[worker] += size
                    return amounts
                actual = losses(copies)
                self.assertEqual(actual, result["singleOutageBytes"])
                for key, worker, _ in rows:
                    if key in copies:
                        self.assertEqual(copies[key], (worker, (worker+1)%4))
                best = min((max(v),sum(v)) for selected in combinations([r[0] for r in rows], slots)
                           for v in [losses(selected)])
                self.assertEqual((result["worstOutageBytes"],sum(actual)), best)
                self.assertEqual(result, plan(list(reversed(rows)), 4, slots))

    def test_boundaries(self):
        self.assertEqual(plan([], 3, 10)["singleOutageBytes"], [0,0,0])
        self.assertEqual(plan([["a",0,0]], 3, 10)["copies"], [])
        for rows in ([["a",0,1],["a",1,2]], [["a",True,1]], [["a",0,-1]], [["a",2,1]]):
            with self.assertRaises(ValueError):
                plan(rows, 2, 1)

    def test_minimum_slots_for_limit(self):
        rng = random.Random(127)
        for _ in range(25):
            rows = [[str(i), rng.randrange(3), rng.randrange(8)] for i in range(7)]
            scored = []
            for n in range(len(rows)+1):
                for selected in combinations(rows, n):
                    costs = [sum(r[2] for r in rows if r[1] == worker and r not in selected)
                             for worker in range(3)]
                    scored.append((max(costs), n))
            for cap in range(max(p for p, _ in scored)+2):
                result = plan(rows, 3, max_outage_bytes=cap)
                self.assertLessEqual(result["worstOutageBytes"], cap)
                self.assertEqual(len(result["copies"]), min(n for peak, n in scored if peak <= cap))

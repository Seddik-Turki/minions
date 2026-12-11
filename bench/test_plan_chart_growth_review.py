import itertools
import random
import runpy
import unittest
from pathlib import Path

plan = runpy.run_path(str(Path(__file__).with_name("plan-chart-growth-review.py")))["plan"]


class GrowthReviewTests(unittest.TestCase):
    def test_oracle(self):
        rng = random.Random(982)
        for _ in range(400):
            error = rng.choice([0, 1, 2, 4])
            rows = [[name, rng.choice([0, 1, 4, 97, 100]), rng.choice([0, 2, 5, 99, 100])]
                    for name in ("A", "B", "C")]
            readings = {(name, period): value for name, a, b in rows
                        for period, value in (("start", a), ("end", b))}
            exact = set(rng.sample(list(readings), rng.randrange(4)))
            known = [[*cell, readings[cell]] for cell in exact]
            result = plan(rows, error, known)
            gains = {name: b-a for name, a, b in rows}
            leaders = [name for name in gains if gains[name] == max(gains.values())]
            self.assertEqual(result["leaders"], leaders)
            if len(leaders) != 1:
                self.assertEqual(result["status"], "observed_tie")
                continue
            def certifies(cells):
                scores = {}
                for name, a, b in rows:
                    # Drive the winner down and every rival up at the same time.
                    direction = 1 if name == leaders[0] else -1
                    if (name, "start") not in cells:
                        a = max(0, min(100, a + direction*error))
                    if (name, "end") not in cells:
                        b = max(0, min(100, b - direction*error))
                    scores[name] = b-a
                return all(scores[leaders[0]] > scores[k] for k in scores if k != leaders[0])
            chosen = set(map(tuple, result["checks"]))
            self.assertTrue(chosen.isdisjoint(exact))
            self.assertTrue(certifies(chosen | exact))
            minimum = next(n for n in range(7) if any(certifies(exact | set(subset))
                           for subset in itertools.combinations(readings.keys() - exact, n)))
            self.assertEqual(len(result["checks"]), minimum)

    def test_corrected_readings(self):
        rows = [["Laptop",39,70],["Smartphone",29,63],["Tablets",5,40]]
        out = plan(rows)
        self.assertEqual(len(out["checks"]), 4)
        exact = [[name, period, next(row[1 if period == "start" else 2] for row in rows if row[0] == name)]
                 for name, period in out["checks"]]
        self.assertEqual(plan(rows, verified=exact)["status"], "confirmed")
        self.assertEqual(plan(rows, verified=[["Tablets","end",39]])["status"], "observed_tie")
        with self.assertRaises(ValueError):
            plan(rows, verified=[["Tablets","end",37]])
        with self.assertRaises(ValueError):
            plan([["A",True,1],["B",0,2]])

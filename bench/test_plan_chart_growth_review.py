import itertools
import random
import runpy
import unittest
from pathlib import Path

plan = runpy.run_path(str(Path(__file__).resolve().parents[1] / "skills/free-sidekick/plan-chart-growth-review.py"))["plan"]


class GrowthReviewTests(unittest.TestCase):
    def test_compare_metrics_against_completions(self):
        from fractions import Fraction
        rng = random.Random(24)
        for _ in range(80):
            rows = [[n, rng.randrange(2, 8), rng.randrange(8)] for n in ("A", "B", "C")]
            fixed = [[rows[0][0], "end", rows[0][2]]]
            domains = [range(max(0, v-1), v+2) if (n, i) != ("A", 1) else [v]
                       for n, *pair in rows for i, v in enumerate(pair)]
            possible = set()
            guaranteed = {"A", "B", "C"}
            for cells in itertools.product(*domains):
                pairs = list(zip(cells[::2], cells[1::2]))
                common = set("ABC")
                for scores in ([y-x for x, y in pairs], [Fraction(y-x, x) for x, y in pairs]):
                    winners = {n for n, score in zip("ABC", scores) if score == max(scores)}
                    common &= winners
                    guaranteed &= winners if len(winners) == 1 else set()
                possible |= common
            result = plan(rows, verified=fixed, compare_metrics=True)
            self.assertEqual(result["possibleSharedLeaders"], sorted(possible))
            self.assertEqual(result["guaranteedWinner"], next(iter(guaranteed), None))
            self.assertEqual(result["status"], "confirmed" if guaranteed else "unresolved" if possible else "disjoint")
        rows = [["A", 1, 5], ["B", 10, 20]]
        self.assertEqual(plan(rows, compare_metrics=True)["checks"], [["A", "start"]])
        self.assertEqual(plan(rows, verified=[["A", "start", 0]], compare_metrics=True)["status"], "undefined")

    def test_joint_checks(self):
        rows = [["A", 82, 83], ["B", 80, 84], ["C", 71, 72]]
        result = plan(rows, joint_checks=True)
        self.assertEqual(result["checks"], [["B", "start"], ["B", "end"]])
        self.assertEqual(plan(rows, verified=[["B", "start", 80]], joint_checks=True)["checks"],
                         [["B", "end"]])
        for example in ([["A", 9, 21], ["B", 23, 41]], [["A", 4, 6], ["B", 4, 6]]):
            self.assertEqual(plan(example, joint_checks=True)["status"], "no_unique_shared_winner")
        self.assertEqual(plan([["A", 0, 5], ["B", 2, 6]], joint_checks=True)["status"], "verify_baseline")
        # A positive start that might be zero must be verified to certify either winner jointly.
        rows = [["A", 1, 10], ["B", 5, 5]]
        self.assertIn(["A", "start"], plan(rows, joint_checks=True)["checks"])

    def test_joint_checks_regrade_corrected_readings(self):
        rows = [["A", 3, 3], ["B", 4, 3]]
        first = plan(rows, joint_checks=True)
        self.assertEqual(first["leaders"], ["A"])
        tied = plan(rows, verified=[["B", "end", 4]], joint_checks=True)
        self.assertEqual(tied["status"], "no_unique_shared_winner")
        self.assertEqual(tied["leaders"], ["A", "B"])
        corrected = {"A": {"start": 4, "end": 2}, "B": {"start": 3, "end": 4}}
        verified = [[n, k, corrected[n][k]] for n, k in first["checks"]]
        final = plan(rows, verified=verified, joint_checks=True)
        self.assertEqual((final["status"], final["leaders"], final["checks"]),
                         ("confirmed", ["B"], []))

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

    def test_tie_certificates(self):
        # Enumerate all completions and all review subsets independently of the planner.
        for rows in ([["A",0,0],["B",100,100],["C",10,9]],
                     [["A",10,20],["B",15,25],["C",30,40]]):
            cells = [(name,field) for name,_,_ in rows for field in ("start","end")]
            values = [v for _,a,b in rows for v in (a,b)]
            expected = plan(rows)["leaders"]
            changes = []
            for actual in itertools.product(*(range(max(0,v-1),min(100,v+1)+1) for v in values)):
                gains = [b-a for a,b in zip(actual[::2],actual[1::2])]
                if [r[0] for r,g in zip(rows,gains) if g == max(gains)] != expected:
                    changes.append(sum(1 << i for i,(a,b) in enumerate(zip(values,actual)) if a != b))
            for known in range(1 << len(cells)):
                exact = [[*cell,v] for i,(cell,v) in enumerate(zip(cells,values)) if known & (1 << i)]
                result = plan(rows,verified=exact,confirm_ties=True)
                selected = sum(1 << cells.index(tuple(cell)) for cell in result["checks"])
                self.assertFalse(selected & known)
                self.assertTrue(all((selected | known) & change for change in changes))
                minimum = min(mask.bit_count() for mask in range(1 << len(cells))
                              if all((mask | known) & change for change in changes))
                self.assertEqual(len(result["checks"]), minimum)
                self.assertEqual(result["status"], "review" if minimum else "confirmed")
                self.assertEqual(result["leaders"], expected)

    def test_relative_against_every_completion(self):
        from fractions import Fraction
        for starts in itertools.product((1, 3), repeat=2):
            for ends in itertools.product((0, 2, 4), repeat=2):
                rows = [[name, x, y] for name, x, y in zip("AB", starts, ends)]
                base = [n for _,x,y in rows for n in (x,y)]
                cells = [(name,field) for name in "AB" for field in ("start","end")]
                def winners(values):
                    a,b,c,d = values
                    if min(a,c) == 0:
                        return []
                    rates = [Fraction(b-a,a), Fraction(d-c,c)]
                    return [k for k,v in zip("AB",rates) if v == max(rates)]
                expected = winners(base)
                bad = []
                for vals in itertools.product(*(range(max(0,v-1),v+2) for v in base)):
                    if winners(vals) != expected:
                        bad.append(sum(1<<i for i,(x,y) in enumerate(zip(vals,base)) if x != y))
                for fixed in range(16):
                    known = [[*cell,base[i]] for i,cell in enumerate(cells) if fixed & (1<<i)]
                    out = plan(rows,verified=known,relative=True,confirm_ties=True)
                    self.assertEqual(out["leaders"], expected)
                    mask = sum(1<<cells.index(tuple(cell)) for cell in out["checks"])
                    self.assertTrue(all((fixed | mask) & delta for delta in bad))
                    self.assertEqual(mask.bit_count(), min(m.bit_count() for m in range(16)
                                     if all((fixed | m) & delta for delta in bad)))

    def test_zero_and_corrected_relative_baseline(self):
        rows = [["A",0,8],["B",4,8]]
        self.assertEqual(plan(rows,relative=True)["checks"], [["A","start"]])
        self.assertEqual(plan(rows,relative=True,verified=[["A","start",0]])["status"], "undefined")
        self.assertEqual(plan(rows,relative=True,verified=[["A","start",1]])["leaders"], ["A"])
        self.assertEqual(plan(rows,relative=True,error=0)["status"], "undefined")

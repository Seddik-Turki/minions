from itertools import combinations
from hashlib import sha256
from pathlib import Path
import runpy
import unittest


sampler = runpy.run_path(str(Path(__file__).with_name("size-review-sample.py")))
minimum_checks = sampler["minimum_checks"]


class ReviewSampleTests(unittest.TestCase):
    def test_two_provider_overlap_and_unique_ids_within_each_provider(self):
        plan = sampler["two_provider_overlap"]
        for total, shared in [(562, 281), (600, 276), (681, 26), (682, 0)]:
            shares, overlap = plan(2500, 25, 95, total, [2500, 2500])
            self.assertEqual((sum(shares), overlap), (total, shared))
        with self.assertRaises(ValueError):
            plan(2500, 25, 95, 561, [2500, 2500])
        shares, overlap = plan(5, 1, 100, 10, [5, 5])
        self.assertEqual((shares, overlap), ([5, 5], 5))
        result = sampler["draw_ids"](b'["a","b","c","d","e"]', 5, 5,
                                     slots={"A":[1,3], "B":[2]}, shares=[4,3], overlap=2)
        pools = [[i for row in result["assignments"] if row["provider"] == p for i in row["ids"]]
                 for p in ("A", "B")]
        self.assertEqual([len(set(p)) for p in pools], [4, 3])
        self.assertEqual(len(set(pools[0]).intersection(pools[1])), 2)
        self.assertCountEqual(set(pools[0]).union(pools[1]), result["selectedIds"])

    def test_capped_provider_optima(self):
        for cap, want in [(282, 922), (300, 720), (334, 683), (335, 682), (341, 682)]:
            self.assertEqual(minimum_checks(2500, 25, 95, workers=2, caps=[3*cap, cap]), want)
        with self.assertRaisesRegex(ValueError, "capacity"):
            minimum_checks(2500, 25, 95, workers=2, caps=[843, 281])
        self.assertEqual(sampler["capped_shares"](11, [1, 2, 10, 10]), [1, 2, 4, 4])
        self.assertEqual(sampler["capped_shares"](12, [1, 2, 10, 10]), [1, 2, 5, 4])

    def test_provider_deal_keeps_original_worker_numbers(self):
        slots = sampler["provider_slots"](["A", "B", "A", "C", "A"])
        for count in range(1, 10):
            report = sampler["draw_ids"](b'["0","1","2","3","4","5","6","7","8"]', 9, count, slots=slots)
            shares = report["assignments"]
            self.assertCountEqual([i for row in shares for i in row["ids"]], report["selectedIds"])
            for index, (name, workers) in enumerate(slots.items()):
                total = count // 3 + (index < count % 3)
                for offset, worker in enumerate(workers):
                    ids = [i for row in shares if (row["provider"], row["worker"]) == (name, worker)
                           for i in row["ids"]]
                    self.assertEqual(len(ids), total // len(workers) + (offset < total % len(workers)))
        for bad in (["A", "A"], ["A", " A"], ["", "B"]):
            with self.assertRaises(ValueError):
                sampler["provider_slots"](bad)

    def test_worker_outage_thresholds_and_random_deal(self):
        for workers, expected in [(2, 682), (3, 555), (4, 515), (8, 471), (16, 453)]:
            self.assertEqual(minimum_checks(2500, 25, 95, workers=workers), expected)
        for args in [(5, 1, 1, 2), (6, 2, 100, 2), (3, 2, 95, 1)]:
            with self.assertRaises(ValueError):
                minimum_checks(*args[:3], workers=args[3])
        self.assertEqual(minimum_checks(5, 2, 100, workers=10), 5)
        report = sampler["draw_ids"](b'["a","b","c","d","e"]', 5, 5, 3)
        shares = report["assignments"]
        self.assertEqual([(s["worker"], len(s["ids"])) for s in shares], [(1, 2), (2, 2), (3, 1)])
        self.assertCountEqual([item for share in shares for item in share["ids"]], report["selectedIds"])

    def test_arbitrary_missing_reviews_against_exhaustive_subsets(self):
        for n in range(1, 8):
            for errors in range(1, n + 1):
                for missing in range(errors):
                    for confidence in (1, 50, 95, 100):
                        for size in range(n + 1):
                            samples = list(combinations(range(n), size))
                            hits = sum(sum(i < errors for i in s) > missing for s in samples)
                            if 100 * hits >= confidence * len(samples):
                                break
                        self.assertEqual(minimum_checks(n, errors, confidence, missing), size)
        for missing in (-1, 3):
            with self.assertRaises(ValueError):
                minimum_checks(10, 3, 95, missing)

    def test_roster_draw_preserves_identity_and_order(self):
        raw = b'\xef\xbb\xbf["02","2","Z","a"]\r\n'
        ids = ["02", "2", "Z", "a"]
        for count in (1, 3, 4):
            report = sampler["draw_ids"](raw, len(ids), count)
            chosen = report["selectedIds"]
            self.assertEqual(len(chosen), count)
            self.assertEqual(chosen, [item for item in ids if item in chosen])
            self.assertEqual(report["rosterSha256"], sha256(raw).hexdigest())
        for bad in (b'["a","a"]', b'["a",1]', b'[" ","b"]', b'["a"]', b'{}'):
            with self.assertRaises(ValueError):
                sampler["draw_ids"](bad, 2, 1)

    def test_every_subset_on_small_populations(self):
        for n in range(1, 9):
            for errors in range(1, n + 1):
                affected = set(range(errors))
                rates = []
                for size in range(n + 1):
                    samples = list(combinations(range(n), size))
                    hits = sum(not affected.isdisjoint(s) for s in samples)
                    rates.append((hits, len(samples)))
                for confidence in range(1, 101):
                    expected = next(i for i, (hits, total) in enumerate(rates)
                                    if 100 * hits >= confidence * total)
                    self.assertEqual(minimum_checks(n, errors, confidence), expected)

    def test_invalid_and_corpus_boundaries(self):
        for args in [(0, 1, 95), (3, 0, 95), (3, 4, 95), (3, 1, 0), (3, 1, 101)]:
            with self.assertRaises(ValueError):
                minimum_checks(*args)
        self.assertEqual(minimum_checks(2500, 25, 95), 281)
        self.assertEqual(minimum_checks(2500, 25, 100), 2476)

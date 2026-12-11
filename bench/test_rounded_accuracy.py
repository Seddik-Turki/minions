import json
import runpy
import subprocess
import sys
import unittest
from collections import defaultdict
from fractions import Fraction
from itertools import combinations, product
from pathlib import Path


summarize = runpy.run_path(str(Path(__file__).with_name("check-rounded-accuracy.py")))["summarize"]


class RoundedAccuracyTest(unittest.TestCase):
    def test_complement_uses_the_same_convention_within_a_shard(self):
        for rule in ("half-up", "half-even", "either", "truncate"):
            for n in (8, 50, 200, 1000):
                groups = defaultdict(set)
                for k in range(n + 1):
                    for convention in (("half-up", "half-even") if rule == "either" else (rule,)):
                        pair = []
                        for count, factor in [(k, 1), (n-k, 10)]:
                            scaled = Fraction(100*factor*count, n)
                            if convention == "truncate":
                                value = int(scaled)
                            elif convention == "half-even":
                                value = round(scaled)
                            else:
                                value = int(scaled + Fraction(1, 2))
                            pair.append(str(value) if factor == 1 else f"{value//10}.{value%10}")
                        groups[tuple(pair)].add(k)
                for (shown, other), counts in groups.items():
                    r = summarize([("a", shown, str(n))], "50", rule, complements=[("a", other)])
                    self.assertEqual(set(range(r["minCorrect"], r["maxCorrect"]+1)), counts)
        for complements in [[("a", "52")], [("b", "50")], [("a", "50"), ("a", "50")]]:
            with self.assertRaises(ValueError):
                summarize([("a", "50", "100")], "50", complements=complements)

    def test_mixed_rounding_at_a_pooled_threshold(self):
        rows = [("A", "51", "200"), ("B", "50", "200")]
        result = summarize(rows, "50.75", shard_rounding=[("B", "half-even")])
        self.assertEqual((result["minCorrect"], result["maxCorrect"], result["verdict"]), (200, 203, "unresolved"))
        self.assertEqual(summarize(rows, "50.75")["verdict"], "fail")
        for overrides in [[("C", "half-even")], [("A", "other")], [("A", "half-up"), ("A", "half-even")]]:
            with self.assertRaises(ValueError):
                summarize(rows, "50", shard_rounding=overrides)

    def test_bounds_match_every_rounded_count(self):
        for n in (1, 3, 8, 32, 80, 99, 100, 201, 1055):
            for digits in (0, 1, 2):
                factor = 10 ** digits
                for rule in ("half-up", "half-even", "truncate"):
                    groups = defaultdict(list)
                    for k in range(n + 1):
                        if rule == "truncate":
                            value = 100 * factor * k // n
                        elif rule == "half-even":
                            value = round(Fraction(100 * factor * k, n))
                        else:
                            value = (200 * factor * k + n) // (2 * n)
                        groups[value].append(k)
                    for value, counts in groups.items():
                        whole, rest = divmod(value, factor)
                        shown = str(whole) if digits == 0 else f"{whole}.{rest:0{digits}d}"
                        result = summarize([("a", shown, str(n))], "50", rule)
                        self.assertEqual((result["minCorrect"], result["maxCorrect"]), (min(counts), max(counts)))

    def test_undocumented_midpoint_rule_accepts_exact_union(self):
        for n in (8, 32, 200, 400):
            for scale in (1, 10):
                groups = defaultdict(set)
                for k in range(n + 1):
                    groups[round(Fraction(100*scale*k, n))].add(k)
                    groups[(200*scale*k+n)//(2*n)].add(k)
                for display, counts in groups.items():
                    shown = str(display) if scale == 1 else f"{display//10}.{display%10}"
                    result = summarize([("a", shown, str(n))], "50", shard_rounding=[("a", "either")])
                    self.assertEqual(set(range(result["minCorrect"], result["maxCorrect"] + 1)), counts)

    def test_gate_and_bad_reports(self):
        rows = [("a", "85.2", "907"), ("b", "85.9", "985"), ("c", "82.7", "1055")]
        for threshold, verdict in [("84.5", "pass"), ("84.55", "unresolved"), ("85", "fail")]:
            self.assertEqual(summarize(rows, threshold)["verdict"], verdict)
        for invalid in [[("a", "50", "3")], [("a", "0", "0")], rows + [rows[0]]]:
            with self.assertRaises(ValueError):
                summarize(invalid, "50")

    def test_require_pass_exit_and_report(self):
        checker = Path(__file__).with_name("check-rounded-accuracy.py")
        base = [sys.executable, str(checker), "--threshold", "50", "--shard", "A", "50", "1000"]
        for extra, verdict, status in [
            ([], "unresolved", 3),
            (["--correct", "A", "499"], "fail", 3),
            (["--correct", "A", "500"], "pass", 0),
        ]:
            plain = subprocess.run(base + extra, capture_output=True)
            gated = subprocess.run(base + extra + ["--require-pass"], capture_output=True)
            self.assertEqual((plain.returncode, gated.returncode), (0, status))
            self.assertEqual(plain.stdout, gated.stdout)
            self.assertEqual(json.loads(gated.stdout)["verdict"], verdict)
        conflict = subprocess.run(base + ["--require-pass", "--correct", "A", "505"], capture_output=True)
        self.assertEqual((conflict.returncode, conflict.stdout), (1, b""))
        self.assertIn(b"conflicts with the shard bounds", conflict.stderr)

    def test_retried_threshold_reply(self):
        checker = Path(__file__).with_name("check-rounded-accuracy.py")
        base = [sys.executable, str(checker), "--threshold", "50", "--missing-shard", "A", "10", "--require-pass"]
        for value, status in [("yes", 0), ("no", 3)]:
            reply = ["--answer-at-least", "A", "5", value]
            once = subprocess.run(base + reply, capture_output=True)
            twice = subprocess.run(base + reply + reply, capture_output=True)
            self.assertEqual((once.returncode, twice.returncode), (status, status))
            self.assertEqual(once.stdout, twice.stdout)
            for other in [("A", "5", "no" if value == "yes" else "yes"), ("B", "5", value), ("A", "6", value)]:
                conflict = subprocess.run(base + ["--answer-at-least", *other] + reply, capture_output=True)
                self.assertEqual((conflict.returncode, conflict.stdout), (1, b""))
                self.assertIn(b"Conflicting --answer-at-least", conflict.stderr)

    def test_assignment_roster(self):
        checker = Path(__file__).with_name("check-rounded-accuracy.py")
        base = [sys.executable, str(checker), "--threshold", "75", "--exact-shard", "Jan", "8", "10",
                "--shard", "Feb", "80", "10", "--require-pass"]
        roster = ["--expect-shard", "Mar", "10", "--expect-shard", "Jan", "10", "--expect-shard", "Feb", "10"]
        for extra, status, message in [
            ([], 1, b"missing ['Mar']"),
            (["--missing-shard", "Apr", "10"], 1, b"unexpected ['Apr']"),
            (["--missing-shard", "Mar", "9"], 1, b"roster expects 10"),
            (["--missing-shard", "Mar", "10"], 3, b"unresolved"),
            (["--exact-shard", "Mar", "9", "10"], 0, b"pass"),
            (["--expect-shard", "Jan", "10"], 1, b"unique roster ID"),
        ]:
            result = subprocess.run(base + roster + extra, capture_output=True)
            self.assertEqual(result.returncode, status)
            if status == 1:
                self.assertEqual(result.stdout, b"")
                self.assertIn(message, result.stderr)
            else:
                self.assertEqual(json.loads(result.stdout)["verdict"], message.decode())

    def test_direct_exact_reports(self):
        rounded = [("a", "50", "1000")]
        exact = [("b", "1", "3")]
        missing = [("c", "10")]
        direct = summarize(rounded, "50", missing_shards=missing, exact_shards=iter(exact))
        equivalent = summarize(rounded, "50", exact_counts=[("b", "1")],
                               missing_shards=missing + [("b", "3")])
        self.assertEqual(direct, equivalent)
        for invalid in [exact * 2, [("a", "1", "3")], [("c", "1", "3")],
                        [("b", "4", "3")], [("b", "1.0", "3")], [("b", "0", "0")]]:
            with self.assertRaises(ValueError):
                summarize(rounded, "50", missing_shards=missing, exact_shards=invalid)
        with self.assertRaises(ValueError):
            summarize([], "50", exact_counts=[("b", "1")], exact_shards=exact)

    def test_offline_worker_bounds_and_recovery(self):
        rows = [("received", "17.93", "2627")]
        missing = [("offline", "320")]
        bounds = summarize(rows, "18", missing_shards=missing)
        self.assertEqual((bounds["minCorrect"], bounds["maxCorrect"]), (471, 791))
        self.assertEqual(bounds["lastWorkerQuestion"], {"shard": "offline", "atLeastCorrect": 60})
        for k, expected in [(0, "fail"), (59, "fail"), (60, "pass"), (320, "pass")]:
            self.assertEqual(summarize(rows, "18", exact_counts=[("offline", str(k))],
                                       missing_shards=missing)["verdict"], expected)
        for invalid in [missing * 2, [("received", "3")], [("offline", "0")]]:
            with self.assertRaises(ValueError):
                summarize(rows, "18", missing_shards=invalid)
        self.assertEqual(summarize([], "18", missing_shards=missing)["verdict"], "unresolved")

    def test_yes_no_reply_preserves_remaining_uncertainty(self):
        def apply(reply):
            return summarize([], "18", exact_shards=[("known", "471", "2627")],
                             missing_shards=[("p12", "320")], answer_at_least=reply)
        for answer, verdict, low, high in [("yes", "pass", 60, 320), ("no", "fail", 0, 59)]:
            result = apply(("p12", "60", answer))
            self.assertEqual(result["verdict"], verdict)
            self.assertEqual((result["minCorrect"], result["maxCorrect"]), (471 + low, 471 + high))
            self.assertEqual(result["shards"]["p12"], dict(observations=320, minCorrect=low, maxCorrect=high))
            self.assertNotIn("lastWorkerQuestion", result)
        for reply in [("p13", "60", "yes"), ("p12", "61", "yes"), ("p12", "60", "maybe")]:
            with self.assertRaises(ValueError):
                apply(reply)

    def test_next_exact_shard(self):
        missing = [("B", "5"), ("A", "5"), ("C", "6")]
        def report(counts):
            return summarize([], "50", missing_shards=missing, exact_counts=counts, suggest_next=True)
        self.assertEqual(report([])["nextExactShard"], {"shard": "C", "rangeWidth": 6})
        self.assertEqual(report([("C", "3")])["nextExactShard"], {"shard": "A", "rangeWidth": 5})
        for settled in [[("C", "6"), ("B", "5")], [("C", "0"), ("B", "0")]]:
            self.assertNotIn("nextExactShard", report(settled))
        self.assertNotIn("nextExactShard", summarize([], "50", missing_shards=missing))

    def test_last_worker_question(self):
        rows = [("A", "50", "1000"), ("B", "50", "1000")]
        self.assertNotIn("lastWorkerQuestion", summarize(rows, "50"))
        partial = summarize(rows, "50", exact_counts=[("A", "498")])
        self.assertEqual(partial["lastWorkerQuestion"], {"shard": "B", "atLeastCorrect": 502})
        for k in range(495, 505):
            final = summarize(rows, "50", exact_counts=[("A", "498"), ("B", str(k))])
            self.assertEqual(final["verdict"], "pass" if k >= 502 else "fail")
            self.assertNotIn("lastWorkerQuestion", final)
        for target in ("0", "100"):
            self.assertNotIn("lastWorkerQuestion", summarize(rows, target))

    def test_follow_up_validates_exact_counts(self):
        rows = [("A", "85.2", "907"), ("B", "85.9", "985"), ("C", "82.7", "1055")]
        for count, verdict in [("872", "fail"), ("873", "pass")]:
            result = summarize(rows, "84.55", exact_counts=[("C", count), ("A", "773")])
            self.assertEqual(result["verdict"], verdict)
            self.assertEqual(result["minCorrect"], result["maxCorrect"])
            self.assertEqual(result["observations"], 2947)
        for replies in [[("C", "874")], [("D", "872")], [("C", "-1")], [("C", "872")] * 2]:
            with self.assertRaises(ValueError):
                summarize(rows, "84.55", exact_counts=replies)

    def test_minimum_corrections_against_all_subsets(self):
        missing = [(name, "2") for name in "ABC"]
        fixed = [("fixed", "1", "1")]
        for values in product(range(3), repeat=3):
            rows = [(name, str(value)) for name, value in zip("ABC", values)]
            for target in ("0", "25", "50", "75", "100"):
                def report(subset):
                    return summarize([], target, exact_counts=subset, missing_shards=missing,
                                     exact_shards=fixed, show_minimum=True)
                final = report(rows)
                ids = final["minimumExactCorrections"]
                kept = [r for r in rows if r[0] in ids]
                self.assertEqual(report(kept)["verdict"], final["verdict"])
                for smaller in combinations(rows, len(kept) - 1) if kept else ():
                    self.assertNotEqual(report(smaller)["verdict"], final["verdict"])
        self.assertIsNone(summarize([], "50", missing_shards=missing,
                                    show_minimum=True)["minimumExactCorrections"])

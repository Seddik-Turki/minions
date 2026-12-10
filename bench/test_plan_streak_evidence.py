import subprocess
import sys
import itertools
import json
import tempfile
import runpy
import unittest
from pathlib import Path

planner = runpy.run_path(str(Path(__file__).with_name("plan-streak-evidence.py")))
plan = planner["plan"]


class EvidenceTests(unittest.TestCase):
    def test_bounds_over_all_completions(self):
        for n in range(7):
            for flags in itertools.product((True, False, None), repeat=n):
                peaks = []
                for values in itertools.product((False, True), repeat=flags.count(None)):
                    replacements = iter(values)
                    complete = [next(replacements) if f is None else f for f in flags]
                    peaks.append(max((sum(run) for flag, run in itertools.groupby(complete) if flag), default=0))
                rows = list(map(list, enumerate(flags)))
                result = plan(rows, 3, include_streak_bounds=True)
                self.assertEqual(result["longestStreak"], {"minimum": min(peaks), "maximum": max(peaks)})
        rows = [["a", None], ["b", True], ["c", None]]
        self.assertNotIn("longestStreak", plan(rows, 2))
        self.assertEqual(plan(rows, 2, {"a": True}, include_streak_bounds=True)["longestStreak"],
                         {"minimum": 2, "maximum": 3})
        self.assertEqual(plan(rows, 2, last_source_digits="100", include_streak_bounds=True)["longestStreak"],
                         {"minimum": 2, "maximum": 2})

    def test_known_witness_is_sufficient_and_minimum(self):
        for flags in itertools.product((True, False, None), repeat=5):
            rows = list(map(list, enumerate(flags)))
            known = [i for i, flag in rows if flag is not None]
            for k in range(1, 7):
                result = plan(rows, k, include_witness=True)
                ids = result["witnessIds"]
                if result["verdict"] == "unresolved":
                    self.assertIsNone(ids)
                    continue

                def settles(selected):
                    partial = [[i, flag if i in selected else None] for i, flag in rows]
                    return plan(partial, k)["verdict"] == result["verdict"]

                self.assertTrue(settles(ids))
                if ids:
                    self.assertFalse(any(settles(s) for s in itertools.combinations(known, len(ids)-1)))

    def test_all_completions_and_minimum_certificates(self):
        for n in range(6):
            for flags in itertools.product((True, False, None), repeat=n):
                missing = frozenset(i for i, flag in enumerate(flags) if flag is None)
                choices = [frozenset(s) for k in range(len(missing)+1)
                           for s in itertools.combinations(missing, k)]
                for threshold in range(1, n+2):
                    def alert(s):
                        bits = [flag is True or i in s for i, flag in enumerate(flags)]
                        return any(all(bits[j:j+threshold]) for j in range(n-threshold+1))
                    answers = {s: alert(s) for s in choices}
                    result = plan(list(map(list, enumerate(flags))), threshold)
                    pivotal = {i for i in missing if any(answers[s] != answers[s | {i}] for s in choices)}
                    self.assertEqual(result["pivotalIds"], sorted(pivotal))
                    verdict = "pass" if all(answers.values()) else "fail" if not any(answers.values()) else "unresolved"
                    self.assertEqual(result["verdict"], verdict)
                    if pivotal:
                        yes, no = map(frozenset, [result["confirmIds"], result["clearIds"]])
                        self.assertTrue(answers[yes])
                        self.assertFalse(answers[missing - no])
                        self.assertEqual(len(yes), min(len(s) for s in choices if answers[s]))
                        self.assertEqual(len(no), min(len(s) for s in choices if not answers[missing-s]))

    def test_last_source_digits_preserve_known_positives(self):
        rows = [["a", True], ["b", None], ["c", False]]
        self.assertEqual(plan(rows, 2, last_source_digits="010")["verdict"], "pass")
        self.assertEqual(plan(rows, 2, last_source_digits="100")["verdict"], "fail")
        for bad in ["", "01", "0100", "0x0", "0\uff110", "011", [0, 1, 0]]:
            with self.assertRaises(ValueError):
                plan(rows, 1, last_source_digits=bad)
        with self.assertRaisesRegex(ValueError, "conflicts"):
            plan(rows, 1, {"b": False}, last_source_digits="010")
        self.assertEqual(plan([], 1, last_source_digits="")["verdict"], "fail")

    def test_tagged_month_reply_through_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            records = Path(directory) / "records.json"
            records.write_text(json.dumps([[1, True], [2, None], [3, False]]))
            reply = records.with_name("reply.json")
            base = [sys.executable, str(Path(__file__).with_name("plan-streak-evidence.py")),
                    str(records), "--threshold", "2"]
            for payload, options, expected in [
                (["aug", "010"], ["--expect-assignment", "aug"], 0),
                (["jul", "010"], ["--expect-assignment", "aug"], 1),
                ("010", ["--expect-assignment", "aug"], 1),
                (["aug", "01"], ["--expect-assignment", "aug"], 1),
                (["aug", None], ["--expect-assignment", "aug"], 1),
                (["aug", "010"], [], 1),
                ("010", [], 0),
            ]:
                with self.subTest(payload=payload, options=options):
                    reply.write_text(json.dumps(payload))
                    result = subprocess.run(base + ["--last-source-digits", str(reply)] + options,
                                            capture_output=True)
                    self.assertEqual(result.returncode, expected, result.stderr)
                    if expected:
                        self.assertEqual(result.stdout, b"")
                    else:
                        self.assertEqual(json.loads(result.stdout)["verdict"], "pass")
            misuse = subprocess.run(base + ["--expect-assignment", "aug"], capture_output=True)
            self.assertEqual(misuse.returncode, 2)
            self.assertEqual(misuse.stdout, b"")

    def test_last_source_mask_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            records = Path(directory) / "records.json"
            reply = records.with_name("reply.json")
            base = [sys.executable, str(Path(__file__).with_name("plan-streak-evidence.py")),
                    str(records), "--threshold", "1", "--include-witness", "--last-source-mask", str(reply)]
            records.write_text(json.dumps([[1, None], [2, None], [3, False]]))
            for payload, options, witness in [
                (0, [], [1, 2, 3]), (1, [], [1]), (2, [], [2]),
                (["aug", 2], ["--expect-assignment", "aug"], [2]),
                (["jul", 2], ["--expect-assignment", "aug"], None),
                (4, [], None), (8, [], None), (-1, [], None), (True, [], None),
                (1.5, [], None), ("2", [], None), (None, [], None),
            ]:
                with self.subTest(payload=payload):
                    reply.write_text(json.dumps(payload))
                    completed = subprocess.run(base + options, capture_output=True)
                    if witness is None:
                        self.assertEqual((completed.returncode, completed.stdout), (1, b""))
                    else:
                        self.assertEqual(completed.returncode, 0, completed.stderr)
                        self.assertEqual(json.loads(completed.stdout)["witnessIds"], witness)
            records.write_text("[]")
            reply.write_text("0")
            self.assertEqual(json.loads(subprocess.check_output(base))["witnessIds"], [])
            both = subprocess.run(base + ["--last-source-digits", str(reply)], capture_output=True)
            self.assertEqual((both.returncode, both.stdout), (2, b""))

    def test_partial_replies_and_retries(self):
        rows = [[1, None], ["1", None], [3, True]]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "reply.json"
            path.write_text(json.dumps([["1", True]]))
            flags = planner["read_replies"]([path, path])
            self.assertEqual(plan(rows, 3, flags)["pivotalIds"], [1])
            other = path.with_name("other.json")
            other.write_text(json.dumps([[1, True]]))
            for paths in [[path, other], [other, path]]:
                self.assertEqual(plan(rows, 3, planner["read_replies"](paths))["verdict"], "pass")
            other.write_text(json.dumps([["1", False]]))
            with self.assertRaisesRegex(ValueError, "conflicting replies"):
                planner["read_replies"]([path, other])
            for reply in [[[9, True]], [[3, False]], [[True, True]], [[1, 1]], [None], {}]:
                other.write_text(json.dumps(reply))
                with self.assertRaises(ValueError):
                    plan(rows, 1, planner["read_replies"]([other]))

    def test_invalid_input_even_after_confirmed_window(self):
        for row in [[1, False], [True, None], ["", True], [2, 1], None]:
            with self.assertRaises(ValueError):
                plan([[1, True], row], 1)

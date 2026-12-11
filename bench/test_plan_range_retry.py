from pathlib import Path
import runpy
import unittest

plan = runpy.run_path(str(Path(__file__).with_name("plan-range-retry.py")))["plan"]


class RangeRetryTest(unittest.TestCase):
    def test_every_cut_reassembles_required_bytes(self):
        data = bytes(range(100))
        spans = [[7, 10], [10, 18], [27, 30], [36, 42]]
        for cut in range(7, 43):
            for discard in (False, True):
                result = plan(spans, cut - 7, discard)
                complete = [(a, b) for a, b in spans if b <= cut]
                self.assertEqual(result["completeSpans"], len(complete))
                if len(complete) == len(spans):
                    self.assertIsNone(result["retrySpan"])
                    self.assertEqual(result["retainPartialBytes"], 0)
                    continue
                a, _ = spans[len(complete)]
                keep = result["retainPartialBytes"]
                start, end = result["retrySpan"]
                self.assertEqual(keep, 0 if discard else len(data[a:cut]))
                self.assertEqual(start, a + keep)
                self.assertEqual(end, spans[-1][1])
                self.assertEqual(data[a:a+keep] + data[start:end], data[a:end])

    def test_bad_input(self):
        for spans in ([], None, [[-1, 1]], [[1, 1]], [[True, 3]], [[1, 2.0]],
                      [[3, 4], [1, 2]], [[0, 4], [3, 5]], [[1, 2, 3]]):
            with self.assertRaises(ValueError):
                plan(spans, 0)
        for received in (-1, 3):
            with self.assertRaises(ValueError):
                plan([[1, 3]], received)

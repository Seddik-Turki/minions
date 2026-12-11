import hashlib
from pathlib import Path
import runpy
import unittest

recover = runpy.run_path(str(Path(__file__).with_name("recover-notice-chunks.py")))["recover"]


class NoticeRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.text = "a\U0001f600bc"
        self.spec = {"wheel": "example.whl", "paths": ["LICENSE"],
                     "sha256": hashlib.sha256(self.text.encode()).hexdigest()}

    def chunk(self, start, end):
        return {**self.spec, "text": self.text[start:end], "start": start, "end": end, "total": 4}

    def test_gaps_and_idempotent_retry(self):
        first, last = self.chunk(0, 2), self.chunk(2, 4)
        for parts, offset in [([], 0), ([last], 0), ([first], 2)]:
            self.assertEqual(recover(self.spec, parts), {"complete": False, "nextOffset": offset})
        self.assertEqual(recover(self.spec, [last, first, last]), {"complete": True, "text": self.text})

    def test_rejects_bad_replies_even_after_a_gap(self):
        last = self.chunk(2, 4)
        for parts in ([last, self.chunk(3, 4)], [last, dict(last, text="xx")],
                      [dict(last, start=True)], [dict(last, wheel="old.whl")],
                      [self.chunk(0, 2), dict(last, total=5)], [dict(self.chunk(0, 4), text="abcd")]):
            with self.subTest(parts=parts), self.assertRaises(ValueError):
                recover(self.spec, parts)

    def test_missing_ranges_include_unknown_end_and_skip_duplicates(self):
        middle = self.chunk(1, 3)
        for parts, expected in [([], [[0, None]]), ([middle, middle], [[0, 1], [3, 4]]),
                                ([self.chunk(0, 4)], [])]:
            with self.subTest(parts=parts):
                original = recover(self.spec, parts)
                report = recover(self.spec, parts, include_missing_ranges=True)
                self.assertEqual(report, {**original, "missingRanges": expected})

    def test_empty_body_requires_evidence(self):
        spec = {**self.spec, "sha256": hashlib.sha256(b"").hexdigest()}
        self.assertFalse(recover(spec, [])["complete"])
        self.assertEqual(recover(spec, [{**spec, "text": "", "start": 0, "end": 0, "total": 0}]),
                         {"complete": True, "text": ""})

import base64
import runpy
import unittest
from pathlib import Path

codec = runpy.run_path(str(Path(__file__).with_name("review-cache-bitmap.py")))
encode, decode = codec["encode"], codec["decode"]


class ReviewBitmapTest(unittest.TestCase):
    roster = [f"{i:064x}" for i in range(9)]

    def test_all_subsets(self):
        for bits in range(512):
            cached = [k for i, k in enumerate(self.roster) if bits & (1 << i)]
            packet = encode(self.roster[::-1], "lint/v1", cached + ["f" * 64])
            self.assertEqual(base64.b64decode(packet[1]), bits.to_bytes(2, "little"))
            self.assertEqual(decode(self.roster, "lint/v1", packet), cached)
        self.assertEqual(decode([], "lint/v1", encode([], "lint/v1", [])), [])

    def test_reject_incompatible_input(self):
        packet = encode(self.roster, "lint/v1", [])
        with self.assertRaises(ValueError):
            decode(self.roster, "lint/v2", packet)
        with self.assertRaises(ValueError):
            decode(self.roster[:-1] + ["f" * 64], "lint/v1", packet)
        for payload in ("", "!!!!", base64.b64encode(bytes([0, 2])).decode()):
            with self.assertRaises(ValueError):
                decode(self.roster, "lint/v1", [packet[0], payload])
        for invalid in ([True], ["bad"], self.roster * 2):
            with self.assertRaises(ValueError):
                encode(invalid, "lint/v1", [])

    def test_missing_across_workers(self):
        a = encode(self.roster, "v1", self.roster[:4])
        b = encode(self.roster, "v1", self.roster[2:7])
        target = self.roster[1:] + ["f" * 64]
        for packets in ([a, b], [b, a, b]):
            self.assertEqual(codec["missing"](self.roster, "v1", target[::-1], packets), target[6:])
        self.assertEqual(codec["missing"](self.roster, "v1", target, []), target)
        with self.assertRaises(ValueError):
            codec["missing"](self.roster, "v1", [], [a, encode(self.roster, "v2", [])])

from pathlib import Path
import json
import runpy
import unittest

api = runpy.run_path(str(Path(__file__).with_name("pack-proofreading-edits.py")))
change_packet = api["change_packet"]


class ProofreadingPacketTest(unittest.TestCase):
    def test_zero_context_preserves_text(self):
        self.assertEqual(change_packet("α", "a\r\nb\r\nc", "A\r\nb\r\nC", 0),
                         ["α", [[0, 1, "a\r\n", "A\r\n"], [2, 3, "c", "C"]]])
        self.assertEqual(change_packet("x", "", "😀"), ["x", [[0, 0, "", "😀"]]])
        self.assertEqual(change_packet("x", "é\n", ""), ["x", [[0, 1, "é\n", ""]]])
        self.assertEqual(change_packet("x", "same", "same"), ["x", []])

    def test_byte_limit_counts_page_commas_and_lf(self):
        report = change_packet('α"', "a\nb\nc", "😀\nb\nC", 0)
        full = api["json_bytes"](report) + b"\n"
        packets = api["packet_lines"]
        self.assertEqual(packets(report, len(full)), [full])
        split = packets(report, len(full) - 1)
        self.assertEqual([json.loads(line) for line in split],
                         [[report[0], [hunk]] for hunk in report[1]])
        limit = max(map(len, split))
        self.assertEqual(packets(report, limit), split)
        with self.assertRaisesRegex(ValueError, "Edit block"):
            packets(report, limit - 1)
        empty = [report[0], []]
        length = len(api["json_bytes"](empty)) + 1
        self.assertEqual(packets(empty, length), [api["json_bytes"](empty) + b"\n"])
        with self.assertRaisesRegex(ValueError, "Empty page packet"):
            packets(empty, length - 1)

    def test_line_fallback_preserves_order_and_coordinates(self):
        for old, new in [("a\r\nb\nc", "é\n"), ("z\n", "😀\nx\ny"), ("", "a\nb\n")]:
            report = change_packet("p", old, new)
            full = api["json_bytes"](report) + b"\n"
            cap = len(full) - 1
            lines = api["packet_lines"](report, cap, split_lines=True)
            self.assertTrue(all(len(line) <= cap for line in lines))
            cursor, output = 0, []
            parts = old.splitlines(keepends=True)
            for line in lines:
                for start, stop, prior, replacement in json.loads(line)[1]:
                    self.assertEqual(start, cursor)
                    self.assertEqual(prior, "".join(parts[start:stop]))
                    output.append(replacement)
                    cursor = stop
            self.assertEqual(cursor, len(parts))
            self.assertEqual("".join(output), new)
            self.assertEqual(api["packet_lines"](report, len(full), split_lines=True), [full])
        with self.assertRaisesRegex(ValueError, "Line pair"):
            api["packet_lines"](change_packet("p", "", "x"*100), 40, split_lines=True)

    def test_rule_line_is_current_and_in_every_packet(self):
        old = "old rule\r\na\nb\nc"
        new = "règle\r\nA\nb\nC"
        report = change_packet("p", old, new, context=0, rule_line=1)
        citation = {"currentLine": 1, "text": "règle\r\n"}
        self.assertEqual(report[2], citation)
        self.assertEqual(report[:2], change_packet("p", old, new, 0))
        cap = len(api["json_bytes"](report))
        parts = api["packet_lines"](report, cap, split_lines=True)
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(p) <= cap and json.loads(p)[2] == citation for p in parts))
        self.assertEqual(api["packet_lines"](report, cap + 1), [api["json_bytes"](report) + b"\n"])
        for number in (0, -1, 5):
            with self.assertRaisesRegex(ValueError, "current text"):
                change_packet("p", old, new, rule_line=number)

    def test_default_context_merges_nearby_edits(self):
        old = "0\n1\n2\n3\n4\n5\n6\n7\n"
        new = old.replace("2", "two").replace("5", "five")
        self.assertEqual(change_packet("p", old, new), ["p", [[0, 8, old, new]]])
        with self.assertRaisesRegex(ValueError, "nonnegative"):
            change_packet("p", old, new, -1)

from pathlib import Path
import runpy
import unittest

change_packet = runpy.run_path(str(Path(__file__).with_name("pack-proofreading-edits.py")))["change_packet"]


class ProofreadingPacketTest(unittest.TestCase):
    def test_zero_context_preserves_text(self):
        self.assertEqual(change_packet("α", "a\r\nb\r\nc", "A\r\nb\r\nC", 0),
                         ["α", [[0, 1, "a\r\n", "A\r\n"], [2, 3, "c", "C"]]])
        self.assertEqual(change_packet("x", "", "😀"), ["x", [[0, 0, "", "😀"]]])
        self.assertEqual(change_packet("x", "é\n", ""), ["x", [[0, 1, "é\n", ""]]])
        self.assertEqual(change_packet("x", "same", "same"), ["x", []])

    def test_default_context_merges_nearby_edits(self):
        old = "0\n1\n2\n3\n4\n5\n6\n7\n"
        new = old.replace("2", "two").replace("5", "five")
        self.assertEqual(change_packet("p", old, new), ["p", [[0, 8, old, new]]])
        with self.assertRaisesRegex(ValueError, "nonnegative"):
            change_packet("p", old, new, -1)

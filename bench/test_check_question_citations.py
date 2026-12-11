from pathlib import Path
import runpy
import unittest


check = runpy.run_path(str(Path(__file__).with_name("check-question-citations.py")))["check"]


class CitationScopeTest(unittest.TestCase):
    packet = {"paper": "p", "passages": [[4, "same"], [9, "same"], [12, "shared"]],
              "questions": [["a", "first?", [0, 2]], ["b", "second?", [1, 2]]]}

    def test_scope_uses_slots_even_when_text_matches(self):
        self.assertEqual(check(self.packet, [["b", [2, 1]], ["a", [1]]]),
                         {"kept": [["b", [2, 1]]], "retry": [["a", "outside question scope"]]})
        self.assertEqual(check(self.packet, [["b", [2]], ["a", []]])["kept"], [["a", []], ["b", [2]]])

    def test_retry_and_protocol_errors(self):
        for refs in ([True], [-1], [3], [2, 2], "0", None):
            self.assertEqual(check(self.packet, [["a", refs]])["retry"], [["a", "invalid slots"], ["b", "missing"]])
        for reply in ([["a", []], ["a", []]], [["x", []]], None):
            with self.assertRaises(ValueError):
                check(self.packet, reply)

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

    def test_paper_positions_survive_repacking(self):
        single = {"passages": [[9, "same"], [12, "shared"]], "questions": [["b", "second?", [0, 1]]]}
        reply = [["b", [9, 12]]]
        for packet in (self.packet, single):
            self.assertEqual(check(packet, reply, paper_positions=True)["kept"], reply)
        for value, reason in [(4, "outside question scope"), (1, "invalid positions"), (True, "invalid positions")]:
            result = check(self.packet, [["b", [value]]], paper_positions=True)
            self.assertEqual(result["retry"][-1], ["b", reason])

    def test_retry_and_protocol_errors(self):
        for refs in ([True], [-1], [3], [2, 2], "0", None):
            self.assertEqual(check(self.packet, [["a", refs]])["retry"], [["a", "invalid slots"], ["b", "missing"]])
        for reply in ([["a", []], ["a", []]], [["x", []]], None):
            with self.assertRaises(ValueError):
                check(self.packet, reply)

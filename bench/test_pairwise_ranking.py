import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("ranking", Path(__file__).with_name("check-pairwise-ranking.py"))
ranking = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ranking)


class PairwiseRankingTests(unittest.TestCase):
    def check(self, rows):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pairs.csv"
            path.write_bytes(("higher,lower\r\n" + rows).encode("utf-8-sig"))
            return ranking.check(path, "higher", "lower")

    def test_disconnected_order_respects_all_edges(self):
        result = self.check("B,C\nA,B\nX,Y\nA,B\n")
        self.assertTrue(result["consistent"])
        self.assertEqual((result["comparisons"], result["distinctEdges"]), (4, 3))
        order = result["order"]
        self.assertEqual(set(order), set("ABCXY"))
        for a, b in ("AB", "BC", "XY"):
            self.assertLess(order.index(a), order.index(b))

    def test_uniqueness_and_swap_witness(self):
        for rows in ("", "A,B\nB,C\n"):
            unique = self.check(rows)
            self.assertTrue(unique["uniqueOrder"])
            self.assertNotIn("swappableNeighbors", unique)
        fork = self.check("A,C\nB,C\n")
        self.assertFalse(fork["uniqueOrder"])
        self.assertEqual(fork["swappableNeighbors"], fork["order"][:2])
        self.assertEqual(set(fork["swappableNeighbors"]), {"A", "B"})
        self.assertNotIn("uniqueOrder", self.check("A,B\nB,A\n"))

    def test_cycle_cites_source_and_closes(self):
        result = self.check('A,B\nA,B\nB,"C\nC"\n"C\nC",D\nD,A\n')
        edges = result["cycle"]
        self.assertFalse(result["consistent"])
        self.assertEqual({(e["winner"], e["loser"], e["line"]) for e in edges},
                         {("A", "B", 2), ("B", "C\nC", 5), ("C\nC", "D", 7), ("D", "A", 8)})
        self.assertEqual([e["loser"] for e in edges], [e["winner"] for e in edges[1:] + edges[:1]])

    def test_empty_self_loop_and_invalid(self):
        self.assertEqual(self.check("")["order"], [])
        self.assertEqual(self.check("A,A\n")["cycle"], [{"winner": "A", "loser": "A", "line": 2}])
        for bad in ("A\n", "A, \n", 'A,"B'):
            with self.subTest(bad=bad), self.assertRaises((ValueError, ranking.csv.Error)):
                self.check(bad)

import runpy
import unittest
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

module = runpy.run_path(str(Path(__file__).with_name("shortlist-model-prices.py")))


class PriceTests(unittest.TestCase):
    def test_interior_tie_survives(self):
        rates = {"a": (3, 1), "b": (2, 3), "c": (1, 5), "d": (2, 4)}
        rates = {k: tuple(map(Fraction, v)) for k, v in rates.items()}
        choose = module["cheapest"]
        self.assertEqual(choose(rates, 1, 10), {"a", "b", "c"})
        self.assertEqual(choose(rates, 1, 1), {"a"})
        self.assertEqual(choose(rates, 2, 2), {"a", "b", "c"})

    def test_literal_rates_and_tool_flag(self):
        rows = {"a": (True, Decimal("1e-400")), "b": (True, "0"), "c": (1, Decimal(0)),
                "d": (True, None), "e": (True, Decimal("-1"))}
        catalog = {p: {"models": {"X": {"tool_call": tools, "cost": {"input": rate, "output": Decimal(0)}}}}
                   for p, (tools, rate) in rows.items()}
        self.assertEqual(module["offers"](catalog, "X"), {"a": (Decimal("1e-400"), Decimal(0))})
        self.assertEqual(module["offers"](catalog, "x"), {})

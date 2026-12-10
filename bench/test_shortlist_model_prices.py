import json
import runpy
import subprocess
import sys
import tempfile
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
        intervals = module["winning_intervals"](rates, 1, 10)
        self.assertEqual(module["interval_rows"](intervals),
                         [["a", "1", "2"], ["b", "2", "2"], ["c", "2", "10"]])

    def test_provider_scope_before_ranking_and_recovery(self):
        catalog = {p: {"models": {"M": {"tool_call": True, "cost": {"input": n, "output": n}}}}
                   for n, p in enumerate(("free", "primary", "backup"))}
        catalog["empty"] = {"models": {}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "catalog.json"
            path.write_text(json.dumps(catalog))
            cli = [sys.executable, str(Path(__file__).with_name("shortlist-model-prices.py")), str(path), "M"]
            scope = ["--provider", "backup", "--provider", "primary", "--provider", "backup"]
            result = json.loads(subprocess.check_output(cli + scope))
            self.assertEqual(result["providers"], ["backup", "primary"])
            self.assertEqual(result["pricedOffers"], 2)
            self.assertEqual(result["offers"], [["primary", "1", "1"]])
            recovery = json.loads(subprocess.check_output(cli + scope + ["--single-provider-outage"]))
            self.assertEqual(recovery["offers"], [["backup", "2", "2"], ["primary", "1", "1"]])
            self.assertNotIn("winningRatios", recovery)
            explained = json.loads(subprocess.check_output(cli + scope + ["--single-provider-outage",
                                                                           "--show-winning-ratios"]))
            self.assertEqual(explained["winningRatios"], [["primary", "1", "10"]])
            self.assertEqual(explained["winningRatiosAfterLoss"], {"primary": [["backup", "1", "10"]]})
            self.assertEqual(json.loads(subprocess.check_output(cli + ["--provider", "empty"]))["offers"], [])
            typo = subprocess.run(cli + ["--provider", "Primary"], capture_output=True)
            self.assertEqual(typo.returncode, 1)
            self.assertEqual(typo.stdout, b"")

    def test_literal_rates_and_tool_flag(self):
        rows = {"a": (True, Decimal("1e-400")), "b": (True, "0"), "c": (1, Decimal(0)),
                "d": (True, None), "e": (True, Decimal("-1"))}
        catalog = {p: {"models": {"X": {"tool_call": tools, "cost": {"input": rate, "output": Decimal(0)}}}}
                   for p, (tools, rate) in rows.items()}
        self.assertEqual(module["offers"](catalog, "X"), {"a": (Decimal("1e-400"), Decimal(0))})
        self.assertEqual(module["offers"](catalog, "x"), {})

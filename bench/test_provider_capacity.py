from pathlib import Path
import runpy
import unittest


check = runpy.run_path(str(Path(__file__).with_name("check-provider-capacity.py")))["check"]


class ProviderCapacityTests(unittest.TestCase):
    def test_alternatives_are_evaluated_individually(self):
        endpoints = [{"provider": "A", "contextLength": 11, "maxPromptTokens": 8, "maxCompletionTokens": 2},
                     {"provider": "A", "contextLength": 11, "maxPromptTokens": 9, "maxCompletionTokens": 1},
                     {"provider": "B", "contextLength": 11, "maxPromptTokens": 9, "maxCompletionTokens": 2}]
        catalog = {"openRouterFreeEndpoints": [
            {"model": "m", "inputModalities": ["text"], "providers": ["A", "B", "C"],
             "endpointLimits": endpoints}]}
        self.assertEqual(check(catalog, "text", 9, 2, set())["m"],
                         {"documented": ["B"], "possible": ["B", "C"]})
        self.assertEqual(check(catalog, "text", 9, 2, {"B"})["m"],
                         {"documented": [], "possible": ["C"]})
        with self.assertRaisesRegex(ValueError, "Unknown offline"):
            check(catalog, "text", 9, 2, {"D"})

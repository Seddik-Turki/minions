from pathlib import Path
import runpy
import unittest


check = runpy.run_path(str(Path(__file__).with_name("check-provider-capacity.py")))["check"]


class ProviderCapacityTests(unittest.TestCase):
    def test_required_inputs_must_coexist_on_one_model(self):
        catalog = {"openRouterFreeEndpoints": [
            {"model": name, "providers": ["A"], "inputModalities": inputs}
            for name, inputs in [("reader", ["text"]), ("viewer", ["image"]),
                                 ("both", ["image", "text"])] ]}
        for requested in [["image", "text"], ["text", "image", "text"]]:
            self.assertEqual(check(catalog, requested, 10, 5, set()),
                             {"both": {"possible": ["A"], "documented": []}})
        self.assertEqual(check(catalog, ["text", "audio"], 10, 5, set()), {})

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

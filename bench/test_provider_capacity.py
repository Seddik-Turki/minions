from pathlib import Path
import runpy
import unittest


planner = runpy.run_path(str(Path(__file__).with_name("check-provider-capacity.py")))
check = planner["check"]


class ProviderCapacityTests(unittest.TestCase):
    def test_reject_malformed_inventory_before_filtering(self):
        row = {"model": "m", "providers": ["Meta"], "inputModalities": ["text"]}
        for field, value in [("providers", "Meta"), ("inputModalities", "image"),
                             ("providers", [None]), ("model", " ")]:
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                check({"openRouterFreeEndpoints": [{**row, field: value}]}, "image", 1, 1, set())
        for rows in ([row, {**row, "inputModalities": ["image"]}], [row, row]):
            with self.assertRaisesRegex(ValueError, "repeated model"):
                check({"openRouterFreeEndpoints": rows}, "image", 1, 1, set())

    def test_missing_limits_keep_alternative_endpoints_separate(self):
        model = {"model": "m", "inputModalities": ["image"], "providers": ["A", "B", "C", "D"],
                 "endpointLimits": [
                     {"provider": "A", "contextLength": 12, "maxPromptTokens": 10},
                     {"provider": "A", "contextLength": 12, "maxCompletionTokens": 2},
                     {"provider": "B", "contextLength": 11},
                     {"provider": "D"},
                     {"provider": "D", "contextLength": 12, "maxPromptTokens": 10, "maxCompletionTokens": 2}]}
        report = check({"openRouterFreeEndpoints": [model]}, "image", 10, 2, set(), show_missing=True)
        self.assertEqual(report["m"]["missingLimits"], [
            {"provider": "A", "endpointIndex": 0, "required": {"maxCompletionTokens": 2}},
            {"provider": "A", "endpointIndex": 1, "required": {"maxPromptTokens": 10}},
            {"provider": "C", "endpointIndex": None,
             "required": {"contextLength": 12, "maxPromptTokens": 10, "maxCompletionTokens": 2}}])

    def test_reviewer_pairs_require_distinct_models_and_upstreams(self):
        rows = {"m2": {"possible": ["A", "B"], "documented": ["A"]},
                "m1": {"possible": ["A", "B"], "documented": ["A"]}}
        result = planner["reviewer_pairs"](rows)
        self.assertEqual(result["documented"], {"pairCount": 0, "example": None})
        self.assertEqual(result["possible"], {"pairCount": 2, "example": [
            {"model": "m1", "provider": "A"}, {"model": "m2", "provider": "B"}]})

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

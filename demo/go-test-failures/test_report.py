import json
import unittest

from report import failure_index


class FailureIndexTest(unittest.TestCase):
    def test_shared_dependency_and_interleaved_assertion(self):
        rows = [
            {"Action": "build-output", "ImportPath": "dep", "Output": "compiler diagnostic"},
            {"Action": "fail", "Package": "a", "Test": "TestCase/sub"},
            {"Action": "build-output", "ImportPath": "unrelated"},
            {"Action": "fail", "Package": "b", "FailedBuild": "dep"},
            {"Action": "build-fail", "ImportPath": "dep"},
            {"Action": "fail", "Package": "c", "FailedBuild": "dep"},
            {"Action": "fail", "Package": "a"},
            {"Action": "fail", "Package": "d", "FailedBuild": "missing"},
        ]
        result = failure_index(map(json.dumps, rows))
        self.assertEqual(result["builds"], [{"importPath": "dep", "outputLines": [1], "failureLines": [5]}])
        self.assertEqual(result["testFailures"], [{"package": "a", "line": 2, "test": "TestCase/sub"}])
        self.assertEqual(result["packageFailures"], [
            {"package": "b", "line": 4, "failedBuild": "dep"},
            {"package": "c", "line": 6, "failedBuild": "dep"},
            {"package": "a", "line": 7},
            {"package": "d", "line": 8, "failedBuild": "missing"},
        ])

    def test_exact_test_requires_completed_passes(self):
        target = ("example/pkg", "TestFormat/json")
        for actions, passed in [
            ([], False), (["run"], False), (["pass"], False), (["run", "skip"], False),
            (["run", "fail", "run", "pass"], False), (["run", "pass", "run"], False),
            (["run", "pass", "run", "pass"], True),
        ]:
            with self.subTest(actions=actions):
                rows = [{"Package": "elsewhere", "Test": target[1], "Action": "pass"},
                        {"Package": target[0], "Test": "TestFormat", "Action": "pass"}]
                rows.extend({"Package": target[0], "Test": target[1], "Action": a} for a in actions)
                result = failure_index(map(json.dumps, rows), target)["expectedTest"]
                self.assertEqual(result["allRunsPassed"], passed)
                self.assertEqual(result["events"], [{"action": a, "line": i} for i, a in enumerate(actions, 3)])

    def test_truncated_row(self):
        with self.assertRaisesRegex(ValueError, "report line 2"):
            failure_index(['{"Action":"start","Package":"a"}', '{"Action":'])


if __name__ == "__main__":
    unittest.main()

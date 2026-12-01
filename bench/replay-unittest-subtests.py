"""Compare unittest's published summary with the cases visited by one test method."""
import json
import unittest


def observe(outcomes):
    visited = []

    class Matrix(unittest.TestCase):
        def test_platforms(self):
            for index, outcome in enumerate(outcomes):
                with self.subTest(index=index):
                    visited.append(index)
                    if outcome == "skip":
                        self.skipTest("platform unavailable")
                    self.assertEqual(outcome, "pass")

    result = unittest.TestResult()
    Matrix("test_platforms").run(result)
    return {
        "testsRun": result.testsRun,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": len(result.skipped),
        "successful": result.wasSuccessful(),
        "visited": len(visited),
    }


if __name__ == "__main__":
    examples = {name: observe(outcomes) for name, outcomes in [
        ("empty", []), ("one", ["pass"]), ("many", ["pass"] * 12),
        ("mixed", ["pass", "skip", "skip", "fail", "fail"]),
    ]}
    summaries = [{k: v for k, v in examples[name].items() if k != "visited"}
                 for name in ("empty", "one", "many")]
    assert summaries[0] == summaries[1] == summaries[2]
    assert examples["mixed"] == dict(testsRun=1, failures=2, errors=0, skipped=2, successful=False, visited=5)
    print(json.dumps(examples, indent=2))

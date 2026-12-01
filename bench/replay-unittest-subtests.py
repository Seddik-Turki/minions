"""Compare unittest's published summary with the cases visited by one test method."""
import json
import unittest


class MatrixResult(unittest.TestResult):
    """Capture result callbacks for this flat matrix of subtests."""

    def __init__(self):
        super().__init__()
        self.case_events = []

    def addSubTest(self, test, subtest, err):
        super().addSubTest(test, subtest, err)
        outcome = "pass"
        if err is not None:
            outcome = "fail" if issubclass(err[0], test.failureException) else "error"
        self.case_events.append((subtest.id(), outcome))

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.case_events.append((test.id(), "skip"))


def observe(outcomes):
    visited = []

    class Matrix(unittest.TestCase):
        def test_platforms(self):
            for index, outcome in enumerate(outcomes):
                with self.subTest(index=index):
                    visited.append(index)
                    if outcome == "skip":
                        self.skipTest("platform unavailable")
                    if outcome == "error":
                        raise RuntimeError("fixture")
                    self.assertEqual(outcome, "pass")

    result = MatrixResult()
    Matrix("test_platforms").run(result)
    assert [outcome for _, outcome in result.case_events] == list(outcomes)
    assert len({case for case, _ in result.case_events}) == len(visited)
    return {
        "testsRun": result.testsRun,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": len(result.skipped),
        "successful": result.wasSuccessful(),
        "visited": len(visited),
        "caseEvents": result.case_events,
    }


if __name__ == "__main__":
    examples = {name: observe(outcomes) for name, outcomes in [
        ("empty", []), ("one", ["pass"]), ("many", ["pass"] * 12),
        ("mixed", ["pass", "skip", "skip", "fail", "fail"]),
        ("error", ["error"]),
    ]}
    summaries = [{k: v for k, v in examples[name].items() if k not in ("visited", "caseEvents")}
                 for name in ("empty", "one", "many")]
    assert summaries[0] == summaries[1] == summaries[2]
    assert {k: v for k, v in examples["mixed"].items() if k != "caseEvents"} == dict(testsRun=1, failures=2, errors=0, skipped=2, successful=False, visited=5)
    print(json.dumps(examples, indent=2))

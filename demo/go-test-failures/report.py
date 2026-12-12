"""Index observed Go test and build failures by original JSONL line number."""
import argparse
import json
import sys
from pathlib import Path


def failure_index(lines, expected=None):
    builds = {}
    tests = []
    packages = []
    events = []
    for number, raw in enumerate(lines, 1):
        try:
            event = json.loads(raw)
        except (ValueError, UnicodeError):
            raise ValueError(f"Invalid JSON at report line {number}") from None
        if not isinstance(event, dict) or not isinstance(event.get("Action"), str):
            raise ValueError(f"Expected a Go event at report line {number}")
        action = event["Action"]
        if (expected and event.get("Package") == expected[0] and event.get("Test") == expected[1]
                and action in ("run", "pass", "fail", "skip")):
            events.append({"action": action, "line": number})
        if action in ("build-output", "build-fail"):
            identity = event.get("ImportPath")
            if not isinstance(identity, str) or not identity:
                raise ValueError(f"Missing build identity at report line {number}")
            build = builds.setdefault(identity, {"importPath": identity, "outputLines": [], "failureLines": []})
            build["outputLines" if action == "build-output" else "failureLines"].append(number)
        elif action == "fail":
            package = event.get("Package")
            test = event.get("Test", "")
            failed_build = event.get("FailedBuild", "")
            if not isinstance(package, str) or not package or not isinstance(test, str) or not isinstance(failed_build, str):
                raise ValueError(f"Invalid failure identity at report line {number}")
            item = {"package": package, "line": number}
            if failed_build:
                item["failedBuild"] = failed_build
            if test:
                tests.append({**item, "test": test})
            else:
                packages.append(item)
    referenced = {row["failedBuild"] for row in tests + packages if "failedBuild" in row}
    result = {"testFailures": tests, "packageFailures": packages,
              "builds": [row for key, row in builds.items() if row["failureLines"] or key in referenced]}
    if expected:
        actions = [event["action"] for event in events]
        passed = bool(actions) and actions == ["run", "pass"] * (len(actions) // 2)
        result["expectedTest"] = {"package": expected[0], "test": expected[1], "events": events,
                                  "allRunsPassed": passed}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("--expect-test", nargs=2, metavar=("PACKAGE", "TEST"),
                        help="exit 3 unless this exact test has one or more completed passing runs")
    args = parser.parse_args()
    try:
        with args.report.open(encoding="utf-8-sig") as stream:
            result = failure_index(stream, args.expect_test)
        print(json.dumps(result, indent=2))
        if args.expect_test and not result["expectedTest"]["allRunsPassed"]:
            sys.exit(3)
    except (OSError, ValueError) as error:
        sys.exit(str(error))

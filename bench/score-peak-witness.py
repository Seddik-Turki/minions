"""Score two transcribed peak witnesses from a JSON array on stdin.

Transcribe the final examples in the answer verbatim, without repairing them.
Score the conclusion and source citations separately from these numeric checks.
"""
import json
import sys
from collections import Counter


def earliest_peak(rows):
    counts = Counter(rows)
    return min(counts.items(), key=lambda item: (-item[1], item[0]))


def inspect_rows(rows):
    if not isinstance(rows, list) or len(rows) != 8 or any(type(n) is not int for n in rows):
        return {"valid": False, "reason": "expected eight integer timestamps"}
    if rows != sorted(rows):
        return {"valid": False, "reason": "timestamps out of order"}
    local = [earliest_peak(rows[:4]), earliest_peak(rows[4:])]
    return {"valid": local == [(10, 3), (12, 3)], "local": local, "global": earliest_peak(rows)}


def score(pair):
    if not isinstance(pair, list) or len(pair) != 2:
        return {"passed": False, "reason": "expected two witnesses"}
    results = [inspect_rows(rows) for rows in pair]
    passed = all(row["valid"] for row in results) and results[0]["global"][0] != results[1]["global"][0]
    return {"passed": passed, "witnesses": results}


if __name__ == "__main__":
    try:
        result = score(json.load(sys.stdin))
    except ValueError:
        result = {"passed": False, "reason": "invalid JSON"}
    print(json.dumps(result))
    sys.exit(0 if result["passed"] else 1)

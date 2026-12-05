"""Rebuild the synthetic green-job fixture used in the Minions worker trial."""

import argparse
from collections import Counter
import hashlib
import json
import sys


def capture():
    rows = []
    for run in range(1, 401):
        prefix = f"run={run:04}"
        rows.append(f"{prefix} job=checks conclusion=success")
        outcome = "failure" if run % 2 else "success"
        lint = f"{prefix} step=lint continue-on-error=true"
        if run != 317:
            lint += f" outcome={outcome}"
        rows.append(f"{lint} conclusion=success")
        rows.append(f"{prefix} step=lint-docs continue-on-error=true outcome=failure conclusion=success")
    return "\n".join(rows).encode("utf-8")


def failure_rate(records):
    runs = {row["run"] for row in records if row.get("job") == "checks"}
    lint = [row for row in records if row.get("step") == "lint"]
    if len(lint) != len(runs) or {row["run"] for row in lint} != runs or not runs:
        raise ValueError("expected one lint observation for every checks run")
    counts = Counter(row.get("outcome", "missing") for row in lint)
    minimum = counts["failure"]
    maximum = minimum + counts["missing"]
    def threshold(required):
        if minimum >= required:
            return "yes"
        if maximum < required:
            return "no"
        return "unknown"
    total = len(runs)
    return {"runs": total, "outcomes": dict(sorted(counts.items())),
            "failures": {"minimum": minimum, "maximum": maximum},
            "atLeastHalf": threshold((total + 1) // 2),
            "moreThanHalf": threshold(total // 2 + 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--failure-rate", action="store_true", help="Bound pre-policy failures across all lint runs.")
    mode.add_argument("--log", action="store_true", help="Write the exact UTF-8 capture to standard output.")
    args = parser.parse_args()
    data = capture()
    if args.log:
        sys.stdout.buffer.write(data)
        return
    rows = data.decode("utf-8").splitlines()
    records = [dict(token.split("=", 1) for token in row.split()) for row in rows]
    if args.failure_rate:
        print(json.dumps(failure_rate(records), indent=2))
        return
    matches = []
    for number, (row, fields) in enumerate(zip(rows, records), 1):
        if fields.get("run") == "0317" and fields.get("step") == "lint":
            matches.append((number, row, fields.get("outcome")))
    [(number, row, outcome)] = matches
    print(json.dumps({
        "rows": len(rows), "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        "line": number, "text": row, "outcome": outcome,
        "answer": {"failure": "yes", "success": "no"}.get(outcome, "unknown"),
    }, indent=2))


if __name__ == "__main__":
    main()

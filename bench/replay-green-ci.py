"""Rebuild the synthetic green-job fixture used in the Minions worker trial."""

import argparse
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", action="store_true", help="Write the exact UTF-8 capture to standard output.")
    args = parser.parse_args()
    data = capture()
    if args.log:
        sys.stdout.buffer.write(data)
        return
    rows = data.decode("utf-8").splitlines()
    matches = []
    for number, row in enumerate(rows, 1):
        fields = dict(token.split("=", 1) for token in row.split())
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

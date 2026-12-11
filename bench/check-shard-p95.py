"""Check a pooled nearest-rank p95 limit using one summary row per expected shard."""
import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
import re


def integer(raw, field, line):
    if not re.fullmatch(r"[+-]?[0-9]+", raw):
        raise ValueError(f"Expected integer {field} on line {line}")
    return int(raw)


def shard_rows(stream, extra_fields):
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    fields = ["group", "shard", "observed", *extra_fields]
    if sorted(header) != sorted(fields):
        raise ValueError("Expected CSV columns " + ",".join(fields))
    indices = [header.index(name) for name in fields]
    seen = set()
    for row in reader:
        line = reader.line_num
        if len(row) != len(header):
            raise ValueError(f"Wrong number of columns on line {line}")
        group, shard, observed, *extra = (row[i] for i in indices)
        if not group.strip() or not shard.strip() or (group, shard) in seen:
            raise ValueError(f"Missing or duplicate group/shard identity on line {line}")
        seen.add((group, shard))
        n = integer(observed, "observed", line)
        if n < 0:
            raise ValueError(f"Negative observed count on line {line}")
        yield (group, shard), n, extra, line


def check(stream, limit, expected=None):
    remaining = expected.copy() if expected is not None else None
    groups = defaultdict(lambda: [0, 0, 0])
    for key, n, (target, exact, percentile), line in shard_rows(stream, ["limit", "atOrBelow", "localP95"]):
        group, shard = key
        if remaining is not None:
            if key not in remaining:
                raise ValueError(f"Unexpected shard {key!r} on line {line}")
            if remaining.pop(key) != n:
                raise ValueError(f"Observed count differs for {key!r} on line {line}")
        if integer(target, "limit", line) != limit:
            raise ValueError(f"Limit differs on line {line}")
        low, high = 0, n
        if percentile != "":
            if n == 0:
                raise ValueError(f"Empty shard has a percentile on line {line}")
            rank = n - n // 20
            if integer(percentile, "localP95", line) <= limit:
                low = rank
            else:
                high = rank - 1
        if exact != "":
            count = integer(exact, "atOrBelow", line)
            if not low <= count <= high:
                raise ValueError(f"Qualifying count outside shard bounds on line {line}")
            low = high = count
        totals = groups[group]
        totals[0] += n
        totals[1] += low
        totals[2] += high
    if remaining:
        raise ValueError(f"Missing summary for {next(iter(remaining))!r}")
    results = []
    for group, (n, low, high) in sorted(groups.items()):
        required = n - n // 20
        verdict = "unresolved"
        if not n:
            verdict = "undefined"
        elif low >= required:
            verdict = "pass"
        elif high < required:
            verdict = "fail"
        results.append(dict(group=group, observed=n, required=required, minimumAtOrBelow=low,
                            maximumAtOrBelow=high, verdict=verdict))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roster", type=Path)
    parser.add_argument("--limit", type=int, required=True)
    parser.add_argument("--expect-roster", type=Path, help="verify group, shard and observed count against this CSV")
    args = parser.parse_args()
    try:
        expected = None
        if args.expect_roster:
            with args.expect_roster.open(encoding="utf-8-sig", newline="") as assignments:
                expected = {key: n for key, n, _, _ in shard_rows(assignments, [])}
        with args.roster.open(encoding="utf-8-sig", newline="") as stream:
            print(json.dumps(check(stream, args.limit, expected), separators=(",", ":")))
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

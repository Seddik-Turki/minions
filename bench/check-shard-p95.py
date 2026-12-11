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


def check(stream, limit):
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    fields = ["group", "shard", "limit", "observed", "atOrBelow", "localP95"]
    if sorted(header) != sorted(fields):
        raise ValueError("Expected CSV columns " + ",".join(fields))
    indices = [header.index(name) for name in fields]
    seen = set()
    groups = defaultdict(lambda: [0, 0, 0])
    for row in reader:
        line = reader.line_num
        if len(row) != len(header):
            raise ValueError(f"Wrong number of columns on line {line}")
        group, shard, target, observed, exact, percentile = (row[i] for i in indices)
        if not group.strip() or not shard.strip() or (group, shard) in seen:
            raise ValueError(f"Missing or duplicate group/shard identity on line {line}")
        seen.add((group, shard))
        if integer(target, "limit", line) != limit:
            raise ValueError(f"Limit differs on line {line}")
        n = integer(observed, "observed", line)
        if n < 0:
            raise ValueError(f"Negative observed count on line {line}")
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
    args = parser.parse_args()
    try:
        with args.roster.open(encoding="utf-8-sig", newline="") as stream:
            print(json.dumps(check(stream, args.limit), separators=(",", ":")))
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

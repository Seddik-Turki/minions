"""Count rows satisfying every numeric cutoff, bounding the effect of empty cells."""
import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal, InvalidOperation
import json
import sys


def finite(text):
    try:
        value = Decimal(text)
    except InvalidOperation:
        value = None
    if value is None or not value.is_finite():
        raise ValueError(f"Expected a finite number, got {text!r}")
    return value


def basis_points(percent):
    value = finite(percent)
    if not 0 <= value <= 100:
        raise ValueError("Percent must be between 0 and 100")
    if value == 0:
        return 0
    _, digits, exponent = value.as_tuple()
    places = max(0, -exponent - 2)
    if places and any(digits[-places:]):
        raise ValueError("Percent must be a multiple of 0.01")
    return int(value * 100)


def summarize(counts, target_bps):
    n = sum(counts.values())
    lower = counts["yes"]
    upper = lower + counts["unknown"]
    required = (n * target_bps + 9999) // 10000
    verdict = "empty" if not n else "pass" if lower >= required else "fail" if upper < required else "unresolved"
    return {"rows": n, "confirmedYes": lower, "confirmedNo": counts["no"],
            "unknown": counts["unknown"], "upper": upper, "required": required, "verdict": verdict}


def audit(stream, cutoffs, percent, group_by, *, at_most=(), expected_rows=None):
    if expected_rows is not None:
        if expected_rows < 0:
            raise ValueError("Expected row count must be nonnegative")
        if group_by:
            raise ValueError("A total roster size cannot assign missing rows to groups")
    target_bps = basis_points(percent)
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    lower = {name: finite(limit) for name, limit in cutoffs}
    upper = {name: finite(limit) for name, limit in at_most}
    if not lower and not upper:
        raise ValueError("Supply at least one cutoff")
    if len(lower) != len(cutoffs) or len(upper) != len(at_most) or len(set(group_by)) != len(group_by):
        raise ValueError("Duplicate cutoff or grouping column")
    fields = list(dict.fromkeys([*lower, *upper]))
    for name in [*fields, *group_by]:
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    for name in lower.keys() & upper.keys():
        if lower[name] > upper[name]:
            raise ValueError(f"Lower cutoff exceeds upper cutoff for {name!r}")
    checks = [(header.index(name), lower.get(name), upper.get(name)) for name in fields]
    indices = [header.index(name) for name in group_by]
    total, groups = Counter(), defaultdict(Counter)
    for row in reader:
        if not row:
            if len(header) != 1:
                continue
            row = [""]
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        state = "yes"
        for index, low, high in checks:
            text = row[index]
            if text == "":
                if state == "yes":
                    state = "unknown"
                continue
            try:
                value = finite(text)
            except ValueError as error:
                raise ValueError(f"Line {reader.line_num}, column {header[index]!r}: {error}") from error
            if (low is not None and value < low) or (high is not None and value > high):
                state = "no"
        total[state] += 1
        if indices:
            groups[tuple(row[i] for i in indices)][state] += 1
    received = sum(total.values())
    if expected_rows is not None:
        if received > expected_rows:
            raise ValueError(f"Received {received} rows, exceeding expected roster size {expected_rows}")
        total["unknown"] += expected_rows - received
    result = summarize(total, target_bps)
    if expected_rows is not None:
        result["receivedRows"] = received
        result["missingRows"] = expected_rows - received
    if indices:
        result["groups"] = [{"key": key, **summarize(groups[key], target_bps)} for key in sorted(groups)]
    return result


def followup_plan(report):
    groups = report.get("groups", [report])
    questions = []
    for group in groups:
        if group["verdict"] == "unresolved":
            questions.append({
                "key": group.get("key", []),
                "unknown": group["unknown"],
                "yesToPass": group["required"] - group["confirmedYes"],
                "noToFail": group["upper"] - group["required"] + 1,
            })
    return {"questions": questions}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--at-least", action="append", nargs=2, metavar=("COLUMN", "NUMBER"), default=[])
    parser.add_argument("--at-most", action="append", nargs=2, metavar=("COLUMN", "NUMBER"), default=[])
    parser.add_argument("--percent", required=True, help="Target percentage in steps of 0.01")
    parser.add_argument("--expected-rows", type=int, help="Full ungrouped roster size, including absent records")
    parser.add_argument("--group-by", action="append", default=[])
    parser.add_argument("--plan-followup", action="store_true",
                        help="Only show unresolved groups and the additional evidence needed for each verdict")
    args = parser.parse_args()
    if not args.at_least and not args.at_most:
        parser.error("Supply --at-least or --at-most")
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as source:
            result = audit(source, args.at_least, args.percent, args.group_by,
                           at_most=args.at_most, expected_rows=args.expected_rows)
        if args.plan_followup:
            result = followup_plan(result)
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    except (OSError, ValueError, csv.Error) as error:
        sys.exit(str(error))

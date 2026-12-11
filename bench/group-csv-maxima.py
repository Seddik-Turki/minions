"""Return each group's largest recorded numeric value and all tied source IDs."""
import argparse
from bisect import bisect_right
import csv
from decimal import Decimal, InvalidOperation
import json
import re

NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?")


def records(stream, group_by, columns, id_column):
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    if len(set(group_by)) != len(group_by):
        raise ValueError("Repeated grouping column")
    for name in (*group_by, *columns, id_column):
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    groups = [header.index(name) for name in group_by]
    indices = [header.index(name) for name in columns]
    id_at = header.index(id_column)
    seen = set()
    for row in reader:
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        key = tuple(row[i] for i in groups)
        source_id = row[id_at]
        if not source_id or source_id in seen:
            raise ValueError(f"Empty or repeated source ID at line {reader.line_num}")
        seen.add(source_id)
        yield key, source_id, [row[i] for i in indices], reader.line_num


def decimal_value(raw, line):
    try:
        if not NUMBER.fullmatch(raw):
            raise InvalidOperation
        return Decimal(raw)
    except InvalidOperation:
        raise ValueError(f"Invalid decimal at line {line}: {raw!r}") from None


def maxima(stream, group_by, value_column, id_column):
    peaks = {}
    for key, source_id, (raw,), line in records(stream, group_by, [value_column], id_column):
        peak, ids = peaks.setdefault(key, (None, []))
        if raw == "":
            continue
        value = decimal_value(raw, line)
        if peak is None or value > peak:
            peaks[key] = (value, [source_id])
        elif value == peak:
            ids.append(source_id)
    return [{"group": key, "maximum": str(peak) if peak is not None else None, "ids": ids}
            for key, (peak, ids) in peaks.items()]


def top_with_ties(stream, group_by, value_column, id_column, limit):
    if limit < 1:
        raise ValueError("--top-with-ties requires a positive row count")
    groups = {}
    for key, source_id, (raw,), line in records(stream, group_by, [value_column], id_column):
        bands = groups.setdefault(key, {})
        if raw:
            value = decimal_value(raw, line)
            bands.setdefault(value, []).append(source_id)
    result = []
    for key, bands in groups.items():
        ranked = []
        count = 0
        for value in sorted(bands, reverse=True):
            ids = bands[value]
            ranked.append({"value": str(value), "ids": ids})
            count += len(ids)
            if count >= limit:
                break
        result.append({"group": key, "ranked": ranked})
    return result


def interval_maxima(stream, group_by, bounds, id_column, limit=None, plan_followup=False):
    if limit is not None and limit < 1:
        raise ValueError("--top-with-ties requires a positive row count")
    groups = {}
    for key, source_id, (low, high), line in records(stream, group_by, bounds, id_column):
        lower = decimal_value(low, line)
        upper = decimal_value(high, line)
        if lower > upper:
            raise ValueError(f"Reversed interval at line {line}")
        groups.setdefault(key, []).append((source_id, lower, upper))
    result = []
    for key, rows in groups.items():
        if limit is None:
            floor = max(lo for _, lo, _ in reversed(rows))
            result.append({"group": key, "maximumLower": str(floor),
                           "maximumUpper": str(max(hi for _, _, hi in rows)),
                           "candidateIds": [i for i, _, hi in rows if hi >= floor]})
            continue
        rank = min(limit, len(rows))
        floor = sorted(lo for _, lo, _ in rows)[-rank]
        highs = sorted(hi for _, _, hi in rows)
        guaranteed = []
        for source_id, lo, hi in rows:
            # Count only other rows that could strictly outrank this row at its low endpoint.
            competitors = len(rows) - bisect_right(highs, lo) - int(hi > lo)
            if competitors < rank:
                guaranteed.append(source_id)
        ceiling = highs[-rank]
        candidates = [i for i, _, hi in rows if hi >= floor]
        report = {"group": key, "cutoffLower": str(floor), "cutoffUpper": str(ceiling),
                  "candidateIds": candidates, "guaranteedIds": guaranteed}
        if plan_followup:
            requests = []
            if len(guaranteed) < len(candidates):
                requests = [i for i, lo, hi in rows if lo != hi and lo <= ceiling and hi >= floor]
            report["requestIds"] = requests
        result.append(report)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--group-by", action="append", required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--value")
    mode.add_argument("--bounds", nargs=2, metavar=("LOWER", "UPPER"),
                      help="Return possible winners under independent closed intervals")
    parser.add_argument("--top-with-ties", type=int, metavar="K",
                        help="return the first K rows including ties; with --bounds, report possible and guaranteed IDs")
    parser.add_argument("--id", required=True)
    parser.add_argument("--ids-only", action="store_true",
                        help="return a flat list for a single assigned group, ordered by value then ID")
    parser.add_argument("--plan-followup", action="store_true",
                        help="list exact readings sufficient to settle top-K membership in one round")
    args = parser.parse_args()
    if args.ids_only and (args.value is None or args.top_with_ties is None):
        parser.error("--ids-only requires --value and --top-with-ties")
    if args.plan_followup and (not args.bounds or args.top_with_ties is None):
        parser.error("--plan-followup requires --bounds and --top-with-ties")
    if args.top_with_ties is not None and args.top_with_ties < 1:
        parser.error("--top-with-ties requires a positive row count")
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as stream:
            if args.bounds:
                result = interval_maxima(stream, args.group_by, args.bounds, args.id, args.top_with_ties,
                                         args.plan_followup)
            elif args.top_with_ties is not None:
                result = top_with_ties(stream, args.group_by, args.value, args.id, args.top_with_ties)
                if args.ids_only:
                    if len(result) > 1:
                        raise ValueError("--ids-only expects rows for a single group")
                    result = [i for group in result for band in group["ranked"] for i in sorted(band["ids"])]
            else:
                result = maxima(stream, args.group_by, args.value, args.id)
        print(json.dumps(result, separators=(",", ":")))
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

"""Return each group's largest recorded numeric value and all tied source IDs."""
import argparse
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


def interval_maxima(stream, group_by, bounds, id_column):
    floors, upper_bounds = {}, {}
    for key, source_id, (low, high), line in records(stream, group_by, bounds, id_column):
        lower = decimal_value(low, line)
        upper = decimal_value(high, line)
        if lower > upper:
            raise ValueError(f"Reversed interval at line {line}")
        floors[key] = max(lower, floors.get(key, lower))
        upper_bounds.setdefault(key, []).append((upper, source_id))
    return [{"group": key, "maximumLower": str(floors[key]),
             "maximumUpper": str(max(hi for hi, _ in rows)),
             "candidateIds": [i for hi, i in rows if hi >= floors[key]]}
            for key, rows in upper_bounds.items()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--group-by", action="append", required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--value")
    mode.add_argument("--bounds", nargs=2, metavar=("LOWER", "UPPER"),
                      help="Return possible winners under independent closed intervals")
    parser.add_argument("--id", required=True)
    args = parser.parse_args()
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as stream:
            if args.bounds:
                result = interval_maxima(stream, args.group_by, args.bounds, args.id)
            else:
                result = maxima(stream, args.group_by, args.value, args.id)
        print(json.dumps(result, separators=(",", ":")))
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

"""Return each group's largest recorded numeric value and all tied source IDs."""
import argparse
import csv
from decimal import Decimal, InvalidOperation
import json
import re

NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?")


def maxima(stream, group_by, value_column, id_column):
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    if len(set(group_by)) != len(group_by):
        raise ValueError("Repeated grouping column")
    for name in (*group_by, value_column, id_column):
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    groups = [header.index(name) for name in group_by]
    value_at, id_at = header.index(value_column), header.index(id_column)
    seen, peaks = set(), {}
    for row in reader:
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        key = tuple(row[i] for i in groups)
        raw, source_id = row[value_at], row[id_at]
        if not source_id or source_id in seen:
            raise ValueError(f"Empty or repeated source ID at line {reader.line_num}")
        seen.add(source_id)
        peak, ids = peaks.setdefault(key, (None, []))
        if raw == "":
            continue
        try:
            if not NUMBER.fullmatch(raw):
                raise InvalidOperation
            value = Decimal(raw)
        except InvalidOperation:
            raise ValueError(f"Invalid decimal at line {reader.line_num}: {raw!r}") from None
        if peak is None or value > peak:
            peaks[key] = (value, [source_id])
        elif value == peak:
            ids.append(source_id)
    return [{"group": key, "maximum": str(peak) if peak is not None else None, "ids": ids}
            for key, (peak, ids) in peaks.items()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--group-by", action="append", required=True)
    parser.add_argument("--value", required=True)
    parser.add_argument("--id", required=True)
    args = parser.parse_args()
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as stream:
            result = maxima(stream, args.group_by, args.value, args.id)
        print(json.dumps(result, separators=(",", ":")))
    except (ValueError, OSError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

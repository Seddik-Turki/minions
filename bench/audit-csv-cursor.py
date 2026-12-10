"""Audit timestamp-only pagination of a fixed CSV snapshot."""
import argparse
from bisect import bisect_right
import csv
from datetime import datetime, timezone
import json
from itertools import groupby
import re

STAMP = re.compile(r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", re.ASCII)


def whole_group_plan(times, page_size):
    pages = used = largest = oversized = 0
    for stamp, group in groupby(times):
        size = sum(1 for _ in group)
        largest = max(largest, size)
        if size > page_size:
            oversized += 1
        if used + size > page_size:
            pages += 1
            used = 0
        used += size
    return {"minimumPageSize": largest, "oversizedGroups": oversized,
            "pages": None if oversized else pages + int(used > 0)}


def audit(source, time_column, id_column, page_size, list_skipped=False, *, whole_groups=False):
    if page_size < 1:
        raise ValueError("Page size must be positive")
    reader = csv.reader(source, strict=True)
    header = next(reader, [])
    for name in (time_column, id_column):
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    time_index, id_index = header.index(time_column), header.index(id_column)
    rows, seen = [], set()
    for row in reader:
        if not row:
            continue
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        key, raw = row[id_index], row[time_index]
        if not key or key in seen:
            raise ValueError(f"Empty or repeated ID at line {reader.line_num}: {key!r}")
        if not STAMP.fullmatch(raw):
            raise ValueError(f"Expected an offset timestamp with at most six fractional digits at line {reader.line_num}")
        try:
            stamp = datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(timezone.utc)
        except (ValueError, OverflowError) as error:
            raise ValueError(f"Invalid timestamp at line {reader.line_num}: {raw!r}") from error
        rows.append((stamp, key))
        seen.add(key)
    rows.sort()
    times = [stamp for stamp, key in rows]
    start = pages = skipped = 0
    skipped_ids = []
    while start < len(rows):
        stop = min(start + page_size, len(rows))
        following = bisect_right(times, times[stop - 1], lo=stop)
        skipped += following - stop
        if list_skipped:
            skipped_ids.extend(key for stamp, key in rows[stop:following])
        pages += 1
        start = following
    result = {"records": len(rows), "pageSize": page_size, "timestampOnlyPages": pages,
              "skippedRecords": skipped, "timestampAndIdPages": (len(rows) + page_size - 1) // page_size}
    if list_skipped:
        result["skippedIds"] = skipped_ids
    if whole_groups:
        result["wholeGroups"] = whole_group_plan(times, page_size)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--time-column", required=True)
    parser.add_argument("--id-column", required=True)
    parser.add_argument("--page-size", type=int, required=True)
    parser.add_argument("--list-skipped", action="store_true")
    parser.add_argument("--whole-groups", action="store_true",
                        help="report whether complete timestamp groups fit the page limit")
    args = parser.parse_args()
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as source:
            report = audit(source, args.time_column, args.id_column, args.page_size, args.list_skipped,
                           whole_groups=args.whole_groups)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(report, separators=(",", ":")))

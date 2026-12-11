"""Audit timestamp-only pagination of a fixed CSV snapshot."""
import argparse
import base64
from bisect import bisect_right
from collections import Counter, defaultdict
from contextlib import contextmanager
import csv
import hashlib
import io
import tempfile
from datetime import date, datetime, timezone
import json
from itertools import groupby
import re
import sys

STAMP = re.compile(r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", re.ASCII)


@contextmanager
def open_snapshot(path, expected_digest):
    if expected_digest is None:
        with open(path, encoding="utf-8-sig", newline="") as source:
            yield source
        return
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_digest):
        raise ValueError("Expected a 64-digit hexadecimal CSV SHA-256")
    digest = hashlib.sha256()
    # Parse the bytes that passed verification even if the original file changes.
    with tempfile.SpooledTemporaryFile(max_size=1024 * 1024) as snapshot:
        with open(path, "rb") as raw:
            for chunk in iter(lambda: raw.read(1024 * 1024), b""):
                digest.update(chunk)
                snapshot.write(chunk)
        if digest.hexdigest() != expected_digest.lower():
            raise ValueError("CSV SHA-256 differs from expected snapshot")
        snapshot.seek(0)
        with io.TextIOWrapper(snapshot, encoding="utf-8-sig", newline="") as source:
            yield source


def utc_timestamp(raw, line_number):
    if not STAMP.fullmatch(raw):
        raise ValueError(f"Expected an offset timestamp with at most six fractional digits at line {line_number}")
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(timezone.utc)
    except (ValueError, OverflowError) as error:
        raise ValueError(f"Invalid timestamp at line {line_number}: {raw!r}") from error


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


def grouped_records(source, time_column, id_column, partition_time_column, group_column):
    reader = csv.reader(source, strict=True)
    header = next(reader, [])
    for name in (time_column, id_column, partition_time_column, group_column):
        if name is None:
            continue
        if header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name!r}")
    time_index, id_index = header.index(time_column), header.index(id_column)
    partition_index = header.index(partition_time_column) if partition_time_column is not None else None
    group_index = header.index(group_column) if group_column is not None else None
    seen = set()
    for row in reader:
        if not row:
            continue
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        key, raw = row[id_index], row[time_index]
        if not key or key in seen:
            raise ValueError(f"Empty or repeated ID at line {reader.line_num}: {key!r}")
        stamp = utc_timestamp(raw, reader.line_num)
        owner = utc_timestamp(row[partition_index], reader.line_num).date() if partition_index is not None else None
        seen.add(key)
        yield stamp, key, owner, row[group_index] if group_index is not None else None


def records(source, time_column, id_column, partition_time_column):
    for stamp, key, owner, _ in grouped_records(source, time_column, id_column, partition_time_column, None):
        yield stamp, key, owner


def daily_corrections(source, time_column, id_column, destination_column, group_column=None):
    counts = Counter()
    for stamp, _, destination, group in grouped_records(source, time_column, id_column, destination_column, group_column):
        counts[stamp.date(), group] -= 1
        counts[destination, group] += 1
    changed = defaultdict(dict)
    for (day, group), delta in sorted(counts.items()):
        if delta:
            changed[day.isoformat()][group] = delta
    if group_column is None:
        return [[day, groups[None]] for day, groups in changed.items()]
    return list(changed.items())


def weekly_routes(source, time_column, id_column, partition_column, first_sunday, weeks):
    if first_sunday.weekday() != 6 or weeks < 1:
        raise ValueError("Weekly routes require a UTC Sunday and a positive week count")
    first = first_sunday.toordinal()
    if first + 7 * (weeks - 1) > date.max.toordinal():
        raise ValueError("Requested weeks exceed the calendar")
    by_week = defaultdict(set)
    low = high = None
    for stamp, _, owner in records(source, time_column, id_column, partition_column):
        day = owner.toordinal()
        low = day if low is None else min(day, low)
        high = day if high is None else max(day, high)
        index = (stamp.date().toordinal() - first + 6) // 7
        if 0 <= index < weeks:
            by_week[index].add(day)
    if low is None:
        raise ValueError("An empty snapshot has no partition date anchor")
    data = bytearray()
    for index in range(weeks):
        days = sorted(by_week.get(index, ()))
        values = [len(days)] + [b-a for a,b in zip([low-1] + days, days)]
        for value in values:
            while value >= 128:
                data.append(128 + value % 128)
                value //= 128
            data.append(value)
    return [date.fromordinal(low).isoformat(), high-low+1, first_sunday.isoformat(),
            weeks, base64.b64encode(data).decode("ascii")]


def audit(source, time_column, id_column, page_size, list_skipped=False, *, whole_groups=False,
          partition_time_column=None):
    if page_size < 1:
        raise ValueError("Page size must be positive")
    day_counts = defaultdict(Counter)
    rows = []
    for stamp, key, owner in records(source, time_column, id_column, partition_time_column):
        rows.append((stamp, key))
        if owner is not None:
            day_counts[owner.isoformat()][stamp.date().isoformat()] += 1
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
    if partition_time_column is not None:
        result["partitionDayCounts"] = {owner: dict(sorted(counts.items()))
                                        for owner, counts in sorted(day_counts.items())}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    parser.add_argument("--time-column", required=True)
    parser.add_argument("--id-column", required=True)
    parser.add_argument("--page-size", type=int)
    parser.add_argument("--list-skipped", action="store_true")
    parser.add_argument("--whole-groups", action="store_true",
                        help="report whether complete timestamp groups fit the page limit")
    parser.add_argument("--partition-time-column", metavar="COLUMN",
                        help="group counts by this column's UTC day and then by --time-column's UTC day")
    exports = parser.add_mutually_exclusive_group()
    exports.add_argument("--daily-corrections", action="store_true",
                         help="export signed daily count changes from --time-column to --partition-time-column (UTC)")
    exports.add_argument("--weekly-routes", nargs=2, metavar=("FIRST_SUNDAY", "WEEKS"),
                        help="export a packed occurrence-date routing packet for the given update weeks")
    parser.add_argument("--expect-csv-sha256", metavar="HEX", help="verify the exact CSV bytes before parsing")
    parser.add_argument("--group-column", metavar="COLUMN",
                        help="break down daily corrections by the literal CSV value, including empty values")
    args = parser.parse_args()
    if args.group_column is not None and not args.daily_corrections:
        parser.error("--group-column requires --daily-corrections")
    if args.weekly_routes or args.daily_corrections:
        if not args.partition_time_column or args.page_size is not None or args.list_skipped or args.whole_groups:
            option = "--weekly-routes" if args.weekly_routes else "--daily-corrections"
            parser.error(f"{option} requires --partition-time-column and excludes pagination options")
    elif args.page_size is None:
        parser.error("--page-size is required for pagination")
    try:
        with open_snapshot(args.csv_file, args.expect_csv_sha256) as source:
            if args.daily_corrections:
                report = daily_corrections(source, args.time_column, args.id_column, args.partition_time_column,
                                           args.group_column)
            elif args.weekly_routes:
                start, count = args.weekly_routes
                report = weekly_routes(source, args.time_column, args.id_column, args.partition_time_column,
                                       date.fromisoformat(start), int(count))
            else:
                report = audit(source, args.time_column, args.id_column, args.page_size, args.list_skipped,
                               whole_groups=args.whole_groups, partition_time_column=args.partition_time_column)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    body = json.dumps(report, separators=(",", ":"))
    if args.weekly_routes or args.daily_corrections:
        sys.stdout.buffer.write(body.encode("ascii") + b"\n")
    else:
        print(body)

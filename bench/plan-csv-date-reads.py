"""Plan stable date-order reads from a UTF-8 CSV with LF or CRLF line endings."""
import argparse
import csv
import hashlib
import json
import re
from datetime import date
from pathlib import Path


def plan(path, fields, *, start_date=None, end_date=None, daily_sizes=False, daily_digests=False,
         expected_sha256=None):
    if expected_sha256 is not None and not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
        raise ValueError("Expected a 64-digit hexadecimal SHA-256")
    if daily_sizes and (start_date is None or end_date is None):
        raise ValueError("Daily sizes require both --start-date and --end-date")
    if daily_digests and (start_date is None or end_date is None):
        raise ValueError("Daily digests require both --start-date and --end-date")
    if start_date and end_date and start_date > end_date:
        raise ValueError("Start date must be on or before end date")
    sizes = [0] * ((end_date - start_date).days + 1) if daily_sizes else None
    blocks = []
    offset = 0
    digest = hashlib.sha256()
    record = bytearray()
    hashes = {}
    with path.open("rb") as stream:
        def lines():
            nonlocal offset
            for line in stream:
                start = offset
                offset += len(line)
                digest.update(line)
                if daily_digests:
                    record.extend(line)
                yield line.decode("utf-8-sig" if start == 0 else "utf-8")

        reader = csv.reader(lines(), strict=True)
        header = next(reader, [])
        if any(header.count(field) != 1 for field in fields):
            raise ValueError("Each date field must occur exactly once in the header")
        columns = [header.index(field) for field in fields]
        header_end = offset
        header_sha = digest.hexdigest()
        record.clear()
        start = offset
        for row in reader:
            if len(row) != len(header):
                raise ValueError(f"Unexpected record width at byte {start}")
            try:
                key = date(*(int(row[i]) for i in columns))
            except ValueError as exc:
                raise ValueError(f"Invalid date at byte {start}") from exc
            if (start_date and key < start_date) or (end_date and key > end_date):
                record.clear()
                start = offset
                continue
            if daily_sizes:
                sizes[(key - start_date).days] += offset - start
            elif daily_digests:
                day = (key - start_date).days
                if day not in hashes:
                    hashes[day] = hashlib.sha256()
                hashes[day].update(record)
                record.clear()
            elif blocks and blocks[-1][0] == key and blocks[-1][2] == start:
                blocks[-1][2] = offset
            else:
                blocks.append([key, start, offset])
            start = offset
    if expected_sha256 is not None and digest.hexdigest() != expected_sha256.lower():
        raise ValueError("Source CSV SHA-256 differs")
    if daily_sizes:
        return sizes
    if daily_digests:
        empty = hashlib.sha256(b"").hexdigest()
        return {"sha256": digest.hexdigest(), "headerSha256": header_sha, "dateFields": fields,
                "startDate": start_date.isoformat(), "endDate": end_date.isoformat(),
                "dailySha256": [hashes[i].hexdigest() if i in hashes else empty
                                for i in range((end_date-start_date).days+1)]}
    ranges = []
    for _, start, end in sorted(blocks):
        if ranges and ranges[-1][1] == start:
            ranges[-1][1] = end
        else:
            ranges.append([start, end])
    return {"sha256": digest.hexdigest(), "headerEnd": header_end, "ranges": ranges}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--expect-sha256", metavar="HEX", help="require this raw source digest before emitting a plan")
    parser.add_argument("--date-fields", nargs=3, default=["year", "month", "day"],
                        metavar=("YEAR", "MONTH", "DAY"))
    parser.add_argument("--start-date", type=date.fromisoformat, help="first date to include (YYYY-MM-DD)")
    parser.add_argument("--end-date", type=date.fromisoformat, help="last date to include (YYYY-MM-DD)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--daily-sizes", action="store_true",
                        help="emit data bytes for each calendar date between the two bounds")
    mode.add_argument("--daily-digests", action="store_true",
                      help="emit source, header and ordered daily SHA-256 digests for the date interval")
    args = parser.parse_args()
    try:
        result = plan(args.file, args.date_fields, start_date=args.start_date, end_date=args.end_date,
                      daily_sizes=args.daily_sizes, daily_digests=args.daily_digests, expected_sha256=args.expect_sha256)
    except (OSError, ValueError, csv.Error) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()

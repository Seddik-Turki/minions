"""Plan stable date-order reads from a UTF-8 CSV with LF or CRLF line endings."""
import argparse
import csv
import hashlib
import json
from datetime import date
from pathlib import Path


def plan(path, fields, *, start_date=None, end_date=None):
    if start_date and end_date and start_date > end_date:
        raise ValueError("Start date must be on or before end date")
    blocks = []
    offset = 0
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        def lines():
            nonlocal offset
            for line in stream:
                start = offset
                offset += len(line)
                digest.update(line)
                yield line.decode("utf-8-sig" if start == 0 else "utf-8")

        reader = csv.reader(lines(), strict=True)
        header = next(reader, [])
        if any(header.count(field) != 1 for field in fields):
            raise ValueError("Each date field must occur exactly once in the header")
        columns = [header.index(field) for field in fields]
        header_end = offset
        start = offset
        for row in reader:
            if len(row) != len(header):
                raise ValueError(f"Unexpected record width at byte {start}")
            try:
                key = date(*(int(row[i]) for i in columns))
            except ValueError as exc:
                raise ValueError(f"Invalid date at byte {start}") from exc
            if (start_date and key < start_date) or (end_date and key > end_date):
                start = offset
                continue
            if blocks and blocks[-1][0] == key and blocks[-1][2] == start:
                blocks[-1][2] = offset
            else:
                blocks.append([key, start, offset])
            start = offset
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
    parser.add_argument("--date-fields", nargs=3, default=["year", "month", "day"],
                        metavar=("YEAR", "MONTH", "DAY"))
    parser.add_argument("--start-date", type=date.fromisoformat, help="first date to include (YYYY-MM-DD)")
    parser.add_argument("--end-date", type=date.fromisoformat, help="last date to include (YYYY-MM-DD)")
    args = parser.parse_args()
    try:
        result = plan(args.file, args.date_fields, start_date=args.start_date, end_date=args.end_date)
    except (OSError, ValueError, csv.Error) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()

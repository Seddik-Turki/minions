"""Find exact field matches and physical record spans in a UTF-8 CSV or quoted TSV export."""
import argparse
import csv
import json
from pathlib import Path


def locate(stream, field, value, id_field, limit, *, delimiter=","):
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    header = next(reader, [])
    if limit and id_field is None:
        raise ValueError("--id-field is required when returning record spans")
    for name in (field, id_field):
        if name is not None and header.count(name) != 1:
            raise ValueError(f"Expected exactly one header named {name!r}")
    match_col = header.index(field)
    id_col = header.index(id_field) if id_field is not None else None
    total = matched = 0
    hits = []
    end = reader.line_num
    for row in reader:
        start, end = end + 1, reader.line_num
        if not row:
            continue
        if len(row) != len(header):
            raise ValueError(f"Record on lines {start}-{end} has {len(row)} fields, expected {len(header)}")
        total += 1
        if row[match_col] == value:
            matched += 1
            if len(hits) < limit:
                hits.append({"id": row[id_col], "firstLine": start, "lastLine": end})
    return {"records": total, "matches": matched, "omitted": matched - len(hits), "items": hits}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--field", required=True)
    parser.add_argument("--equals", required=True)
    parser.add_argument("--id-field", help="identifier column (optional with --limit 0)")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--tsv", action="store_true", help="use tabs between fields (default: comma)")
    args = parser.parse_args()
    if args.limit < 0:
        parser.error("--limit must be nonnegative")
    try:
        with args.file.open(encoding="utf-8-sig", newline="") as stream:
            result = locate(stream, args.field, args.equals, args.id_field, args.limit,
                            delimiter="\t" if args.tsv else ",")
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Could not read CSV: {error}\n")
    print(json.dumps(result, ensure_ascii=True))

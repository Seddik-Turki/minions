"""Find exact field matches and physical record spans in a UTF-8 CSV or quoted TSV export."""
import argparse
import csv
import json
from itertools import groupby
from operator import itemgetter
from pathlib import Path


def record_spans(reader, header):
    end = reader.line_num
    for row in reader:
        start, end = end + 1, reader.line_num
        if not row:
            continue
        if len(row) != len(header):
            raise ValueError(f"Record on lines {start}-{end} has {len(row)} fields, expected {len(header)}")
        yield start, end, row


def record_groups(reader, header, group_field, size):
    spans = record_spans(reader, header)
    if group_field is None:
        for start, end, _ in spans:
            yield start, end, 1
        return
    fields = [group_field] if isinstance(group_field, str) else group_field
    for field in fields:
        if header.count(field) != 1:
            raise ValueError(f"Expected exactly one header named {field!r}")
    key_for_row = itemgetter(*(header.index(field) for field in fields))
    seen = set()
    for key, group in groupby(spans, key=lambda span: key_for_row(span[2])):
        start, end, _ = next(group)
        if key in seen:
            raise ValueError(f"Nonconsecutive {group_field!r} group at line {start}")
        seen.add(key)
        count = 1
        for _, end, _ in group:
            count += 1
            if count > size:
                raise ValueError(f"Group starting on line {start} exceeds {size} records")
        yield start, end, count


def plan_chunks(stream, size, *, delimiter=",", group_field=None):
    if size < 1:
        raise ValueError("--chunk-records must be positive")
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    header = next(reader, [])
    if not header:
        raise ValueError("Expected a header row")
    header_end = reader.line_num
    chunks = []
    total = 0
    for start, end, count in record_groups(reader, header, group_field, size):
        if not chunks or chunks[-1]["records"] + count > size:
            chunks.append({"firstLine": start, "lastLine": end, "records": 0})
        chunks[-1]["lastLine"] = end
        chunks[-1]["records"] += count
        total += count
    return {"headerLastLine": header_end, "records": total, "chunks": chunks}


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
    for start, end, row in record_spans(reader, header):
        total += 1
        if row[match_col] == value:
            matched += 1
            if len(hits) < limit:
                hits.append({"id": row[id_col], "firstLine": start, "lastLine": end})
    return {"records": total, "matches": matched, "omitted": matched - len(hits), "items": hits}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--field")
    mode.add_argument("--chunk-records", type=int, metavar="N", help="plan inclusive line ranges of up to N data records")
    parser.add_argument("--keep-group", metavar="FIELD", action="append", help="keep each contiguous group in one chunk (repeat for composite keys)")
    parser.add_argument("--equals")
    parser.add_argument("--id-field", help="identifier column (optional with --limit 0)")
    parser.add_argument("--limit", type=int, help="maximum matching spans (default: 20)")
    parser.add_argument("--tsv", action="store_true", help="use tabs between fields (default: comma)")
    args = parser.parse_args()
    if args.keep_group is not None and args.chunk_records is None:
        parser.error("--keep-group requires --chunk-records")
    if args.field is not None and args.equals is None:
        parser.error("--field requires --equals")
    if args.chunk_records is not None and any(v is not None for v in (args.equals, args.id_field, args.limit)):
        parser.error("--chunk-records cannot be combined with match options")
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be nonnegative")
    try:
        with args.file.open(encoding="utf-8-sig", newline="") as stream:
            delimiter = "\t" if args.tsv else ","
            if args.chunk_records is not None:
                result = plan_chunks(stream, args.chunk_records, delimiter=delimiter, group_field=args.keep_group)
            else:
                limit = 20 if args.limit is None else args.limit
                result = locate(stream, args.field, args.equals, args.id_field, limit, delimiter=delimiter)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Could not read CSV: {error}\n")
    print(json.dumps(result, ensure_ascii=True))

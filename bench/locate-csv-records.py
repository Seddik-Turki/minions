"""Find exact field matches and physical record spans in a UTF-8 CSV or quoted TSV export."""
import argparse
import csv
import json
from itertools import groupby
from operator import itemgetter
from os.path import sameopenfile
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
            if size is not None and count > size:
                raise ValueError(f"Group starting on line {start} exceeds {size} records")
        yield start, end, count


def minimum_row_limit(groups, max_chunks):
    low = max((count for _, _, count in groups), default=0)
    high = sum(count for _, _, count in groups)
    while low < high:
        cap = (low + high) // 2
        chunks = 1
        used = 0
        for _, _, count in groups:
            if used + count > cap:
                chunks += 1
                used = 0
            used += count
        if chunks <= max_chunks:
            high = cap
        else:
            low = cap + 1
    return low


def plan_chunks(stream, size=None, *, delimiter=",", group_field=None, max_chunks=None):
    if (size is None) == (max_chunks is None):
        raise ValueError("Specify either a record limit or a chunk limit")
    if max_chunks is not None and max_chunks < 1:
        raise ValueError("--max-chunks must be positive")
    if size is not None and size < 1:
        raise ValueError("--chunk-records must be positive")
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    header = next(reader, [])
    if not header:
        raise ValueError("Expected a header row")
    header_end = reader.line_num
    groups = record_groups(reader, header, group_field, size)
    if max_chunks is not None:
        if group_field is None:
            records = sum(1 for _ in groups)
            size = (records + max_chunks - 1) // max_chunks
            stream.seek(0)
            reader = csv.reader(stream, delimiter=delimiter, strict=True)
            next(reader)
            groups = record_groups(reader, header, None, size)
        else:
            groups = list(groups)
            size = minimum_row_limit(groups, max_chunks)
    chunks = []
    total = 0
    for start, end, count in groups:
        if not chunks or chunks[-1]["records"] + count > size:
            chunks.append({"firstLine": start, "lastLine": end, "records": 0})
        chunks[-1]["lastLine"] = end
        chunks[-1]["records"] += count
        total += count
    result = {"headerLastLine": header_end, "records": total, "chunks": chunks}
    if max_chunks is not None:
        result["minimumRowLimit"] = size
    return result


def locate(stream, field, value, id_field, limit, *, delimiter=",", group_by=(), group_presence=(),
           where_equals=()):
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    header = next(reader, [])
    if limit != 0 and id_field is None:
        raise ValueError("--id-field is required when returning record spans")
    filters = [(field, value), *where_equals]
    for name in (id_field, *group_by, *group_presence, *(name for name, _ in filters)):
        if name is not None and header.count(name) != 1:
            raise ValueError(f"Expected exactly one header named {name!r}")
    checks = [(header.index(name), expected) for name, expected in filters]
    id_col = header.index(id_field) if id_field is not None else None
    total = matched = 0
    hits = []
    group_columns = [header.index(name) for name in group_by]
    presence_columns = [header.index(name) for name in group_presence]
    counts = {}
    for start, end, row in record_spans(reader, header):
        total += 1
        if all(row[col] == expected for col, expected in checks):
            matched += 1
            if group_columns or presence_columns:
                values = tuple(row[i] for i in group_columns)
                present = tuple(bool(row[i]) for i in presence_columns)
                key = values, present
                if key not in counts and (limit is None or len(hits) < limit):
                    hits.append({"values": dict(zip(group_by, values)),
                                 "present": dict(zip(group_presence, present)),
                                 "id": row[id_col], "firstLine": start, "lastLine": end})
                counts[key] = counts.get(key, 0) + 1
            elif len(hits) < limit:
                hits.append({"id": row[id_col], "firstLine": start, "lastLine": end})
    if group_columns or presence_columns:
        for item, count in zip(hits, counts.values()):
            item["count"] = count
        return {"records": total, "matches": matched, "groups": len(counts),
                "omittedGroups": len(counts) - len(hits), "items": hits}
    return {"records": total, "matches": matched, "omitted": matched - len(hits), "items": hits}


def packet_line_bytes(line, newlines):
    size = len(line.encode("utf-8"))
    if newlines is None or not line.endswith(("\r", "\n")):
        return size
    original = 2 if line.endswith("\r\n") else 1
    return size - original + (2 if newlines == "crlf" else 1)


def rewind_for_bytes(stream, header_end, newlines):
    # Retain the UTF-8 BOM when counting the repeated header.
    stream.seek(0)
    stream.reconfigure(encoding="utf-8", newline="")
    return sum(packet_line_bytes(next(stream), newlines) for _ in range(header_end))


def measured_ranges(stream, header_end, ranges, newlines):
    line_number = header_end
    for start, end, item in ranges:
        gap = body = 0
        while line_number < end:
            line = stream.readline()
            if not line:
                raise ValueError("CSV ended before the planned line range")
            line_number += 1
            if line_number < start:
                gap += packet_line_bytes(line, newlines)
            else:
                body += packet_line_bytes(line, newlines)
        yield start, end, item, gap, body


def measure_packet_bytes(stream, plan, newlines=None):
    end = plan["headerLastLine"]
    plan["headerBytes"] = rewind_for_bytes(stream, end, newlines)
    chunks = plan["chunks"]
    ranges = ((chunk["firstLine"], chunk["lastLine"], chunk) for chunk in chunks)
    for _, _, chunk, _, body in measured_ranges(stream, end, ranges, newlines):
        chunk["packetBytes"] = plan["headerBytes"] + body


def plan_byte_chunks(stream, cap, delimiter, group_field, newlines=None):
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    header = next(reader, [])
    if not header:
        raise ValueError("Expected a header row")
    end = reader.line_num
    groups = record_groups(reader, header, group_field, None)
    chunks = []
    # The CSV parser can read ahead to identify a group boundary. A separate
    # cursor measures original bytes while consuming those groups in order.
    with open(stream.name, encoding="utf-8", newline="") as raw_text:
        if not sameopenfile(stream.fileno(), raw_text.fileno()):
            raise ValueError("CSV was replaced while opening it for byte measurement")
        header_bytes = sum(packet_line_bytes(next(raw_text), newlines) for _ in range(end))
        for first, last, count, gap, body in measured_ranges(raw_text, end, groups, newlines):
            size = header_bytes + body
            if size > cap:
                raise ValueError(f"Lines {first}-{last} with header require {size} bytes (cap {cap})")
            if not chunks or chunks[-1]["packetBytes"] + gap + body > cap:
                chunks.append(dict(firstLine=first, lastLine=last, records=count, packetBytes=size))
            else:
                chunk = chunks[-1]
                chunk["lastLine"] = last
                chunk["records"] += count
                chunk["packetBytes"] += gap + body
    return dict(headerLastLine=end, headerBytes=header_bytes,
                records=sum(c["records"] for c in chunks), chunks=chunks)


def positive_int(text):
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be positive")
    return value


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--field")
    mode.add_argument("--chunk-records", type=positive_int, metavar="N", help="plan inclusive line ranges of up to N data records")
    mode.add_argument("--chunk-bytes", type=positive_int, metavar="N", help="cap original bytes per assignment including header")
    mode.add_argument("--max-chunks", type=positive_int, metavar="N", help="minimize the largest assignment under a limit of N chunks")
    parser.add_argument("--keep-group", metavar="FIELD", action="append", help="keep each contiguous group in one chunk (repeat for composite keys)")
    parser.add_argument("--measure-bytes", action="store_true",
                        help="count original UTF-8 bytes in each chunk plus the repeated header")
    parser.add_argument("--packet-newlines", choices=("lf", "crlf"),
                        help="budget for conversion of every physical line ending, including inside quoted fields")
    parser.add_argument("--equals")
    parser.add_argument("--where-equals", nargs=2, action="append", default=[], metavar=("FIELD", "VALUE"),
                        help="also require this exact field value in each match (repeatable)")
    parser.add_argument("--group-by", action="append", default=[], metavar="FIELD",
                        help="return the first matching span per exact field value (repeatable)")
    parser.add_argument("--group-presence", action="append", default=[], metavar="FIELD",
                        help="group matching spans by whether the field is nonempty (repeatable)")
    parser.add_argument("--id-field", help="identifier column (optional with --limit 0)")
    sample_size = parser.add_mutually_exclusive_group()
    sample_size.add_argument("--limit", type=int, help="maximum matching spans (default: 20)")
    sample_size.add_argument("--all-groups", action="store_true",
                             help="return one example and the match count for every observed group")
    parser.add_argument("--require-no-omissions", action="store_true",
                        help="exit 3 after printing a match report if the limit omitted spans or groups")
    parser.add_argument("--json-lines", action="store_true", help="write the summary first, then one match, group or chunk per line")
    parser.add_argument("--tsv", action="store_true", help="use tabs between fields (default: comma)")
    args = parser.parse_args()
    if args.packet_newlines and args.chunk_bytes is None and not args.measure_bytes:
        parser.error("--packet-newlines requires --chunk-bytes or --measure-bytes")
    if args.keep_group is not None and args.field is not None:
        parser.error("--keep-group requires a chunk planning mode")
    if args.measure_bytes and args.field is not None:
        parser.error("--measure-bytes requires a chunk planning mode")
    if args.field is not None and args.equals is None:
        parser.error("--field requires --equals")
    if args.field is None and any(v is not None for v in (args.equals, args.id_field, args.limit)):
        parser.error("Chunk planning cannot be combined with match options")
    if args.all_groups and (args.field is None or not (args.group_by or args.group_presence)):
        parser.error("--all-groups requires a match grouped by --group-by or --group-presence")
    if args.require_no_omissions and args.field is None:
        parser.error("--require-no-omissions requires --field")
    if args.field is None and args.where_equals:
        parser.error("--where-equals requires --field")
    if args.field is None and (args.group_by or args.group_presence):
        parser.error("Grouping matches requires --field")
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be nonnegative")
    try:
        with args.file.open(encoding="utf-8-sig", newline="") as stream:
            delimiter = "\t" if args.tsv else ","
            if args.chunk_bytes is not None:
                result = plan_byte_chunks(stream, args.chunk_bytes, delimiter, args.keep_group, args.packet_newlines)
            elif args.field is None:
                result = plan_chunks(stream, args.chunk_records, delimiter=delimiter, group_field=args.keep_group,
                                     max_chunks=args.max_chunks)
                if args.measure_bytes:
                    measure_packet_bytes(stream, result, args.packet_newlines)
            else:
                limit = args.limit
                if limit is None and not args.all_groups:
                    limit = 20
                result = locate(stream, args.field, args.equals, args.id_field, limit, delimiter=delimiter,
                                group_by=args.group_by, group_presence=args.group_presence, where_equals=args.where_equals)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"Could not read CSV: {error}\n")
    if args.packet_newlines:
        result["packetNewlines"] = args.packet_newlines
    if args.json_lines:
        rows = result.pop("items" if args.field is not None else "chunks")
        print(json.dumps(result, separators=(",", ":")))
        for row in rows:
            print(json.dumps(row, separators=(",", ":")))
    else:
        print(json.dumps(result, ensure_ascii=True))
    if args.require_no_omissions and (result.get("omitted") or result.get("omittedGroups")):
        raise SystemExit(3)

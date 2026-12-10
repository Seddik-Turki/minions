"""Verify an ordered worker reply against a trusted CSV and inclusive upper cutoffs."""
import argparse
import csv
from decimal import Decimal, InvalidOperation
import json
import sys


def verify(source, packet, answer, id_column, cutoffs, *, allow_short_failures=False):
    if not isinstance(packet, list) or not isinstance(answer, list):
        raise ValueError("Expected a packet array and a reply array")
    yes = no = None
    ids = packet
    if len(packet) == 3 and isinstance(packet[2], list):
        yes, no, ids = packet
        if any(type(n) is not int or n <= 0 for n in (yes, no)):
            raise ValueError("Stopping thresholds must be positive integers")
    if not all(isinstance(i, str) and i for i in ids) or len(set(ids)) != len(ids):
        raise ValueError("Expected unique nonempty string IDs")
    reader = csv.reader(source, strict=True)
    header = next(reader, [])
    fields = [name for name, _ in cutoffs]
    if not fields or len(set(fields)) != len(fields) or any(header.count(k) != 1 for k in [id_column, *fields]):
        raise ValueError("Expected distinct cutoff fields and unambiguous source columns")
    limits = [Decimal(value) for _, value in cutoffs]
    if not all(v.is_finite() for v in limits):
        raise ValueError("Cutoffs must be finite")
    indices = [header.index(k) for k in fields]
    id_index = header.index(id_column)
    wanted = set(ids)
    rows = {}
    for row in reader:
        if len(row) != len(header):
            raise ValueError(f"Wrong source width on line {reader.line_num}")
        key = row[id_index]
        if key in wanted:
            if key in rows:
                raise ValueError(f"Repeated source ID: {key}")
            rows[key] = row
    if wanted != rows.keys():
        raise ValueError("Packet ID missing from source")
    inspected = 0
    for key in ids:
        if inspected >= len(answer):
            raise ValueError(f"Missing reply row for {key!r}")
        row = answer[inspected]
        if not isinstance(row, list) or not 2 <= len(row) <= 1 + len(fields) or row[0] != key:
            raise ValueError(f"Expected ordered row for {key!r}")
        supplied = len(row) - 1
        if supplied < len(fields) and not allow_short_failures:
            raise ValueError(f"Expected all cutoff fields for {key!r}")
        values = [Decimal(rows[key][i]) for i in indices[:supplied]]
        for value, stated in zip(values, row[1:]):
            if type(stated) not in (int, Decimal) or not value.is_finite() or value != stated:
                raise ValueError(f"Measurement differs from source for {key!r}")
        passed = all(v <= limit for v, limit in zip(values, limits))
        if passed and supplied < len(fields):
            raise ValueError(f"Insufficient evidence to classify {key!r}")
        inspected += 1
        if yes is not None:
            if passed:
                yes -= 1
            else:
                no -= 1
            if yes == 0 or no == 0:
                break
    if inspected != len(answer):
        raise ValueError("Reply continues past the required prefix")
    return {"verifiedRows": inspected}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_csv")
    parser.add_argument("packet_json")
    parser.add_argument("reply_json")
    parser.add_argument("--id-column", required=True)
    parser.add_argument("--at-most", nargs=2, action="append", required=True, metavar=("FIELD", "LIMIT"))
    parser.add_argument("--allow-short-failures", action="store_true",
                        help="Allow trailing measurements to be omitted after a verified upper cutoff failure")
    args = parser.parse_args()
    try:
        with open(args.packet_json, encoding="utf-8-sig") as f:
            packet = json.load(f)
        with open(args.reply_json, encoding="utf-8-sig") as f:
            answer = json.load(f, parse_float=Decimal)
        with open(args.source_csv, encoding="utf-8-sig", newline="") as f:
            print(json.dumps(verify(f, packet, answer, args.id_column, args.at_most,
                                    allow_short_failures=args.allow_short_failures)))
    except (ValueError, InvalidOperation, OSError, csv.Error) as error:
        sys.exit(str(error))

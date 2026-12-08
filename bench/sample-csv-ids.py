"""Select repeatable audit IDs from a CSV or merge samples from disjoint shards."""
import argparse
import csv
import hashlib
import heapq
import json
import sys
from pathlib import Path


def collect_ids(path, id_column, blank_column):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        for column in [id_column] + ([blank_column] if blank_column is not None else []):
            if header.count(column) != 1:
                raise ValueError(f"Expected one column named {column!r}")
        id_index = header.index(id_column)
        blank_index = None if blank_column is None else header.index(blank_column)
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"Row width differs at line {reader.line_num}")
            if blank_index is None or row[blank_index] == "":
                yield row[id_index]


def sample(ids, seed, count):
    seen = set()
    def ranked():
        for value in ids:
            if not isinstance(value, str) or not value or value in seen:
                raise ValueError(f"Empty or repeated sample ID: {value!r}")
            seen.add(value)
            digest = hashlib.sha256((seed + "/" + value).encode("utf-8")).digest()
            yield digest, value
    return [value for _, value in heapq.nsmallest(count, ranked())]


def read_sample(path, spec):
    def unique_fields(pairs):
        fields = {}
        for name, value in pairs:
            if name in fields:
                raise ValueError(f"Repeated JSON field {name!r}")
            fields[name] = value
        return fields

    try:
        packet = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    except ValueError as error:
        raise ValueError(f"{path}: {error}") from error
    settings = packet.get("spec") if isinstance(packet, dict) else None
    if settings != spec or type(settings["count"]) is not int:
        raise ValueError(f"Sample settings differ in {path}")
    ids = packet.get("ids")
    if not isinstance(ids, list) or len(ids) > spec["count"]:
        raise ValueError(f"Invalid sample list in {path}")
    return ids


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", type=Path, nargs="+")
    parser.add_argument("--id", required=True, help="Exact source ID column name")
    parser.add_argument("--where-blank", help="Keep rows whose specified column is empty")
    parser.add_argument("--seed", required=True)
    parser.add_argument("--count", type=int, default=20)
    parser.add_argument("--merge", action="store_true", help="Read JSON samples from disjoint shards")
    args = parser.parse_args()
    if args.count < 1:
        parser.error("--count must be positive")
    spec = dict(idColumn=args.id, blankColumn=args.where_blank, seed=args.seed, count=args.count)
    def candidates():
        for path in args.files:
            if not args.merge:
                yield from collect_ids(path, args.id, args.where_blank)
                continue
            yield from read_sample(path, spec)
    try:
        chosen = sample(candidates(), args.seed, args.count)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps({"spec": spec, "ids": chosen}, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()

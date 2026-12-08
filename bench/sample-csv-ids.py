"""Select repeatable audit IDs from a CSV or merge samples from disjoint shards."""
import argparse
import csv
import hashlib
import heapq
import json
import sys
from pathlib import Path


def collect_ids(path, id_column, blank_column, equals=()):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        conditions = list(equals)
        if blank_column is not None:
            conditions.append((blank_column, ""))
        for column in [id_column] + [name for name, _ in conditions]:
            if header.count(column) != 1:
                raise ValueError(f"Expected one column named {column!r}")
        id_index = header.index(id_column)
        filters = [(header.index(name), target) for name, target in conditions]
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"Row width differs at line {reader.line_num}")
            if all(row[index] == target for index, target in filters):
                yield row[id_index]


def rank(value, seed):
    return hashlib.sha256((seed + "/" + value).encode("utf-8")).digest(), value


def sample(ids, seed, count):
    seen = set()
    def ranked():
        for value in ids:
            if not isinstance(value, str) or not value or value in seen:
                raise ValueError(f"Empty or repeated sample ID: {value!r}")
            seen.add(value)
            yield rank(value, seed)
    return [value for _, value in heapq.nsmallest(count, ranked())]


def read_sample(path, spec, pending, reuse):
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
    depth = settings.get("count") if isinstance(settings, dict) else None
    expected = {**spec, "count": depth} if reuse else spec
    if settings != expected or type(depth) is not int or depth < 1:
        raise ValueError(f"Sample settings differ in {path}")
    ids = packet.get("ids")
    if not isinstance(ids, list) or len(ids) > depth:
        raise ValueError(f"Invalid sample list in {path}")
    if pending is not None:
        shard = packet.get("shardId")
        if not isinstance(shard, str) or shard not in pending:
            raise ValueError(f"{path}: unexpected, repeated or missing shard ID: {shard!r}")
        pending.remove(shard)
    return ids, depth


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", type=Path, nargs="+")
    parser.add_argument("--id", required=True, help="Exact source ID column name")
    parser.add_argument("--where-blank", help="Keep rows whose specified column is empty")
    parser.add_argument("--where-equals", nargs=2, action="append", metavar=("COLUMN", "VALUE"),
                        help="Require an exact column value (repeat to combine conditions)")
    parser.add_argument("--seed", required=True)
    parser.add_argument("--source-revision", help="Shared export revision or digest assigned to every shard")
    parser.add_argument("--count", type=int, default=20)
    parser.add_argument("--merge", action="store_true", help="Read JSON samples from disjoint shards")
    parser.add_argument("--shard-id", help="Label this CSV worker's output with its assigned shard ID")
    parser.add_argument("--expect-shard", action="append", metavar="ID",
                        help="Require exactly one packet for this shard during merge (repeat per shard)")
    parser.add_argument("--reuse-samples", action="store_true",
                        help="Merge packets of different depths when their IDs prove the requested sample")
    parser.add_argument("--retry-plan", action="store_true",
                        help="Merge mixed-depth packets and emit a JSON plan (exit 3 when retries are needed)")
    args = parser.parse_args()
    if args.retry_plan and not args.merge:
        parser.error("--retry-plan requires --merge")
    if args.reuse_samples and not args.merge:
        parser.error("--reuse-samples requires --merge")
    if args.shard_id is not None and (args.merge or not args.shard_id.strip()):
        parser.error("--shard-id requires a nonblank ID and CSV input")
    if args.expect_shard and not args.merge:
        parser.error("--expect-shard requires --merge")
    pending = set(args.expect_shard) if args.expect_shard else None
    if pending is not None and (len(pending) != len(args.expect_shard) or any(not s.strip() for s in pending)):
        parser.error("expected shard IDs must be distinct and nonblank")
    if args.count < 1:
        parser.error("--count must be positive")
    spec = dict(idColumn=args.id, blankColumn=args.where_blank, seed=args.seed, count=args.count)
    equals = sorted(set(map(tuple, args.where_equals or [])))
    if equals:
        spec["whereEquals"] = [list(pair) for pair in equals]
    if args.source_revision is not None:
        if not args.source_revision.strip():
            parser.error("--source-revision must be nonblank")
        spec["sourceRevision"] = args.source_revision
    shallow_limits = []

    def candidates():
        for path in args.files:
            if not args.merge:
                yield from collect_ids(path, args.id, args.where_blank, equals)
                continue
            ids, depth = read_sample(path, spec, pending, args.reuse_samples or args.retry_plan)
            yield from ids
            if depth < args.count and len(ids) == depth:
                shallow_limits.append((max(rank(value, args.seed) for value in ids), path))
        if pending:
            raise ValueError(f"Missing shard IDs: {sorted(pending)!r}")
    try:
        chosen = sample(candidates(), args.seed, args.count)
        cutoff = rank(chosen[-1], args.seed) if len(chosen) == args.count else None
        unresolved = [str(path) for limit, path in sorted(shallow_limits) if cutoff is None or limit < cutoff]
        if unresolved and not args.retry_plan:
            raise ValueError("\n".join(f"{path}: sample depth cannot certify the requested count" for path in unresolved))
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    packet = {"spec": spec}
    if not unresolved:
        packet["ids"] = chosen
    if args.retry_plan:
        packet.update(certified=not unresolved, rosterVerified=pending is not None, retryPackets=unresolved)
    if args.shard_id is not None:
        packet["shardId"] = args.shard_id
    print(json.dumps(packet, ensure_ascii=True, separators=(",", ":")))
    if unresolved:
        parser.exit(3)


if __name__ == "__main__":
    main()

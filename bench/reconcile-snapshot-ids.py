"""Reconcile disjoint owner ID lists against a snapshot-specific count index."""
import argparse
import hashlib
import json
import re
from pathlib import Path


def read_packet(path, length):
    data = json.loads(path.read_bytes())
    if not isinstance(data, list) or len(data) != length:
        raise ValueError(f"{path}: expected an array of {length} fields")
    return data


def identifier(value):
    return isinstance(value, str) and bool(value.strip())


def encode_ids(ids):
    return json.dumps(sorted(ids), ensure_ascii=True, separators=(",", ":")).encode("ascii")


def id_digest(ids):
    return hashlib.sha256(encode_ids(ids)).hexdigest()


def validate_ids(ids, count, seen, source, owner):
    if not isinstance(ids, list) or len(ids) != count or not all(map(identifier, ids)):
        raise ValueError(f"{source}: expected {count} nonempty string IDs for {owner!r}")
    unique = set(ids)
    if len(unique) != len(ids) or not unique.isdisjoint(seen):
        raise ValueError(f"{source}: repeated event ID")
    return unique


def reconcile(index_path, reply_paths, *, require_id_digests=False, mixed_membership=False, emit_mixed_index=False):
    snapshot, query, roster = read_packet(index_path, 3)
    if not identifier(snapshot) or not identifier(query) or not isinstance(roster, list):
        raise ValueError("Expected [snapshot, query, owner-count pairs]")
    counts, digests = {}, {}
    received, seen = {}, set()
    tagged = require_id_digests or mixed_membership
    for pair in roster:
        if not isinstance(pair, list) or len(pair) != (3 if tagged else 2):
            raise ValueError("Unexpected owner index entry shape")
        owner, count = pair[:2]
        if not identifier(owner) or owner in counts or type(count) is not int or count < 0:
            raise ValueError(f"Invalid or repeated owner/count pair: {pair!r}")
        if mixed_membership and isinstance(pair[2], list):
            ids = pair[2]
            seen.update(validate_ids(ids, count, seen, index_path, owner))
            received[owner] = ids
        elif tagged:
            digest = pair[2]
            if not isinstance(digest, str) or not re.fullmatch("[0-9a-fA-F]{64}", digest):
                raise ValueError(f"Invalid membership digest for {owner!r}")
            digests[owner] = digest.lower()
            if count == 0 and digests[owner] != id_digest([]):
                raise ValueError(f"Invalid empty membership digest for {owner!r}")
        counts[owner] = count

    for path in reply_paths:
        version, question, owner, ids = read_packet(path, 4)
        if (version, question) != (snapshot, query):
            raise ValueError(f"{path}: snapshot or query differs from the count index")
        if not identifier(owner) or owner not in counts or owner in received:
            raise ValueError(f"{path}: unknown or repeated owner")
        unique = validate_ids(ids, counts[owner], seen, path, owner)
        if tagged and id_digest(ids) != digests[owner]:
            raise ValueError(f"{path}: membership digest differs for {owner!r}")
        seen.update(unique)
        received[owner] = ids

    missing = {owner: count for owner, count in counts.items() if count and owner not in received}
    if emit_mixed_index:
        if missing:
            raise ValueError("Cannot build a membership index with missing IDs")
        entries = []
        for owner, count in counts.items():
            ids = sorted(received.get(owner, []))
            payload = encode_ids(ids)
            # A hex SHA-256 digest occupies 66 bytes including its JSON quotes.
            value = ids if len(payload) <= 66 else hashlib.sha256(payload).hexdigest()
            entries.append([owner, count, value])
        return [snapshot, query, entries]
    return {"snapshot": snapshot, "query": query, "totalCount": sum(counts.values()),
            "availableIds": [item for owner in counts for item in received.get(owner, [])],
            "missingCount": sum(missing.values()), "missingByOwner": missing}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("index", type=Path, help="JSON [snapshot, query, [[owner, count], ...]]")
    parser.add_argument("replies", type=Path, nargs="*", help="each JSON [snapshot, query, owner, [ids]]")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--mixed-membership", action="store_true",
                       help="use a trusted list of IDs or a SHA-256 digest per owner")
    modes.add_argument("--require-id-digests", action="store_true",
                        help="require [owner, count, SHA256] entries and verify received ID sets")
    parser.add_argument("--emit-mixed-index", action="store_true",
                        help="export a compact membership index from complete owner ID sets")
    args = parser.parse_args()
    try:
        result = reconcile(args.index, args.replies, require_id_digests=args.require_id_digests,
                           mixed_membership=args.mixed_membership, emit_mixed_index=args.emit_mixed_index)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")))

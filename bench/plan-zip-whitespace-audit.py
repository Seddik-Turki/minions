"""Plan a trailing-whitespace review using available verdicts from the previous ZIP."""
import argparse
import hashlib
import json
import sys
from fnmatch import fnmatchcase
from pathlib import Path
from zipfile import BadZipFile, ZipFile


def normalized_digest(stream):
    digest = hashlib.sha256()
    pending = b""
    while chunk := stream.read(64 * 1024):
        chunk = pending + chunk
        # A trailing CR may belong to a CRLF split across two reads.
        if chunk.endswith(b"\r"):
            chunk, pending = chunk[:-1], b"\r"
        else:
            pending = b""
        digest.update(chunk.replace(b"\r\n", b"\n"))
    digest.update(pending)
    return digest.digest()


def inventory(path, pattern):
    digests = {}
    sizes = {}
    with ZipFile(path) as archive:
        for member in archive.infolist():
            name = member.filename
            if member.is_dir() or not fnmatchcase(name, pattern):
                continue
            if name in digests:
                raise ValueError(f"{path}: duplicate member name {name!r}")
            with archive.open(member) as stream:
                digests[name] = normalized_digest(stream)
            sizes[name] = member.file_size
    return digests, sizes


def inventory_sha256(digests):
    checksum = hashlib.sha256()
    for name in sorted(digests):
        row = json.dumps([name, digests[name].hex()], ensure_ascii=True, separators=(",", ":"))
        checksum.update((row + "\n").encode("ascii"))
    return checksum.hexdigest()


def unique_queue_fields(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError(f"Repeated pending queue field {key!r}")
        fields[key] = value
    return fields


def reviewed_paths(files, previous, prior):
    reviewed = set()
    header = json.dumps({"release": Path(previous).name}, ensure_ascii=False, separators=(",", ":"))
    for path in files:
        with open(path, encoding="utf-8-sig", newline="\n") as reply:
            if reply.readline().removesuffix("\n").removesuffix("\r") != header:
                raise ValueError(f"{path}: expected release header {header}")
            for number, line in enumerate(reply, 2):
                row = json.loads(line)
                if not (isinstance(row, list) and len(row) == 2 and isinstance(row[0], str)
                        and row[1] in ("clear", "finding")):
                    raise ValueError(f"{path}:{number}: expected a [path, verdict] pair")
                name = row[0]
                if name not in prior or name in reviewed:
                    raise ValueError(f"{path}:{number}: unknown or repeated previous path {name!r}")
                reviewed.add(name)
    return reviewed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous")
    parser.add_argument("current")
    parser.add_argument("--members", required=True, metavar="GLOB", help="case-sensitive archive path pattern")
    parser.add_argument("--previous-reply", action="append", metavar="JSONL",
                        help="reuse only paths in these complete release-headed replies; repeat for more files")
    parser.add_argument("--previous-pending", action="append", metavar="JSON",
                        help="carry surviving unresolved paths forward in their previous queue order")
    parser.add_argument("--max-source-bytes", type=int, metavar="N",
                        help="assign whole files up to N uncompressed bytes and return the deferred queue")
    args = parser.parse_args()
    if args.previous_pending and len(args.previous_pending) > 1:
        parser.error("--previous-pending accepts one saved queue per run")
    if args.max_source_bytes is not None and args.max_source_bytes < 0:
        parser.error("--max-source-bytes must be nonnegative")
    try:
        prior_pattern = args.members
        packet = {}
        pending_ids = []
        carry = {}
        if args.previous_pending:
            packet = json.loads(Path(args.previous_pending[0]).read_bytes(), object_pairs_hook=unique_queue_fields)
            if not isinstance(packet, dict) or packet.get("release") != Path(args.previous).name:
                raise ValueError("Pending queue must name the previous release")
            if not isinstance(packet.get("ids"), list):
                raise ValueError("Pending queue needs an ordered ids array")
            prior_pattern = packet.get("members", args.members)
            if not isinstance(prior_pattern, str):
                raise ValueError("Pending queue members must be a file pattern")
            pending_ids = packet["ids"]
        prior, _ = inventory(args.previous, prior_pattern)
        if "inventorySha256" in packet and packet["inventorySha256"] != inventory_sha256(prior):
            raise ValueError("Previous archive contents differ from the saved pending queue inventory")
        for name in pending_ids:
            if not isinstance(name, str) or name not in prior or name in carry:
                raise ValueError(f"Unknown or repeated pending path {name!r}")
            carry[name] = None
        if args.previous_reply:
            reviewed = reviewed_paths(args.previous_reply, args.previous, prior)
            if reviewed.intersection(carry):
                raise ValueError("A previous path is listed as both pending and reviewed")
            prior = {name: prior[name] for name in reviewed}
        else:
            for name in carry:
                del prior[name]
        current, sizes = inventory(args.current, args.members)
    except (OSError, BadZipFile, RuntimeError, ValueError) as error:
        sys.exit(str(error))
    pending = [name for name in carry if name in current]
    pending.extend(sorted(name for name, digest in current.items() if name not in carry and prior.get(name) != digest))
    spec = {"ids": pending, "labels": ["clear", "finding"]}
    if args.max_source_bytes is None:
        print(json.dumps(spec, separators=(",", ":")))
        return
    assigned, deferred = [], []
    used = 0
    for name in pending:
        if sizes[name] <= args.max_source_bytes - used:
            assigned.append(name)
            used += sizes[name]
        else:
            deferred.append(name)
    spec["ids"] = assigned
    packet = {"release": Path(args.current).name, "members": args.members,
              "inventorySha256": inventory_sha256(current), "ids": deferred}
    report = {"spec": spec, "sourceBytes": used, "deferred": packet}
    print(json.dumps(report, separators=(",", ":")))


if __name__ == "__main__":
    main()

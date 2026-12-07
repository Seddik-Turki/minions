"""Build five in-memory ZIPs and compare their contents with a fixed baseline."""
import argparse
from collections import Counter
from contextlib import nullcontext
from fnmatch import fnmatchcase
from hashlib import file_digest, sha256
import json
from io import BytesIO
from zipfile import BadZipFile, ZipFile, ZipInfo


def build(*, reverse=False, second=0, executable=False, edited=False):
    out = BytesIO()
    indices = range(1024)
    with ZipFile(out, "w") as archive:
        for i in reversed(indices) if reverse else indices:
            entry = ZipInfo(f"data/{i:04}.txt", (2020, 1, 1, 0, 0, second))
            entry.create_system = 3
            entry.external_attr = (0o100755 if executable and i == 0 else 0o100644) << 16
            payload = f"record {i}\n"
            if edited and i == 0:
                payload = "record X\n"
            archive.writestr(entry, payload)
    return out.getvalue()


def inventory(source, *, unique_for=None):
    entries = {}
    occurrences = Counter()
    with ZipFile(source) as archive:
        for entry in archive.infolist():
            occurrences[entry.filename] += 1
            if unique_for and occurrences[entry.filename] > 1:
                raise ValueError(f"{unique_for} archive repeats member name {entry.filename!r}")
            key = (entry.filename, occurrences[entry.filename])
            with archive.open(entry) as data:
                digest = file_digest(data, "sha256").digest()
            entries[key] = (digest, entry.date_time, entry.external_attr, entry.compress_type, entry.create_system, entry.comment, entry.compress_size, entry.file_size)
        return entries, archive.comment


def archive_evidence(source, *, unique_for=None):
    handle = nullcontext(source) if hasattr(source, "read") else open(source, "rb")
    with handle as stream:
        stream.seek(0)
        checksum = file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        entries, comment = inventory(stream, unique_for=unique_for)
    return checksum, entries, comment


def same_size_changed_members(old, new):
    return [key for key in old if key in new and old[key][0] != new[key][0] and old[key][6] == new[key][6]]


def unpaired_payloads(entries, shared):
    groups = {}
    for key, metadata in entries.items():
        name, occurrence = key
        if key not in shared and not name.endswith("/"):
            payload = metadata[0], metadata[7]
            groups.setdefault(payload, []).append({"member": name, "occurrence": occurrence})
    return groups


def compare(before, after, same_size_examples=None, *, order_example=False, move_candidates=False, changed_members=None, unpaired_members=None, require_unique_names=False, member_sizes=False, member_digests=False, pair_byte_limit=None):
    if pair_byte_limit is not None and (pair_byte_limit < 0 or changed_members is None):
        raise ValueError("pair byte limit requires a nonnegative limit and a changed-member glob")
    old_sha, old, old_comment = archive_evidence(before, unique_for="before" if require_unique_names else None)
    new_sha, new, new_comment = archive_evidence(after, unique_for="after" if require_unique_names else None)
    shared = old.keys() & new.keys()
    new_positions = {key: i for i, key in enumerate(new)}
    same_size_changes = same_size_changed_members(old, new)
    report = {"beforeSha256": old_sha, "afterSha256": new_sha,
            "beforeEntries": len(old), "afterEntries": len(new), "pairedByNameAndOccurrence": len(shared),
            "removedEntries": len(old) - len(shared), "addedEntries": len(new) - len(shared),
            "sharedEntriesAtDifferentPositions": sum(i != new_positions[key] for i, key in enumerate(old) if key in shared),
            "sharedOrderChanged": [key for key in old if key in shared] != [key for key in new if key in shared],
            "changedPayloads": sum(old[key][0] != new[key][0] for key in shared),
            "changedTimestamps": sum(old[key][1] != new[key][1] for key in shared),
            "changedExternalAttributes": sum(old[key][2] != new[key][2] for key in shared),
            "changedCompressionMethods": sum(old[key][3] != new[key][3] for key in shared),
            "changedCompressedSizes": sum(old[key][6] != new[key][6] for key in shared),
            "changedPayloadsAtSameCompressedSize": len(same_size_changes),
            "archiveCommentChanged": old_comment != new_comment,
            "changedMemberComments": sum(old[key][5] != new[key][5] for key in shared),
            "changedCreatorSystems": sum(old[key][4] != new[key][4] for key in shared)}

    def ticket(name, occurrence):
        row = {"member": name, "occurrence": occurrence}
        key = (name, occurrence)
        for side, entries in (("before", old), ("after", new)):
            if key in entries:
                if member_sizes:
                    row[side + "Bytes"] = entries[key][7]
                if member_digests:
                    row[side + "Sha256"] = entries[key][0].hex()
        if pair_byte_limit is not None and key in shared:
            before_bytes, after_bytes = old[key][7], new[key][7]
            if before_bytes + after_bytes <= pair_byte_limit:
                row["sourceFit"] = "together"
            elif max(before_bytes, after_bytes) <= pair_byte_limit:
                row["sourceFit"] = "separate"
            else:
                row["sourceFit"] = "oversize"
        return row

    if unpaired_members is not None:
        for label, entries in (("removedMembers", old), ("addedMembers", new)):
            report[label] = [
                ticket(name, occurrence)
                for name, occurrence in entries
                if (name, occurrence) not in shared and not name.endswith("/")
                and fnmatchcase(name, unpaired_members)
            ]
    if pair_byte_limit is not None:
        report["pairByteLimit"] = pair_byte_limit
    if changed_members is not None:
        report["changedMembers"] = [
            ticket(name, occurrence)
            for name, occurrence in old
            if (name, occurrence) in shared and not name.endswith("/")
            and fnmatchcase(name, changed_members)
            and old[name, occurrence][0] != new[name, occurrence][0]
        ]
    if move_candidates:
        removed = unpaired_payloads(old, shared)
        added = unpaired_payloads(new, shared)
        report["moveCandidates"] = [
            {"sha256": digest.hex(), "bytes": size, "removed": members, "added": added[digest, size]}
            for (digest, size), members in removed.items() if (digest, size) in added
        ]

    if order_example:
        previous = None
        report["orderExample"] = None
        for i, key in enumerate(old, 1):
            if key not in shared:
                continue
            if previous is not None and new_positions[previous] > new_positions[key]:
                report["orderExample"] = [
                    {"member": entry[0], "occurrence": entry[1], "beforePosition": position,
                     "afterPosition": new_positions[entry] + 1}
                    for entry, position in ((previous, previous_position), (key, i))
                ]
                break
            previous, previous_position = key, i

    if same_size_examples is not None:
        if same_size_examples < 0:
            raise ValueError("example limit must be nonnegative")
        sample = same_size_changes[:same_size_examples]
        report["sameSizeExamples"] = [{"member": key[0], "occurrence": key[1], "compressedBytes": old[key][6],
                                       "beforeSha256": old[key][0].hex(), "afterSha256": new[key][0].hex()}
                                      for key in sample]
        report["omittedSameSizeExamples"] = len(same_size_changes) - len(sample)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare ZIP members by exact name and occurrence, or replay the built-in fixture.")
    parser.add_argument("archives", nargs="*", metavar="ZIP")
    parser.add_argument("--same-size-examples", type=int, metavar="N", help="show up to N changed members whose compressed size stayed equal")
    parser.add_argument("--order-example", action="store_true", help="show one reversed pair with one-based archive positions")
    parser.add_argument("--move-candidates", action="store_true", help="pair exact names by archive occurrence first, then group remaining files by uncompressed SHA-256 and size")
    parser.add_argument("--changed-members", metavar="GLOB",
                        help="list paired files with changed bytes in before-archive order; case-sensitive glob over full member names, * spans /")
    parser.add_argument("--unpaired-members", metavar="GLOB",
                        help="list added and removed file occurrences matching a case-sensitive full-name glob in their own archive order")
    parser.add_argument("--require-unique-names", action="store_true",
                        help="reject repeated exact member names in either archive before emitting a report")
    parser.add_argument("--member-sizes", action="store_true",
                        help="include uncompressed byte sizes for each available side of a listed member")
    parser.add_argument("--member-digests", action="store_true",
                        help="include SHA-256 of the uncompressed bytes for each available side of a listed member")
    parser.add_argument("--pair-byte-limit", type=int, metavar="BYTES",
                        help="classify changed pairs by uncompressed source bytes: together, separate, or oversize")
    args = parser.parse_args()
    if args.pair_byte_limit is not None and (args.pair_byte_limit < 0 or args.changed_members is None):
        parser.error("--pair-byte-limit requires --changed-members and a nonnegative byte limit")
    if args.member_digests and args.changed_members is None and args.unpaired_members is None:
        parser.error("--member-digests requires --changed-members or --unpaired-members")
    if args.member_sizes and args.changed_members is None and args.unpaired_members is None:
        parser.error("--member-sizes requires --changed-members or --unpaired-members")
    if args.require_unique_names and len(args.archives) != 2:
        parser.error("--require-unique-names requires two archives")
    if args.unpaired_members is not None and len(args.archives) != 2:
        parser.error("--unpaired-members requires two archives")
    if args.changed_members is not None and len(args.archives) != 2:
        parser.error("--changed-members requires two archives")
    if args.move_candidates and len(args.archives) != 2:
        parser.error("--move-candidates requires two archives")
    if args.order_example and len(args.archives) != 2:
        parser.error("--order-example requires two archives")
    if args.same_size_examples is not None and (len(args.archives) != 2 or args.same_size_examples < 0):
        parser.error("--same-size-examples requires two archives and a nonnegative limit")
    if args.archives:
        if len(args.archives) != 2:
            parser.error("supply a before ZIP and an after ZIP")
        try:
            print(json.dumps(compare(*args.archives, same_size_examples=args.same_size_examples, order_example=args.order_example,
                                     move_candidates=args.move_candidates, changed_members=args.changed_members,
                                     unpaired_members=args.unpaired_members, require_unique_names=args.require_unique_names,
                                     member_sizes=args.member_sizes, member_digests=args.member_digests,
                                     pair_byte_limit=args.pair_byte_limit), indent=2))
        except (OSError, BadZipFile, RuntimeError, ValueError) as error:
            parser.exit(1, f"Cannot compare archives: {error}\n")
        raise SystemExit
    base = build()
    original, _ = inventory(BytesIO(base))
    print("variant | archive SHA256 | reordered | changed payloads | changed times | changed modes")
    for name, options in [("baseline", {}), ("B", {"reverse": True}), ("C", {"second": 2}),
                          ("D", {"executable": True}), ("E", {"edited": True})]:
        blob = build(**options)
        entries, _ = inventory(BytesIO(blob))
        assert len(entries) == 1024 and entries.keys() == original.keys()
        differences = [sum(entries[k][i] != original[k][i] for k in entries) for i in range(3)]
        print(name, sha256(blob).hexdigest(), list(entries) != list(original), *differences, sep=" | ")

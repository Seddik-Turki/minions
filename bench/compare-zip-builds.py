"""Build five in-memory ZIPs and compare their contents with a fixed baseline."""
import argparse
from collections import Counter
from contextlib import nullcontext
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


def inventory(source):
    entries = {}
    occurrences = Counter()
    with ZipFile(source) as archive:
        for entry in archive.infolist():
            occurrences[entry.filename] += 1
            key = (entry.filename, occurrences[entry.filename])
            with archive.open(entry) as data:
                digest = file_digest(data, "sha256").digest()
            entries[key] = (digest, entry.date_time, entry.external_attr, entry.compress_type, entry.create_system, entry.comment, entry.compress_size)
        return entries, archive.comment


def archive_evidence(source):
    handle = nullcontext(source) if hasattr(source, "read") else open(source, "rb")
    with handle as stream:
        stream.seek(0)
        checksum = file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        entries, comment = inventory(stream)
    return checksum, entries, comment


def compare(before, after):
    old_sha, old, old_comment = archive_evidence(before)
    new_sha, new, new_comment = archive_evidence(after)
    shared = old.keys() & new.keys()
    return {"beforeSha256": old_sha, "afterSha256": new_sha,
            "beforeEntries": len(old), "afterEntries": len(new), "pairedByNameAndOccurrence": len(shared),
            "removedEntries": len(old) - len(shared), "addedEntries": len(new) - len(shared),
            "sharedOrderChanged": [key for key in old if key in shared] != [key for key in new if key in shared],
            "changedPayloads": sum(old[key][0] != new[key][0] for key in shared),
            "changedTimestamps": sum(old[key][1] != new[key][1] for key in shared),
            "changedExternalAttributes": sum(old[key][2] != new[key][2] for key in shared),
            "changedCompressionMethods": sum(old[key][3] != new[key][3] for key in shared),
            "changedCompressedSizes": sum(old[key][6] != new[key][6] for key in shared),
            "changedPayloadsAtSameCompressedSize": sum(old[key][0] != new[key][0] and old[key][6] == new[key][6]
                                                      for key in shared),
            "archiveCommentChanged": old_comment != new_comment,
            "changedMemberComments": sum(old[key][5] != new[key][5] for key in shared),
            "changedCreatorSystems": sum(old[key][4] != new[key][4] for key in shared)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare ZIP members by exact name and occurrence, or replay the built-in fixture.")
    parser.add_argument("archives", nargs="*", metavar="ZIP")
    args = parser.parse_args()
    if args.archives:
        if len(args.archives) != 2:
            parser.error("supply a before ZIP and an after ZIP")
        try:
            print(json.dumps(compare(*args.archives), indent=2))
        except (OSError, BadZipFile, RuntimeError) as error:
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

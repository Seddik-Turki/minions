"""Plan whole-file ZIP assignments using uncompressed sizes from the directory."""
import argparse
from fnmatch import fnmatchcase
from heapq import heapify, heapreplace
import json
from zipfile import BadZipFile, ZipFile


def plan(archive, pattern, workers, worker=None):
    sizes = {}
    for member in archive.infolist():
        if member.is_dir() or not fnmatchcase(member.filename, pattern):
            continue
        if member.filename in sizes:
            raise ValueError(f"duplicate selected member: {member.filename}")
        sizes[member.filename] = member.file_size

    assignments = [{"worker": i + 1, "bytes": 0, "members": []}
                   for i in range(min(workers, len(sizes)))]
    available = [(0, i) for i in range(len(assignments))]
    heapify(available)
    for name in sorted(sizes, key=lambda n: (-sizes[n], n)):
        load, i = available[0]
        load += sizes[name]
        if worker is None or worker == i + 1:
            assignments[i]["members"].append(name)
            assignments[i]["bytes"] = load
        heapreplace(available, (load, i))
    if worker is not None:
        if worker <= len(assignments):
            return assignments[worker - 1]
        return {"worker": worker, "bytes": 0, "members": []}
    return {"totalBytes": sum(sizes.values()), "memberCount": len(sizes),
            "assignments": [a for a in assignments if a["members"]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--match", default="*", help="case-sensitive glob over the full member name")
    parser.add_argument("--worker", type=int, metavar="N",
                        help="return just worker N's assignment (one-based)")
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    if args.worker is not None and not 1 <= args.worker <= args.workers:
        parser.error("--worker must be between 1 and --workers")
    try:
        with ZipFile(args.archive) as archive:
            result = plan(archive, args.match, args.workers, args.worker)
    except (BadZipFile, OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()

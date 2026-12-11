"""Plan whole-file ZIP assignments using uncompressed sizes from the directory."""
import argparse
import hashlib
import re
from contextlib import ExitStack, contextmanager
from fnmatch import fnmatchcase
from heapq import heapify, heapreplace
import json
from zipfile import BadZipFile, ZipFile


def selected_members(archive, pattern, root="", target_root="", names=None):
    members = {}
    found_root = not root
    for member in archive.infolist():
        if not member.filename.startswith(root):
            continue
        found_root = True
        name = target_root + member.filename[len(root):]
        if member.is_dir() or (names is not None and name not in names) or not fnmatchcase(name, pattern):
            continue
        if name in members:
            raise ValueError(f"duplicate selected member: {member.filename}")
        members[name] = member
    if not found_root:
        raise ValueError(f"Archive directory not found: {root}")
    return members


def same_contents(archive, member, previous, old):
    if member.file_size != old.file_size or member.CRC != old.CRC:
        return False
    with archive.open(member) as current, previous.open(old) as prior:
        while True:
            chunk = current.read(65536)
            if chunk != prior.read(65536):
                return False
            if not chunk:
                return True


def execute_bits_changed(member, old):
    return (member.create_system == old.create_system == 3
            and ((member.external_attr ^ old.external_attr) >> 16) & 0o111 != 0)


def name_set(values, option):
    if not isinstance(values, list) or not all(isinstance(n, str) and n for n in values):
        raise ValueError(f"{option} expects an array of nonempty member names")
    names = set(values)
    if len(names) != len(values):
        raise ValueError(f"duplicate name in {option}")
    return names


def read_names(path):
    if path is None:
        return None
    with open(path, encoding="utf-8-sig") as source:
        values = json.load(source)
    if values is None:
        raise ValueError(f"expected an array of member names in {path}")
    return values


def plan(archive, pattern, workers, worker=None, unavailable_worker=None, completed_prefix=0, previous=None,
         include_execute_changes=False, compare_roots=None, member_names=None, completed_names=None):
    if include_execute_changes and previous is None:
        raise ValueError("--include-execute-changes requires --changed-since")
    previous_root = current_root = ""
    if compare_roots is not None:
        if previous is None:
            raise ValueError("--compare-roots requires --changed-since")
        previous_root, current_root = (name.removesuffix("/") + "/" for name in compare_roots)
        if "/" in (previous_root, current_root):
            raise ValueError("--compare-roots expects two nonempty archive directory names")
    names = None if member_names is None else name_set(member_names, "--members-json")
    members = selected_members(archive, pattern, current_root, current_root, names)
    if names is not None and names - members.keys():
        raise ValueError(f"requested member not found in target selection: {min(names - members.keys())}")
    old = selected_members(previous, pattern, previous_root, current_root, names) if previous is not None else {}
    sizes = {name: member.file_size for name, member in members.items()
             if (name not in old
                 or (include_execute_changes and execute_bits_changed(member, old[name]))
                 or not same_contents(archive, member, previous, old[name]))}

    assignments = [{"worker": i + 1, "bytes": 0, "members": []}
                   for i in range(min(workers, len(sizes)))]
    available = [(0, i) for i in range(len(assignments))]
    heapify(available)
    displaced = []
    for name in sorted(sizes, key=lambda n: (-sizes[n], n)):
        load, i = available[0]
        load += sizes[name]
        if unavailable_worker == i + 1:
            displaced.append(name)
        elif worker is None or worker == i + 1:
            assignments[i]["members"].append(name)
            assignments[i]["bytes"] = load
        heapreplace(available, (load, i))
    if not 0 <= completed_prefix <= len(displaced):
        raise ValueError(f"completed prefix must be between 0 and {len(displaced)} files")
    if completed_names is None:
        completed = set(displaced[:completed_prefix])
    else:
        if unavailable_worker is None or completed_prefix:
            raise ValueError("--completed-json requires an unavailable worker and no completed prefix")
        completed = name_set(completed_names, "--completed-json")
        foreign = completed.difference(displaced)
        if foreign:
            raise ValueError(f"completed member outside unavailable worker assignment: {min(foreign)}")
    completed_bytes = sum(sizes[name] for name in completed)
    displaced = [name for name in displaced if name not in completed]
    if displaced:
        available = [(load, i) for load, i in available if i + 1 != unavailable_worker]
        if len(assignments) < workers:
            i = len(assignments)
            available.append((0, i))
            assignments.append({"worker": i + 1, "bytes": 0, "members": []})
        heapify(available)
        for name in displaced:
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
    return {"totalBytes": sum(sizes.values()) - completed_bytes,
            "memberCount": len(sizes) - len(completed),
            "assignments": [a for a in assignments if a["members"]]}


@contextmanager
def open_archive(path, expected, label):
    with open(path, "rb") as raw:
        if expected is not None:
            if not re.fullmatch(r"[0-9a-fA-F]{64}", expected):
                raise ValueError("Expected a 64-digit SHA-256 hex digest")
            digest = hashlib.sha256()
            for chunk in iter(lambda: raw.read(1024 * 1024), b""):
                digest.update(chunk)
            if digest.hexdigest() != expected.lower():
                raise ValueError(f"{label} SHA-256 differs from the expected digest")
            raw.seek(0)
        with ZipFile(raw) as archive:
            yield archive


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--changed-since", metavar="PREVIOUS_ZIP",
                        help="assign only new paths or files whose uncompressed contents changed")
    parser.add_argument("--compare-roots", nargs=2, metavar=("PREVIOUS_DIR", "TARGET_DIR"),
                        help="compare only these archive directories by relative path; --match uses full target names")
    parser.add_argument("--include-execute-changes", action="store_true",
                        help="also assign shared Unix-origin members whose archived execute bits changed")
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--members-json", metavar="FILE",
                        help="select exact target file names from a JSON array; each must match the target scope "
                             "before any --changed-since filtering")
    parser.add_argument("--match", default="*", help="case-sensitive glob over the full member name")
    parser.add_argument("--unavailable-worker", type=int, metavar="N",
                        help="keep surviving assignments and redistribute worker N's files")
    completion = parser.add_mutually_exclusive_group()
    completion.add_argument("--completed-json", metavar="FILE",
                            help="omit confirmed files from the unavailable worker using a JSON array of exact names")
    completion.add_argument("--completed-prefix", type=int, metavar="COUNT",
                        help="omit the first COUNT files of the unavailable worker after confirming completion")
    parser.add_argument("--worker", type=int, metavar="N",
                        help="return just worker N's assignment (one-based)")
    parser.add_argument("--expect-archive-sha256", metavar="HEX",
                        help="verify the complete archive before returning any assignment")
    parser.add_argument("--expect-previous-sha256", metavar="HEX",
                        help="verify the complete --changed-since archive before assigning files")
    args = parser.parse_args()
    if args.expect_previous_sha256 is not None and args.changed_since is None:
        parser.error("--expect-previous-sha256 requires --changed-since")
    if args.workers < 1:
        parser.error("--workers must be positive")
    if args.worker is not None and not 1 <= args.worker <= args.workers:
        parser.error("--worker must be between 1 and --workers")
    if args.completed_prefix is not None and args.unavailable_worker is None:
        parser.error("--completed-prefix requires --unavailable-worker")
    if args.completed_json is not None and args.unavailable_worker is None:
        parser.error("--completed-json requires --unavailable-worker")
    if args.unavailable_worker is not None:
        if not 1 <= args.unavailable_worker <= args.workers or args.workers < 2:
            parser.error("--unavailable-worker requires a roster member and at least one survivor")
    try:
        with ExitStack() as stack:
            archive = stack.enter_context(open_archive(args.archive, args.expect_archive_sha256, "Archive"))
            previous = None
            if args.changed_since is not None:
                previous = stack.enter_context(open_archive(args.changed_since, args.expect_previous_sha256,
                                                            "Previous archive"))
            result = plan(archive, args.match, args.workers, args.worker,
                          args.unavailable_worker, args.completed_prefix or 0, previous, args.include_execute_changes,
                          args.compare_roots, read_names(args.members_json), read_names(args.completed_json))
    except (BadZipFile, OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()

"""Replay RECORD checks and same-size mutation controls on pinned public wheels."""
import argparse
import base64
from collections import Counter
import csv
import hashlib
import io
import json
from pathlib import Path
import runpy
import stat
import re
from zipfile import BadZipFile, ZipFile

# Archive digests published on PyPI. The mutation is applied only in memory.
FIXTURES = {
    "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0": "django/__init__.py",
    "6b303f0b2aa85f1cb4e5303078fadcbcd4e476f114fab9b5007005711839325c": "click/__init__.py",
}


def payload_digest(stream, mutate=False):
    original = hashlib.sha256()
    altered = hashlib.sha256() if mutate else None
    size = 0
    for chunk in iter(lambda: stream.read(1 << 20), b""):
        original.update(chunk)
        if altered is not None:
            altered.update(bytes([chunk[0] ^ 1]) + chunk[1:] if size == 0 else chunk)
        size += len(chunk)
    return size, original, altered


def verify_inventory(archive, record, path, *, require_casefold_unique=False):
    members = Counter(entry.filename for entry in archive.infolist() if not entry.is_dir())
    declarations = Counter()
    with io.TextIOWrapper(archive.open(record), encoding="utf8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        try:
            for index, row in enumerate(reader, 1):
                if len(row) != 3 or not row[0]:
                    raise ValueError(f"{path.name}: RECORD row {index} needs a path, hash field and size field")
                declarations[row[0]] += 1
        except csv.Error as error:
            raise ValueError(f"{path.name}: malformed RECORD CSV at physical line {reader.line_num}: {error}") from error
    if members != declarations or any(count != 1 for count in members.values()):
        for name in sorted(members.keys() | declarations.keys()):
            if members[name] != 1 or declarations[name] != 1:
                raise ValueError(f"Archive and manifest paths differ or repeat: {name!a} "
                                 f"(ZIP {members[name]}, RECORD {declarations[name]})")
    if require_casefold_unique:
        folded = {}
        for name in members:
            prior = folded.setdefault(name.casefold(), name)
            if prior != name:
                raise ValueError(f"{path.name!a}: full member paths collide under case folding: {prior!a} and {name!a}")
    return len(members) - 1


def member_index(archive):
    members = {}
    for entry in archive.infolist():
        if entry.is_dir():
            continue
        if entry.filename in members:
            raise ValueError(f"Repeated ZIP member: {entry.filename!r}")
        members[entry.filename] = entry
    return members


def compare_permissions(before, after):
    changes = []
    different_types = []
    comparable = 0
    with ZipFile(before) as left, ZipFile(after) as right:
        old, new = member_index(left), member_index(right)
        shared = old.keys() & new.keys()
        for path in sorted(shared):
            a, b = old[path], new[path]
            if a.create_system != 3 or b.create_system != 3:
                continue
            comparable += 1
            old_attrs, new_attrs = a.external_attr >> 16, b.external_attr >> 16
            old_type, new_type = stat.S_IFMT(old_attrs), stat.S_IFMT(new_attrs)
            if old_type != new_type:
                different_types.append(dict(path=path, beforeType=f"{old_type:06o}", afterType=f"{new_type:06o}"))
                continue
            old_mode, new_mode = stat.S_IMODE(old_attrs), stat.S_IMODE(new_attrs)
            if old_mode == new_mode or (a.file_size, a.CRC) != (b.file_size, b.CRC):
                continue
            with left.open(a) as first, right.open(b) as second:
                digest = payload_digest(first)[1].hexdigest()
                if digest == payload_digest(second)[1].hexdigest():
                    changes.append(dict(path=path, beforeMode=f"{old_mode:04o}",
                                        afterMode=f"{new_mode:04o}", sha256=digest))
    result = dict(sharedFiles=len(shared), comparableUnixFiles=comparable, permissionOnlyChanges=changes)
    if different_types:
        result["differentUnixTypes"] = different_types
    return result


def audit(path, pin=None, *, require_casefold_unique=False, member_sha256=None, cache_blobs=None):
    with path.open('rb') as stream:
        digest = payload_digest(stream)[1].hexdigest()
        if pin is None:
            if digest not in FIXTURES:
                raise ValueError("Unknown fixture. Supply --expected-sha256 with the trusted archive digest.")
            target = FIXTURES[digest]
        else:
            expected_digest, target = pin
            if digest != expected_digest:
                raise ValueError(f"Expected archive digest mismatch: {path.name}")
        with ZipFile(stream) as archive:
            records = [entry.filename for entry in archive.infolist()
                       if entry.filename.count("/") == 1 and entry.filename.endswith(".dist-info/RECORD")]
            if len(records) != 1:
                raise ValueError("Expected one top-level .dist-info/RECORD")
            record = records[0]
            payload_count = verify_inventory(archive, record, path, require_casefold_unique=require_casefold_unique)
            requested = [member_sha256] if isinstance(member_sha256, str) else member_sha256
            requested_names = set(requested or ())
            digests = {}
            mutations = []
            empty_payloads = 0
            with io.TextIOWrapper(archive.open(record), encoding="utf8", newline="") as manifest:
                for name, checksum, size in csv.reader(manifest, strict=True):
                    if name == record:
                        if checksum or size:
                            raise ValueError("Unexpected self-record in pinned fixture")
                        continue
                    algorithm, _, expected = checksum.partition("=")
                    if algorithm != "sha256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", expected):
                        raise ValueError(f"Missing or unsupported SHA-256 checksum: {name}")
                    if not re.fullmatch(r"[0-9]+", size):
                        raise ValueError(f"Missing or invalid size: {name}")
                    with archive.open(name) as stream:
                        length, original, altered = payload_digest(stream, mutate=name == target)
                    actual = base64.urlsafe_b64encode(original.digest()).decode().rstrip("=")
                    differences = []
                    if length != int(size):
                        differences.append(f"size (RECORD {size}, ZIP payload {length})")
                    if actual != expected:
                        differences.append("SHA-256")
                    if differences:
                        raise ValueError(f"Original payload differs: {name!r}: {', '.join(differences)}")
                    if cache_blobs is not None:
                        cache_blobs.add((original.digest(), length))
                    if name in requested_names:
                        digests[name] = original.hexdigest()
                    if length == 0:
                        empty_payloads += 1
                    if altered is not None:
                        if length == 0:
                            raise ValueError(f"Same-size mutation requires a nonempty target: {name}")
                        if altered.digest() == original.digest():
                            raise AssertionError("Same-size mutation went undetected")
                        mutations.append(name)
            if requested:
                for name in requested:
                    if name not in digests:
                        raise ValueError(f"No verified payload with exact path {name!r}")
                if len(requested) == 1:
                    print(digests[requested[0]])
                else:
                    print(json.dumps([[name, digests[name]] for name in requested], separators=(",", ":")))
                return payload_count
            if cache_blobs is not None:
                return payload_count
            if target is None:
                print(f"{path.name}: archive SHA-256 matched, {payload_count} size/hash matches, one unhashed RECORD, empty payloads {empty_payloads}")
                return payload_count
            if mutations != [target]:
                raise AssertionError("Mutation control did not run")
            label = f"{path.name} {target}" if pin else target
            print(f"{label}: {payload_count} size/hash matches, one unhashed RECORD, same-size mutation detected, empty payloads {empty_payloads}")
            return payload_count


def verified_wheels(pins, require_casefold_unique):
    for wheel, digest in pins:
        if not re.fullmatch(r"[a-fA-F0-9]{64}", digest):
            raise ValueError(f"Expected 64 hexadecimal archive digest digits for {wheel}")
        blobs = set()
        count = audit(Path(wheel), (digest.lower(), None), cache_blobs=blobs,
                      require_casefold_unique=require_casefold_unique)
        yield wheel, digest, count, blobs


def cache_summary(inventories, depth, length):
    history = []
    rows = []
    for index, (wheel, digest, count, blobs) in enumerate(inventories):
        retained = set().union(*history)
        missing = blobs - retained
        history.append(blobs)
        if len(history) > depth:
            history.pop(0)
        retained_after = set().union(*history) if index + 1 < length else set()
        rows.append(dict(wheel=Path(wheel).name, archiveSha256=digest.lower(), payloadEntries=count,
                         payloadReads=len(missing), bytesFetched=sum(size for _, size in missing),
                         retainedBytesAfter=sum(size for _, size in retained_after)))
    return dict(previousReleases=depth, wheels=rows, payloadReads=sum(r["payloadReads"] for r in rows),
                bytesFetched=sum(r["bytesFetched"] for r in rows),
                peakRetainedBytes=max(r["retainedBytesAfter"] for r in rows))


def range_fetch_costs(inventories, depth, overhead=0):
    n = len(inventories)
    costs = {}
    for start in range(n):
        last_seen = {}
        total = 0
        for end in range(start, n):
            for blob in inventories[end][3]:
                if blob not in last_seen or end - last_seen[blob] > depth:
                    total += blob[1] + overhead
                last_seen[blob] = end
            costs[start, end + 1] = total

    return costs


def worker_cuts(inventories, depths, overhead=0):
    n = len(inventories)
    workers = len(depths)
    tables = {depth: range_fetch_costs(inventories, depth, overhead) for depth in set(depths)}
    # Fix the best peak before breaking ties on total cost. A later worker
    # can dominate the peak, making a cheaper earlier partition preferable.
    peaks = {0: 0}
    for k, depth in enumerate(depths, 1):
        costs = tables[depth]
        peaks = {end: min(max(peak, costs[start, end]) for start, peak in peaks.items() if start < end)
                 for end in range(k, n - workers + k + 1)}
    limit = peaks[n]
    plans = {0: (0, ())}
    for k, depth in enumerate(depths, 1):
        costs = tables[depth]
        following = {}
        for end in range(k, n - workers + k + 1):
            choices = [(total + costs[start, end], cuts + (end,)) for start, (total, cuts) in plans.items()
                       if start < end and costs[start, end] <= limit]
            if choices:
                following[end] = min(choices)
        plans = following
    return plans[n][1]


def cache_plan(pins, depth, require_casefold_unique, workers=None, depths=None, overhead=None):
    inventories = verified_wheels(pins, require_casefold_unique)
    if workers is None and depths is None:
        return cache_summary(inventories, depth, len(pins))
    workers = len(depths) if depths is not None else workers
    if not 1 <= workers <= len(pins):
        raise ValueError("--cache-workers must be between one and the number of wheels")
    if depths is None:
        depths = [depth] * workers
    inventories = list(inventories)
    groups = []
    start = 0
    for end, depth in zip(worker_cuts(inventories, depths, overhead or 0), depths):
        groups.append(cache_summary(inventories[start:end], depth, end - start))
        start = end
    plan = dict(workers=groups, peakWorkerFetchBytes=max(g["bytesFetched"] for g in groups),
                bytesFetched=sum(g["bytesFetched"] for g in groups))
    if overhead is not None:
        for group in groups:
            group["modeledCost"] = group["bytesFetched"] + overhead * group["payloadReads"]
        plan["readOverheadBytes"] = overhead
        plan["peakWorkerCost"] = max(group["modeledCost"] for group in groups)
        plan["totalCost"] = sum(group["modeledCost"] for group in groups)
    return plan


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheels", type=Path, nargs="*")
    parser.add_argument("--require-casefold-unique", action="store_true",
                        help="also require unique full non-directory member paths under Python Unicode case folding")
    parser.add_argument("--pip-directory", type=Path, help="verify all 27 pinned pip wheels and run their same-size mutation controls")
    parser.add_argument("--member-sha256", action="append", metavar="PATH",
                        help="with --expected-sha256, print one digest or repeat for ordered JSON [path,digest] pairs after verification")
    parser.add_argument("--expected-sha256", help="verify one local wheel against its trusted archive digest and RECORD hashes and sizes; skips the fixture mutation control")
    parser.add_argument("--compare-permissions", nargs=2, type=Path, metavar=("BEFORE", "AFTER"),
                        help="report matching shared Unix payloads with changed Unix permission bits (including special bits), without a RECORD audit")
    parser.add_argument("--group-permissions", action="store_true",
                        help="with --compare-permissions, group [path, sha256] pairs by before and after mode")
    parser.add_argument("--cache-history", type=int, metavar="N", help="model reuse of content from the last N verified wheels")
    parser.add_argument("--cache-workers", type=int, metavar="K",
                        help="divide pinned wheels into K consecutive groups minimizing the largest worker fetch")
    parser.add_argument("--worker-histories", nargs="+", type=int, metavar="N",
                        help="give each worker a separate nonnegative cache history in release-range order")
    parser.add_argument("--pinned-wheel", nargs=2, action="append", metavar=("WHEEL", "SHA256"),
                        help="repeat in processing order with --cache-history")
    parser.add_argument("--read-overhead-bytes", type=int, metavar="H",
                        help="add H byte equivalents per payload read when selecting worker ranges")
    args = parser.parse_args()
    if args.read_overhead_bytes is not None:
        if args.read_overhead_bytes < 0 or (args.cache_workers is None and args.worker_histories is None):
            parser.error("--read-overhead-bytes requires H >= 0 and --cache-workers or --worker-histories")
    if args.worker_histories or args.cache_history is not None or args.pinned_wheel or args.cache_workers is not None:
        if args.worker_histories:
            if args.cache_history is not None or args.cache_workers is not None:
                parser.error("--worker-histories replaces --cache-history and --cache-workers")
            if min(args.worker_histories) < 0 or len(args.worker_histories) > len(args.pinned_wheel or []):
                parser.error("supply nonnegative worker histories and at least one pinned wheel per worker")
        elif args.cache_history is None or args.cache_history < 0 or not args.pinned_wheel:
            parser.error("supply --cache-history N (N >= 0) and at least one --pinned-wheel WHEEL SHA256")
        if args.wheels or args.pip_directory or args.compare_permissions or args.group_permissions or args.expected_sha256 is not None or args.member_sha256:
            parser.error("cache planning uses only --pinned-wheel inputs")
        try:
            print(json.dumps(cache_plan(args.pinned_wheel, args.cache_history, args.require_casefold_unique,
                                        args.cache_workers, args.worker_histories, args.read_overhead_bytes)))
        except (OSError, BadZipFile, ValueError, csv.Error) as error:
            parser.error(str(error))
        parser.exit()
    if args.member_sha256 is not None and args.expected_sha256 is None:
        parser.error("--member-sha256 requires --expected-sha256")
    if args.group_permissions and not args.compare_permissions:
        parser.error("--group-permissions requires --compare-permissions")
    if args.compare_permissions:
        if args.wheels or args.pip_directory or args.expected_sha256 is not None or args.require_casefold_unique:
            parser.error("--compare-permissions takes only the two archive paths")
        try:
            report = compare_permissions(*args.compare_permissions)
        except (OSError, BadZipFile, ValueError, RuntimeError) as error:
            parser.error(str(error))
        if args.group_permissions:
            groups = {}
            for row in report.pop("permissionOnlyChanges"):
                modes = (row["beforeMode"], row["afterMode"])
                groups.setdefault(modes, []).append([row["path"], row["sha256"]])
            report["permissionGroups"] = [[before, after, members] for (before, after), members in groups.items()]
            print(json.dumps(report, separators=(",", ":")))
        else:
            print(json.dumps(report, indent=2))
        parser.exit()
    if args.expected_sha256 is not None:
        if len(args.wheels) != 1 or args.pip_directory or not re.fullmatch(r"[A-Fa-f0-9]{64}", args.expected_sha256):
            parser.error("--expected-sha256 requires one wheel and a 64-digit hexadecimal digest")
    if bool(args.wheels) == bool(args.pip_directory):
        parser.error("supply wheel paths or --pip-directory DIRECTORY")
    try:
        if args.pip_directory:
            pins = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["PUBLISHED"]
            total = sum(audit(args.pip_directory / name, (digest, "pip/__init__.py"),
                              require_casefold_unique=args.require_casefold_unique)
                        for name, digest in pins.items())
            print(f"{len(pins)} pinned wheels, {total} verified payloads")
        else:
            for wheel in args.wheels:
                audit(wheel, (args.expected_sha256.lower(), None) if args.expected_sha256 else None,
                      require_casefold_unique=args.require_casefold_unique, member_sha256=args.member_sha256)
    except (OSError, BadZipFile, ValueError, csv.Error) as error:
        parser.error(str(error))

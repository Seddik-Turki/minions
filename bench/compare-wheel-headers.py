"""List added and removed wheel metadata header values, preserving duplicates."""
import argparse
from collections import Counter, defaultdict
from email import policy
from email.parser import BytesParser
import hashlib
from io import TextIOWrapper
import json
from zipfile import BadZipFile, ZipFile


def metadata(archive):
    candidates = [m for m in archive.infolist()
                  if m.filename.count("/") == 1 and m.filename.endswith(".dist-info/METADATA")]
    if len(candidates) != 1:
        raise ValueError(f"{archive.filename}: expected one top-level .dist-info/METADATA, found {len(candidates)}")
    header = bytearray()
    with archive.open(candidates[0]) as stream:
        with TextIOWrapper(stream, encoding="latin-1", newline="") as lines:
            for line in lines:
                header.extend(line.encode("latin-1"))
                if line in ("\n", "\r\n", "\r"):
                    break
            # Consume the remaining payload in bounded chunks so ZIP CRC checks still run.
            while stream.read(65536):
                pass
    message = BytesParser(policy=policy.default).parsebytes(bytes(header), headersonly=True)
    if message.defects:
        raise ValueError(f"{archive.filename}: malformed metadata headers")
    return candidates[0].filename.rsplit("/", 1)[0], message


def declared_files(path):
    result = {}
    with ZipFile(path) as archive:
        root, message = metadata(archive)
        members = Counter(archive.namelist())
        for declaration in message.get_all("License-File", []):
            name = str(declaration)
            if any(part in ("", ".", "..") for part in name.split("/")) or chr(92) in name:
                raise ValueError(f"{path}: invalid declared relative path {name!r}")
            if name in result:
                raise ValueError(f"{path}: repeated License-File declaration {name!r}")
            candidates = [f"{root}/licenses/{name}", f"{root}/{name}"]
            if sum(members[k] for k in candidates) != 1:
                raise ValueError(f"{path}: expected exactly one archive member for {name!r}")
            member = next(k for k in candidates if members[k])
            digest = hashlib.sha256()
            with archive.open(member) as stream:
                for chunk in iter(lambda: stream.read(65536), b""):
                    digest.update(chunk)
            result[name] = {"member": member, "sha256": digest.hexdigest()}
    return result


def file_changes(previous, target):
    before, after = declared_files(previous), declared_files(target)
    return {k: {"previous": before.get(k), "target": after.get(k)}
            for k in sorted(before.keys() | after.keys())
            if k not in before or k not in after or before[k]["sha256"] != after[k]["sha256"]}


def headers(path):
    with ZipFile(path) as archive:
        _, message = metadata(archive)
    values = defaultdict(Counter)
    for key, value in message.items():
        values[key.lower()][str(value)] += 1
    return values


def changes(before, after, fields):
    keys = {field.lower() for field in fields} if fields else before.keys() | after.keys()
    report = {}
    for key in sorted(keys):
        previous, current = before.get(key, Counter()), after.get(key, Counter())
        if previous != current:
            report[key] = {"removed": sorted((previous-current).elements()),
                           "added": sorted((current-previous).elements())}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous")
    parser.add_argument("target")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--license-files", action="store_true", help="compare contents at declared License-File paths")
    mode.add_argument("--field", action="append", help="compare only this header (repeatable, case-insensitive)")
    args = parser.parse_args()
    try:
        if args.license_files:
            result = file_changes(args.previous, args.target)
        else:
            result = changes(headers(args.previous), headers(args.target), args.field)
    except (BadZipFile, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":"), ensure_ascii=True))

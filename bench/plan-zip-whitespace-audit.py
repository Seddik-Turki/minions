"""Plan a trailing-whitespace review given a complete audit of the previous ZIP."""
import argparse
import hashlib
import json
import sys
from fnmatch import fnmatchcase
from zipfile import BadZipFile, ZipFile


def inventory(path, pattern):
    digests = {}
    with ZipFile(path) as archive:
        for member in archive.infolist():
            name = member.filename
            if member.is_dir() or not fnmatchcase(name, pattern):
                continue
            if name in digests:
                raise ValueError(f"{path}: duplicate member name {name!r}")
            payload = archive.read(member)
            digests[name] = hashlib.sha256(payload.replace(b"\r\n", b"\n")).digest()
    return digests


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous")
    parser.add_argument("current")
    parser.add_argument("--members", required=True, metavar="GLOB", help="case-sensitive archive path pattern")
    args = parser.parse_args()
    try:
        prior = inventory(args.previous, args.members)
        current = inventory(args.current, args.members)
    except (OSError, BadZipFile, RuntimeError, ValueError) as error:
        sys.exit(str(error))
    pending = sorted(name for name, digest in current.items() if prior.get(name) != digest)
    print(json.dumps({"ids": pending, "labels": ["clear", "finding"]}, separators=(",", ":")))


if __name__ == "__main__":
    main()

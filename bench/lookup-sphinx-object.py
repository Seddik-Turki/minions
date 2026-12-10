"""Look up documented Python objects in a Sphinx v2 inventory inside a ZIP."""
import argparse
import hashlib
import json
from pathlib import PurePosixPath
import re
from zipfile import BadZipFile, ZipFile
import zlib


ENTRY = re.compile(r"(.+?)\s+(\S+:\S+)\s+(-?\d+)\s+(\S+)\s+(.*)")


def lookup(archive, name, role, suffix=False):
    members = [m for m in archive.infolist()
               if not m.is_dir() and PurePosixPath(m.filename).name == "objects.inv"]
    if len(members) != 1:
        raise ValueError(f"expected one objects.inv, found {len(members)}")
    member = members[0]
    with archive.open(member) as stream:
        header = [stream.readline().rstrip(b"\r\n") for _ in range(4)]
        if (header[0] != b"# Sphinx inventory version 2" or
                not header[1].startswith(b"# Project: ") or
                not header[2].startswith(b"# Version: ") or b"zlib" not in header[3]):
            raise ValueError("expected a zlib-compressed Sphinx v2 inventory")
        lines = zlib.decompress(stream.read()).decode("utf-8").splitlines()
    matches = set()
    for i, line in enumerate(lines, 1):
        match = ENTRY.fullmatch(line)
        if match is None:
            raise ValueError(f"invalid inventory entry on payload line {i}")
        full, kind, _, uri, _ = match.groups()
        if kind == role and (full == name or (suffix and full.endswith("." + name))):
            if uri.endswith("$"):
                uri = uri[:-1] + full
            matches.add((full, uri))
    return {"inventory": member.filename, "project": header[1][11:].decode(),
            "version": header[2][11:].decode(), "role": role,
            "matches": [{"name": n, "uri": u} for n, u in sorted(matches)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("role", help="inventory object type, e.g. py:method")
    parser.add_argument("name")
    parser.add_argument("--suffix", action="store_true", help="match at a dotted component boundary")
    parser.add_argument("--require-unique", action="store_true", help="exit 3 unless exactly one match")
    parser.add_argument("--expect-archive-sha256", metavar="HEX")
    args = parser.parse_args()
    try:
        with open(args.archive, "rb") as raw:
            if args.expect_archive_sha256 is not None:
                if not re.fullmatch("[a-fA-F0-9]{64}", args.expect_archive_sha256):
                    raise ValueError("expected a 64-digit archive SHA-256")
                digest = hashlib.sha256()
                for chunk in iter(lambda: raw.read(65536), b""):
                    digest.update(chunk)
                if digest.hexdigest() != args.expect_archive_sha256.lower():
                    raise ValueError("archive SHA-256 differs")
                raw.seek(0)
            with ZipFile(raw) as archive:
                result = lookup(archive, args.name, args.role, args.suffix)
    except (OSError, ValueError, BadZipFile, zlib.error) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))
    if args.require_unique and len(result["matches"]) != 1:
        parser.exit(3)


if __name__ == "__main__":
    main()

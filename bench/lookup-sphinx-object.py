"""Look up documented Python objects in a Sphinx v2 inventory inside a ZIP."""
import argparse
import hashlib
import json
from pathlib import PurePosixPath
import re
from zipfile import BadZipFile, ZipFile
import zlib


ENTRY = re.compile(r"(.+?)\s+(\S+:\S+)\s+(-?\d+)\s+(\S+)\s+(.*)")


def lookup(archive, name=None, role=None, suffix=False, *, target_uri=None):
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
        if uri.endswith("$"):
            uri = uri[:-1] + full
        if target_uri is not None:
            if uri == target_uri:
                matches.add((full, kind))
        elif kind == role and (full == name or (suffix and full.endswith("." + name))):
            matches.add((full, uri))
    result = {"inventory": member.filename, "project": header[1][11:].decode(),
              "version": header[2][11:].decode()}
    if target_uri is not None:
        result["uri"] = target_uri
        result["matches"] = [{"name": n, "role": k} for n, k in sorted(matches)]
    else:
        result["role"] = role
        result["matches"] = [{"name": n, "uri": u} for n, u in sorted(matches)]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("role", nargs="?", help="inventory object type, e.g. py:method")
    parser.add_argument("name", nargs="?")
    parser.add_argument("--uri", help="find all inventory names and types at this exact relative URI")
    parser.add_argument("--suffix", action="store_true", help="match at a dotted component boundary")
    parser.add_argument("--require-unique", action="store_true", help="exit 3 unless exactly one match")
    parser.add_argument("--expect-archive-sha256", metavar="HEX")
    args = parser.parse_args()
    if args.uri is None and (args.name is None or args.role is None):
        parser.error("provide ROLE NAME or --uri URI")
    if args.uri is not None and (not args.uri or args.role is not None or args.suffix):
        parser.error("--uri requires a nonempty URI and cannot be combined with ROLE NAME or --suffix")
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
                result = lookup(archive, args.name, args.role, args.suffix, target_uri=args.uri)
    except (OSError, ValueError, BadZipFile, zlib.error) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))
    if args.require_unique and len(result["matches"]) != 1:
        parser.exit(3)


if __name__ == "__main__":
    main()

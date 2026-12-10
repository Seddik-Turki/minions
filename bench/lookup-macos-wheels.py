"""Look up a standard CPython/macOS target in an offline wheel filename roster."""
import argparse
import hashlib
import json
import re
from pathlib import Path

from pip._vendor.packaging.tags import compatible_tags, cpython_tags, mac_platforms
from pip._vendor.packaging.utils import parse_wheel_filename


ROSTER = Path(__file__).parent / "fixtures" / "pypi-patch-wheel-filenames.txt"
DIGEST = "1c8041242e8dc183fe896f39b8541a6167cd64981bc1e689d8f6c6b05a61f82a"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", required=True, choices=[f"3.{i}" for i in range(9, 14)])
    parser.add_argument("--macos", required=True, choices=[
        *(f"10.{i}" for i in range(9, 16)), "11.0", "12.0", "13.0", "14.0"])
    parser.add_argument("--arch", required=True, choices=["arm64", "x86_64"])
    parser.add_argument("--release", action="append", help="Exact roster key, e.g. numpy==2.2.1 (repeatable)")
    parser.add_argument("--require-compatible", action="store_true",
                        help="Exit 3 after printing the report if any selected release lacks a wheel")
    parser.add_argument("--roster", type=Path, help="UTF-8 list of wheel filenames, one per line")
    parser.add_argument("--expect-roster-sha256", help="Verify the exact roster bytes before parsing")
    args = parser.parse_args()
    if args.expect_roster_sha256 is not None and not re.fullmatch("[0-9a-fA-F]{64}", args.expect_roster_sha256):
        parser.error("--expect-roster-sha256 requires 64 hexadecimal digits")
    mac = tuple(map(int, args.macos.split(".")))
    if args.arch == "arm64" and mac < (11, 0):
        parser.error("Apple Silicon targets start at macOS 11")
    python = tuple(map(int, args.python.split(".")))
    interpreter = "cp" + args.python.replace(".", "")
    platforms = list(mac_platforms(version=mac, arch=args.arch))
    ordered = list(cpython_tags(python, [interpreter], platforms))
    ordered.extend(compatible_tags(python, interpreter, platforms))
    rank = {tag: i for i, tag in enumerate(dict.fromkeys(ordered))}

    try:
        data = (args.roster or ROSTER).read_bytes()
    except OSError as error:
        raise SystemExit(str(error)) from None
    digest = hashlib.sha256(data).hexdigest()
    if (args.roster is None and digest != DIGEST) or (
            args.expect_roster_sha256 is not None and digest != args.expect_roster_sha256.lower()):
        raise SystemExit("Wheel roster SHA-256 differs")
    releases = {}
    try:
        names = data.decode("utf-8-sig").splitlines()
    except UnicodeDecodeError:
        raise SystemExit("Wheel roster must contain UTF-8 filenames") from None
    seen = set()
    for line, name in enumerate(names, 1):
        if not name or "/" in name or "\\" in name:
            raise SystemExit(f"Expected a wheel filename on roster line {line}")
        if name in seen:
            raise SystemExit(f"Duplicate wheel filename on roster line {line}: {name}")
        seen.add(name)
        try:
            project, version, _, tags = parse_wheel_filename(name)
        except ValueError as error:
            raise SystemExit(f"Invalid wheel filename on roster line {line}: {error}") from None
        candidates = releases.setdefault(f"{project}=={version}", [])
        priorities = [rank[tag] for tag in tags if tag in rank]
        if priorities:
            candidates.append((min(priorities), name))

    rows = []
    for release in dict.fromkeys(args.release or releases):
        if release not in releases:
            label = "pinned roster" if args.roster is None else "supplied roster"
            parser.error(f"Unknown release in the {label}: {release}")
        candidates = releases[release]
        best = min((priority for priority, _ in candidates), default=None)
        rows.append({"release": release, "compatible": len(candidates),
                     "preferred": sorted(name for priority, name in candidates if priority == best)})
    print(json.dumps({"python": args.python, "macos": args.macos, "arch": args.arch,
                      "rosterSha256": digest, "releases": rows}))
    if args.require_compatible and (not rows or any(row["compatible"] == 0 for row in rows)):
        raise SystemExit(3)


if __name__ == "__main__":
    main()

"""Look up a standard CPython/macOS target in the bundled PyPI wheel roster."""
import argparse
import hashlib
import json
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
    args = parser.parse_args()
    mac = tuple(map(int, args.macos.split(".")))
    if args.arch == "arm64" and mac < (11, 0):
        parser.error("Apple Silicon targets start at macOS 11")
    python = tuple(map(int, args.python.split(".")))
    interpreter = "cp" + args.python.replace(".", "")
    platforms = list(mac_platforms(version=mac, arch=args.arch))
    ordered = list(cpython_tags(python, [interpreter], platforms))
    ordered.extend(compatible_tags(python, interpreter, platforms))
    rank = {tag: i for i, tag in enumerate(dict.fromkeys(ordered))}

    data = ROSTER.read_bytes()
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise SystemExit("Wheel roster SHA-256 differs")
    releases = {}
    for name in data.decode("ascii").splitlines():
        project, version, _, tags = parse_wheel_filename(name)
        candidates = releases.setdefault(f"{project}=={version}", [])
        priorities = [rank[tag] for tag in tags if tag in rank]
        if priorities:
            candidates.append((min(priorities), name))

    rows = []
    for release in dict.fromkeys(args.release or releases):
        if release not in releases:
            parser.error(f"Unknown release in the pinned roster: {release}")
        candidates = releases[release]
        best = min((priority for priority, _ in candidates), default=None)
        rows.append({"release": release, "compatible": len(candidates),
                     "preferred": sorted(name for priority, name in candidates if priority == best)})
    print(json.dumps({"python": args.python, "macos": args.macos, "arch": args.arch,
                      "rosterSha256": DIGEST, "releases": rows}))
    if args.require_compatible and any(row["compatible"] == 0 for row in rows):
        raise SystemExit(3)


if __name__ == "__main__":
    main()

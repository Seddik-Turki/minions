import argparse
import csv
import io
import json
import sys
from pathlib import PurePosixPath
from zipfile import ZipFile


def fixture_paths(archive):
    paths = sorted(name for name in archive.namelist() if "/csvs/" in name and name.endswith(".csv"))
    if len(paths) != 12:
        raise ValueError("Expected the twelve CSV Spectrum fixtures")
    return paths


def compare_cuts(archive, paths):
    totals = {"cuts": 0, "strictRejected": 0, "strictChanged": 0, "permissiveChanged": 0}
    for name in paths:
        with io.TextIOWrapper(archive.open(name), encoding="utf-8", newline="") as stream:
            lines = list(stream)
        header = next(csv.reader(lines[:1], strict=True))
        body = lines[1:]
        expected = list(csv.reader(body, strict=True))
        if any(len(row) != len(header) for row in expected):
            raise ValueError(f"Invalid full-width control in {name}")
        for cut in range(1, len(body)):
            left, right = body[:cut], body[cut:]
            totals["cuts"] += 1
            permissive = list(csv.reader(left)) + list(csv.reader(right))
            totals["permissiveChanged"] += permissive != expected
            try:
                strict = list(csv.reader(left, strict=True)) + list(csv.reader(right, strict=True))
            except csv.Error:
                totals["strictRejected"] += 1
                continue
            if any(len(row) != len(header) for row in strict):
                totals["strictRejected"] += 1
            else:
                totals["strictChanged"] += strict != expected
    print(json.dumps(totals))


def replay(archive, compare_lines=False):
    paths = fixture_paths(archive)
    passed = 0
    changed = []
    for name in paths:
        expected = json.loads(archive.read(name.replace("/csvs/", "/json/")[:-4] + ".json"))
        with io.TextIOWrapper(archive.open(name), encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        if compare_lines:
            text = archive.read(name).decode("utf-8")
            preserving = list(csv.DictReader(text.splitlines(keepends=True)))
            if preserving != rows:
                raise ValueError(f"Preserved-line control differs from the stream in {name}")
            stripped = list(csv.DictReader(text.splitlines()))
            if stripped != rows:
                changed.append((PurePosixPath(name).name, len(rows), len(stripped)))
        matched = rows == expected
        passed += matched
        if not matched and isinstance(expected, dict) and len(rows) == 1:
            print('Expected one object instead of an array. Unequal fields:', sorted(k for k in rows[0].keys() | expected.keys() if rows[0].get(k) != expected.get(k)))
        print(PurePosixPath(name).name, len(rows), "matched" if matched else "different")
    print(f"{passed}/{len(paths)} fixtures matched")
    if compare_lines:
        print("Changed after stripping line endings (fixture, original rows, resulting rows):", changed)
    return passed == len(paths)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare parsed CSV records with CSV Spectrum expectations")
    parser.add_argument("archive")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--compare-lines", action="store_true")
    mode.add_argument("--compare-cuts", action="store_true", help="compare every two-way physical line split with full-stream records")
    args = parser.parse_args()
    with ZipFile(args.archive) as archive:
        if args.compare_cuts:
            compare_cuts(archive, fixture_paths(archive))
        else:
            sys.exit(0 if replay(archive, args.compare_lines) else 1)

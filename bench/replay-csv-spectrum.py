import argparse
import csv
import io
import json
import sys
from pathlib import PurePosixPath
from zipfile import ZipFile


def replay(archive, compare_lines=False):
    passed = 0
    changed = []
    paths = sorted(name for name in archive.namelist() if "/csvs/" in name and name.endswith(".csv"))
    if len(paths) != 12:
        raise ValueError("Expected the twelve CSV Spectrum fixtures")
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
    parser.add_argument("--compare-lines", action="store_true")
    args = parser.parse_args()
    with ZipFile(args.archive) as archive:
        sys.exit(0 if replay(archive, args.compare_lines) else 1)

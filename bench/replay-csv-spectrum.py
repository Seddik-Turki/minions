import csv, io, json, sys
from pathlib import PurePosixPath
from zipfile import ZipFile


def replay(archive):
    passed = 0
    paths = sorted(name for name in archive.namelist() if "/csvs/" in name and name.endswith(".csv"))
    if len(paths) != 12:
        raise ValueError("Expected the twelve CSV Spectrum fixtures")
    for name in paths:
        expected = json.loads(archive.read(name.replace("/csvs/", "/json/")[:-4] + ".json"))
        with io.TextIOWrapper(archive.open(name), encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        matched = rows == expected
        passed += matched
        if not matched and isinstance(expected, dict) and len(rows) == 1:
            print('Expected one object instead of an array. Unequal fields:', sorted(k for k in rows[0].keys() | expected.keys() if rows[0].get(k) != expected.get(k)))
        print(PurePosixPath(name).name, len(rows), "matched" if matched else "different")
    print(f"{passed}/{len(paths)} fixtures matched")
    return passed == len(paths)


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as archive:
        sys.exit(0 if replay(archive) else 1)

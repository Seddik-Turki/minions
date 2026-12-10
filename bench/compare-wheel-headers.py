"""List added and removed wheel metadata header values, preserving duplicates."""
import argparse
from collections import Counter, defaultdict
from email import policy
from email.parser import BytesParser
import json
from zipfile import BadZipFile, ZipFile


def headers(path):
    with ZipFile(path) as archive:
        candidates = [m for m in archive.infolist()
                      if m.filename.count("/") == 1 and m.filename.endswith(".dist-info/METADATA")]
        if len(candidates) != 1:
            raise ValueError(f"{path}: expected one top-level .dist-info/METADATA, found {len(candidates)}")
        message = BytesParser(policy=policy.default).parsebytes(archive.read(candidates[0]), headersonly=True)
    if message.defects:
        raise ValueError(f"{path}: malformed metadata headers")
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
    parser.add_argument("--field", action="append", help="compare only this header (repeatable, case-insensitive)")
    args = parser.parse_args()
    try:
        result = changes(headers(args.previous), headers(args.target), args.field)
    except (BadZipFile, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":"), ensure_ascii=True))

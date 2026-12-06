"""Compare destination desk hours at scheduled and actual departure on pinned NYC flights."""
import argparse
import csv
import hashlib
import json
from collections import Counter
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo


def check_digest(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError(f"{path}: expected SHA-256 {expected}, got {digest.hexdigest()}")


def compare(flights, airports, wheel):
    with open(airports, encoding="utf-8", newline="") as stream:
        directory = {row["faa"]: row for row in csv.DictReader(stream)}
    counts = Counter()
    with ZipFile(wheel) as archive, open(flights, encoding="utf-8", newline="") as stream:
        @lru_cache(None)
        def named_zone(name):
            with archive.open("tzdata/zoneinfo/" + name) as data:
                return ZoneInfo.from_file(data, key=name)

        for row in csv.DictReader(stream):
            airport = directory.get(row["dest"])
            if not airport or not airport["tzone"]:
                counts["unknown"] += 1
                counts["missing_both" if row["dep_delay"] == "" else "missing_zone_only"] += 1
                continue
            instant = datetime.fromisoformat(row["time_hour"].replace("Z", "+00:00"))
            instant += timedelta(minutes=int(row["minute"]))
            named = instant.astimezone(named_zone(airport["tzone"]))
            fixed = instant.astimezone(timezone(timedelta(hours=float(airport["tz"]))))
            counts["compared"] += 1
            counts["different_wall_time"] += named.utcoffset() != fixed.utcoffset()
            counts["different_date"] += named.date() != fixed.date()
            scheduled_open = 9 <= named.hour < 17
            counts["different_09_to_17"] += scheduled_open != (9 <= fixed.hour < 17)
            if row["dep_delay"] == "":
                counts["missing_delay_only"] += 1
                continue
            delay = int(row["dep_delay"])
            actual = (instant + timedelta(minutes=delay)).astimezone(named.tzinfo)
            actual_open = 9 <= actual.hour < 17
            if scheduled_open == actual_open:
                counts["unchanged"] += 1
            else:
                counts["opened" if actual_open else "closed"] += 1
                counts["early_crossings"] += delay < 0
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("airports", type=Path)
    parser.add_argument("wheel", type=Path, help="tzdata 2025.2 wheel")
    args = parser.parse_args()
    try:
        check_digest(args.flights, "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42")
        check_digest(args.airports, "f1c5dba736fa36ecffa93cd0556b9b920a4b1a5e27bbc3ed417f05fa42edf3d6")
        check_digest(args.wheel, "1a403fada01ff9221ca8044d701868fa132215d84beb92242d9acd2147f667a8")
        result = compare(args.flights, args.airports, args.wheel)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))

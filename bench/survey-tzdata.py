"""Compare the packaged zone IDs and sampled offsets in two pinned tzdata wheels."""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo

DIGESTS = [
    "7e127113816800496f027041c570f50bcd464a020098a3b6b199517772303639",
    "1a403fada01ff9221ca8044d701868fa132215d84beb92242d9acd2147f667a8",
]


def zone_files(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected wheel digest: {path}")
    with ZipFile(path) as wheel:
        return {name: wheel.read("tzdata/zoneinfo/" + name)
                for name in wheel.read("tzdata/zones").decode().splitlines()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    args = parser.parse_args()
    old_files, new_files = (zone_files(path, digest) for path, digest in zip([args.old, args.new], DIGESTS))
    old, new = ({name: ZoneInfo.from_file(BytesIO(data), key=name) for name, data in files.items()}
                for files in (old_files, new_files))
    print("added", sorted(new.keys() - old.keys()), "removed", sorted(old.keys() - new.keys()))
    instants = [datetime(year, month, 15, 12, tzinfo=timezone.utc)
                for year in (2025, 2026) for month in range(1, 13)]
    shared = sorted(old.keys() & new.keys())
    changes = [(name, instant.isoformat()) for name in shared for instant in instants
               if instant.astimezone(old[name]).utcoffset() != instant.astimezone(new[name]).utcoffset()]
    print("shared IDs", len(shared), "sampled instants", len(instants), "offset changes", changes)
    for month in (1, 7):
        for name in ("America/Santiago", "America/Coyhaique"):
            local = datetime(2025, month, 15, 9, tzinfo=new[name])
            print(name, local.isoformat(), "UTC", local.astimezone(timezone.utc).isoformat())

    changed_files = [name for name in shared if old_files[name] != new_files[name]]
    print("shared IDs with changed binary data", changed_files)
    start = datetime(1900, 1, 1, 12, tzinfo=timezone.utc)
    stop = datetime(2025, 1, 1, 12, tzinfo=timezone.utc)
    for name in changed_files:
        differences = 0
        for day in range((stop - start).days):
            instant = start + timedelta(days=day)
            before = instant.astimezone(old[name])
            after = instant.astimezone(new[name])
            if before.utcoffset() != after.utcoffset():
                if differences == 0:
                    print(name, "first differing noon UTC", instant.isoformat(),
                          "local before", before.isoformat(), "local after", after.isoformat())
                    previous_noon = instant - timedelta(days=1)
                    for second in range(1, 86401):
                        probe = previous_noon + timedelta(seconds=second)
                        if probe.astimezone(old[name]).utcoffset() != probe.astimezone(new[name]).utcoffset():
                            print(name, "first differing second in preceding day", probe.isoformat())
                            break
                differences += 1
        print(name, "differing noon samples", differences, "of", (stop - start).days)

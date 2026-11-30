"""Compare the packaged zone IDs and sampled offsets in two pinned tzdata wheels."""
import argparse
from datetime import datetime, timezone
import hashlib
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo

DIGESTS = [
    "7e127113816800496f027041c570f50bcd464a020098a3b6b199517772303639",
    "1a403fada01ff9221ca8044d701868fa132215d84beb92242d9acd2147f667a8",
]


def zones(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected wheel digest: {path}")
    with ZipFile(path) as wheel:
        return {name: ZoneInfo.from_file(BytesIO(wheel.read("tzdata/zoneinfo/" + name)), key=name)
                for name in wheel.read("tzdata/zones").decode().splitlines()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    args = parser.parse_args()
    old, new = (zones(path, digest) for path, digest in zip([args.old, args.new], DIGESTS))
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

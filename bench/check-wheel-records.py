"""Replay RECORD checks on two pinned public wheels and a same-size mutation."""
import argparse
import base64
from collections import Counter
import csv
import hashlib
import io
from pathlib import Path
from zipfile import ZipFile

# Archive digests published on PyPI. The mutation is applied only in memory.
FIXTURES = {
    "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0": "django/__init__.py",
    "6b303f0b2aa85f1cb4e5303078fadcbcd4e476f114fab9b5007005711839325c": "click/__init__.py",
}


def audit(path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    target = FIXTURES[digest]
    with ZipFile(path) as archive:
        files = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
        record, = (name for name in files if name.endswith(".dist-info/RECORD"))
        with io.TextIOWrapper(archive.open(record), encoding="utf8", newline="") as stream:
            rows = list(csv.reader(stream))
        names = [name for name, _, _ in rows]
        if len(set(names)) != len(names) or Counter(files) != Counter(names):
            raise ValueError("Archive and manifest paths differ or repeat")
        mutations = []
        for name, checksum, size in rows:
            if name == record:
                if checksum or size:
                    raise ValueError("Unexpected self-record in pinned fixture")
                continue
            algorithm, expected = checksum.split("=", 1)
            if algorithm != "sha256":
                raise ValueError("Unexpected algorithm in pinned fixture")
            data = archive.read(name)

            def matches(payload):
                actual = base64.urlsafe_b64encode(hashlib.sha256(payload).digest()).decode().rstrip("=")
                return len(payload) == int(size) and actual == expected

            if not matches(data):
                raise ValueError(f"Original payload differs: {name}")
            if name == target:
                altered = bytes([data[0] ^ 1]) + data[1:]
                if matches(altered):
                    raise AssertionError("Same-size mutation went undetected")
                mutations.append(name)
        if mutations != [target]:
            raise AssertionError("Mutation control did not run")
        print(f"{target}: {len(rows)-1} size/hash matches, one unhashed RECORD, same-size mutation detected")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheels", type=Path, nargs="+")
    for wheel in parser.parse_args().wheels:
        audit(wheel)

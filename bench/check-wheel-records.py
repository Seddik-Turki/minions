"""Replay RECORD checks and same-size mutation controls on pinned public wheels."""
import argparse
import base64
from collections import Counter
import csv
import hashlib
import io
from pathlib import Path
import runpy
import re
from zipfile import BadZipFile, ZipFile

# Archive digests published on PyPI. The mutation is applied only in memory.
FIXTURES = {
    "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0": "django/__init__.py",
    "6b303f0b2aa85f1cb4e5303078fadcbcd4e476f114fab9b5007005711839325c": "click/__init__.py",
}


def payload_digest(stream, mutate=False):
    original = hashlib.sha256()
    altered = hashlib.sha256() if mutate else None
    size = 0
    for chunk in iter(lambda: stream.read(1 << 20), b""):
        original.update(chunk)
        if altered is not None:
            altered.update(bytes([chunk[0] ^ 1]) + chunk[1:] if size == 0 else chunk)
        size += len(chunk)
    return size, original, altered


def audit(path, pin=None):
    with path.open('rb') as stream:
        digest = payload_digest(stream)[1].hexdigest()
    if pin is None:
        if digest not in FIXTURES:
            raise ValueError("Unknown fixture. Supply --expected-sha256 with the trusted archive digest.")
        target = FIXTURES[digest]
    else:
        expected_digest, target = pin
        if digest != expected_digest:
            raise ValueError(f"Expected archive digest mismatch: {path.name}")
    with ZipFile(path) as archive:
        files = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
        records = [name for name in files if name.count("/") == 1 and name.endswith(".dist-info/RECORD")]
        if len(records) != 1:
            raise ValueError("Expected one top-level .dist-info/RECORD")
        record = records[0]
        with io.TextIOWrapper(archive.open(record), encoding="utf8", newline="") as stream:
            rows = list(csv.reader(stream, strict=True))
        manifest_counts = Counter()
        for index, row in enumerate(rows, 1):
            if len(row) != 3 or not row[0]:
                raise ValueError(f"{path.name}: RECORD row {index} needs a path, hash field and size field")
            manifest_counts[row[0]] += 1
        archive_counts = Counter(files)
        for name in sorted(archive_counts.keys() | manifest_counts.keys()):
            members, declarations = archive_counts[name], manifest_counts[name]
            if members != 1 or declarations != 1:
                raise ValueError(f"Archive and manifest paths differ or repeat: {name!r} "
                                 f"(ZIP {members}, RECORD {declarations})")
        mutations = []
        for name, checksum, size in rows:
            if name == record:
                if checksum or size:
                    raise ValueError("Unexpected self-record in pinned fixture")
                continue
            algorithm, _, expected = checksum.partition("=")
            if algorithm != "sha256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", expected):
                raise ValueError(f"Missing or unsupported SHA-256 checksum: {name}")
            if not re.fullmatch(r"[0-9]+", size):
                raise ValueError(f"Missing or invalid size: {name}")
            with archive.open(name) as stream:
                length, original, altered = payload_digest(stream, mutate=name == target)
            actual = base64.urlsafe_b64encode(original.digest()).decode().rstrip("=")
            if length != int(size) or actual != expected:
                raise ValueError(f"Original payload differs: {name}")
            if altered is not None:
                if not length or altered.digest() == original.digest():
                    raise AssertionError("Same-size mutation went undetected")
                mutations.append(name)
        if target is None:
            print(f"{path.name}: archive SHA-256 matched, {len(rows)-1} size/hash matches, one unhashed RECORD")
            return len(rows) - 1
        if mutations != [target]:
            raise AssertionError("Mutation control did not run")
        label = f"{path.name} {target}" if pin else target
        print(f"{label}: {len(rows)-1} size/hash matches, one unhashed RECORD, same-size mutation detected")
        return len(rows) - 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheels", type=Path, nargs="*")
    parser.add_argument("--pip-directory", type=Path, help="verify all 27 pinned pip wheels")
    parser.add_argument("--expected-sha256", help="check one local wheel against a trusted archive digest")
    args = parser.parse_args()
    if args.expected_sha256 is not None:
        if len(args.wheels) != 1 or args.pip_directory or not re.fullmatch(r"[A-Fa-f0-9]{64}", args.expected_sha256):
            parser.error("--expected-sha256 requires one wheel and a 64-digit hexadecimal digest")
    if bool(args.wheels) == bool(args.pip_directory):
        parser.error("supply wheel paths or --pip-directory DIRECTORY")
    if args.pip_directory:
        pins = runpy.run_path(str(Path(__file__).with_name("survey-pip-vendoring.py")))["PUBLISHED"]
        total = sum(audit(args.pip_directory / name, (digest, "pip/__init__.py"))
                    for name, digest in pins.items())
        print(f"{len(pins)} pinned wheels, {total} verified payloads")
    else:
        for wheel in args.wheels:
            try:
                audit(wheel, (args.expected_sha256.lower(), None) if args.expected_sha256 else None)
            except (OSError, BadZipFile, ValueError, csv.Error) as error:
                parser.error(str(error))

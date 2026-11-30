"""Compare the actual npm 10.9.2 bundle with its release lockfile, by installed path."""
import argparse
import base64
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import tarfile

TARBALL_SHA512 = "iriPEPIkoMYUy3F6f3wwSZAU93E0Eg6cHwIR6jzzOXWSy+SD/rOODEs74cVONHKSx2obXtuUoyidVEhISrisgQ=="
LOCK_SHA256 = "37a8a0f6a7e9fc9cbf008a36ba4c7b4401dba48af02ea407f0462cac2da62cf7"
PACKAGE = re.compile(r"package/((?:node_modules/(?:@[^/]+/)?[^/]+/)*node_modules/(?:@[^/]+/)?[^/]+)/package\.json")


def audit(bundle, lock):
    if hashlib.sha512(bundle.read_bytes()).digest() != base64.b64decode(TARBALL_SHA512):
        raise ValueError("Expected npm 10.9.2 tarball")
    if hashlib.sha256(lock.read_bytes()).hexdigest() != LOCK_SHA256:
        raise ValueError("Expected npm 10.9.2 source lockfile")
    packages = json.loads(lock.read_bytes())["packages"]
    seen = set()
    counts = Counter()
    with tarfile.open(bundle, "r:gz") as archive:
        for member in archive:
            match = PACKAGE.fullmatch(member.name)
            if not match or not member.isfile():
                continue
            path = match[1]
            if path in seen:
                raise ValueError(f"Duplicate manifest at {path}")
            seen.add(path)
            manifest = json.load(archive.extractfile(member))
            declared = manifest.get("license")
            counts["string declarations"] += isinstance(declared, str) and bool(declared.strip())
            entry = packages.get(path)
            if entry and entry.get("link") is True:
                counts["workspace links followed"] += 1
                entry = packages.get(entry["resolved"])
            if entry is None:
                reason = "no lock entry"
            elif manifest.get("version") != entry.get("version"):
                reason = "version mismatch"
            elif not isinstance(declared, str) or not declared.strip():
                reason = "manifest lacks string declaration"
            elif declared != entry.get("license"):
                reason = "license field mismatch"
            else:
                reason = "exact version and declaration"
            counts[reason] += 1
            if reason != "exact version and declaration":
                print(path, reason, repr(manifest.get("licenses") if declared is None else declared), repr(entry.get("license") if entry else None))
    print("Bundled dependency locations:", len(seen))
    for name, count in sorted(counts.items()):
        print(f"{name}: {count}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("lock", type=Path)
    args = parser.parse_args()
    audit(args.bundle, args.lock)

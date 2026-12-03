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


def export_leaves(value):
    """Visit every declared branch, including inactive conditions and fallbacks."""
    if isinstance(value, dict):
        for child in value.values():
            yield from export_leaves(child)
    elif isinstance(value, list):
        for child in value:
            yield from export_leaves(child)
    else:
        yield value


def audit_exports(bundle):
    if hashlib.sha512(bundle.read_bytes()).digest() != base64.b64decode(TARBALL_SHA512):
        raise ValueError("Expected npm 10.9.2 tarball")
    counts = Counter()
    absent_paths = set()
    with tarfile.open(bundle, "r:gz") as archive:
        members = {m.name: m for m in archive.getmembers() if m.isfile()}
        for path, member in members.items():
            if not PACKAGE.fullmatch(path):
                continue
            counts["dependency manifests"] += 1
            manifest = json.load(archive.extractfile(member))
            if "exports" not in manifest:
                continue
            counts["manifests with exports"] += 1
            for target in export_leaves(manifest["exports"]):
                if target is None:
                    counts["null leaves"] += 1
                elif not isinstance(target, str) or not target.startswith("./"):
                    counts["other leaves"] += 1
                elif "*" in target:
                    counts["pattern leaves"] += 1
                else:
                    name = path.rsplit("/", 1)[0] + "/" + target[2:]
                    if name in members:
                        counts["literal leaves with a regular file"] += 1
                    else:
                        counts["literal leaves without a regular file"] += 1
                        absent_paths.add(name)
                        category = ("declarations" if target.endswith(".d.ts") else
                                    "TypeScript source" if target.endswith(".ts") else "other")
                        counts[f"unmatched leaves, {category}"] += 1
                        if category == "other":
                            print(path, target)
    counts["distinct unmatched paths within bundle"] = len(absent_paths)
    for key, count in sorted(counts.items()):
        print(f"{key}: {count}")


def audit(bundle, lock, spdx_licenses=None):
    catalog = None
    classification = Counter()
    release_declarations = {}
    if spdx_licenses is not None:
        raw = spdx_licenses.read_bytes()
        if hashlib.sha256(raw).hexdigest() != "22cfe1da6dc1c2751373651f8d2ebfdd97ea5e1039730733cdfb9d168734a898":
            raise ValueError("Expected licenses.json from SPDX 3.25.0")
        catalog = {row["licenseId"]: row for row in json.loads(raw)["licenses"]}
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
            if catalog is not None:
                if not isinstance(declared, str):
                    state = "no string declaration"
                elif declared not in catalog:
                    state = "no exact identifier match"
                else:
                    row = catalog[declared]
                    state = json.dumps(row["isFsfLibre"]) if "isFsfLibre" in row else "absent"
                classification[state] += 1
                release = (manifest["name"], manifest["version"])
                declarations = release_declarations.setdefault(release, {})
                declarations[json.dumps(declared, sort_keys=True)] = state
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
    if catalog is not None:
        print("SPDX isFsfLibre by bundled location:", json.dumps(classification, sort_keys=True))
        by_release = Counter(next(iter(states.values())) if len(states) == 1 else "conflicting declarations"
                             for states in release_declarations.values())
        print("Distinct bundled name/version pairs:", len(release_declarations))
        print("SPDX isFsfLibre by name/version:", json.dumps(by_release, sort_keys=True))
    for name, count in sorted(counts.items()):
        print(f"{name}: {count}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("lock", type=Path, nargs="?")
    parser.add_argument("--exports", action="store_true", help="Inspect package export targets in the archive")
    parser.add_argument("--spdx-licenses", type=Path, help="Join manifest license strings to the pinned SPDX 3.25.0 licenses.json")
    args = parser.parse_args()
    if args.exports and args.spdx_licenses:
        parser.error("--spdx-licenses applies to the license inventory")
    if args.exports:
        audit_exports(args.bundle)
    elif args.lock is None:
        parser.error("supply a lockfile for the license inventory or select --exports")
    else:
        audit(args.bundle, args.lock, args.spdx_licenses)

"""Compare the package selections in two pip install --report v1 files."""
import argparse
import json
import re
from pathlib import Path


def archive_sha256(item, index):
    info = item.get("download_info", {})
    archive = info.get("archive_info", {}) if isinstance(info, dict) else None
    if not isinstance(archive, dict):
        raise ValueError(f"Invalid archive metadata in install[{index}]")
    if "hashes" in archive:
        hashes = archive["hashes"]
        if not isinstance(hashes, dict):
            raise ValueError(f"Invalid archive hashes in install[{index}]")
        if "sha256" not in hashes:
            return None
        digest = hashes["sha256"]
    else:
        legacy = archive.get("hash", "")
        if not isinstance(legacy, str):
            raise ValueError(f"Invalid archive hash in install[{index}]")
        algorithm, _, digest = legacy.partition("=")
        if algorithm != "sha256":
            return None
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
        raise ValueError(f"Invalid SHA-256 digest in install[{index}]")
    return digest.lower()


def selections(path, *, with_sha256=False, with_requires_python=False):
    with path.open(encoding="utf-8-sig") as stream:
        report = json.load(stream)
    if not isinstance(report, dict) or report.get("version") != "1" or not isinstance(report.get("install"), list):
        raise ValueError("Expected a pip installation report with version 1 and an install list")
    packages = {}
    for index, item in enumerate(report["install"]):
        metadata = item.get("metadata") if isinstance(item, dict) else None
        name = metadata.get("name") if isinstance(metadata, dict) else None
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?", name):
            raise ValueError(f"Invalid distribution name in install[{index}]")
        key = re.sub(r"[-_.]+", "-", name).lower()
        version = metadata.get("version")
        extras = item.get("requested_extras", [])
        if (key in packages or not isinstance(version, str) or not version.strip()
                or any(type(item.get(field)) is not bool for field in ("requested", "is_direct", "is_yanked"))
                or not isinstance(extras, list) or not all(isinstance(extra, str) for extra in extras)):
            raise ValueError(f"Duplicate or malformed selection in install[{index}]")
        packages[key] = {"version": version, "requested": item["requested"], "directURL": item["is_direct"],
                         "yanked": item["is_yanked"], "requestedExtras": sorted(set(extras))}
        if with_requires_python:
            requirement = metadata.get("requires_python")
            if requirement is not None and not isinstance(requirement, str):
                raise ValueError(f"Invalid Requires-Python metadata in install[{index}]")
            packages[key]["requiresPython"] = requirement
        if with_sha256:
            packages[key]["archiveSHA256"] = archive_sha256(item, index)
    return packages


def compare(before, after):
    return [{"name": name, "before": before.get(name), "after": after.get(name)}
            for name in sorted(before.keys() | after.keys()) if before.get(name) != after.get(name)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--sha256", action="store_true", help="also compare the recorded archive SHA-256")
    parser.add_argument("--requires-python", action="store_true", help="also compare the recorded Requires-Python text")
    args = parser.parse_args()
    try:
        options = {"with_sha256": args.sha256, "with_requires_python": args.requires_python}
        print(json.dumps(compare(selections(args.before, **options), selections(args.after, **options)), indent=2))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")

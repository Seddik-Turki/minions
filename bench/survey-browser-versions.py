"""Count version_added evidence in the pinned MDN browser compatibility snapshot."""
import argparse
import base64
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import tarfile

INTEGRITY = "xArvLyzuk0r2m6hFVjTMYoLvhWwys3h7W8pO15tjSAea+U39cErWDNfoUs4g2C08HVg6bDHyDMBc0LC6FKRpVw=="


def classify(version):
    if version is False:
        return "unsupported"
    if version is True:
        return "supported, version unknown"
    if version is None:
        return "support unknown"
    if version.startswith("\u2264"):
        return "upper bound"
    if re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", version):
        return "exact version"
    return version


def statements(node, path=()):
    if not isinstance(node, dict):
        return
    for browser, history in node.get("__compat", {}).get("support", {}).items():
        for entry in history if isinstance(history, list) else [history]:
            yield path, browser, entry
    for key, child in node.items():
        if key != "__compat":
            yield from statements(child, (*path, key))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    archive = parser.parse_args().archive
    if base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode() != INTEGRITY:
        parser.error("Expected the npm tarball for @mdn/browser-compat-data 5.6.0")
    with tarfile.open(archive) as tar:
        data = json.load(tar.extractfile("package/data.json"))
    counts = Counter()
    examples = {}
    for path, browser, entry in statements(data):
        category = classify(entry["version_added"])
        counts[category] += 1
        if path[:1] == ("api",) and set(entry) == {"version_added"}:
            examples.setdefault(category, (".".join(path), browser, entry["version_added"]))
    print(json.dumps({"statements": counts.total(), "counts": dict(counts), "examples": examples}, indent=2))


if __name__ == "__main__":
    main()

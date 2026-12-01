"""Count version_added evidence in the pinned MDN browser compatibility snapshot."""
import argparse
import base64
from copy import deepcopy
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


PAIR_INTEGRITIES = (
    "7xdrMX0Wk7grrTZQwAoy1GkvPMFoizStUoL+VmtUkAxegbCCec+3FKwOM6yc/uGU5+BEczQHXAlWiqvM8JeENg==",
    "tmMexnVryVYx7Vzdg0x2Zs4xdxJoXtijQ55hUtdKLCO6nFctEYJPI6a+Ar2polVWhF+FPtCCNk+LVzNdA6LmBA==",
)


def load_snapshot(archive, integrity):
    if base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode() != integrity:
        raise ValueError(f"Unexpected digest for {archive.name}")
    with tarfile.open(archive) as tar:
        return json.load(tar.extractfile("package/data.json"))


def histories(data, migrate=False):
    result = {}
    for path, browser, entry in statements(data):
        if migrate and path[:2] == ("html", "manifest"):
            path = ("manifests", "webapp", *path[2:])
        result.setdefault((path, browser), []).append(entry)
    return result


def compare(old, new):
    before, after = histories(old), histories(new)
    moved = histories(old, migrate=True)
    assert len(moved) == len(before)
    shared = moved.keys() & after.keys()
    return {
        "beforeFeatureBrowserKeys": len(before),
        "afterFeatureBrowserKeys": len(after),
        "rawOldOnly": len(before.keys() - after.keys()),
        "rawNewOnly": len(after.keys() - before.keys()),
        "afterMoveOldOnly": len(moved.keys() - after.keys()),
        "afterMoveNewOnly": len(after.keys() - moved.keys()),
        "changedSupportHistories": sum(moved[k] != after[k] for k in shared),
        "changedVersionAddedHistories": sum(
            [row["version_added"] for row in moved[k]] != [row["version_added"] for row in after[k]]
            for k in shared),
    }


def changed_paths(old, new, path=()):
    """Yield changed scalars or the root path of an added, removed or retyped value."""
    if type(old) is not type(new):
        yield path
    elif isinstance(old, dict):
        for key in sorted(old.keys() | new.keys()):
            if key in old and key in new:
                yield from changed_paths(old[key], new[key], (*path, key))
            else:
                yield (*path, key)
    elif isinstance(old, list):
        for index in range(max(len(old), len(new))):
            if index < len(old) and index < len(new):
                yield from changed_paths(old[index], new[index], (*path, index))
            else:
                yield (*path, index)
    elif old != new:
        yield path


def manifest_fields(old, new):
    previous = old["html"]["manifest"]
    published = new["manifests"]["webapp"]
    control = deepcopy(published)
    chrome = control["display"]["__compat"]["support"]["chrome"]
    assert chrome["version_added"] == "39"
    chrome["version_added"] = "40"
    return {
        label: dict(Counter(path[-1] for path in changed_paths(previous, snapshot)))
        for label, snapshot in [("published", published), ("syntheticControl", control)]
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--compare-next", type=Path, help="Compare 5.7.6 with this 6.0.0 tarball")
    parser.add_argument("--manifest-fields", action="store_true", help="Audit complete moved manifest records and a synthetic control")
    args = parser.parse_args()
    if args.manifest_fields and not args.compare_next:
        parser.error("--manifest-fields requires --compare-next")
    if args.compare_next:
        old = load_snapshot(args.archive, PAIR_INTEGRITIES[0])
        new = load_snapshot(args.compare_next, PAIR_INTEGRITIES[1])
        print(json.dumps(manifest_fields(old, new) if args.manifest_fields else compare(old, new), indent=2))
        return
    data = load_snapshot(args.archive, INTEGRITY)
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

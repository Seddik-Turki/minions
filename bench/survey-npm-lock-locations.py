"""Audit recorded package locations in the npm CLI v11.0.0 source lockfile."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import re
import tarfile
from pathlib import Path

DIGEST = "5616f722468f9acf74108d4e4dc3847eecb65122cd87e916d372f37e271cdc3f"


def audit(path):
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Expected the pinned npm CLI v11.0.0 source lockfile")
    packages = json.loads(raw)["packages"]
    versions = defaultdict(Counter)
    targets = set()
    locations = 0
    nested = 0
    links = 0
    for location, entry in packages.items():
        if "node_modules" not in location.split("/"):
            continue
        locations += 1
        nested += location.split("/").count("node_modules") > 1
        if entry.get("link"):
            links += 1
            target = entry["resolved"]
            targets.add(target)
            entry = packages[target]
        name = entry.get("name") or location.rsplit("node_modules/", 1)[1]
        versions[name][entry["version"]] += 1
    identities = sum(map(len, versions.values()))
    print(f"{len(packages)} total records; {locations} node_modules locations; "
          f"{len(packages) - locations} other records including the root")
    print(f"{nested} nested node_modules locations; {links} link records pointing to {len(targets)} distinct targets")
    print(f"{len(versions)} distinct names; {identities} distinct name/version pairs; "
          f"{sum(len(v) > 1 for v in versions.values())} names with multiple versions")
    name = max(sorted(versions), key=lambda n: sum(versions[n].values()) - len(versions[n]))
    print(f"{name}: {sum(versions[name].values())} locations; version counts {dict(sorted(versions[name].items()))}")
    return {(name, version) for name, counts in versions.items() for version in counts}


def bundled(tarball):
    if sha256(tarball.read_bytes()).hexdigest() != "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289":
        raise ValueError("Expected npm 11.0.0 registry archive")
    manifest_path = re.compile(r"package/(?:node_modules/(?:@[^/]+/)?[^/]+/)+package\.json")
    counts = Counter()
    paths_by_group = Counter()
    hook_names = ('preinstall', 'install', 'postinstall', 'prepare')
    hook_counts = Counter()
    with tarfile.open(tarball, "r:gz") as archive:
        publisher = json.load(archive.extractfile("package/package.json"))
        named = set(publisher["bundleDependencies"])
        for member in archive:
            if member.isfile() and manifest_path.fullmatch(member.name):
                manifest = json.load(archive.extractfile(member))
                counts[manifest["name"], manifest["version"]] += 1
                hook_counts.update(name for name in hook_names if name in manifest.get("scripts", {}))
                depth = member.name.split("/").count("node_modules")
                location = "root" if depth == 1 else "nested"
                membership = "listed" if manifest["name"] in named else "unlisted"
                paths_by_group[location, membership] += 1
    print("explicit lifecycle declarations:", {name: hook_counts[name] for name in hook_names})
    print(f"bundle list: {len(named)} distinct names")
    for location in ("root", "nested"):
        print(f"{location} dependency manifests: {paths_by_group[location, 'listed']} listed by name; "
              f"{paths_by_group[location, 'unlisted']} unlisted by name")
    print(f"archive: {sum(counts.values())} dependency manifests; {len(counts)} name/version pairs; "
          f"{len({name for name, _ in counts})} names")
    print("archive brace-expansion:", {v: n for (name, v), n in counts.items() if name == "brace-expansion"})

    return set(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lockfile", type=Path)
    parser.add_argument("--tarball", type=Path, help="Also count dependency manifests in the registry archive")
    args = parser.parse_args()
    source = audit(args.lockfile)
    if args.tarball:
        archive = bundled(args.tarball)
        print(f"name/version pairs: {len(source & archive)} shared; "
              f"{len(source - archive)} source-only; {len(archive - source)} archive-only")

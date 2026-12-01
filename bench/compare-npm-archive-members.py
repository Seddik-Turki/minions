"""Compare regular-file content and inventory metadata in two pinned npm releases."""
import argparse
from hashlib import sha256
from pathlib import Path
import tarfile


def inventory(path, expected):
    if sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected archive digest: {path}")
    rows = {}
    with tarfile.open(path) as archive:
        for member in archive:
            if member.isfile():
                if member.name in rows:
                    raise ValueError(f"Duplicate regular-file member: {member.name}")
                content = archive.extractfile(member).read()
                rows[member.name] = (member.size, member.mode, sha256(content).digest())
    return rows


def compare(before, after):
    shared = before.keys() & after.keys()
    changed = sorted(name for name in shared if before[name][2] != after[name][2])
    hidden = [name for name in changed if before[name][:2] == after[name][:2]]
    print(f"regular files: {len(before)} before, {len(after)} after; {len(shared)} shared paths")
    print(f"added: {len(after.keys()-before.keys())}; removed: {len(before.keys()-after.keys())}")
    print(f"shared paths with changed bytes: {len(changed)}; same size and mode among those: {len(hidden)}")
    for name in hidden:
        print(f"{before[name][0]} bytes, mode {before[name][1]:o}: {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm_11_0_0", type=Path)
    parser.add_argument("npm_11_1_0", type=Path)
    args = parser.parse_args()
    compare(inventory(args.npm_11_0_0, "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289"),
            inventory(args.npm_11_1_0, "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7"))

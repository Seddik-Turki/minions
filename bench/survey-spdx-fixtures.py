"""Count indistinguishable SPDX fixture texts without interpreting license terms."""
import argparse
from collections import defaultdict
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

REVISION = "f6fb03d8e91cc6f7c40b5cfb6557b520278a37d0"
PREFIX = f"license-list-XML-{REVISION}/test/simpleTestForGenerator/"


def groups_for(archive, normalize):
    groups = defaultdict(list)
    for name in sorted(archive.namelist()):
        if name.startswith(PREFIX) and PurePosixPath(name).parent.as_posix() == PREFIX.rstrip("/") and name.endswith(".txt"):
            raw = archive.read(name)
            key = b" ".join(raw.split()) if normalize else raw
            groups[key].append(PurePosixPath(name).stem)
    if not groups:
        raise ValueError(f"Expected the SPDX license-list-XML archive at {REVISION}")
    return groups


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    with ZipFile(args.archive) as archive:
        for mode in ("raw", "whitespace"):
            groups = groups_for(archive, mode == "whitespace")
            collisions = [ids for ids in groups.values() if len(ids) > 1]
            print(mode, "files", sum(map(len, groups.values())), "distinct texts", len(groups),
                  "ambiguous IDs", sum(map(len, collisions)), "collision groups", len(collisions))
            for ids in collisions:
                print("  ", ", ".join(ids))

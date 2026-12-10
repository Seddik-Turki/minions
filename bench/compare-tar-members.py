"""List payload, mode, and link changes by member name in two tar archives."""
import argparse
import hashlib
import json
import sys
import tarfile


def inventory(path, prefix):
    rows = {}
    with tarfile.open(path, "r|*") as archive:
        for member in archive:
            name = member.name
            if not name.startswith(prefix):
                continue
            if name in rows:
                raise ValueError(f"{path}: repeated member {name!r}")
            row = {"mode": member.mode}
            if member.isfile():
                stream = archive.extractfile(member)
                with stream:
                    row.update(kind="file", sha256=hashlib.file_digest(stream, "sha256").hexdigest())
            elif member.isdir():
                row["kind"] = "directory"
            elif member.issym() or member.islnk():
                row.update(kind="symlink" if member.issym() else "hardlink", target=member.linkname)
            else:
                raise ValueError(f"{path}: unsupported member type for {name!r}")
            rows[name] = row
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before")
    parser.add_argument("after")
    parser.add_argument("--prefix", default="", help="Select stored member names with this literal prefix")
    args = parser.parse_args()
    try:
        before = inventory(args.before, args.prefix)
        after = inventory(args.after, args.prefix)
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    changed = []
    for name in sorted(before.keys() & after.keys()):
        left, right = before[name], after[name]
        if left != right:
            fields = sorted(k for k in left.keys() | right.keys() if left.get(k) != right.get(k))
            changed.append({"name": name, "fields": fields})
    json.dump({"prefix": args.prefix, "beforeCount": len(before), "afterCount": len(after),
               "added": sorted(after.keys() - before.keys()), "removed": sorted(before.keys() - after.keys()),
               "changed": changed}, sys.stdout, indent=2)
    print()


if __name__ == "__main__":
    main()

"""Compare regular files under package/man/ in two npm tarballs."""
import argparse
import json
import re
import tarfile


TITLE = re.compile(rb'\.TH "([^"\\]*)" "([^"\\]*)" "([^"\\]*)" "([^"\\]*)" "([^"\\]*)"')


def inventory(filename):
    pages = {}
    with tarfile.open(filename, "r:*") as archive:
        for entry in archive:
            if entry.isfile() and entry.name.startswith("package/man/"):
                if entry.name in pages:
                    raise ValueError(f"{filename}: repeated manual path {entry.name}")
                pages[entry.name] = archive.extractfile(entry).read()
    return pages


def classify(before, after):
    if before == after:
        return "unchanged"
    old_head, old_lf, old_body = before.partition(b"\n")
    new_head, new_lf, new_body = after.partition(b"\n")
    if old_lf == new_lf and old_body == new_body:
        old = TITLE.fullmatch(old_head)
        new = TITLE.fullmatch(new_head)
        if old and new and old.group(1, 2, 5) == new.group(1, 2, 5):
            return "dateOrSourceOnly"
    return "otherChanges"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before")
    parser.add_argument("after")
    args = parser.parse_args()
    try:
        old, new = inventory(args.before), inventory(args.after)
    except (OSError, EOFError, tarfile.TarError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    result = {"added": sorted(new.keys() - old.keys()), "removed": sorted(old.keys() - new.keys()),
              "unchanged": [], "dateOrSourceOnly": [], "otherChanges": []}
    for name in sorted(old.keys() & new.keys()):
        result[classify(old[name], new[name])].append(name)
    print(json.dumps(result))


if __name__ == "__main__":
    main()

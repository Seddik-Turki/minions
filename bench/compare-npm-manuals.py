"""Compare regular files under package/man/ in two npm tarballs."""
import argparse
import hashlib
import json
import re
import tarfile


TITLE = re.compile(rb'\.TH "([^"\\]*)" "([^"\\]*)" "([^"\\]*)" "([^"\\]*)" "([^"\\]*)"')


def fingerprint(stream):
    title = stream.readline()
    full = hashlib.sha256(title)
    body = hashlib.sha256()
    for chunk in iter(lambda: stream.read(65536), b""):
        full.update(chunk)
        body.update(chunk)
    line, separator, _ = title.partition(b"\n")
    match = TITLE.fullmatch(line)
    stable = (match.group(1, 2, 5), separator, body.digest()) if match else None
    return full.digest(), stable


def inventory(filename):
    pages = {}
    with tarfile.open(filename, "r:*") as archive:
        for entry in archive:
            if entry.isfile() and entry.name.startswith("package/man/"):
                if entry.name in pages:
                    raise ValueError(f"{filename}: repeated manual path {entry.name}")
                with archive.extractfile(entry) as stream:
                    pages[entry.name] = fingerprint(stream)
    return pages


def classify(before, after):
    full_before, stable_before = before
    full_after, stable_after = after
    if full_before == full_after:
        return "unchanged"
    if stable_before is not None and stable_before == stable_after:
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

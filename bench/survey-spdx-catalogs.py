"""Replay the SPDX v3.25.0 catalog survey and synthetic worker input."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path

CATALOGS = {
    "licenses": ("licenseId", "22cfe1da6dc1c2751373651f8d2ebfdd97ea5e1039730733cdfb9d168734a898"),
    "exceptions": ("licenseExceptionId", "9e4c4d4f9745cdebb6cb60be07dfb7cdeef23d20ad3f7f36c1053ee80a1e7ab4"),
}
FIELDS = [
    ("license", "MIT"),
    ("license", "GPL-2.0"),
    ("license", "Classpath-exception-2.0"),
    ("exception", "Classpath-exception-2.0"),
    ("license", "LicenseRef-Internal"),
]


def survey(directory, expressions=False, classifications=False):
    index = {}
    for catalog, (key, digest) in CATALOGS.items():
        raw = (directory / f"{catalog}.json").read_bytes()
        if sha256(raw).hexdigest() != digest:
            raise ValueError(f"{catalog}.json differs from the pinned SPDX catalog")
        counts = Counter()
        entries = json.loads(raw)[catalog]
        if classifications and catalog == "licenses":
            pairs = Counter()
            for entry in entries:
                states = []
                for field in ("isOsiApproved", "isFsfLibre"):
                    if field not in entry:
                        states.append("absent")
                    elif isinstance(entry[field], bool):
                        states.append(json.dumps(entry[field]))
                    else:
                        raise ValueError(f"Unexpected {field} on {entry[key]}")
                pairs[tuple(states)] += 1
            print("isOsiApproved | isFsfLibre | license IDs")
            for (osi, fsf), count in sorted(pairs.items()):
                print(f"{osi} | {fsf} | {count}")
        for entry in entries:
            identifier = entry[key]
            if identifier in index:
                raise ValueError(f"Ambiguous catalog entry: {identifier}")
            deprecated = entry["isDeprecatedLicenseId"]
            counts[deprecated] += 1
            index[identifier] = (catalog, json.dumps(deprecated))
        print(f"{catalog}: {sum(counts.values())} entries, {counts[True]} deprecated")

    print("Synthetic SBOM inventory, prejoined against SPDX 3.25.0")
    print("field | identifier | catalog | isDeprecatedLicenseId")
    for field, identifier in FIELDS:
        print(" | ".join((field, identifier, *index.get(identifier, ("absent", "n/a")))))

    if expressions:
        compare_expressions(index)


def compare_expressions(index):
    from packaging import __version__
    from packaging.licenses import InvalidLicenseExpression, canonicalize_license_expression

    if __version__ != "25.0":
        raise ValueError("Use packaging 25.0 for the expression replay")
    counts = Counter()
    unexpected = []
    for identifier, (catalog, deprecated) in index.items():
        for position, expression in (("alone", identifier), ("after WITH", "MIT WITH " + identifier)):
            try:
                canonical = canonicalize_license_expression(expression)
            except InvalidLicenseExpression:
                canonical = None
            accepted = canonical is not None
            counts[catalog, position, deprecated, accepted] += 1
            expected_position = "alone" if catalog == "licenses" else "after WITH"
            if accepted != (position == expected_position):
                unexpected.append((expression, canonical))
    for (catalog, position, deprecated, accepted), count in sorted(counts.items()):
        print(f"{catalog}, {position}, deprecated={deprecated}, accepted={accepted}: {count}")
    print("Unexpected validation results:", unexpected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Folder with licenses.json and exceptions.json")
    parser.add_argument("--expressions", action="store_true", help="Compare catalog roles with packaging 25.0 expression validation")
    parser.add_argument("--classifications", action="store_true", help="Count license entries by both published classification flags, preserving absent fields")
    args = parser.parse_args()
    survey(args.directory, args.expressions, args.classifications)

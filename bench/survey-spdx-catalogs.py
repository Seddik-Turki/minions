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


def survey(directory):
    index = {}
    for catalog, (key, digest) in CATALOGS.items():
        raw = (directory / f"{catalog}.json").read_bytes()
        if sha256(raw).hexdigest() != digest:
            raise ValueError(f"{catalog}.json differs from the pinned SPDX catalog")
        counts = Counter()
        for entry in json.loads(raw)[catalog]:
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Folder with licenses.json and exceptions.json")
    survey(parser.parse_args().directory)

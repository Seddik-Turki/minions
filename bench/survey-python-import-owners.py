"""Inspect installed distribution records for a top-level import and exact package paths."""
import argparse
from importlib.metadata import distributions, packages_distributions
import json


def survey(top_level, paths):
    candidates = sorted(set(packages_distributions().get(top_level, [])))
    owners = {path: [] for path in paths}
    missing = []
    for dist in distributions():
        name = dist.metadata["Name"]
        records = dist.files
        entry = {"distribution": name, "version": dist.version}
        if records is None:
            missing.append(entry)
            continue
        matched = owners.keys() & {record.as_posix() for record in records}
        for path in matched:
            owners[path].append(entry)
    for rows in [*owners.values(), missing]:
        rows.sort(key=lambda entry: (entry["distribution"], entry["version"]))
    return {"topLevel": top_level, "candidates": candidates, "pathRecords": owners, "missingFileLists": missing}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("top_level")
    parser.add_argument("paths", nargs="+", help="exact slash-separated distribution paths")
    args = parser.parse_args()
    print(json.dumps(survey(args.top_level, args.paths), indent=2))

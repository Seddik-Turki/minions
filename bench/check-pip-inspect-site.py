"""Check a pip inspect report against immediate .dist-info directories in one site."""
import argparse
from email.parser import Parser
import json
import os
from pathlib import Path
import sys


def compare(site, report):
    site = site.resolve(strict=True)
    physical = {}
    for directory in site.iterdir():
        if not os.path.normcase(directory.name).endswith(".dist-info") or not directory.is_dir():
            continue
        with (directory / "METADATA").open(encoding="utf-8") as stream:
            metadata = Parser().parse(stream, headersonly=True)
        fields = {}
        for key in ("Name", "Version"):
            values = metadata.get_all(key, [])
            if len(values) != 1 or not values[0].strip():
                raise ValueError(f"{directory.name}/METADATA requires exactly one nonempty {key}")
            fields[key.lower()] = values[0]
        physical[directory] = fields

    if not isinstance(report, dict) or not isinstance(report.get("installed"), list):
        raise ValueError("Expected a pip inspect report with an installed array")
    observed = {}
    outside = 0
    for row in report["installed"]:
        if not isinstance(row, dict) or not isinstance(row.get("metadata_location"), str):
            raise ValueError("Expected an installed row with metadata_location")
        location = Path(row["metadata_location"])
        if not location.is_absolute():
            raise ValueError(f"Expected absolute metadata_location: {location}")
        directory = location.parent.resolve() / location.name
        if directory.parent != site or not os.path.normcase(directory.name).endswith(".dist-info"):
            outside += 1
            continue
        metadata = row.get("metadata")
        if not isinstance(metadata, dict) or not all(isinstance(metadata.get(k), str) and metadata[k].strip()
                                                      for k in ("name", "version")):
            raise ValueError(f"Missing report name or version for {directory.name}")
        if directory in observed:
            raise ValueError(f"Repeated report location: {directory.name}")
        observed[directory] = {k: metadata[k] for k in ("name", "version")}

    missing = [{"directory": p.name, **physical[p]} for p in sorted(physical.keys() - observed.keys())]
    extra = [{"directory": p.name, **observed[p]} for p in sorted(observed.keys() - physical.keys())]
    changed = [{"directory": p.name, "physical": physical[p], "reported": observed[p]}
               for p in sorted(physical.keys() & observed.keys()) if physical[p] != observed[p]]
    return {"physicalRecords": len(physical), "reportedRecords": len(observed), "outOfScopeRows": outside,
            "missing": missing, "extra": extra, "changed": changed}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    try:
        with args.report.open(encoding="utf-8-sig") as stream:
            result = compare(args.site, json.load(stream))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))
    sys.exit(3 if any(result[k] for k in ("missing", "extra", "changed")) else 0)

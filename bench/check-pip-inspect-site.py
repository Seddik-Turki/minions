"""Check a pip inspect report against immediate .dist-info directories in one site."""
import argparse
import codecs
from email.parser import Parser
from io import TextIOWrapper
import json
import os
from pathlib import Path
import sys


def unique_fields(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"Repeated report field: {name}")
        result[name] = value
    return result


def requirements(values, location):
    if not isinstance(values, list) or not all(isinstance(v, str) and v.strip() for v in values):
        raise ValueError(f"Expected a list of nonempty dependency declarations at {location}")
    return sorted(" ".join(line.strip() for line in v.splitlines()) for v in values)


def compare(site, report, *, requires_dist=False, report_base=None):
    site = site.resolve(strict=True)
    if report_base is not None:
        if not report_base.is_absolute() or not report_base.is_dir():
            raise ValueError("--report-base must be an existing absolute directory")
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
        if requires_dist:
            fields["requires_dist"] = requirements(metadata.get_all("Requires-Dist", []), directory.name)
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
            if report_base is None or location.anchor or not row["metadata_location"].strip():
                raise ValueError(f"Expected absolute metadata_location: {location}")
            location = report_base / location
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

        if requires_dist:
            observed[directory]["requires_dist"] = requirements(metadata.get("requires_dist", []), directory.name)

    missing = [{"directory": p.name, **physical[p]} for p in sorted(physical.keys() - observed.keys())]
    extra = [{"directory": p.name, **observed[p]} for p in sorted(observed.keys() - physical.keys())]
    changed = [{"directory": p.name, "physical": physical[p], "reported": observed[p]}
               for p in sorted(physical.keys() & observed.keys()) if physical[p] != observed[p]]
    return {"physicalRecords": len(physical), "reportedRecords": len(observed), "outOfScopeRows": outside,
            "missing": missing, "extra": extra, "changed": changed}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("report", type=Path, help="pip inspect JSON in UTF-8 or BOM-marked UTF-16")
    parser.add_argument("--requires-dist", action="store_true", help="also compare dependency declarations, keeping duplicates")
    parser.add_argument("--report-base", type=Path,
                        help="absolute working directory where pip inspect generated relative metadata locations")
    args = parser.parse_args()
    try:
        with args.report.open("rb") as raw:
            prefix = raw.peek(2)[:2]
            encoding = "utf-16" if prefix in (codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE) else "utf-8-sig"
            with TextIOWrapper(raw, encoding=encoding) as stream:
                report = json.load(stream, object_pairs_hook=unique_fields)
                result = compare(args.site, report, requires_dist=args.requires_dist, report_base=args.report_base)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))
    sys.exit(3 if any(result[k] for k in ("missing", "extra", "changed")) else 0)

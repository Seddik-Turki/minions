"""Compare two saved pip --compare-self-download reports by exact release ID."""
import argparse
import json
from collections import defaultdict
from pathlib import Path


def outcomes(report):
    rows = {}
    for run in report["runs"]:
        release = run["release"]
        if not isinstance(release, str) or not release or release in rows:
            raise ValueError(f"invalid or duplicate release ID: {release!r}")
        code = run["exitCode"]
        if type(code) is not int:
            raise ValueError(f"{release}: expected an integer startup exit code")
        if code:
            if "download" in run:
                raise ValueError(f"{release}: download recorded after failed startup")
            rows[release] = "startup_failed"
        else:
            download = run.get("download")
            if not isinstance(download, dict) or type(download.get("exitCode")) is not int:
                raise ValueError(f"{release}: missing download result after successful startup")
            rows[release] = "passed" if download["exitCode"] == 0 else "download_failed"
    return rows


def compare(before, after):
    old, new = outcomes(before), outcomes(after)
    groups = defaultdict(list)
    for release in old:
        if release in new:
            groups[old[release], new[release]].append(release)
    return {"fromPython": before["python"], "toPython": after["python"],
            "pairedReleases": len(old.keys() & new.keys()),
            "beforeOnly": sorted(old.keys() - new.keys()), "afterOnly": sorted(new.keys() - old.keys()),
            "transitions": [{"before": a, "after": b, "count": len(ids), "releases": sorted(ids)}
                            for (a, b), ids in sorted(groups.items())]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    args = parser.parse_args()
    try:
        result = compare(*(json.loads(path.read_bytes()) for path in (args.before, args.after)))
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f"Could not compare reports: {error}\n")
    print(json.dumps(result, indent=2))

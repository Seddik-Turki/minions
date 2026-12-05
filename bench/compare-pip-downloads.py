"""Compare two saved pip --compare-self-download reports by exact release ID."""
import argparse
import json
from collections import defaultdict
from pathlib import Path


def read_report(path):
    def unique_fields(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"{path.name}: duplicate JSON field {key!r}")
            result[key] = value
        return result

    return json.loads(path.read_bytes(), object_pairs_hook=unique_fields)


def outcomes(report, side):
    if not isinstance(report, dict) or not isinstance(report.get("runs"), list):
        raise ValueError(f"{side} report: expected a runs array")
    if not isinstance(report.get("python"), str) or not report["python"].strip():
        raise ValueError(f"{side} report: expected a Python version in 'python'")
    rows = {}
    for index, run in enumerate(report["runs"]):
        if not isinstance(run, dict) or "release" not in run:
            raise ValueError(f"{side} report: runs[{index}] is missing a release ID")
        release = run["release"]
        if not isinstance(release, str) or not release or release in rows:
            raise ValueError(f"invalid or duplicate release ID: {release!r}")
        code = run.get("exitCode")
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
    old, new = outcomes(before, "before"), outcomes(after, "after")
    groups = defaultdict(list)
    for release in old:
        if release in new:
            groups[old[release], new[release]].append(release)
    missing_after = sorted(old.keys() - new.keys())
    observed_losses = sum(len(ids) for (a, b), ids in groups.items() if a == "passed" and b != "passed")
    untested_passes = [release for release in missing_after if old[release] == "passed"]
    return {"fromPython": before["python"], "toPython": after["python"],
            **({"comparison": "no_paired_releases"} if not groups else {}),
            "pairedReleases": len(old.keys() & new.keys()),
            "baselinePasses": sum(outcome == "passed" for outcome in old.values()),
            "lostBaselinePasses": {"minimum": observed_losses, "maximum": observed_losses + len(untested_passes),
                                   "missingAfter": untested_passes},
            "beforeOnly": missing_after, "afterOnly": sorted(new.keys() - old.keys()),
            "transitions": [{"before": a, "after": b, "count": len(ids), "releases": sorted(ids)}
                            for (a, b), ids in sorted(groups.items())]}


def loss_decision(report, allowance):
    bounds = report["lostBaselinePasses"]
    if not report["baselinePasses"]:
        return "no_baseline_passes"
    if bounds["minimum"] > allowance:
        return "exceeded"
    if bounds["maximum"] <= allowance:
        return "within"
    return "unresolved"


def loss_allowance(report, maximum):
    decision = loss_decision(report, maximum)
    result = {"maximum": maximum, "decision": decision}
    if decision == "unresolved":
        bounds = report["lostBaselinePasses"]
        result["additionalFailuresToExceed"] = maximum + 1 - bounds["minimum"]
        result["additionalPassesToStayWithin"] = bounds["maximum"] - maximum
    return result


def release_note(report):
    bounds = report["lostBaselinePasses"]
    lines = [f"Python {report['fromPython']} to {report['toPython']}. "
             f"Paired releases: {report['pairedReleases']}. Previously passing releases: {report['baselinePasses']}."]
    if report["pairedReleases"] == 0:
        if not report["beforeOnly"]:
            lines.append("The baseline report recorded zero releases.")
        if not report["afterOnly"]:
            lines.append("The new interpreter report recorded zero releases.")
        if report["beforeOnly"] and report["afterOnly"]:
            lines.append("The reports cover disjoint release IDs.")
    if not report["baselinePasses"]:
        lines.append("The baseline report contains no passing releases to assess for loss.")
    else:
        lines.append(f"Confirmed losses among baseline passes: {bounds['minimum']}.")
    for group in report["transitions"]:
        if group["before"] == "passed" and group["after"] != "passed":
            lines.append(f"{group['after']}: {', '.join(group['releases'])}.")
    if bounds["missingAfter"]:
        lines.append(f"Possible total losses: {bounds['minimum']} through {bounds['maximum']} inclusive.")
        lines.append("To determine the exact count, rerun these baseline passes on the new interpreter: " + ", ".join(bounds["missingAfter"]) + ".")
    excluded = sorted(set(report["beforeOnly"]) - set(bounds["missingAfter"]))
    if excluded:
        lines.append("Already unsuccessful before migration and absent afterward: " + ", ".join(excluded) + ".")
    if report["afterOnly"]:
        lines.append("Only observed after migration, outside the baseline cohort: " + ", ".join(report["afterOnly"]) + ".")
    if "lossAllowance" in report:
        limit = report["lossAllowance"]
        lines.append(f"Allowance of {limit['maximum']} lost baseline passes: {limit['decision']}.")
        if limit["decision"] == "unresolved":
            lines.append(f"Among distinct missing baseline passes, failures needed to exceed the allowance: "
                         f"{limit['additionalFailuresToExceed']}. Passes needed to establish it is within: "
                         f"{limit['additionalPassesToStayWithin']}.")
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--release-note", action="store_true", help="render the verified baseline losses and rerun list as text")
    parser.add_argument("--max-losses", type=int, help="report whether baseline losses exceed this inclusive allowance")
    args = parser.parse_args()
    if args.max_losses is not None and args.max_losses < 0:
        parser.error("--max-losses must be nonnegative")
    try:
        result = compare(*(read_report(path) for path in (args.before, args.after)))
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f"Could not compare reports: {error}\n")
    if args.max_losses is not None:
        result["lossAllowance"] = loss_allowance(result, args.max_losses)
    print(release_note(result) if args.release_note else json.dumps(result, indent=2))

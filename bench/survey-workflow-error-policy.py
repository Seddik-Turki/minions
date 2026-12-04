"""Count declared error policies in top-level GitHub workflow YAML from source archives."""

import argparse
from collections import Counter
import json
from pathlib import PurePosixPath
import tarfile

import yaml


def policy_counts(archive):
    totals = Counter(workflows=0, jobs=0, steps=0)
    policies = {"jobs": Counter(), "steps": Counter()}
    examples = []
    workflow_files = set()
    calls = []
    repeated_names = []
    with tarfile.open(archive, "r:gz") as source:
        for member in source:
            path = PurePosixPath(member.name)
            if not (member.isfile() and path.parts[1:-1] == (".github", "workflows")
                    and path.suffix in {".yaml", ".yml"}):
                continue
            workflow = yaml.load(source.extractfile(member), Loader=yaml.BaseLoader)
            workflow_files.add(path.name)
            totals["workflows"] += 1
            for job_id, job in workflow["jobs"].items():
                totals["jobs"] += 1
                if "uses" in job:
                    calls.append({"file": path.name, "job": job_id, "uses": job["uses"]})
                steps = job.get("steps", [])
                totals["steps"] += len(steps)
                positions = {}
                for position, step in enumerate(steps, 1):
                    name = step.get("name")
                    if name:
                        positions.setdefault(name, []).append(position)
                for name, indices in positions.items():
                    if len(indices) > 1:
                        repeated_names.append({"file": path.name, "job": job_id, "name": name,
                                               "positions": indices})
                for scope, items in (("jobs", [job]), ("steps", steps)):
                    for item in items:
                        if "continue-on-error" not in item:
                            continue
                        value = item["continue-on-error"]
                        kind = value.lower() if value.lower() in {"true", "false"} else "expression_or_other"
                        policies[scope][kind] += 1
                        examples.append({"file": path.name, "job": job_id, "scope": scope,
                                         "id": item.get("id"), "name": item.get("name"), "value": value})
    by_target = {}
    for declaration in examples:
        by_target.setdefault(declaration["file"], []).append(declaration)
    for call in calls:
        target = call["uses"].removeprefix("./.github/workflows/")
        if target != call["uses"] and target in workflow_files:
            call["directTargetPolicies"] = by_target.get(target, [])
    return {**totals, "policies": policies, "declarations": examples,
            "repeatedStepNames": repeated_names, "workflowCalls": calls}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="GitHub release source .tar.gz")
    parser.add_argument("--caller", nargs=2, metavar=("WORKFLOW_FILE", "JOB_ID"),
                        help="Return the matching reusable-workflow call and its direct target policies.")
    args = parser.parse_args()
    report = policy_counts(args.archive)
    if args.caller:
        workflow, job = args.caller
        matches = [call for call in report["workflowCalls"] if call["file"] == workflow and call["job"] == job]
        if len(matches) != 1:
            parser.error(f"expected one workflow call for {workflow} / {job}, found {len(matches)}")
        report = matches[0]
    print(json.dumps(report, indent=2))

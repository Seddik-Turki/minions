"""Count declared error policies in top-level GitHub workflow YAML from source archives."""

import argparse
from collections import Counter
import json
from pathlib import PurePosixPath
import tarfile

import yaml


def policy_counts(archive, action_refs=False, selected_action=None):
    totals = Counter(workflows=0, jobs=0, steps=0)
    policies = {"jobs": Counter(), "steps": Counter()}
    examples = []
    workflow_files = set()
    references = {}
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
                    if action_refs or selected_action is not None:
                        action, separator, ref = step.get("uses", "").rpartition("@")
                        if separator and not action.startswith(("./", "docker://")) and selected_action in (None, action):
                            locations = references.setdefault(action, {}).setdefault(ref, [])
                            locations.append({"file": path.name, "job": job_id, "step": position})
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
    if selected_action is not None:
        refs = references.get(selected_action, {})
        return {"action": selected_action, "stepUses": sum(map(len, refs.values())), "refs": refs}
    if action_refs:
        file_actions = {}
        for action, refs in references.items():
            for ref, locations in refs.items():
                for row in locations:
                    file_actions.setdefault(row["file"], {}).setdefault(action, set()).add(ref)
        comparisons = 0
        differences = []
        for call in calls:
            target = call["uses"].removeprefix("./.github/workflows/")
            if target == call["uses"] or target not in workflow_files:
                continue
            caller = file_actions.get(call["file"], {})
            callee = file_actions.get(target, {})
            for action in sorted(caller.keys() & callee.keys()):
                comparisons += 1
                if caller[action] != callee[action]:
                    differences.append({**call, "action": action, "callerRefs": sorted(caller[action]),
                                        "targetRefs": sorted(callee[action])})
        return {"stepUses": sum(len(rows) for refs in references.values() for rows in refs.values()),
                "actions": len(references), "mixedRefs": {a: refs for a, refs in references.items() if len(refs) > 1},
                "sharedComparisons": comparisons, "different": differences}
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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--action-refs", action="store_true", help="Compare remote step action refs across workflow files.")
    mode.add_argument("--action", metavar="OWNER/REPO[/PATH]", help="List exact declared step uses grouped by literal ref.")
    mode.add_argument("--caller", nargs=2, metavar=("WORKFLOW_FILE", "JOB_ID"),
                        help="Return the matching reusable-workflow call and its direct target policies.")
    args = parser.parse_args()
    report = policy_counts(args.archive, args.action_refs, args.action)
    if args.caller:
        workflow, job = args.caller
        matches = [call for call in report["workflowCalls"] if call["file"] == workflow and call["job"] == job]
        if len(matches) != 1:
            parser.error(f"expected one workflow call for {workflow} / {job}, found {len(matches)}")
        report = matches[0]
    print(json.dumps(report, indent=2))

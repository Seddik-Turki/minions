"""Count declared job dependencies in a Git archive. Requires PyYAML."""
import argparse
import io
import json
import subprocess
import zipfile
from pathlib import PurePosixPath

import yaml


def survey(repo, revision):
    git = ["git", "-C", repo]
    commit = subprocess.check_output(
        git + ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"], text=True
    ).strip()
    source = subprocess.check_output(git + ["archive", "--format=zip", commit, ".github/workflows"])
    counts = dict(workflows=0, jobs=0, edges=0, joins=0)
    largest = []
    declared_jobs = {}
    local_calls = []
    uploads = []
    matrices = []
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for name in sorted(archive.namelist()):
            path = PurePosixPath(name)
            if path.parent != PurePosixPath(".github/workflows") or path.suffix not in {".yml", ".yaml"}:
                continue
            workflow = yaml.load(archive.read(name), Loader=yaml.BaseLoader)
            jobs = workflow["jobs"]
            declared_jobs[name] = sorted(jobs)
            counts["workflows"] += 1
            counts["jobs"] += len(jobs)
            for job, settings in jobs.items():
                strategy = settings.get("strategy", {})
                if isinstance(strategy, dict) and "matrix" in strategy:
                    matrices.append(dict(workflow=name, job=job, matrix=strategy["matrix"]))
                for position, step in enumerate(settings.get("steps", []), start=1):
                    action = step.get("uses", "")
                    if action.partition("@")[0].lower() == "actions/upload-artifact":
                        inputs = step.get("with", {})
                        uploads.append(dict(workflow=name, job=job, step=position, action=action,
                                            condition=step.get("if"), artifactName=inputs.get("name"),
                                            path=inputs.get("path"), ifNoFilesFound=inputs.get("if-no-files-found")))
                target = settings.get("uses", "")
                if target.startswith(("./.github/workflows/", "$/.github/workflows/")):
                    local_calls.append(dict(workflow=name, job=job, target=target[2:]))
                needs = settings.get("needs", [])
                if isinstance(needs, str):
                    needs = [needs]
                parents = sorted(set(needs))
                if set(parents) - jobs.keys():
                    raise ValueError(f"Unresolved dependency in {name} job {job}")
                counts["edges"] += len(parents)
                if len(parents) > 1:
                    counts["joins"] += 1
                    largest.append(dict(workflow=name, job=job, parents=parents))
    largest.sort(key=lambda row: -len(row["parents"]))
    for call in local_calls:
        target = call["target"]
        if target not in declared_jobs:
            raise ValueError(f"Unresolved local workflow {target} in {call['workflow']} job {call['job']}")
        call["targetJobs"] = declared_jobs[target]
    return dict(commit=commit, counts=counts, joins=largest, localWorkflowCalls=local_calls, uploadSteps=uploads, matrices=matrices)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))

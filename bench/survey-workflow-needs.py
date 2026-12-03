"""Count declared job dependencies in a Git archive. Requires PyYAML."""
import argparse
import io
import json
import subprocess
import zipfile
from pathlib import PurePosixPath

import yaml


def survey(repo, revision, job_selector=None):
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
            if job_selector and name != job_selector[0]:
                continue
            workflow = yaml.load(archive.read(name), Loader=yaml.BaseLoader)
            jobs = workflow["jobs"]
            if job_selector:
                job = job_selector[1]
                if job not in jobs:
                    raise ValueError(f"Unknown job {job} in {name}")
                settings = jobs[job]
                needs = settings.get("needs", [])
                return dict(commit=commit, workflow=name, job=job,
                            needs=[needs] if isinstance(needs, str) else needs,
                            condition=settings.get("if"), strategy=settings.get("strategy"),
                            uses=settings.get("uses"))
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
    if job_selector:
        raise ValueError(f"Unknown workflow {job_selector[0]}")
    largest.sort(key=lambda row: -len(row["parents"]))
    for call in local_calls:
        target = call["target"]
        if target not in declared_jobs:
            raise ValueError(f"Unresolved local workflow {target} in {call['workflow']} job {call['job']}")
        call["targetJobs"] = declared_jobs[target]
    return dict(commit=commit, counts=counts, joins=largest, localWorkflowCalls=local_calls, uploadSteps=uploads, matrices=matrices)


def compare_job_reads(repo, revision):
    """Compare one independent whole-file read per job with the selected fields."""
    git = ["git", "-C", repo]
    commit = subprocess.check_output(
        git + ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"], text=True
    ).strip()
    paths = subprocess.check_output(git + ["ls-tree", "--name-only", "-z", commit + ":.github/workflows"])
    stats = dict(commit=commit, workflows=0, jobs=0, wholeFileBytes=0, projectionBytes=0, smaller=0,
                 jobBlockBytes=0, smallerThanJobBlock=0, equalToJobBlock=0)
    for entry in paths.decode("utf-8").split("\0"):
        if not entry.endswith((".yml", ".yaml")):
            continue
        path = ".github/workflows/" + entry
        raw = subprocess.check_output(git + ["show", commit + ":" + path])
        text = raw.decode("utf-8")
        document = yaml.compose(text, Loader=yaml.BaseLoader)
        job_map = next(value for key, value in document.value if key.value == "jobs")
        jobs = yaml.load(raw, Loader=yaml.BaseLoader)["jobs"]
        stats["workflows"] += 1
        for key, value in job_map.value:
            job = key.value
            definition = jobs[job]
            start = key.start_mark.index - key.start_mark.column
            end = value.end_mark.index
            # Block mappings can end at the indentation of the next sibling.
            if not text[end - value.end_mark.column:end].strip():
                end -= value.end_mark.column
            block = text[start:end]
            if yaml.load(block, Loader=yaml.BaseLoader) != {job: definition}:
                raise ValueError(f"Source block cannot reproduce {path} job {job}")
            block_size = len(block.encode("utf-8"))
            row = survey(repo, commit, (path, job))
            needs = definition.get("needs", [])
            expected = dict(commit=commit, workflow=path, job=job,
                            needs=[needs] if isinstance(needs, str) else needs,
                            condition=definition.get("if"), strategy=definition.get("strategy"),
                            uses=definition.get("uses"))
            if row != expected:
                raise ValueError(f"Projection differs from Git blob for {path} job {job}")
            size = len((json.dumps(row, indent=2) + "\n").encode("utf-8"))
            stats["jobs"] += 1
            stats["wholeFileBytes"] += len(raw)
            stats["jobBlockBytes"] += block_size
            stats["smallerThanJobBlock"] += size < block_size
            stats["equalToJobBlock"] += size == block_size
            stats["projectionBytes"] += size
            stats["smaller"] += size < len(raw)
    return stats


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--compare-job-reads", action="store_true", help="verify and size every job lookup against its Git blob")
    modes.add_argument("--job", nargs=2, metavar=("WORKFLOW_PATH", "JOB_ID"),
                        help="show the configured strategy, condition, dependencies and reusable workflow for one job")
    args = parser.parse_args()
    try:
        result = compare_job_reads(args.repo, args.revision) if args.compare_job_reads else survey(args.repo, args.revision, args.job)
        print(json.dumps(result, indent=2))
    except ValueError as error:
        parser.exit(2, f"{parser.prog}: {error}\n")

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
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for name in sorted(archive.namelist()):
            path = PurePosixPath(name)
            if path.parent != PurePosixPath(".github/workflows") or path.suffix not in {".yml", ".yaml"}:
                continue
            workflow = yaml.load(archive.read(name), Loader=yaml.BaseLoader)
            jobs = workflow["jobs"]
            counts["workflows"] += 1
            counts["jobs"] += len(jobs)
            for job, settings in jobs.items():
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
    return dict(commit=commit, counts=counts, joins=largest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("revision")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.revision), indent=2))

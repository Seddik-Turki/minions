"""Print job and step outcomes for one public GitHub Actions run attempt."""

import argparse
import json
import re
import sys
from urllib.error import URLError
from urllib.request import urlopen


def read_attempt(repo, run, attempt, step, timeline=False):
    base = f"https://api.github.com/repos/{repo}/actions/runs/{run}/attempts/{attempt}/jobs"
    jobs = {}
    page = 1
    while True:
        with urlopen(f"{base}?per_page=100&page={page}", timeout=20) as response:
            data = json.load(response)
        for job in data["jobs"]:
            if job["id"] in jobs or job["run_id"] != run or job["run_attempt"] != attempt:
                raise ValueError("Inconsistent job list. Fetch this attempt again.")
            jobs[job["id"]] = {
                "id": job["id"], "name": job["name"], "status": job["status"],
                "conclusion": job["conclusion"], "headSha": job["head_sha"],
                "steps": [
                    {"number": item["number"], "name": item["name"], "status": item["status"],
                     "conclusion": item["conclusion"], **times(item, timeline)}
                    for item in job.get("steps", []) if step is None or item["name"] == step
                ],
                **times(job, timeline),
            }
        if len(jobs) == data["total_count"]:
            break
        if not data["jobs"] or len(jobs) > data["total_count"]:
            raise ValueError("Incomplete job list. Fetch this attempt again.")
        page += 1
    return {"repo": repo, "run": run, "attempt": attempt, "stepFilter": step, "jobs": list(jobs.values())}


def times(record, timeline):
    if timeline:
        return {"startedAt": record.get("started_at"), "completedAt": record.get("completed_at")}
    return {}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", help="Public OWNER/REPO")
    parser.add_argument("run", type=int)
    parser.add_argument("attempt", type=int)
    parser.add_argument("--step", help="Keep matching steps by exact display name in each job")
    parser.add_argument("--timeline", action="store_true", help="Include GitHub start and completion timestamps for jobs and selected steps")
    args = parser.parse_args()
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", args.repo, re.ASCII) or any(
        part in (".", "..") for part in args.repo.split("/")
    ) or min(args.run, args.attempt) < 1:
        parser.error("Expected OWNER/REPO and positive run and attempt numbers.")
    try:
        print(json.dumps(read_attempt(args.repo, args.run, args.attempt, args.step, args.timeline), indent=2))
    except (URLError, OSError, ValueError, KeyError) as error:
        sys.exit(f"Could not read the selected run attempt: {error}")

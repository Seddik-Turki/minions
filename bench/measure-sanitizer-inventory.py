"""Compare a saved sanitizer snapshot with the two complete Actions inventory responses."""
import argparse
import json
from pathlib import Path


def inventory(path, key):
    body = path.read_bytes()
    response = json.loads(body)
    records = response[key]
    if len(records) != response["total_count"] or len({r["id"] for r in records}) != len(records):
        raise ValueError(f"Expected a complete {key} inventory with unique IDs")
    return len(body), records


def measure(jobs_path, artifacts_path, snapshot):
    jobs_bytes, jobs = inventory(jobs_path, "jobs")
    artifacts_bytes, artifacts = inventory(artifacts_path, "artifacts")
    run = snapshot["run"]
    if any((j["run_id"], j["run_attempt"], j["head_sha"]) !=
           (run["id"], run["run_attempt"], run["head_sha"]) for j in jobs):
        raise ValueError("Job inventory belongs to a different run, attempt or revision")
    if any(a["workflow_run"]["id"] != run["id"] for a in artifacts):
        raise ValueError("Artifact inventory belongs to a different run")

    selected = []
    for job in jobs:
        if job["name"].startswith("Sanitizers / "):
            steps = [{k: step[k] for k in ("number", "name", "conclusion")}
                     for step in job["steps"] if step["name"] == "Archive logs"]
            selected.append(dict(id=job["id"], name=job["name"], conclusion=job["conclusion"], archiveSteps=steps))
    artifact_rows = [{k: a[k] for k in ("id", "name", "size_in_bytes", "expired")} for a in artifacts]
    projection = dict(runId=run["id"], attempt=run["run_attempt"], headSha=run["head_sha"],
                      totalJobs=len(jobs), sanitizerJobs=selected, totalArtifacts=len(artifacts), artifacts=artifact_rows)
    for key in ("totalJobs", "totalArtifacts"):
        if projection[key] != snapshot[key]:
            raise ValueError(f"Snapshot differs for {key}")
    for key in ("sanitizerJobs", "artifacts"):
        if sorted(projection[key], key=lambda row: row["id"]) != sorted(snapshot[key], key=lambda row: row["id"]):
            raise ValueError(f"Snapshot differs for {key}")
    data = json.dumps(projection, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return dict(jobBytes=jobs_bytes, artifactBytes=artifacts_bytes, projectionBytes=len(data))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jobs", type=Path)
    parser.add_argument("artifacts", type=Path)
    args = parser.parse_args()
    fixture = Path(__file__).with_name("receipts") / "cpython-sanitizer-artifacts.json"
    print(json.dumps(measure(args.jobs, args.artifacts, json.loads(fixture.read_bytes()))))

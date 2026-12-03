"""Compare first failed and cancelled job completion times in pinned CPython attempts."""
import json
from collections import Counter
from datetime import datetime
from urllib.request import Request, urlopen

FAILED_RUNS = (47131675070, 47110596430, 47089256723, 47081095402, 47061170531,
        47021980551, 47011107900, 47001714595, 46996764548, 46985223433)

CANCELLED_RUNS = (47160686572, 47143534975, 47131870671, 47110039864, 47107921756)


def jobs(run):
    url = f"https://api.github.com/repos/python/cpython/actions/runs/{run}/attempts/1/jobs"
    request = Request(url + "?per_page=100", headers={"User-Agent": "Minions-benchmark"})
    with urlopen(request, timeout=30) as response:
        page = json.load(response)
    rows = page["jobs"]
    if len({row["id"] for row in rows}) != len(rows) or len(rows) != page["total_count"]:
        raise ValueError(f"Incomplete job list for {run}")
    return rows


def first_completion(rows, conclusion):
    times = [datetime.fromisoformat(row["completed_at"].replace("Z", "+00:00"))
             for row in rows if row["conclusion"] == conclusion]
    return min(times, default=None)


def report(runs):
    totals = Counter()
    for run in runs:
        rows = jobs(run)
        counts = Counter(row["conclusion"] for row in rows)
        totals.update(counts)
        for row in rows:
            if row["conclusion"] == "failure":
                steps = [(step["number"], step["name"]) for step in row["steps"]
                         if step["conclusion"] == "failure"]
                print("failedJob", run, row["id"], row["name"], "failedSteps", steps)
        failure = first_completion(rows, "failure")
        cancelled = first_completion(rows, "cancelled")
        delta = (cancelled - failure).total_seconds() if failure and cancelled else None
        print(run, len(rows), dict(sorted(counts.items())), "cancelMinusFailureSeconds", delta)
    print("jobs", sum(totals.values()), dict(sorted(totals.items())))


if __name__ == "__main__":
    for outcome, runs in [("failure", FAILED_RUNS), ("cancelled", CANCELLED_RUNS)]:
        print("workflow conclusion", outcome)
        report(runs)

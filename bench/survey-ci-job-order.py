"""Compare first failed and cancelled job completion times in pinned CPython attempts."""
import json
from collections import Counter
from datetime import datetime
from urllib.request import Request, urlopen

FAILED_RUNS = (47131675070, 47110596430, 47089256723, 47081095402, 47061170531,
        47021980551, 47011107900, 47001714595, 46996764548, 46985223433)

CANCELLED_RUNS = (47160686572, 47143534975, 47131870671, 47110039864, 47107921756)


def get_json(url):
    request = Request(url, headers={"User-Agent": "Minions-benchmark"})
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def jobs(run, attempt=1):
    url = f"https://api.github.com/repos/python/cpython/actions/runs/{run}/attempts/{attempt}/jobs"
    page = get_json(url + "?per_page=100")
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
                if not steps:
                    check = get_json(row["check_run_url"])
                    output = check["output"]
                    annotations = get_json(output["annotations_url"] + "?per_page=100")
                    if len(annotations) != output["annotations_count"]:
                        raise ValueError(f"Incomplete annotations for job {row['id']}")
                    for annotation in annotations:
                        print("jobAnnotation", run, row["id"], annotation["annotation_level"],
                              annotation["path"], json.dumps(annotation["message"]))
        failure = first_completion(rows, "failure")
        cancelled = first_completion(rows, "cancelled")
        delta = (cancelled - failure).total_seconds() if failure and cancelled else None
        print(run, len(rows), dict(sorted(counts.items())), "cancelMinusFailureSeconds", delta)
    print("jobs", sum(totals.values()), dict(sorted(totals.items())))


def compare_rerun(run):
    attempts = []
    for attempt in (1, 2):
        rows = jobs(run, attempt)
        by_name = {row["name"]: row for row in rows}
        if len(by_name) != len(rows) or any(row["run_attempt"] != attempt for row in rows):
            raise ValueError("Ambiguous job names or unexpected attempt")
        attempts.append(by_name)
    first, second = attempts
    start = get_json(f"https://api.github.com/repos/python/cpython/actions/runs/{run}/attempts/2")["run_started_at"]
    shared = first.keys() & second.keys()
    print("onlyInFirst", sorted(first.keys() - second.keys()), "onlyInSecond", sorted(second.keys() - first.keys()))
    earlier = {name for name in shared if second[name]["completed_at"] < start}
    print("rerun", run, "matchedNames", len(shared), "newJobIdsAmongMatched",
          sum(second[name]["id"] != first[name]["id"] for name in shared),
          "finishedBeforeRerun", len(earlier), "matchingEarlierTimes",
          sum(all(second[name][field] == first[name][field] for field in ("started_at", "completed_at"))
              for name in earlier))
    for name, row in second.items():
        if name in shared and name not in earlier:
            print("rerunWindow", name, first[name]["conclusion"], row["conclusion"])


if __name__ == "__main__":
    for outcome, runs in [("failure", FAILED_RUNS), ("cancelled", CANCELLED_RUNS)]:
        print("workflow conclusion", outcome)
        report(runs)
    for run in (47088193191, 46939837650, 46909430220):
        compare_rerun(run)

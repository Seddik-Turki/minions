"""Measure overlapping direct-child intervals in three pinned Jaeger UI fixtures."""
from collections import defaultdict
import json
import subprocess
import sys

REV = "ca1ef95aefb2985fcf58d9bf04086c5c71aa1fa9"
BASE = "packages/jaeger-ui/src/components/TracePage/"


def coverage(parent, children):
    start, end = parent
    intervals = sorted((max(start, a), min(end, b)) for a, b in children)
    total = covered = 0
    cursor = start
    for left, right in intervals:
        if left >= right:
            continue
        total += right - left
        covered += max(0, right - max(left, cursor))
        cursor = max(cursor, right)
    return total, covered


def replay(checkout):
    assert coverage((0, 100), [(-5, 60), (30, 80), (90, 120)]) == (120, 90)
    for file in ["testTrace.json", "TraceFlamegraph/pyroscopeTrace.json",
                 "TraceTimelineViewer/genaiTestTrace.json"]:
        data = json.loads(subprocess.check_output(["git", "-C", checkout, "show", REV + ":" + BASE + file]))
        times = {}
        children = defaultdict(list)
        for resource in data["resourceSpans"]:
            for scope in resource["scopeSpans"]:
                for span in scope["spans"]:
                    key = span["traceId"], span["spanId"]
                    assert key not in times
                    window = int(span["startTimeUnixNano"]), int(span["endTimeUnixNano"])
                    assert window[1] >= window[0]
                    times[key] = window
                    children[key[0], span.get("parentSpanId")].append(window)
        parents = overlap = 0
        for key, window in times.items():
            if key in children:
                parents += 1
                total, covered = coverage(window, children[key])
                overlap += total > covered
                assert 0 <= covered <= window[1] - window[0]
        print(file, len(times), "spans;", parents, "parents;", overlap, "with overlapping children")


if __name__ == "__main__":
    replay(sys.argv[1])

"""Measure overlapping direct-child intervals in three pinned Jaeger UI fixtures."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import subprocess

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


def analyze(data):
    times = {}
    children = defaultdict(list)
    for resource in data["resourceSpans"]:
        for scope in resource["scopeSpans"]:
            for span in scope["spans"]:
                key = span["traceId"], span["spanId"]
                if key in times:
                    raise ValueError(f"Duplicate span identity: {key}")
                window = int(span["startTimeUnixNano"]), int(span["endTimeUnixNano"])
                if window[1] < window[0]:
                    raise ValueError(f"Negative span duration: {key}")
                times[key] = window
                children[key[0], span.get("parentSpanId")].append(window)
    parents = 0
    overlaps = []
    for key, window in times.items():
        if key in children:
            parents += 1
            total, covered = coverage(window, children[key])
            if total > covered:
                duration = window[1] - window[0]
                overlaps.append({"traceId": key[0], "spanId": key[1], "childCount": len(children[key]),
                                 "durationNs": duration, "sumClippedChildNs": total,
                                 "coveredNs": covered, "uncoveredNs": duration - covered})
            assert 0 <= covered <= window[1] - window[0]
    return {"spans": len(times), "observedParents": parents, "overlaps": overlaps}


def replay(checkout, evidence):
    assert coverage((0, 100), [(-5, 60), (30, 80), (90, 120)]) == (120, 90)
    for file in ["testTrace.json", "TraceFlamegraph/pyroscopeTrace.json",
                 "TraceTimelineViewer/genaiTestTrace.json"]:
        raw = subprocess.check_output(["git", "-C", checkout, "show", REV + ":" + BASE + file])
        result = analyze(json.loads(raw))
        if evidence:
            print(json.dumps({"fixture": file, "inputBytes": len(raw), **result}, separators=(",", ":")))
        else:
            print(file, result["spans"], "spans;", result["observedParents"], "parents;",
                  len(result["overlaps"]), "with overlapping children")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("checkout", nargs="?", help="Jaeger UI checkout containing the pinned revision")
    source.add_argument("--file", type=Path, help="analyze a local OTLP JSON export")
    parser.add_argument("--evidence", action="store_true", help="emit compact JSON rows for the pinned fixtures")
    args = parser.parse_args()
    if args.file:
        print(json.dumps(analyze(json.loads(args.file.read_bytes())), separators=(",", ":")))
    else:
        replay(args.checkout, args.evidence)

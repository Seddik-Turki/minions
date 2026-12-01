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


def analyze(data, top=None):
    if top is not None and top < 0:
        raise ValueError("top must be nonnegative")
    times = {}
    children = defaultdict(list)
    for resource in data["resourceSpans"]:
        for scope in resource["scopeSpans"]:
            for span in scope["spans"]:
                key = span["traceId"].lower(), span["spanId"].lower()
                if key in times:
                    raise ValueError(f"Duplicate span identity: {key}")
                window = int(span["startTimeUnixNano"]), int(span["endTimeUnixNano"])
                if window[1] < window[0]:
                    raise ValueError(f"Negative span duration: {key}")
                times[key] = window
                parent_id = span.get("parentSpanId")
                if parent_id and parent_id != "0000000000000000":
                    children[key[0], parent_id.lower()].append(window)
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
    result = {"spans": len(times), "observedParents": parents, "overlaps": overlaps}
    if top is not None:
        result["overlappingParents"] = len(overlaps)
        overlaps.sort(key=lambda r: (r["coveredNs"] - r["sumClippedChildNs"], r["traceId"], r["spanId"]))
        result["overlaps"] = overlaps[:top]
    absent = children.keys() - times.keys()
    if absent:
        result["missingParents"] = len(absent)
        result["childrenWithoutObservedParent"] = sum(len(children[key]) for key in absent)
    return result


def check_partial_traces():
    spans = []
    for i in range(1000):
        trace = f"{i+10:032x}"
        parent = "00000000000000ab"
        if i % 2 == 0:
            spans.append({"traceId": trace.upper(), "spanId": parent.upper(), "parentSpanId": "",
                          "startTimeUnixNano": "0", "endTimeUnixNano": "100"})
        for child, start, end in [(1, 0, 60), (2, 0 if i == 998 else 30, 80)]:
            spans.append({"traceId": trace, "spanId": f"{child:016x}", "parentSpanId": parent,
                          "startTimeUnixNano": str(start), "endTimeUnixNano": str(end)})
    data = {"resourceSpans": [{"scopeSpans": [{"spans": spans}]}]}
    report = analyze(data)
    assert report["spans"] == 2500 and report["observedParents"] == 500
    assert report["missingParents"] == 500 and report["childrenWithoutObservedParent"] == 1000
    assert len(report["overlaps"]) == 500
    assert all(row["childCount"] == 2 and row["coveredNs"] == 80 for row in report["overlaps"])
    spans.reverse()
    limited = analyze(data, 3)
    assert limited["overlappingParents"] == 500 and limited["missingParents"] == 500
    assert [row["traceId"] for row in limited["overlaps"]] == [f"{i:032x}" for i in (1008, 10, 12)]
    assert analyze(data, 0)["overlaps"] == []


def replay(checkout, evidence, top):
    assert coverage((0, 100), [(-5, 60), (30, 80), (90, 120)]) == (120, 90)
    check_partial_traces()
    for file in ["testTrace.json", "TraceFlamegraph/pyroscopeTrace.json",
                 "TraceTimelineViewer/genaiTestTrace.json"]:
        raw = subprocess.check_output(["git", "-C", checkout, "show", REV + ":" + BASE + file])
        result = analyze(json.loads(raw), top)
        if evidence:
            print(json.dumps({"fixture": file, "inputBytes": len(raw), **result}, separators=(",", ":")))
        else:
            print(file, result["spans"], "spans;", result["observedParents"], "parents;",
                  result.get("overlappingParents", len(result["overlaps"])), "with overlapping children")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("checkout", nargs="?", help="Jaeger UI checkout containing the pinned revision")
    source.add_argument("--file", type=Path, help="analyze a local OTLP JSON export")
    parser.add_argument("--evidence", action="store_true", help="emit compact JSON rows for the pinned fixtures")
    parser.add_argument("--top", type=int, help="emit up to N parents ranked by summed child time minus covered time")
    args = parser.parse_args()
    if args.top is not None and args.top < 0:
        parser.error("--top must be nonnegative")
    if args.file:
        print(json.dumps(analyze(json.loads(args.file.read_bytes()), args.top), separators=(",", ":")))
    else:
        replay(args.checkout, args.evidence, args.top)

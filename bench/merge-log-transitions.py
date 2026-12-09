"""Merge complete JSONL slice replies from a distributed tag-transition count."""

import argparse
from collections import Counter, defaultdict
from itertools import pairwise
import json
from pathlib import Path


def tags_valid(tags):
    return isinstance(tags, list) and all(isinstance(tag, str) and tag for tag in tags)


def read_summary(ends, rows):
    if not tags_valid(ends) or len(ends) not in (0, 2) or not isinstance(rows, list):
        raise ValueError("expected endpoints and transition rows")
    counts = Counter()
    balance = Counter()
    neighbors = defaultdict(set)
    for row in rows:
        if not isinstance(row, list) or len(row) != 3 or not tags_valid(row[:2]):
            raise ValueError("expected [fromTag,toTag,count]")
        left, right, count = row
        if left == right or type(count) is not int or count < 1 or (left, right) in counts:
            raise ValueError("expected a distinct change with a positive integer count")
        counts[left, right] = count
        balance[left] += count
        balance[right] -= count
        neighbors[left].add(right)
        neighbors[right].add(left)
    if not ends:
        if rows:
            raise ValueError("empty slice has transitions")
        return ends, counts
    first, last = ends
    balance[first] -= 1
    balance[last] += 1
    seen = {first}
    todo = [first]
    while todo:
        for tag in neighbors[todo.pop()] - seen:
            seen.add(tag)
            todo.append(tag)
    if any(balance.values()) or set(neighbors) - seen:
        raise ValueError("transition counts cannot form a walk with those endpoints")
    return ends, counts


def read_header(fields):
    if fields == []:
        return [], Counter(), 0
    if not isinstance(fields, list) or len(fields) != 3 or not tags_valid(fields[:2]):
        raise ValueError("expected [firstTag,lastTag,internalChanges]")
    first, last, n = fields
    if (type(n) is not int or n < 0 or (n == 0 and first != last)
            or (n == 1 and first == last)):
        raise ValueError("invalid change count for header endpoints")
    counts = Counter({(first, last): 1}) if n == 1 else Counter()
    return fields[:2], counts, n if n > 1 else 0


def merge(lines, slices):
    replies = {}
    unresolved = {}
    for number, line in enumerate(lines, 1):
        try:
            packet = json.loads(line)
            header = False
            if isinstance(packet, list) and len(packet) == 2 and packet[0] in ("full", "header"):
                header = packet[0] == "header"
                packet = packet[1]
            if not isinstance(packet, list) or len(packet) not in (2, 3):
                raise ValueError("expected [slice,runs] or [slice,endpoints,counts]")
            i = packet[0]
            if type(i) is not int or not 0 <= i < slices or i in replies:
                raise ValueError("duplicate or out-of-range slice ID")
            if header:
                if len(packet) != 2:
                    raise ValueError("expected [slice,headerFields]")
                ends, counts, unknown = read_header(packet[1])
                replies[i] = ends, counts
                if unknown:
                    unresolved[i] = unknown
            elif len(packet) == 3:
                replies[i] = read_summary(packet[1], packet[2])
            else:
                runs = packet[1]
                if not tags_valid(runs) or any(a == b for a, b in pairwise(runs)):
                    raise ValueError("expected consecutive distinct tag runs")
                ends = [runs[0], runs[-1]] if runs else []
                replies[i] = ends, Counter(pairwise(runs))
        except ValueError as exc:
            raise ValueError(f"reply line {number}: {exc}") from exc
    missing = []
    total = Counter()
    last = None
    for i in range(slices):
        if i not in replies:
            missing.append(i)
            last = None
            continue
        ends, counts = replies[i]
        total.update(counts)
        if ends:
            if last is not None and last != ends[0]:
                total[last, ends[0]] += 1
            last = ends[-1]
    result = {"status": "lower_bound" if missing or unresolved else "exact", "missingSlices": missing,
              "transitions": [[a, b, n] for (a, b), n in sorted(total.items())]}
    if unresolved:
        result["unresolvedSliceChanges"] = sorted(unresolved.items())
    return result


def leader_plan(result):
    if result["missingSlices"]:
        return {"status": "need_headers", "requests": [[i, "header"] for i in result["missingSlices"]]}
    unresolved = result.get("unresolvedSliceChanges", [])
    rows = result["transitions"]
    floor = max((n for _, _, n in rows), default=0)
    allowance = sum((changes + 1) // 2 for _, changes in unresolved)
    candidates = [[a, b] for a, b, n in rows if n + allowance >= floor]
    if not unresolved:
        return {"status": "exact", "leaders": candidates, "count": floor}
    if allowance >= floor:
        return {"status": "need_full", "requests": [[i, "full"] for i, _ in unresolved]}
    if len(candidates) == 1:
        return {"status": "certified", "leaders": candidates, "minimumCount": floor}
    return {"status": "need_counts", "requests": [[i, candidates] for i, _ in unresolved]}


def resolve_leader(result, plan, lines):
    if plan["status"] != "need_counts":
        raise ValueError("the current leader plan has no targeted count requests")
    requests = dict(plan["requests"])
    limits = dict(result["unresolvedSliceChanges"])
    totals = {(a, b): n for a, b, n in result["transitions"]}
    candidates = [tuple(pair) for pair in plan["requests"][0][1]]
    for number, line in enumerate(lines, 1):
        try:
            reply = json.loads(line)
            if not isinstance(reply, list) or len(reply) != 2:
                raise ValueError("expected [slice,counts]")
            i, counts = reply
            if type(i) is not int or i not in requests:
                raise ValueError("unexpected or repeated slice ID")
            if not isinstance(counts, list) or len(counts) != len(requests[i]):
                raise ValueError("expected one count per requested transition")
            limit = limits[i]
            if any(type(n) is not int or not 0 <= n <= (limit + 1) // 2 for n in counts) or sum(counts) > limit:
                raise ValueError("counts exceed the header bounds or are invalid")
            for pair, n in zip(candidates, counts, strict=True):
                totals[pair] += n
            del requests[i]
        except ValueError as exc:
            raise ValueError(f"count reply line {number}: {exc}") from exc
    if requests:
        raise ValueError(f"missing count replies for slices {sorted(requests)}")
    peak = max(totals[p] for p in candidates)
    return {"status": "exact", "leaders": [list(p) for p in candidates if totals[p] == peak], "count": peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("replies", type=Path, help="UTF-8 JSONL file of complete replies in any order")
    parser.add_argument("--slices", required=True, type=int, help="number of slices, numbered from zero")
    parser.add_argument("--plan-leader", action="store_true",
                        help="report the leading changes or plan requests for missing evidence")
    parser.add_argument("--count-replies", type=Path, metavar="JSONL",
                        help="resolve this plan using the ordered counts returned for each requested slice")
    args = parser.parse_args()
    if args.slices < 1:
        parser.error("--slices must be positive")
    try:
        with args.replies.open(encoding="utf-8-sig") as source:
            result = merge(source, args.slices)
        if args.plan_leader or args.count_replies is not None:
            plan = leader_plan(result)
            if args.count_replies is not None:
                with args.count_replies.open(encoding="utf-8-sig") as source:
                    plan = resolve_leader(result, plan, source)
            result["leaderPlan"] = plan
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()

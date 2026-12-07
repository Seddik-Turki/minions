from bisect import bisect_left, bisect_right
from collections import Counter, OrderedDict, deque
from itertools import groupby, islice
from datetime import date, datetime
import argparse
import hashlib
from zipfile import ZipFile
from zlib import crc32
import csv
import json
import os
import re
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path

def wording_cache(stream, capacity, after_row):
    cache = OrderedDict()
    seen = set()
    tagged = hits = total = 0
    for total, raw in enumerate(stream, 1):
        if total <= after_row:
            continue
        raw = raw.rstrip(b"\r\n")
        fields = raw.split(None, 9)
        level = severity_index(fields)
        if len(fields) <= level:
            raise ValueError(f"row {total}: incomplete BGL header")
        if fields[0] == b"-":
            continue
        tagged += 1
        if level == 7:
            fields = raw.split(None, 8)
        body = fields[level + 1] if len(fields) > level + 1 else b""
        seen.add(body)
        if body in cache:
            hits += 1
            cache.move_to_end(body)
        else:
            if len(cache) == capacity:
                cache.popitem(last=False)
            cache[body] = None
    if after_row > total:
        raise ValueError(f"--after-row {after_row} exceeds {total} input rows")
    reviews = tagged - hits
    return {"capacity": capacity, "afterRow": after_row, "inputRows": total,
            "taggedRows": tagged, "distinctBodies": len(seen), "hits": hits,
            "reviews": reviews, "repeatReviews": reviews - len(seen)}


def severity_index(fields):
    # Short RAS KERNEL headers omit the repeated node after the timestamp.
    return 7 if fields[5:7] == [b"RAS", b"KERNEL"] else 8


def distinct_node_examples(stream):
    first = {}
    candidates = {}
    counts = Counter()
    owner = {}
    selected = {}
    for line, raw in enumerate(stream, 1):
        fields = raw.split(None, 4)
        if len(fields) < 4:
            raise ValueError(f"line {line}: expected tag, timestamp, date and node")
        tag, node = fields[0], fields[3]
        if tag == b"-":
            continue
        counts[tag] += 1
        if tag not in first:
            first[tag] = line, raw
            candidates[tag] = {}
        if node not in (b"-", b"NULL"):
            candidates[tag].setdefault(node, (line, raw))
            if tag not in selected and node not in owner:
                owner[node] = tag
                selected[tag] = node

    # Reassign earlier examples along an alternating path to a free node.
    for start in candidates:
        if start in selected:
            continue
        queue = deque([start])
        via = {}
        seen = {start}
        while queue:
            tag = queue.popleft()
            for node in candidates[tag]:
                previous = owner.get(node)
                if previous is None:
                    while True:
                        owner[node] = tag
                        selected[tag] = node
                        if tag == start:
                            break
                        tag, node = via[tag]
                    queue.clear()
                    break
                if previous not in seen:
                    seen.add(previous)
                    via[previous] = tag, node
                    queue.append(previous)

    items = []
    for tag, fallback in first.items():
        node = selected.get(tag)
        if node is None:
            node = next(iter(candidates[tag]), None)
        line, raw = candidates[tag][node] if node is not None else fallback
        items.append({"tag": tag.decode(), "count": counts[tag], "line": line,
                      "node": node.decode() if node is not None else None,
                      "text": raw.rstrip(b"\r\n").decode()})
    return {"distinctNodes": len(owner), "examples": items}


def capture_alert_positions(records, capacity):
    size = 0
    before = alert = after = None
    for record in records:
        if len(record) > capacity:
            raise ValueError("A record exceeds the capture capacity")
        if size + len(record) > capacity:
            yield size, before, alert, after
            size = 0
            before = alert = after = None
        end = size + len(record)
        if alert is None and not record.startswith(b"- "):
            before, alert = size or None, end
        elif alert is not None and after is None:
            after = end
        size = end
    if size:
        yield size, before, alert, after


def capture_read_budget(records):
    prefix = 64 * 1024

    def progressive_bytes(size, end):
        budget = prefix
        while budget < end:
            budget *= 2
        return min(size, budget)

    result = dict(captures=0, lookups=0, firstPrefixHits=0, improvedOverSingleProbe=0,
                  fullBytes=0, singleProbeBytes=0, doublingBytes=0,
                  individualContextLookups=0, individualContextBytes=0, groupedContextBytes=0)
    for size, before, end, after in capture_alert_positions(records, 16 * 1024 * 1024):
        result["captures"] += 1
        if end is None:
            continue
        result["lookups"] += 1
        result["firstPrefixHits"] += end <= prefix
        single = min(size, prefix) if end <= prefix else size
        progressive = progressive_bytes(size, end)
        result["improvedOverSingleProbe"] += progressive < single
        result["fullBytes"] += size
        result["singleProbeBytes"] += single
        result["doublingBytes"] += progressive
        ends = [position for position in (before, end, after) if position is not None]
        result["individualContextLookups"] += len(ends)
        result["individualContextBytes"] += sum(progressive_bytes(size, position) for position in ends)
        result["groupedContextBytes"] += progressive_bytes(size, after or size)
    return result


def capture_context_coverage(records):
    # Prefix sums are local to each saved stream. A context window cannot cross its boundary.
    fits = [0] * 4
    widest = [0] * 4
    captures = alerts = 0
    seconds = []
    spans = {radius: dict(maxSeconds=0, over60Seconds=0) for radius in (1, 3)}
    nodes = []
    by_radius = {radius: Counter() for radius in (1, 3)}
    same_label_pairs = Counter()
    rack_pairs = Counter()
    rack_pattern = re.compile(rb"(R[0-9A-F]{2})-")
    previous_label = None
    offsets = [0]
    alert_tags = {}

    repeats = dict(knownNodeAlerts=0, withinNextThreeRows=0, laterInCapture=0, laterCapture=0,
                   noRepeatThroughDeadline=0, noRepeatBeforeCaptureEnd=0)
    tag_repeats = repeats.copy()
    last_by_node = {}
    last_by_node_tag = {}

    def score_repeats(groups, counts, last_groups):
        for key, indexes in groups.items():
            times = [seconds[i] for i in indexes]
            # Only the latest second for each group can still be awaiting a later alert.
            trailing_count = len(times) - bisect_left(times, times[-1])
            previous = last_groups.get(key)
            if previous is not None:
                epoch, count = previous
                first_later = bisect_right(times, epoch)
                if first_later < len(times) and times[first_later] - epoch <= 60:
                    counts["laterCapture"] += count
                if epoch == times[-1]:
                    trailing_count += count
            last_groups[key] = (times[-1], trailing_count)
            counts["knownNodeAlerts"] += len(indexes)
            for index, epoch in zip(indexes, times):
                next_pos = bisect_right(times, epoch)
                if next_pos < len(times) and times[next_pos] - epoch <= 60:
                    scope = "withinNextThreeRows" if indexes[next_pos] - index <= 3 else "laterInCapture"
                    counts[scope] += 1
                elif seconds[-1] > epoch + 60:
                    counts["noRepeatThroughDeadline"] += 1
                else:
                    # More records at the final second can appear in the next capture.
                    counts["noRepeatBeforeCaptureEnd"] += 1

    def score_chunk():
        by_node = {}
        by_node_tag = {}
        for index, tag in alert_tags.items():
            node = nodes[index]
            if node is not None:
                by_node.setdefault(node, []).append(index)
                by_node_tag.setdefault((node, tag), []).append(index)
        score_repeats(by_node, repeats, last_by_node)
        score_repeats(by_node_tag, tag_repeats, last_by_node_tag)

        for index in alert_tags:
            target = nodes[index]
            target_rack = rack_pattern.match(target or b"")
            for other_index in (index - 1, index + 1):
                if not 0 <= other_index < len(nodes):
                    continue
                other = nodes[other_index]
                other_rack = rack_pattern.match(other or b"")
                if not target_rack or not other_rack:
                    rack_pairs["unknownRack"] += 1
                elif target_rack[1] != other_rack[1]:
                    rack_pairs["differentRack"] += 1
                elif target == other:
                    rack_pairs["sameRackSameId"] += 1
                else:
                    rack_pairs["sameRackDifferentId"] += 1
            for radius, counts in by_radius.items():
                adjacent = nodes[max(0, index-radius):index] + nodes[index+1:index+radius+1]
                if nodes[index] is None:
                    counts["targetUnknown"] += 1
                elif not adjacent or None in adjacent:
                    counts["incompleteNeighbors"] += 1
                else:
                    same = adjacent.count(nodes[index])
                    if same == len(adjacent):
                        counts["allSame"] += 1
                    elif same == 0:
                        counts["allDifferentFromTarget"] += 1
                    else:
                        counts["mixed"] += 1
            for radius in range(4):
                left = max(0, index - radius)
                right = min(len(offsets) - 1, index + radius + 1)
                if radius in spans:
                    elapsed = seconds[right - 1] - seconds[left]
                    spans[radius]["maxSeconds"] = max(spans[radius]["maxSeconds"], elapsed)
                    spans[radius]["over60Seconds"] += elapsed > 60
                width = offsets[right] - offsets[left]
                fits[radius] += width <= 4096
                widest[radius] = max(widest[radius], width)

    size = 0
    for record, second, node, label, row in ordered_bgl_rows(records):
        if len(record) > 16 * 1024 * 1024:
            raise ValueError(f"row {row}: record exceeds the 16 MiB capture size")
        if size + len(record) > 16 * 1024 * 1024:
            score_chunk()
            captures += 1
            seconds = []
            nodes = []
            offsets = [0]
            alert_tags = {}
            size = 0
        text = record.removesuffix(b"\n").removesuffix(b"\r")
        if b"\r" in text:
            raise ValueError(f"row {row}: unexpected embedded CR")
        if label != b"-":
            alerts += 1
            alert_tags[len(offsets) - 1] = label
        offsets.append(offsets[-1] + len(text.decode("utf-8", "replace").encode("utf-8")))
        seconds.append(second)
        node = None if node in (b"-", b"NULL") else node
        if nodes and label != b"-" and label == previous_label:
            if node is None or nodes[-1] is None:
                same_label_pairs["unknown"] += 1
            elif node == nodes[-1]:
                same_label_pairs["same"] += 1
            else:
                same_label_pairs["different"] += 1
        previous_label = label
        nodes.append(node)
        size += len(record)
    if size:
        score_chunk()
        captures += 1
    return dict(captures=captures, alerts=alerts, fitsByRadius=fits, maxTextBytesByRadius=widest,
                elapsedByRadius=spans, neighboringNodeIdentity=by_radius, adjacentSameAlertLabelPairs=same_label_pairs,
                immediateAlertNeighborRackPairs=rack_pairs, sameNodeRepeatWithin60Seconds=repeats,
                sameNodeAndTagRepeatWithin60Seconds=tag_repeats)


def encoded_lengths(rows):
    script = """
const {getEncoding}=require('js-tiktoken');
const encoding=getEncoding('o200k_base');
const rows=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
console.log(JSON.stringify(rows.map(row=>row.map(text=>encoding.encode(text,[],[]).length))));
"""
    return json.loads(subprocess.check_output(["node", "-e", script], input=json.dumps(rows).encode()))


def node_gap_payload_sizes(alerts_by_node):
    payloads = []
    for node, alerts in sorted(alerts_by_node.items()):
        groups = []
        for second, records in groupby(alerts, key=lambda record: record[0]):
            first = last = next(records)[1]
            for _, row in records:
                last = row
            groups.append([second, first] if first == last else [second, first, last])
        payloads.append([json.dumps([node.decode("ascii"), rows], separators=(",", ":"))
                         for rows in (alerts, groups)])
    lengths = encoded_lengths(payloads)
    return {"encoding": "o200k_base", "nodePayloads": len(payloads),
            "perAlertTokens": sum(raw for raw, _ in lengths),
            "perNodeSecondTokens": sum(grouped for _, grouped in lengths)}


def weekly_payload_sizes(nodes_by_day, masks_by_week):
    daily_views = {}
    for day, nodes in nodes_by_day.items():
        recorded = date(*map(int, day.split(b".")))
        monday = recorded.toordinal() - recorded.weekday()
        daily_views.setdefault(monday, {})[recorded.isoformat()] = sorted(node.decode("ascii") for node in nodes)
    pairs = []
    for monday, masks in sorted(masks_by_week.items()):
        week = date.fromordinal(monday).isoformat()
        views = ({"week": week, "days": daily_views[monday]},
                 {"week": week, "masks": {node.decode("ascii"): mask for node, mask in masks.items()}})
        pairs.append([json.dumps(view, sort_keys=True, separators=(",", ":")) for view in views])
    tokens = encoded_lengths(pairs)
    byte_selected_tokens = 0
    penalties = []
    for monday, (daily, mask), (daily_tokens, mask_tokens) in zip(sorted(masks_by_week), pairs, tokens):
        daily_bytes, mask_bytes = len(daily.encode()), len(mask.encode())
        chosen = mask_tokens if mask_bytes < daily_bytes else daily_tokens
        byte_selected_tokens += chosen
        if chosen > min(daily_tokens, mask_tokens):
            penalties.append({"week": date.fromordinal(monday).isoformat(), "dailyBytes": daily_bytes,
                              "maskBytes": mask_bytes, "dailyTokens": daily_tokens, "maskTokens": mask_tokens})
    return {"weeks": len(pairs), "dailyBytes": sum(len(daily.encode()) for daily, _ in pairs),
            "maskBytes": sum(len(mask.encode()) for _, mask in pairs),
            "dailyTokens": sum(daily for daily, _ in tokens), "maskTokens": sum(mask for _, mask in tokens),
            "smallerPerWeekTokens": sum(min(row) for row in tokens),
            "byteSelectedTokens": byte_selected_tokens,
            "byteSelectionPenalties": penalties,
            "weeksWithFewerMaskTokens": sum(mask < daily for daily, mask in tokens)}


def streaks_from_week_masks(masks_by_week):
    """Bit zero represents Monday. Missing weeks or unset days break a streak."""
    longest = Counter()
    carry = {}
    prior_monday = None
    for monday, masks in sorted(masks_by_week.items()):
        next_carry = {}
        for node, mask in masks.items():
            run = carry.get(node, 0) if prior_monday == monday - 7 else 0
            for weekday in range(7):
                run = run + 1 if mask & (1 << weekday) else 0
                longest[node] = max(longest[node], run)
            if run:
                next_carry[node] = run
        prior_monday, carry = monday, next_carry
    return longest


def polling_coverage(periods, step):
    """Count continuous periods observed by each possible integer-second polling phase."""
    changes = Counter({0: 0, step: 0})
    always_seen = 0
    for period in periods:
        first, last = period["firstEnd"], period["lastEnd"]
        if last - first + 1 >= step:
            always_seen += 1
            continue
        left, right = first % step, last % step
        if left <= right:
            changes[left] += 1
            changes[right + 1] -= 1
        else:
            changes[left] += 1
            changes[step] -= 1
            changes[0] += 1
            changes[right + 1] -= 1

    seen = always_seen
    previous = 0
    histogram = Counter()
    for phase, change in sorted(changes.items()):
        if phase > previous:
            histogram[seen] += phase - previous
        seen += change
        previous = phase
    return {"stepSeconds": step, "epochAlignedPeriodsSeen": always_seen + changes[0],
            "phaseCountsByPeriodsSeen": dict(sorted(histogram.items()))}


def rolling_alert_changes(events):
    """Count distinct-ID arrivals and expirations by window end second."""
    changes = Counter()
    expires = {}
    previous = None
    for second, node in events:
        if previous is not None and second < previous:
            raise ValueError("Expected alert records in time order")
        previous = second
        stop = expires.get(node)
        if stop is None or second >= stop:
            changes[second] += 1
        else:
            changes[stop] += 1  # Replace this node's scheduled expiration.
        expires[node] = second + 60
        changes[second + 60] -= 1
    return changes


def threshold_periods(changes, threshold, duration):
    active = 0
    periods = []
    for second, change in sorted(changes.items()):
        updated = active + change
        if active < threshold <= updated:
            start = second + duration - 1
        elif updated < threshold <= active and start < second:
            periods.append({"firstEnd": start, "lastEnd": second - 1})
        active = updated
    return {"threshold": threshold, "periods": periods,
            "qualifyingWindows": sum(p["lastEnd"] - p["firstEnd"] + 1 for p in periods)}


def compact_peak(seconds, chunk_rows):
    """Combine summaries in chunk order so only adjacent boundary counts need merging."""
    seconds = iter(seconds)
    stats = {"chunkRows": chunk_rows, "chunks": 0, "allPairs": 0, "summaryPairs": 0}

    def summaries():
        previous_second = None
        while True:
            first = interior = last = None
            for second, group in groupby(islice(seconds, chunk_rows)):
                if previous_second is not None and second < previous_second:
                    raise ValueError("compact peak requires nondecreasing timestamp order")
                pair = (second, sum(1 for _ in group))
                if first is None:
                    first = pair
                else:
                    if last is not None and (interior is None or last[1] > interior[1]):
                        interior = last
                    last = pair
                previous_second = second
                stats["allPairs"] += 1
            if first is None:
                return
            stats["chunks"] += 1
            for pair in (first, interior, last):
                if pair is not None:
                    stats["summaryPairs"] += 1
                    yield pair

    peak_second, peak_rows = None, 0
    for second, group in groupby(summaries(), key=lambda pair: pair[0]):
        rows = sum(count for _, count in group)
        if rows > peak_rows:
            peak_second, peak_rows = second, rows
    return {**stats, "firstPeakSecond": peak_second, "peakRows": peak_rows}


def ordered_bgl_rows(stream):
    previous_epoch = None
    for row, line in enumerate(stream, 1):
        fields = line.split(None, 4)
        if len(fields) < 4 or not fields[1].isdigit():
            raise ValueError(f"row {row}: expected alert tag, integer epoch second, date and node")
        tag, epoch, _, node = fields[:4]
        second = int(epoch)
        if previous_epoch is not None and second < previous_epoch:
            raise ValueError(f"row {row}: epoch seconds must be nondecreasing")
        previous_epoch = second
        yield line, second, node, tag, row


def alert_repeat_for_row(stream, target_row):
    rows = ordered_bgl_rows(stream)
    for _, start, target_node, target_tag, row in rows:
        if row == target_row:
            break
    else:
        raise ValueError("target row outside the supplied log")
    if target_tag == b"-" or target_node in (b"-", b"NULL"):
        raise ValueError(f"row {row}: expected a labeled alert with a known node")
    first_node = first_tag = None
    end = start
    for _, end, node, tag, row in rows:
        if end > start + 60:
            break
        if node != target_node or tag == b"-" or end == start:
            continue
        match = {"row": row, "epoch": end, "elapsedSeconds": end - start}
        if first_node is None:
            first_node = match
        if tag == target_tag:
            first_tag = match
            break
    missing = {"status": "no_repeat" if end > start + 60 else "incomplete_window"}
    return {"row": target_row, "epoch": start, "deadline": start + 60, "lastInspectedEpoch": end,
            "sameNode": {"status": "matched", **first_node} if first_node else missing,
            "sameNodeAndTag": {"status": "matched", **first_tag} if first_tag else missing}


def tagged_rows(stream, coverage):
    for _, second, node, tag, row in ordered_bgl_rows(stream):
        coverage["inputRows"] += 1
        if tag != b"-":
            coverage["taggedRows"] += 1
            yield second, node, tag, row

def recorded_polling(periods, path):
    period_index = 0
    seen = qualifying = unique = rows = 0
    previous = None
    with path.open("rb") as evaluations:
        for line_no, line in enumerate(evaluations, 1):
            raw = line.strip()
            if not raw.isdigit():
                raise ValueError(f"{path}: row {line_no}: expected a nonnegative integer epoch second")
            second = int(raw)
            if previous is not None and second < previous:
                raise ValueError(f"{path}: row {line_no}: evaluation seconds must be nondecreasing")
            rows += 1
            if previous == second:
                continue
            previous = second
            unique += 1
            while period_index < len(periods) and periods[period_index]["lastEnd"] < second:
                period_index += 1
            if period_index < len(periods) and periods[period_index]["firstEnd"] <= second:
                period = periods[period_index]
                qualifying += 1
                if "firstEvaluation" not in period:
                    seen += 1
                    period["firstEvaluation"] = second
                    period["firstEvaluationDelaySeconds"] = second - period["firstEnd"]
    return {"rows": rows, "distinctEvaluationSeconds": unique, "qualifyingEvaluationSeconds": qualifying,
            "periodsSeen": seen, "periodsWithoutEvaluation": len(periods) - seen}


def minute_threshold_report(stream, threshold, step, evaluations, missing_bounds, duration):
    unidentified = Counter()
    coverage = dict.fromkeys(("inputRows", "taggedRows", "missingNodeRows"), 0)

    def events():
        for second, node, _, _ in tagged_rows(stream, coverage):
            if node in (b"-", b"NULL"):
                coverage["missingNodeRows"] += 1
                if missing_bounds:
                    unidentified[second] += 1
                    unidentified[second + 60] -= 1
            else:
                yield second, node

    changes = rolling_alert_changes(events())
    report = threshold_periods(changes, threshold, duration or 1)
    if duration is not None:
        report["consecutiveSeconds"] = duration
    if missing_bounds:
        changes.update(unidentified)
        upper = threshold_periods(changes, threshold, duration or 1)
        report["missingNodeBounds"] = {"upperPeriods": upper["periods"],
                                       "upperQualifyingWindows": upper["qualifyingWindows"],
                                       "additionalPossibleWindows": upper["qualifyingWindows"] - report["qualifyingWindows"]}
    report["coverage"] = coverage
    if step is not None:
        report["polling"] = polling_coverage(report["periods"], step)
    if evaluations is not None:
        report["recordedPolling"] = recorded_polling(report["periods"], evaluations)
    return report


def tag_cooccurrence(stream):
    coverage = dict.fromkeys((
        "inputRows", "taggedRows", "missingNodeRows", "secondsWithMissingNode",
        "secondsWithOnlyMissingNodes"), 0)

    unresolved_seconds = 0
    first_disjoint = None
    first_same_node = None
    totals = dict.fromkeys((
        "seconds", "nodeSeconds", "mixedNodeSeconds", "mixedNodeSecondsWithAdjacentAlerts",
        "mixedNodeSecondsWithAdjacentArchiveRows", "mixedFleetSeconds", "secondsWithMixedNode"), 0)
    for epoch, rows in groupby(tagged_rows(stream, coverage), key=lambda row: row[0]):
        node_tags = {}
        tag_examples = {}
        consecutive_alert_nodes = set()
        consecutive_archive_nodes = set()
        missing_tags = set()
        previous = None
        for _, node, tag, row in rows:
            if node in (b"-", b"NULL"):
                coverage["missingNodeRows"] += 1
                missing_tags.add(tag)
                continue
            if previous and previous[0] == node and previous[1] != tag:
                consecutive_alert_nodes.add(node)
                if row == previous[2] + 1:
                    consecutive_archive_nodes.add(node)
            previous = node, tag, row
            tags = node_tags.setdefault(node, {})
            tags.setdefault(tag, row)
            if first_same_node is None and len(tags) == 2:
                first_same_node = {"epoch": epoch, "examples": [
                    {"tag": name.decode(), "node": node.decode(), "row": first_row}
                    for name, first_row in tags.items()]}
            tag_examples.setdefault(tag, (node, row))
        coverage["secondsWithMissingNode"] += bool(missing_tags)
        mixed_nodes = sum(len(tags) > 1 for tags in node_tags.values())
        if missing_tags and not mixed_nodes and len(missing_tags.union(tag_examples)) > 1:
            unresolved_seconds += 1
        if not node_tags:
            coverage["secondsWithOnlyMissingNodes"] += 1
            continue
        totals["seconds"] += 1
        totals["nodeSeconds"] += len(node_tags)
        totals["mixedNodeSeconds"] += mixed_nodes
        totals["mixedNodeSecondsWithAdjacentAlerts"] += len(consecutive_alert_nodes)
        totals["mixedNodeSecondsWithAdjacentArchiveRows"] += len(consecutive_archive_nodes)
        totals["mixedFleetSeconds"] += len(tag_examples) > 1
        totals["secondsWithMixedNode"] += mixed_nodes > 0
        if len(tag_examples) > 1 and not mixed_nodes and first_disjoint is None:
            first_disjoint = {"epoch": epoch, "examples": [
                {"tag": tag.decode(), "node": node.decode(), "row": row}
                for tag, (node, row) in list(tag_examples.items())[:2]]}
    bounds = {"minimum": totals["secondsWithMixedNode"],
              "maximum": totals["secondsWithMixedNode"] + unresolved_seconds}
    return {**totals, "secondsWithMixedNodeBounds": bounds, "coverage": coverage, "firstFleetOnly": first_disjoint, "firstSameNode": first_same_node}


parser = argparse.ArgumentParser(description="Compare Minions captures with Loghub severity labels.")
parser.add_argument("checkout", type=Path)
parser.add_argument("--verify-cited-lines", action="store_true", help="with --batches, retrieve one known labeled error from each eligible saved capture")
parser.add_argument("--batches", action="store_true", help="run the Claude capture hook on consecutive 250-row stderr batches")
parser.add_argument("--tokens", action="store_true", help="also count batch, hourly, weekly or node-gap payloads with js-tiktoken o200k_base")
parser.add_argument("--bgl-alerts", action="store_true", help="compare raw BGL alert tags against ERROR/FATAL severity")
parser.add_argument("--bgl-full", action="store_true", help="pass the pinned BGL.zip instead of a checkout to count full-archive alert tags")
parser.add_argument("--event-recurrence", action="store_true", help="measure exact first-message recall within dataset-scoped EventIds")
parser.add_argument("--stderr-receipts", action="store_true", help="Check first and last earlier diagnostics and omitted counts on each 2k sample")
parser.add_argument("--event-severity", action="store_true", help="check which ERROR/FATAL event IDs also occur at other levels")
lookup = parser.add_mutually_exclusive_group()
lookup.add_argument("--top-events", type=int, metavar="N", help="rank event IDs in one structured CSV by occurrence count")
lookup.add_argument("--event-id", metavar="ID", help="look up one exact EventId in a single structured CSV")
parser.add_argument("--by-level", action="store_true", help="with --event-id, report counts and line IDs by recorded Level without message excerpts")
full_mode = parser.add_mutually_exclusive_group()
full_mode.add_argument("--marker-overlap", nargs=2, metavar=("FIRST", "SECOND"),
                       help="count BGL rows containing either or both case-sensitive literal markers")
full_mode.add_argument("--wording-cache", type=int, metavar="ENTRIES",
                       help="simulate an empty LRU cache of exact alert bodies in raw BGL text or the pinned ZIP")
parser.add_argument("--after-row", type=int, metavar="N", help="with --wording-cache, skip N source rows before starting")
full_mode.add_argument("--distinct-node-examples", action="store_true",
                       help="select one alert row per tag maximizing distinct recorded nodes (raw BGL text or --bgl-full)")
full_mode.add_argument("--alert-tag-index", action="store_true",
                       help="emit tag, count and first archive line as a text table without message bodies")
full_mode.add_argument("--alert-tag-examples", action="store_true",
                       help="emit one cited example per alert tag with its full-archive count")
full_mode.add_argument("--tag-cooccurrence", action="store_true", help="compare mixed alert tags per second fleet-wide and within the same recorded node")
full_mode.add_argument("--node-partition-ranking", action="store_true",
                       help="with --bgl-full, compare eight node-keyed top-five reports with the full ranking")
parser.add_argument("--rank-limit", type=int, metavar="K",
                    help="with --node-partition-ranking, retain K local leaders per owner (default 5)")
full_mode.add_argument("--monthly-node-shortlist", type=int, metavar="DEPTH",
                       help="with --bgl-full, test a monthly shortlist certificate for the five most frequent alert node IDs")
parser.add_argument("--consecutive-seconds", type=int, metavar="N",
                    help="require N successive qualifying window end seconds before the first alert evaluation")
parser.add_argument("--missing-node-bounds", action="store_true",
                    help="with --minute-alert-threshold, also count windows if each unidentified tagged row came from a different new node")
parser.add_argument("--evaluation-times", type=Path, metavar="FILE",
                    help="with --minute-alert-threshold, compare recorded evaluations (sorted epoch seconds, one per line)")
parser.add_argument("--evaluation-step", type=int, metavar="SECONDS",
                    help="with --minute-alert-threshold, count periods detected at each integer polling phase")
full_mode.add_argument("--minute-alert-threshold", type=int, metavar="IDS",
                       help="list consecutive end seconds where the rolling minute meets a distinct alert-node threshold")
full_mode.add_argument("--minute-alert-nodes", action="store_true",
                       help="compare distinct IDs in UTC clock minutes and rolling 60-second windows")
full_mode.add_argument("--hourly-alert-nodes", action="store_true",
                       help="compare distinct alert IDs per UTC hour and per recorded second")
full_mode.add_argument("--daily-alert-nodes", action="store_true",
                       help="with --bgl-full, compare daily active and first-seen alert identifiers")
full_mode.add_argument("--node-alert-gaps", action="store_true",
                       help="compare gaps between identifiable alerts globally and within each recorded node ID")
full_mode.add_argument("--alert-nodes", type=int, metavar="ROWS", help="with --bgl-full, compare per-chunk distinct alert node counts to their union")
full_mode.add_argument("--local-winners", type=int, metavar="ROWS",
                       help="with --bgl-full, compare one winner per chunk against complete timestamp counts")
full_mode.add_argument("--compact-peak", type=int, metavar="ROWS",
                       help="with --bgl-full, recover the earliest peak from compact summaries of sorted row chunks")
full_mode.add_argument("--chunk-rows", type=int, help="with --bgl-full, count recorded seconds split across fixed row chunks")
full_mode.add_argument("--repeated-alert-messages", action="store_true", help="compare node IDs on adjacent matching alert messages")
full_mode.add_argument("--repeat-for-row", type=int, metavar="N", help="find first same-node and same-tag repeats within 60 seconds of local BGL log row N")
full_mode.add_argument("--capture-context-coverage", action="store_true", help="measure alert context and one-minute repeats in a local BGL-format log, or the pinned archive with --bgl-full")
full_mode.add_argument("--capture-read-budget", action="store_true", help="model file reads for known first-alert positions")
full_mode.add_argument("--capture-severity", action="store_true", help="with --bgl-full, check the hook against each record's severity")
full_mode.add_argument("--error-literal", action="store_true", help="with --bgl-full, compare ERROR searches with the severity field")
full_mode.add_argument("--daily-alert-precision", action="store_true", help="with --bgl-full, compare pooled and per-date precision of ERROR/FATAL as an alert filter")
full_mode.add_argument("--timestamp-order", action="store_true", help="with --bgl-full, compare adjacent timestamp fields in archive order")
args = parser.parse_args()
if args.wording_cache is not None and args.wording_cache < 1:
    parser.error("--wording-cache requires a positive capacity")
if args.after_row is not None and (args.wording_cache is None or args.after_row < 0):
    parser.error("--after-row requires --wording-cache and a nonnegative row count")
if args.alert_tag_index and not args.bgl_full:
    parser.error("--alert-tag-index requires --bgl-full")
if args.alert_tag_examples and not args.bgl_full:
    parser.error("--alert-tag-examples requires --bgl-full")
if args.repeated_alert_messages and not args.bgl_full:
    parser.error("--repeated-alert-messages requires --bgl-full")
if args.capture_read_budget and not args.bgl_full:
    parser.error("--capture-read-budget requires --bgl-full")
if args.repeat_for_row is not None and (args.repeat_for_row < 1 or args.bgl_full):
    parser.error("--repeat-for-row requires a positive row in a local BGL-format log")
if (args.repeat_for_row is not None or args.capture_context_coverage or args.tag_cooccurrence or args.minute_alert_threshold is not None) and (args.stderr_receipts or args.event_recurrence or args.event_severity or args.event_id is not None
                              or args.top_events is not None or args.batches or args.bgl_alerts or args.tokens or args.by_level):
    parser.error("select a separate replay for the alert-node analysis")
if args.node_alert_gaps and not args.bgl_full:
    parser.error("--node-alert-gaps requires --bgl-full")
if args.rank_limit is not None and (not args.node_partition_ranking or args.rank_limit < 1):
    parser.error("--rank-limit requires --node-partition-ranking and a positive K")
if args.node_partition_ranking and not args.bgl_full:
    parser.error("--node-partition-ranking requires --bgl-full")
if args.monthly_node_shortlist is not None and (not args.bgl_full or args.monthly_node_shortlist < 1):
    parser.error("--monthly-node-shortlist requires --bgl-full and a positive depth")
if args.consecutive_seconds is not None and (args.minute_alert_threshold is None or args.consecutive_seconds < 1):
    parser.error("--consecutive-seconds requires --minute-alert-threshold and a positive integer")
if args.missing_node_bounds and args.minute_alert_threshold is None:
    parser.error("--missing-node-bounds requires --minute-alert-threshold")
if args.evaluation_times is not None and args.minute_alert_threshold is None:
    parser.error("--evaluation-times requires --minute-alert-threshold")
if args.evaluation_step is not None and (args.minute_alert_threshold is None or args.evaluation_step <= 0):
    parser.error("--evaluation-step requires --minute-alert-threshold and a positive interval")
if args.minute_alert_threshold is not None and args.minute_alert_threshold <= 0:
    parser.error("--minute-alert-threshold requires a positive distinct-ID count")
if args.minute_alert_nodes and not args.bgl_full:
    parser.error("--minute-alert-nodes requires --bgl-full")
if args.hourly_alert_nodes and not args.bgl_full:
    parser.error("--hourly-alert-nodes requires --bgl-full")
if args.daily_alert_nodes and not args.bgl_full:
    parser.error("--daily-alert-nodes requires --bgl-full")
if args.alert_nodes is not None and (not args.bgl_full or args.alert_nodes < 1):
    parser.error("--alert-nodes requires --bgl-full and a positive chunk size")
if args.local_winners is not None and (not args.bgl_full or args.local_winners < 1):
    parser.error("--local-winners requires --bgl-full and a positive chunk size")
if args.compact_peak is not None and (not args.bgl_full or args.compact_peak < 1):
    parser.error("--compact-peak requires --bgl-full and a positive chunk size")
if args.chunk_rows is not None and (not args.bgl_full or args.chunk_rows < 1):
    parser.error("--chunk-rows requires --bgl-full and a positive row count")
if args.marker_overlap and (not args.bgl_full or not all(args.marker_overlap)):
    parser.error("--marker-overlap requires --bgl-full and two nonempty literals")
if args.verify_cited_lines and not args.batches:
    parser.error("--verify-cited-lines requires --batches")
if args.capture_severity and not args.bgl_full:
    parser.error("--capture-severity requires --bgl-full")
if args.error_literal and not args.bgl_full:
    parser.error("--error-literal requires --bgl-full")
if args.daily_alert_precision and not args.bgl_full:
    parser.error("--daily-alert-precision requires --bgl-full")
if args.timestamp_order and not args.bgl_full:
    parser.error("--timestamp-order requires --bgl-full")
if args.by_level and args.event_id is None:
    parser.error("--by-level requires --event-id")
if args.top_events is not None and args.top_events < 1:
    parser.error("--top-events requires a positive integer")
if args.event_id is not None and not args.event_id.strip():
    parser.error("--event-id needs a nonempty ID")
local_lookup = args.event_id is not None or args.top_events is not None
if args.event_severity and (local_lookup or args.event_recurrence or args.bgl_full or args.bgl_alerts or args.batches or args.tokens):
    parser.error("--event-severity is a separate replay")
if local_lookup and (args.bgl_full or args.bgl_alerts or args.batches or args.tokens or args.event_recurrence):
    parser.error("event lookups require a single structured CSV without other modes")
if args.event_recurrence and (args.bgl_full or args.bgl_alerts or args.batches or args.tokens):
    parser.error("--event-recurrence is a separate replay")
if args.bgl_full and (args.bgl_alerts or args.batches):
    parser.error("--bgl-full is a separate replay")
if args.bgl_alerts and args.batches:
    parser.error("--bgl-alerts and --batches select different comparisons")
if args.tokens and not (args.batches or args.hourly_alert_nodes or args.daily_alert_nodes or args.node_alert_gaps):
    parser.error("--tokens requires --batches, --hourly-alert-nodes, --daily-alert-nodes or --node-alert-gaps")
root = args.checkout
if args.wording_cache is not None:
    if local_lookup or args.event_recurrence or args.event_severity or args.bgl_alerts or args.batches or args.stderr_receipts:
        parser.error("--wording-cache requires raw BGL text or --bgl-full")
    if not args.bgl_full:
        try:
            with root.open("rb") as stream:
                print(json.dumps(wording_cache(stream, args.wording_cache, args.after_row or 0)))
        except (ValueError, OSError) as error:
            parser.error(str(error))
        raise SystemExit(0)
if args.distinct_node_examples and not args.bgl_full:
    if local_lookup or args.event_recurrence or args.event_severity or args.bgl_alerts or args.batches:
        parser.error("--distinct-node-examples requires raw BGL text or --bgl-full")
    try:
        with root.open("rb") as stream:
            print(json.dumps(distinct_node_examples(stream)))
    except (ValueError, OSError) as error:
        parser.error(str(error))
    raise SystemExit(0)
if args.repeat_for_row is not None or (args.capture_context_coverage and not args.bgl_full):
    try:
        with root.open("rb") as stream:
            report = (alert_repeat_for_row(stream, args.repeat_for_row) if args.repeat_for_row is not None
                      else capture_context_coverage(stream))
            print(json.dumps(report))
    except (ValueError, OSError) as error:
        parser.error(str(error))
    raise SystemExit(0)
if (args.tag_cooccurrence or args.minute_alert_threshold is not None) and not args.bgl_full:
    try:
        with root.open("rb") as stream:
            report = (tag_cooccurrence(stream) if args.tag_cooccurrence else
                      minute_threshold_report(stream, args.minute_alert_threshold, args.evaluation_step, args.evaluation_times, args.missing_node_bounds, args.consecutive_seconds))
            print(json.dumps(report))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    raise SystemExit(0)


if local_lookup:
    event_counts = Counter()
    matches = 0
    first_line = last_line = None
    examples = {}
    levels = {}
    try:
        with root.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, strict=True)
            fields = reader.fieldnames or []
            required = ("EventId",) if args.top_events is not None else ("EventId", "Content", "LineId")
            if args.by_level:
                required = ("EventId", "Level", "LineId")
            if any(fields.count(key) != 1 for key in required):
                parser.error("expected exactly one of each required column: " + ", ".join(required))
            for row in reader:
                if None in row or None in row.values() or not row["EventId"] or (args.event_id is not None and not row["LineId"]):
                    parser.error(f"incomplete or malformed record ending at CSV line {reader.line_num}")
                if args.top_events is not None:
                    event_counts[row["EventId"]] += 1
                    continue
                if row["EventId"] != args.event_id:
                    continue
                matches += 1
                last_line = row["LineId"]
                if matches == 1:
                    first_line = last_line
                if args.by_level:
                    label = row["Level"] or None
                    if label not in levels:
                        levels[label] = {"level": label, "matches": 0, "firstLineId": last_line}
                    levels[label]["matches"] += 1
                    levels[label]["lastLineId"] = last_line
                    continue
                content = row["Content"]
                if len(examples) < 3 and content not in examples:
                    examples[content] = {"lineId": last_line, "preview": content[:240], "truncated": len(content) > 240}
    except (OSError, UnicodeError, csv.Error) as error:
        parser.error(str(error))
    if args.top_events is not None:
        ranked = sorted(event_counts, key=lambda event: (-event_counts[event], event))
        selected = ranked[:args.top_events]
        cutoff = event_counts[selected[-1]] if selected else None
        report = {"file": root.name, "records": sum(event_counts.values()), "distinctEvents": len(ranked),
                  "events": [{"eventId": event, "matches": event_counts[event]} for event in selected],
                  "omittedAtCutoff": sum(event_counts[event] == cutoff for event in ranked[len(selected):])}
    else:
        report = {"file": root.name, "eventId": args.event_id, "matches": matches, "firstLineId": first_line,
                  "lastLineId": last_line}
        if args.by_level:
            report["levels"] = list(levels.values())
        else:
            report["examples"] = list(examples.values())
    print(json.dumps(report, ensure_ascii=True))
    raise SystemExit(0)


if args.event_recurrence:
    totals = Counter()
    window_rows = 250
    windows = Counter()
    templates_by_id = {}
    files = sorted(root.glob("*/*_2k.log_structured.csv"))
    if len(files) != 16:
        parser.error("expected the 16 Loghub 2k structured samples")
    for source in files:
        groups = {}
        blocks = []
        with source.open(encoding="utf8", newline="") as stream:
            for index, row in enumerate(csv.DictReader(stream)):
                if index % window_rows == 0:
                    blocks.append(Counter())
                blocks[-1][row["EventId"]] += 1
                groups.setdefault(row["EventId"], Counter())[row["Content"]] += 1
                templates_by_id.setdefault(row["EventId"], set()).add(row["EventTemplate"])
        rows = sum(messages.total() for messages in groups.values())
        if rows != 2000:
            parser.error(f"expected 2,000 records in {source.name}")
        totals["rows"] += rows
        totals["groups"] += len(groups)
        frequencies = {event: messages.total() for event, messages in groups.items()}
        peak = max(frequencies.values())
        full_winners = {event for event, count in frequencies.items() if count == peak}
        for index, block in enumerate(blocks):
            peak = max(block.values())
            winners = {event for event, count in block.items() if count == peak}
            outcome = "equal" if winners == full_winners else "overlap" if winners & full_winners else "disjoint"
            windows[outcome] += 1
            if index == 0:
                windows["first_" + outcome] += 1
                windows["groupsAbsentFromFirst"] += len(groups) - len(block)
        for messages in groups.values():
            count = messages.total()
            if count > 1:
                totals["repeatedGroups"] += 1
                totals["varyingContentGroups"] += len(messages) > 1
                totals["recurringRows"] += count
                totals["firstContentMatches"] += messages[next(iter(messages))]
    print(json.dumps({**totals, "datasets": len(files), "windowRows": window_rows, "windowLeaders": windows,
                      "distinctIds": len(templates_by_id),
                      "idsWithMultipleTemplates": sum(len(values) > 1 for values in templates_by_id.values())}))
    raise SystemExit(0)


if args.bgl_full:

    checksum = hashlib.md5()
    with root.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            checksum.update(block)
    if checksum.hexdigest() != "4452953c470f2d95fcb32d5f6e733f7a":
        raise ValueError("Expected Zenodo record 8196385 BGL.zip checksum")
    if args.wording_cache is not None:
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            try:
                print(json.dumps(wording_cache(stream, args.wording_cache, args.after_row or 0)))
            except ValueError as error:
                parser.error(str(error))
        raise SystemExit(0)
    if args.distinct_node_examples:
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            print(json.dumps(distinct_node_examples(stream)))
        raise SystemExit(0)
    if args.alert_tag_examples or args.alert_tag_index:
        examples = {}
        counts = Counter()
        with ZipFile(root) as archive, archive.open("BGL.log") as records:
            for line, raw in enumerate(records, 1):
                tag = raw.split(None, 1)[0]
                if tag == b"-":
                    continue
                counts[tag] += 1
                if tag not in examples:
                    examples[tag] = {"tag": tag.decode("ascii"), "line": line}
                    if args.alert_tag_examples:
                        examples[tag]["text"] = raw.rstrip(b"\r\n").decode("utf-8")
        if args.alert_tag_index:
            print("tag count first_archive_line")
            for tag, example in examples.items():
                print(example["tag"], counts[tag], example["line"])
            raise SystemExit(0)
        packet = [{"count": counts[tag], **example} for tag, example in examples.items()]
        print(json.dumps(packet, separators=(",", ":")))
        raise SystemExit(0)
    if args.monthly_node_shortlist is not None or args.node_partition_ranking:
        monthly = {}
        with ZipFile(root) as archive, archive.open("BGL.log") as records:
            for raw in records:
                tag, _, date, node, _ = raw.split(None, 4)
                if tag != b"-" and node not in (b"NULL", b"-"):
                    monthly.setdefault(date[:7], Counter())[node.decode("ascii")] += 1
        if args.node_partition_ranking:
            partitions = [Counter() for _ in range(8)]
            partials = [0] * len(partitions)
            full = Counter()
            for counts in monthly.values():
                full.update(counts)
                for node, count in counts.items():
                    bucket = crc32(node.encode("ascii")) % len(partitions)
                    partitions[bucket][node] += count
                    partials[bucket] += 1

            limit = args.rank_limit or 5
            def ranked(counts):
                return sorted(counts.items(), key=lambda item: (-item[1], item[0]))

            returned = {}
            omitted_maxima = []
            for partition in partitions:
                rows = ranked(partition)
                returned.update(rows[:limit])
                if len(rows) > limit:
                    omitted_maxima.append(rows[limit][1])
            candidates = ranked(returned)
            leaders = candidates[:limit]
            cutoff = leaders[-1][1] if leaders else None
            omitted_max = max(omitted_maxima, default=None)
            extra_ties = [row for row in candidates[limit:] if row[1] == cutoff]
            tie_coverage = omitted_max is None or omitted_max < cutoff
            print(json.dumps({"alertRowsByPartition": [c.total() for c in partitions],
                              "monthlyCountPairsByPartition": partials,
                              "returnedPairs": len(returned), "leaders": leaders,
                              "agreesWithFullRanking": leaders == ranked(full)[:limit],
                              "cutoff": cutoff, "largestOmittedCount": omitted_max,
                              "additionalReturnedTies": extra_ties, "allTiesCertified": tie_coverage}))
            raise SystemExit(0)
        depth = args.monthly_node_shortlist
        candidates = set()
        bound = named = 0
        annual = Counter()
        for counts in monthly.values():
            ranked = sorted(counts, key=lambda node: (-counts[node], node))
            candidates.update(ranked[:depth])
            named += min(depth, len(ranked))
            if len(ranked) > depth:
                bound += counts[ranked[depth]]
            annual.update(counts)
        def top_five(nodes):
            return sorted(nodes, key=lambda node: (-annual[node], node))[:5]
        leaders = top_five(candidates)
        certified = len(leaders) == 5 and annual[leaders[-1]] > bound
        report = {"depth": depth, "months": len(monthly), "alertRowsWithNode": annual.total(),
                  "monthNodePairs": sum(map(len, monthly.values())), "namedMonthlyCounts": named,
                  "candidates": len(candidates), "unseenUpperBound": bound, "certified": certified,
                  "agreesWithFullRanking": leaders == top_five(annual),
                  "recountedLeaders": [[node, annual[node]] for node in leaders]}
        print(json.dumps(report))
        raise SystemExit(0)
    if args.repeated_alert_messages:
        counts = Counter()
        first_different = None
        previous = None
        with ZipFile(root) as archive, archive.open("BGL.log") as records:
            for number, raw in enumerate(records, 1):
                fields = raw.rstrip(b"\r\n").split(None, 9)
                if fields[0] == b"-":
                    previous = None
                    continue
                level = severity_index(fields)
                if level == 7:
                    fields = raw.rstrip(b"\r\n").split(None, 8)
                body = fields[level + 1] if len(fields) > level + 1 else b""
                key = (fields[0], fields[level], body)
                node = fields[3]
                if body and previous and previous[0] == key:
                    prior = previous[1]
                    if node in (b"NULL", b"-") or prior in (b"NULL", b"-"):
                        counts["unknown"] += 1
                    elif prior == node:
                        counts["same"] += 1
                    else:
                        counts["different"] += 1
                        if first_different is None:
                            first_different = [number - 1, number]
                previous = (key, node)
        print(json.dumps(dict(matchingAdjacentPairs=sum(counts.values()), nodeCounts=counts,
                              firstDifferentRows=first_different)))
        raise SystemExit(0)
    if args.capture_context_coverage:
        with ZipFile(root) as archive, archive.open("BGL.log") as records:
            print(json.dumps(capture_context_coverage(records)))
        raise SystemExit(0)
    if args.capture_read_budget:
        with ZipFile(root) as archive, archive.open("BGL.log") as records:
            print(json.dumps(capture_read_budget(records)))
        raise SystemExit(0)
    if args.capture_severity:
        probe = r"""
import {createInterface} from 'node:readline';
import {firstSevereLine} from './bin/capture-output.mjs';
const counts={records:0,labeled:0,matchedLabeled:0,otherMatches:0,overlengthMisses:0,shortMisses:0};
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const fields=line.trimStart().split(/\s+/,9);
  const level=fields[5]==='RAS' && fields[6]==='KERNEL' ? fields[7] : fields[8];
  const labeled=level==='ERROR' || level==='FATAL';
  const matched=firstSevereLine(line+'\n')!==null;
  counts.records++;
  if(labeled) {
    counts.labeled++;
    if(matched) counts.matchedLabeled++;
    else if(Buffer.byteLength(line)>512) counts.overlengthMisses++;
    else counts.shortMisses++;
  } else if(matched) counts.otherMatches++;
}
console.log(JSON.stringify(counts));
"""
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            with subprocess.Popen(["node", "--input-type=module", "-e", probe], stdin=subprocess.PIPE) as proc:
                with proc.stdin as sink:
                    for block in iter(lambda: stream.read(1 << 20), b""):
                        sink.write(block)
                if proc.wait():
                    raise RuntimeError("Capture severity replay failed")
        raise SystemExit(0)
    if args.marker_overlap:
        first, second = (marker.encode("utf-8") for marker in args.marker_overlap)
        total = first_count = second_count = both = 0
        first_both_line = None
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for total, line in enumerate(stream, 1):
                has_first, has_second = first in line, second in line
                first_count += has_first
                second_count += has_second
                if has_first and has_second:
                    both += 1
                    if first_both_line is None:
                        first_both_line = total
        print(json.dumps({"markers": args.marker_overlap, "rows": total, "first": first_count,
                          "second": second_count, "both": both, "either": first_count + second_count - both,
                          "firstBothLine": first_both_line}))
        raise SystemExit(0)
    if args.error_literal:
        report = {name: {"matched": 0, "extra": 0, "missed": 0, "firstExtraLine": None}
                  for name in ("literal", "spaceDelimited", "caseInsensitive")}
        recorded = total = 0
        short_levels = Counter()
        missed_fatal = 0
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for total, line in enumerate(stream, 1):
                fields = line.split(None, 9)
                index = severity_index(fields)
                severity = fields[index]
                if index == 7:
                    short_levels[severity.decode("ascii")] += 1
                    missed_fatal += severity == b"FATAL" and fields[8] != b"FATAL"
                actual = severity == b"ERROR"
                recorded += actual
                checks = (b"ERROR" in line, b" ERROR " in line, b"error" in line.lower())
                for result, matched in zip(report.values(), checks):
                    result["matched"] += matched
                    result["missed"] += actual and not matched
                    if matched and not actual:
                        result["extra"] += 1
                        if result["firstExtraLine"] is None:
                            result["firstExtraLine"] = total
        print(json.dumps({"rows": total, "recordedError": recorded, "shortHeaderLevels": short_levels,
                          "fatalRowsMissedByFieldNine": missed_fatal, "searches": report}))
        raise SystemExit(0)

    if args.tag_cooccurrence:
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            print(json.dumps(tag_cooccurrence(stream)))
        raise SystemExit(0)

    def identifiable_alerts(stream):
        for line in stream:
            tag, epoch, _, node, _ = line.split(None, 4)
            if tag != b"-" and node not in (b"-", b"NULL"):
                yield int(epoch), node

    if args.minute_alert_threshold is not None:
        try:
            with ZipFile(root) as archive, archive.open("BGL.log") as stream:
                report = minute_threshold_report(stream, args.minute_alert_threshold, args.evaluation_step, args.evaluation_times, args.missing_node_bounds, args.consecutive_seconds)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        print(json.dumps(report))
        raise SystemExit
    if args.minute_alert_nodes:
        window = deque()
        active = Counter()
        minute_start = None
        minute_ids = set()
        fixed_peak = rolling_peak = 0
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for second, events in groupby(identifiable_alerts(stream), key=lambda row: row[0]):
                ids = {node for _, node in events}
                start = second - second % 60
                if start != minute_start:
                    minute_ids.clear()
                    minute_start = start
                minute_ids.update(ids)
                if len(minute_ids) > fixed_peak:
                    fixed_peak, fixed_start = len(minute_ids), start
                while window and window[0][0] <= second - 60:
                    _, expired = window.popleft()
                    for node in expired:
                        active[node] -= 1
                        if active[node] == 0:
                            del active[node]
                window.append((second, ids))
                active.update(ids)
                if len(active) > rolling_peak:
                    rolling_peak, rolling_end = len(active), second
        print(json.dumps({"fixed": {"start": fixed_start, "end": fixed_start + 59, "ids": fixed_peak},
                          "rolling": {"start": rolling_end - 59, "end": rolling_end, "ids": rolling_peak}}))
        raise SystemExit
    if args.hourly_alert_nodes:
        hours = []
        bytes_with_ids = 0
        bytes_with_counts = 0

        token_inputs = []

        def serialize(row):
            return json.dumps(row, separators=(",", ":")) + "\n"

        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            alerts = identifiable_alerts(stream)
            for hour, hourly in groupby(alerts, key=lambda row: row[0] // 3600):
                nodes = set()
                peak = 0
                for second, events in groupby(hourly, key=lambda row: row[0]):
                    current = {node for _, node in events}
                    nodes.update(current)
                    if len(current) > peak:
                        peak, first_peak = len(current), second
                row = {"hourStartEpoch": hour * 3600, "distinctIds": len(nodes),
                       "peakIdsInOneSecond": peak, "firstPeakSecond": first_peak}
                hours.append(row)
                counts = serialize(row)
                ids = serialize({**row, "distinctIds": sorted(n.decode("ascii") for n in nodes)})
                bytes_with_counts += len(counts.encode())
                bytes_with_ids += len(ids.encode())
                if args.tokens:
                    token_inputs.append((ids, counts))

        def leaders(field):
            highest = max(row[field] for row in hours)
            return [row for row in hours if row[field] == highest]
        report = {"occupiedHours": len(hours), "byHourlyReach": leaders("distinctIds"),
                  "bySecondPeak": leaders("peakIdsInOneSecond"),
                  "handoffBytes": {"idLists": bytes_with_ids, "counts": bytes_with_counts}}
        if args.tokens:
            lengths = encoded_lengths(token_inputs)
            report["handoffTokens"] = {"encoding": "o200k_base", "idLists": sum(x for x, _ in lengths),
                                       "counts": sum(y for _, y in lengths),
                                       "hoursWithSmallerCountPayload": sum(y < x for x, y in lengths)}
        print(json.dumps(report))
        raise SystemExit
    if args.daily_alert_nodes:
        nodes_by_day = {}
        first_utc_day = {}
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for line in stream:
                tag, epoch, day, node, _ = line.split(None, 4)
                if tag != b"-" and node not in (b"-", b"NULL"):
                    nodes_by_day.setdefault(day, set()).add(node)
                    utc_day = int(epoch) // 86400
                    first_utc_day[node] = min(utc_day, first_utc_day.get(node, utc_day))
        seen = set()
        returning = set()
        daily = []
        prior_day = None
        prior_runs = {}
        longest_observed = Counter()
        longest_calendar = Counter()
        longest_weekly = Counter()
        masks_by_week = {}
        for day, nodes in sorted(nodes_by_day.items()):
            recorded_date = date(*map(int, day.split(b".")))
            calendar_day = recorded_date.toordinal()
            consecutive = prior_day is not None and calendar_day == prior_day + 1
            same_week = consecutive and recorded_date.weekday() != 0
            weekday = recorded_date.weekday()
            masks = masks_by_week.setdefault(calendar_day - weekday, {})
            runs = {}
            for node in nodes:
                masks[node] = masks.get(node, 0) | (1 << weekday)
                observed, calendar, weekly = prior_runs.get(node, (0, 0, 0))
                observed += 1
                calendar = calendar + 1 if consecutive else 1
                weekly = weekly + 1 if same_week else 1
                runs[node] = observed, calendar, weekly
                longest_weekly[node] = max(longest_weekly[node], weekly)
                longest_observed[node] = max(longest_observed[node], observed)
                longest_calendar[node] = max(longest_calendar[node], calendar)
            prior_runs = runs
            prior_day = calendar_day
            previous = nodes & seen
            returning.update(previous)
            seen.update(nodes)
            daily.append({"day": day.decode("ascii"), "active": len(nodes),
                          "firstSeen": len(nodes) - len(previous), "returning": len(previous)})
        reconstructed = streaks_from_week_masks(masks_by_week)
        if dict(reconstructed) != dict(longest_calendar):
            raise ValueError("Weekly masks disagree with daily streaks")
        calendar_peak = max(longest_calendar.values(), default=0)
        weekly_lengths_of_leaders = Counter(longest_weekly[node] for node in seen
                                            if longest_calendar[node] == calendar_peak)
        max_active = max((row["active"] for row in daily), default=0)
        max_first = max((row["firstSeen"] for row in daily), default=0)
        report = {"daysWithRecordedAlertNodes": len(daily), "distinctNodes": len(seen),
                  "nodeDays": sum(row["active"] for row in daily),
                  "streaks": {
                      "nonemptyNodeWeekMasks": sum(map(len, masks_by_week.values())),
                      "idsReconstructedFromMasks": len(reconstructed),
                      "longestObservedDates": max(longest_observed.values(), default=0),
                      "longestCalendarDays": calendar_peak,
                      "weeklyLengthsOfCalendarLeaders": dict(sorted(weekly_lengths_of_leaders.items())),
                      "longestWithinMondaySundayWeek": max(longest_weekly.values(), default=0),
                      "idsUnderstatedByWeeklyMax": sum(longest_weekly[n] < longest_calendar[n] for n in seen),
                      "idsMissingTwoDayThresholdByWeek": sum(longest_calendar[n] >= 2 and
                          longest_weekly[n] == 1 for n in seen),
                      "idsWithInflatedStreak": sum(longest_observed[n] > longest_calendar[n] for n in seen),
                      "idsMeetingTwoDateThresholdOnlyOnObservedAxis": sum(longest_observed[n] >= 2 and
                          longest_calendar[n] == 1 for n in seen),
                  },
                  "nodesOnMultipleDays": len(returning),
                  "daysWithOnlyReturningNodes": sum(row["firstSeen"] == 0 for row in daily),
                  "activeLeaders": [row for row in daily if row["active"] == max_active],
                  "firstSeenLeaders": [row for row in daily if row["firstSeen"] == max_first]}
        utc_counts = Counter(first_utc_day.values())
        utc_peak = max(utc_counts.values(), default=0)
        epoch_ordinal = date(1970, 1, 1).toordinal()
        report["utcFirstSeenLeaders"] = [
            {"day": date.fromordinal(epoch_ordinal + day).isoformat(), "firstSeen": count}
            for day, count in sorted(utc_counts.items()) if count == utc_peak]
        if args.tokens:
            report["weeklyPayloads"] = weekly_payload_sizes(nodes_by_day, masks_by_week)
        print(json.dumps(report))
        raise SystemExit(0)
    if args.node_alert_gaps:
        last_by_node = {}
        alerts_by_node = {} if args.tokens else None
        node_frequency = Counter()
        distinct_seconds = Counter()
        gaps_after_repeated_second = 0
        bucket_alerts = [0] * 19
        bucket_long_gaps = [0] * len(bucket_alerts)
        untagged_since_alert = Counter()
        long_gaps_with_untagged = 0
        partition_rows = 250_000
        cross_partition_long_gaps = 0
        long_gap_nodes = set()
        previous = None
        maximum_global = None
        maximum_node = None
        witness = None
        alerts = long_gaps = 0
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for row, line in enumerate(stream, 1):
                tag, stamp, _, node, _ = line.split(None, 4)
                if tag == b"-":
                    if node in last_by_node:
                        untagged_since_alert[node] += 1
                    continue
                if node in (b"-", b"NULL"):
                    continue
                second = int(stamp)
                alerts += 1
                bucket = crc32(node) % len(bucket_alerts)
                bucket_alerts[bucket] += 1
                node_frequency[node] += 1
                if alerts_by_node is not None:
                    alerts_by_node.setdefault(node, []).append((second, row))
                if previous is not None:
                    gap = second - previous
                    if gap < 0:
                        raise ValueError(f"out-of-order epoch at archive row {row}")
                    maximum_global = gap if maximum_global is None else max(maximum_global, gap)
                previous = second
                first_in_second = row
                if node in last_by_node:
                    intervening = untagged_since_alert.pop(node, 0)
                    earlier, earlier_row, earlier_first = last_by_node[node]
                    gap = second - earlier
                    if gap > 7 * 86400:
                        long_gaps += 1
                        if earlier_row != earlier_first:
                            gaps_after_repeated_second += 1
                        bucket_long_gaps[bucket] += 1
                        if (row - 1) // partition_rows != (earlier_row - 1) // partition_rows:
                            cross_partition_long_gaps += 1
                        if intervening:
                            long_gaps_with_untagged += 1
                        long_gap_nodes.add(node)
                    if maximum_node is None or gap > maximum_node:
                        maximum_node = gap
                        witness = {"node": node.decode("ascii"), "rows": [earlier_row, row],
                                   "interveningUntaggedNodeRecords": intervening}
                    if second == earlier:
                        first_in_second = earlier_first
                if first_in_second == row:
                    distinct_seconds[node] += 1
                last_by_node[node] = (second, row, first_in_second)
        payload_sizes = {"payloadSizes": node_gap_payload_sizes(alerts_by_node)} if args.tokens else {}
        print(json.dumps({**payload_sizes, "identifiableAlerts": alerts, "globalPairs": max(0, alerts - 1),
                          "crc32NodeBuckets": {"alerts": bucket_alerts, "longGaps": bucket_long_gaps},
                          "distinctNodeSeconds": sum(distinct_seconds.values()),
                          "largestSingleNodeSecondCount": max(distinct_seconds.values(), default=0),
                          "longGapsStartingInRepeatedSecond": gaps_after_repeated_second,
                          "largestSingleNodeAlertCount": max(node_frequency.values(), default=0),
                          "nodePairs": alerts - len(last_by_node), "globalMaxSeconds": maximum_global,
                          "nodeMaxSeconds": maximum_node, "firstMaxWitness": witness,
                          "partitionRows": partition_rows, "longGapsAcrossPartitions": cross_partition_long_gaps,
                          "longGapsWithUntaggedNodeRecords": long_gaps_with_untagged,
                          "nodeGapsOverSevenDays": long_gaps, "nodesWithSuchGaps": len(long_gap_nodes)}))
        raise SystemExit(0)
    if args.alert_nodes is not None:
        tag_rows = Counter()
        missing_by_tag = Counter()
        tags_by_node = {}
        chunk = set()
        local_total = alerts = rows = 0
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for rows, line in enumerate(stream, 1):
                tag, _, _, node, _ = line.split(None, 4)
                if tag != b"-":
                    alerts += 1
                    tag_rows[tag] += 1
                    if node in (b"NULL", b"-"):
                        missing_by_tag[tag] += 1
                    else:
                        chunk.add(node)
                        if node not in tags_by_node:
                            tags_by_node[node] = set()
                        tags_by_node[node].add(tag)
                if rows % args.alert_nodes == 0:
                    local_total += len(chunk)
                    chunk.clear()
        node_counts = Counter(tag for tags in tags_by_node.values() for tag in tags)

        # Select by recorded-node coverage, breaking equal counts by tag name.
        top_tags = sorted(node_counts, key=lambda tag: (-node_counts[tag], tag))[:3]
        top_sets = {tag: {node for node, tags in tags_by_node.items() if tag in tags}
                    for tag in top_tags}
        overlap = {
            "categories": [{"tag": tag.decode("ascii"), "distinctNodes": len(nodes)}
                           for tag, nodes in top_sets.items()],
            "pairs": [{"tags": [left.decode("ascii"), right.decode("ascii")],
                       "distinctNodes": len(top_sets[left] & top_sets[right])}
                      for i, left in enumerate(top_tags) for right in top_tags[i + 1:]],
            "sharedByAll": len(set.intersection(*top_sets.values())) if top_sets else 0,
            "union": len(set().union(*top_sets.values())),
        }

        def leaders(metric):
            highest = max((metric[tag] for tag in tag_rows), default=0)
            return [{"tag": tag.decode("ascii"), "rows": tag_rows[tag], "distinctNodes": node_counts[tag]}
                    for tag in sorted(tag_rows) if metric[tag] == highest]

        print(json.dumps({"rows": rows, "alertRows": alerts, "missingNodeRows": sum(missing_by_tag.values()),
                          "alertTags": len(tag_rows), "tagsWithRecordedNodes": len(node_counts),
                          "missingNodeCoverage": [{"tag": tag.decode("ascii"), "rows": tag_rows[tag],
                                                   "missingNodeRows": missing_by_tag[tag], "distinctNodes": node_counts[tag]}
                                                  for tag in sorted(missing_by_tag)],
                          "chunkRows": args.alert_nodes, "sumLocalDistinct": local_total + len(chunk),
                          "distinctRecordedNodes": len(tags_by_node),
                          "topTagOverlap": overlap, "mostAlertRows": leaders(tag_rows), "mostDistinctNodes": leaders(node_counts),
                          "distinctTagNodePairs": sum(map(len, tags_by_node.values())),
                          "nodesWithMultipleTags": sum(len(tags) > 1 for tags in tags_by_node.values())}))
        raise SystemExit(0)
    if args.local_winners is not None:
        def earliest_winner(counts):
            return min(counts, key=lambda second: (-counts[second], second))

        complete = Counter()
        retained = Counter()
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            timestamps = (int(line.split(None, 2)[1]) for line in stream)
            while counts := Counter(islice(timestamps, args.local_winners)):
                second = earliest_winner(counts)
                retained[second] += counts[second]
                complete.update(counts)
        selected = earliest_winner(retained)
        actual = earliest_winner(complete)
        print(json.dumps({"chunkRows": args.local_winners,
                          "selectedSecond": selected, "selectedRetained": retained[selected],
                          "selectedActual": complete[selected], "peakSecond": actual,
                          "peakActual": complete[actual], "peakRetained": retained[actual]}))
        raise SystemExit(0)
    if args.compact_peak is not None:
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            seconds = (int(line.split(None, 2)[1]) for line in stream)
            try:
                print(json.dumps(compact_peak(seconds, args.compact_peak)))
            except ValueError as error:
                parser.error(str(error))
        raise SystemExit(0)
    if args.chunk_rows is not None:
        rows = seconds = split = oversized = 0
        largest = None
        previous_second = None
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for second, group in groupby(stream, key=lambda line: int(line.split(None, 2)[1])):
                if previous_second is not None and second <= previous_second:
                    parser.error("expected seconds in nondecreasing archive order")
                size = sum(1 for _ in group)
                first_chunk = rows // args.chunk_rows
                last_chunk = (rows + size - 1) // args.chunk_rows
                split += last_chunk > first_chunk
                oversized += size > args.chunk_rows
                if largest is None or size > largest["rows"]:
                    largest = {"second": second, "rows": size, "firstLine": rows + 1,
                               "lastLine": rows + size, "chunks": last_chunk - first_chunk + 1}
                rows += size
                seconds += 1
                previous_second = second
        print(json.dumps({"chunkRows": args.chunk_rows, "rows": rows, "observedSeconds": seconds,
                          "splitSeconds": split, "oversizedSeconds": oversized, "firstLargest": largest}))
        raise SystemExit(0)
    if args.timestamp_order:
        layout = re.compile(rb"[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[0-9]{6}")
        counts = Counter()
        examples = {}
        previous = None
        previous_line = None
        offset_changes = []
        minute_boundary = dict.fromkeys(("below", "equal", "above"), 0)
        last_displayed_second = last_offset = None
        epoch_origin = datetime(1970, 1, 1)
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for number, line in enumerate(stream, 1):
                fields = line.split(None, 5)
                counts["rows"] += 1
                if len(fields) < 5 or not fields[1].isdigit() or not layout.fullmatch(fields[4]):
                    counts["unparsed"] += 1
                    previous = None
                    continue
                current = (int(fields[1]), fields[4])
                displayed_second = current[1][:19]
                if displayed_second != last_displayed_second or previous is None or current[0] != previous[0]:
                    wall = datetime.strptime(displayed_second.decode("ascii"), "%Y-%m-%d-%H.%M.%S")
                    offset = int((wall - epoch_origin).total_seconds()) - current[0]
                    if previous is not None and offset != last_offset:
                        elapsed = current[0] - previous[0]
                        offset_changes.append({"lines": [number - 1, number], "fromUtcOffsetSeconds": last_offset,
                                               "toUtcOffsetSeconds": offset, "epochDeltaSeconds": elapsed,
                                               "displayedDeltaWholeSeconds": elapsed + offset - last_offset})
                    last_displayed_second, last_offset = displayed_second, offset
                if previous is not None:
                    counts["pairs"] += 1
                    if current[0] - previous[0] == 60:
                        before, after = previous[1][-6:], current[1][-6:]
                        relation = "below" if after < before else "above" if after > before else "equal"
                        minute_boundary[relation] += 1
                    for label, before, after in zip(("seconds", "displayed"), previous, current):
                        direction = "backward" if after < before else "tied" if after == before else "forward"
                        counts[label + "_" + direction] += 1
                        if direction == "backward":
                            examples.setdefault(label, [number - 1, number])
                    if current[1] == previous[1]:
                        if line == previous_line:
                            counts["tiedDisplayedIdenticalRecord"] += 1
                        else:
                            counts["tiedDisplayedDifferentRecord"] += 1
                    if current[0] == previous[0] and current[1] != previous[1]:
                        counts["tiedSecondsDifferentDisplayedTime"] += 1
                previous = current
                previous_line = line
        print(json.dumps({"counts": counts, "firstBackwardPair": examples, "offsetChanges": offset_changes,
                          "epochDelta60ByPreciseGap": minute_boundary}))
        raise SystemExit(0)
    if args.daily_alert_precision:
        daily = {}
        with ZipFile(root) as archive, archive.open("BGL.log") as stream:
            for line in stream:
                fields = line.split(None, 9)
                if fields[2] not in daily:
                    daily[fields[2]] = Counter()
                day = daily[fields[2]]
                if fields[severity_index(fields)] in (b"ERROR", b"FATAL"):
                    day["selected"] += 1
                    day["tagged"] += fields[0] != b"-"
        measured = [day for day in daily.values() if day["selected"]]
        selected = sum(day["selected"] for day in measured)
        tagged = sum(day["tagged"] for day in measured)
        untagged = {date.decode(): day["selected"] - day["tagged"] for date, day in daily.items()}
        peak = max(untagged.values())
        busiest = sorted(date for date, count in untagged.items() if count == peak)
        ordered = sorted(untagged, key=lambda date: (-untagged[date], date))
        cumulative = 0
        dates_for_half = 0
        while 2 * cumulative < selected - tagged:
            cumulative += untagged[ordered[dates_for_half]]
            dates_for_half += 1
        print(json.dumps({"recordedDates": len(daily), "datesWithSelections": len(measured),
                          "selected": selected, "taggedAmongSelected": tagged,
                          "untaggedAmongSelected": selected - tagged,
                          "peakUntagged": peak, "peakUntaggedDates": busiest,
                          "minimumDatesForHalfOfUntagged": dates_for_half,
                          "datesCoveringHalf": [{"date": date, "untagged": untagged[date],
                                                 "tagged": daily[date.encode()]["tagged"]}
                                                for date in ordered[:dates_for_half]],
                          "untaggedOnZeroPrecisionDates": sum(day["selected"] for day in measured if not day["tagged"]),
                          "pooledPrecision": tagged / selected,
                          "meanDailyPrecision": sum(day["tagged"] / day["selected"] for day in measured) / len(measured),
                          "datesWithNoTaggedSelections": sum(day["tagged"] == 0 for day in measured),
                          "datesWithOnlyTaggedSelections": sum(day["tagged"] == day["selected"] for day in measured)}))
        raise SystemExit(0)
    levels = {b"INFO", b"WARNING", b"SEVERE", b"ERROR", b"FATAL", b"FAILURE"}
    counts = Counter()
    with ZipFile(root) as archive, archive.open("BGL.log") as stream:
        for line in stream:
            fields = line.split(None, 9)
            level = fields[severity_index(fields)]
            counts[level if level in levels else b"unknown", fields[0] != b"-"] += 1
    print("level non_alert alert")
    for level in sorted({level for level, alert in counts}):
        print(level.decode(), counts[level, False], counts[level, True])
    raise SystemExit(0)


if args.bgl_alerts:
    directory = root / "BGL"
    with (directory / "BGL_2k.log_structured.csv").open(encoding="utf8", newline="") as stream:
        records = list(csv.DictReader(stream))
    raw = (directory / "BGL_2k.log").read_bytes().splitlines()
    if len(records) != 2000 or len(raw) != len(records):
        raise ValueError("Expected 2,000 paired BGL records")
    counts = Counter()
    for number, (record, line) in enumerate(zip(records, raw), 1):
        fields = line.split(None, 9)
        if (int(record["LineId"]), record["Label"].encode(), record["Level"].encode()) != (number, fields[0], fields[8]):
            raise ValueError(f"BGL label mismatch at row {number}")
        counts[record["Level"], record["Label"] != "-"] += 1
    print("level non_alert alert")
    for level in sorted({level for level, alert in counts}):
        print(level, counts[level, False], counts[level, True])
    raise SystemExit(0)


def token_counts(streams):
    rows = encoded_lengths(streams)
    return [sum(original for original, _, _ in rows), sum(out + err for _, out, err in rows)]


def measure_batches(rows, expected):
    captured = labeled = visible = 0
    labeled_texts = visible_texts = 0
    verified = hidden = lookup_bytes = verified_stream_bytes = 0
    repeated_text_batches = ambiguous_error_rows = same_text_pairs = 0
    ambiguous_with_neighbors = Counter()
    original_bytes = replacement_bytes = 0
    streams = []
    with TemporaryDirectory() as workspace:
        for start in range(0, len(rows), 250):
            batch = rows[start:start + 250]
            stderr = "\n".join(batch) + "\n"
            event = {"hook_event_name": "PostToolUse", "tool_name": "Bash", "cwd": workspace,
                     "tool_response": {"stdout": "", "stderr": stderr}}
            output = subprocess.check_output(
                ["node", "bin/capture-output.mjs"], input=json.dumps(event).encode(),
                env={**os.environ, "MINIONS_CAPTURE_ROOT": workspace})
            if not output.strip():
                if len(stderr.encode()) >= 16384:
                    raise ValueError("Expected capture at or above the 16 KiB threshold")
                continue
            result = json.loads(output)["hookSpecificOutput"]["updatedToolOutput"]
            original_bytes += len(stderr.encode())
            replacement_bytes += sum(len(result[key].encode()) for key in ("stdout", "stderr"))
            if args.tokens:
                streams.append((stderr, result["stdout"], result["stderr"]))
            captured += 1
            errors = {row for row, severe in zip(batch, expected[start:start + 250]) if severe}
            labeled += bool(errors)
            shown = errors.intersection(result["stderr"].split("\n"))
            visible += bool(shown)
            labeled_texts += len(errors)
            visible_texts += len(shown)
            if args.verify_cited_lines and errors:
                # Simulate an exact citation using the source labels. Prefer text absent from the receipt.
                positions = [i for i, severe in enumerate(expected[start:start + len(batch)]) if severe]
                # A verbatim quote could refer to any identical line in this capture.
                frequencies = Counter(batch)
                ambiguous_error_rows += sum(frequencies[batch[i]] > 1 for i in positions)
                repeated_text_batches += any(frequencies[batch[i]] > 1 for i in positions)
                for radius in (1, 2, 3):
                    padded = [None] * radius + batch + [None] * radius
                    windows = [tuple(padded[i:i + 2 * radius + 1]) for i in range(len(batch))]
                    window_counts = Counter(windows)
                    ambiguous_with_neighbors[radius] += sum(window_counts[windows[i]] > 1 for i in positions)
                severe_counts = Counter(batch[i] for i in positions)
                same_text_pairs += sum(n * (n - 1) // 2 for n in severe_counts.values())
                index = next((i for i in positions if batch[i] not in shown), positions[0])
                saved = re.match(r'^\[saved to ([^\n]+)\]\n', result["stderr"])
                if not saved:
                    raise ValueError("Missing stderr capture path")
                capture_id = Path(saved[1]).stem
                reply = subprocess.check_output(["node", "bin/free-sidekick.mjs", "captures", "line", capture_id,
                                                 "stderr", str(index + 1), "--workspace", workspace])
                if json.loads(reply) != {"line": index + 1, "text": batch[index]}:
                    raise ValueError("Numbered capture lookup disagrees with the original batch")
                verified += 1
                hidden += batch[index] not in shown
                lookup_bytes += len(reply)
                verified_stream_bytes += len(stderr.encode())
        report = json.loads(subprocess.check_output(
            ["node", "bin/free-sidekick.mjs", "usage", "--workspace", workspace, "--since", "all", "--json-period"],
            env={**os.environ, "SIDEKICK_MEMORY": str(Path(workspace) / "empty-history.ndjson")}))
        measured = report["periods"]["all"]["measured"]
        observed = (captured, original_bytes, replacement_bytes, original_bytes - replacement_bytes)
        keys = ("captures", "captureOriginalBytes", "captureReplacementBytes", "captureBytesRemoved")
        if observed != tuple(measured[key] for key in keys):
            raise ValueError(f"Dashboard disagrees with hook output: expected {dict(zip(keys, observed))}")
    counts = [captured, labeled, visible, original_bytes, replacement_bytes]
    if args.tokens:
        counts.extend(token_counts(streams))
        counts.append(report["periods"]["all"]["estimated"]["parentInputTokensEquivalent"])
    counts.extend([labeled_texts, visible_texts])
    if args.verify_cited_lines:
        counts.extend([verified, hidden, lookup_bytes, verified_stream_bytes, repeated_text_batches,
                       ambiguous_error_rows, same_text_pairs])
        counts.extend(ambiguous_with_neighbors[r] for r in (1, 2, 3))
    return counts

detector = """
import {firstSevereLine} from './bin/capture-output.mjs';
import {readFileSync} from 'node:fs';
const rows=JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(rows.map(line=>Boolean(firstSevereLine(line+'\\n')))));
"""
samples = ['Apache', 'BGL', 'Hadoop', 'Zookeeper']
if args.event_severity:
    report = []
    for sample in samples:
        source = root / sample / f"{sample}_2k.log_structured.csv"
        groups = {}
        with source.open(encoding="utf-8-sig", newline="") as stream:
            for number, row in enumerate(csv.DictReader(stream), 1):
                if int(row["LineId"]) != number:
                    parser.error(f"{sample}: expected ordered consecutive LineIds")
                groups.setdefault(row["EventId"], []).append((number, row["Level"].strip().upper()))
        if sum(map(len, groups.values())) != 2000:
            parser.error(f"{sample}: expected 2,000 rows")
        selected = 0
        mixed = []
        for event, records in groups.items():
            severe = [line for line, level in records if level in {"ERROR", "FATAL"}]
            if not severe:
                continue
            selected += 1
            others = [(line, level) for line, level in records if level not in {"ERROR", "FATAL"}]
            if others:
                first_line, first_level = others[0]
                mixed.append({"event": event, "firstSelected": severe[0], "firstOther": first_line,
                              "firstOtherLevel": first_level, "otherRows": len(others),
                              "beforeFirstSelected": sum(line < severe[0] for line, _ in others)})
        report.append({"dataset": sample, "selectedEventIds": selected, "mixed": mixed})
    print(json.dumps(report, indent=2))
    raise SystemExit(0)

if args.stderr_receipts:
    print("sample earlier_rows labeled_earlier matched_earlier first_line last_line omitted")
elif args.batches:
    header = "sample batches captured captured_with_error visible_error original_bytes replacement_bytes"
    if args.tokens:
        header += " original_tokens replacement_tokens dashboard_estimate"
    header += " batch_distinct_labeled_texts batch_distinct_visible_texts"
    if args.verify_cited_lines:
        header += " verified previously_hidden lookup_stdout_bytes verified_stream_bytes repeated_text_batches ambiguous_error_rows identical_error_pairs"
        header += " ambiguous_radius_1 ambiguous_radius_2 ambiguous_radius_3"
    print(header)
else:
    print("sample rows labeled matched other_matches")
for sample in samples:
    source = root / sample / f'{sample}_2k.log_structured.csv'
    with source.open(encoding='utf-8-sig', newline='') as stream:
        records = list(csv.DictReader(stream))
    if [int(row['LineId']) for row in records] != list(range(1, 2001)):
        raise ValueError(f'{sample}: expected 2,000 consecutive LineIds')
    raw = source.with_name(source.name.removesuffix('_structured.csv')).read_bytes().decode('utf-8', errors='replace').split('\n')
    rows = [raw[int(r['LineId'])-1].rstrip('\r') for r in records]
    labels = [r['Level'].strip().upper() for r in records]
    expected = [level in {'ERROR','FATAL'} for level in labels]
    if args.stderr_receipts:
        probe = """
import {stderrExcerpt,tail} from './bin/capture-output.mjs';
import {readFileSync} from 'node:fs';
const text=JSON.parse(readFileSync(0,'utf8')).join('\\n')+'\\n';
const ending=tail(text);
const count=text.slice(0,text.length-ending.length).split('\\n').length-1;
console.log(JSON.stringify({count, receipt:stderrExcerpt(text,'sample.stderr'),ending}));
"""
        command = ['node', '--input-type=module', '-e']
        data = json.dumps(rows).encode()
        observed = json.loads(subprocess.check_output(command + [probe], input=data))
        count = observed['count']
        found = json.loads(subprocess.check_output(command + [detector], input=data))
        matches = [i + 1 for i, hit in enumerate(found[:count]) if hit]
        excerpt = '[saved to sample.stderr]\n'
        if matches:
            def diagnostic(n):
                return f'--- earlier stderr line {n} ---\n{rows[n-1]}\n'
            excerpt += diagnostic(matches[0])
            if len(matches) > 2:
                excerpt += f'--- omitted matching stderr lines: {len(matches)-2} ---\n'
            if len(matches) > 1:
                excerpt += diagnostic(matches[-1])
        if observed['receipt'] != excerpt + '--- stderr tail ---\n' + observed['ending']:
            raise ValueError(f'{sample}: receipt differs from the per-record replay')
        print(sample, count, sum(expected[:count]), len(matches), matches[0] if matches else '-',
              matches[-1] if matches else '-', max(0,len(matches)-2))
        continue
    if args.batches:
        print(sample, len(rows) // 250, *measure_batches(rows, expected))
        continue
    found = json.loads(subprocess.check_output(['node','--input-type=module','-e',detector],input=json.dumps(rows).encode()))
    print(sample,len(rows),sum(expected),sum(x and y for x,y in zip(expected,found)),sum(y and not x for x,y in zip(expected,found)))


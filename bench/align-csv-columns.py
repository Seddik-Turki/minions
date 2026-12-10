"""Align two headerless CSV probes by exact cell text; the first cell identifies the reference row."""
import argparse
import csv
import json
import sys
from collections import Counter, defaultdict


def probe_records(stream, width=None):
    seen = set()
    reader = csv.reader(stream, strict=True)
    for record in reader:
        if len(record) < 2 or not record[0]:
            raise ValueError(f"Expected a row ID and at least one value at line {reader.line_num}")
        row_id, *values = record
        if row_id in seen:
            raise ValueError(f"Repeated row ID at line {reader.line_num}: {row_id!r}")
        if width is None:
            width = len(values)
        if len(values) != width:
            raise ValueError(f"Inconsistent column count at line {reader.line_num}")
        seen.add(row_id)
        yield row_id, values
    if not seen:
        raise ValueError("Expected at least one reference row")


def read_probe(stream):
    return dict(probe_records(stream))


def column_groups(rows, ordered_ids):
    groups = defaultdict(list)
    for position, signature in enumerate(zip(*(rows[key] for key in ordered_ids), strict=True), 1):
        groups[signature].append(position)
    return groups


def align(reference, received):
    if reference.keys() != received.keys():
        raise ValueError("Reference and received row IDs differ")
    left = column_groups(reference, reference)
    right = column_groups(received, reference)
    if left.keys() != right.keys() or any(len(cols) != len(right[key]) for key, cols in left.items()):
        raise ValueError("No column permutation matches every supplied row")
    mapping = [None] * len(next(iter(received.values())))
    ambiguous = []
    for signature, columns in left.items():
        positions = right[signature]
        if len(columns) == 1:
            mapping[positions[0]-1] = columns[0]
        else:
            ambiguous.append({"received": positions, "reference": columns})
    return {"rows": len(reference), "receivedToReference": mapping, "ambiguousGroups": ambiguous}


def select_next(reference, report, stream, *, infer_last=False):
    """Maximize newly distinguished pairs, using file order to break ties."""
    best = best_values = None
    width = len(report["receivedToReference"])
    for row_id, values in probe_records(stream, width):
        if row_id in reference:
            if reference[row_id] != values:
                raise ValueError(f"Candidate disagrees with existing reference row {row_id!r}")
            continue
        separated = 0
        positions = []
        for group in report["ambiguousGroups"]:
            columns = group["reference"]
            sizes = Counter(values[i-1] for i in columns)
            if len(sizes) > 1:
                separated += (len(columns)**2 - sum(n*n for n in sizes.values())) // 2
                slots = group["received"]
                positions.extend(slots[:-1] if infer_last else slots)
        if separated and (best is None or separated > best["separatedPairs"]):
            best = {"rowId": row_id, "receivedPositions": sorted(positions), "separatedPairs": separated}
            best_values = values
    return best, best_values


def plan_next(reference, report, stream):
    return select_next(reference, report, stream)[0]


def apply_reply(reference, received, report, plan, values, stream):
    if plan is None:
        raise ValueError("No follow-up row was selected")
    wanted = plan["receivedPositions"]
    row_id = plan["rowId"]
    records = probe_records(stream, len(wanted))
    reply_id, answers = next(records)
    if reply_id != row_id or next(records, None) is not None:
        raise ValueError(f"Expected exactly one reply for row {row_id!r}")

    # Resolved positions and constant groups need no worker lookup.
    row = [values[col-1] if col is not None else None for col in report["receivedToReference"]]
    for pos, answer in zip(wanted, answers, strict=True):
        row[pos-1] = answer
    for group in report["ambiguousGroups"]:
        slots = group["received"]
        missing = [pos for pos in slots if row[pos-1] is None]
        if not missing:
            continue
        remaining = Counter(values[col-1] for col in group["reference"])
        remaining.subtract(row[pos-1] for pos in slots if row[pos-1] is not None)
        if min(remaining.values()) < 0 or len(+remaining) != 1:
            raise ValueError("Reply values do not fit the selected column group")
        inferred = next(iter(+remaining))
        for pos in missing:
            row[pos-1] = inferred
    return align({**reference, row_id: values}, {**received, row_id: row})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference")
    parser.add_argument("received")
    parser.add_argument("--plan-next", metavar="CANDIDATES", help="Choose a discriminating row from reference-order CSV")
    parser.add_argument("--reply", metavar="CSV", help="Apply the selected row's values in requested position order")
    parser.add_argument("--infer-last", action="store_true",
                        help="Infer the last value in each split group assuming a fixed column permutation")
    args = parser.parse_args()
    if args.infer_last and args.plan_next is None:
        parser.error("--infer-last requires --plan-next")
    if args.reply is not None and args.plan_next is None:
        parser.error("--reply requires --plan-next")
    try:
        with open(args.reference, encoding="utf-8-sig", newline="") as first:
            reference = read_probe(first)
        with open(args.received, encoding="utf-8-sig", newline="") as second:
            received = read_probe(second)
        report = align(reference, received)
        if args.plan_next is not None:
            with open(args.plan_next, encoding="utf-8-sig", newline="") as candidates:
                plan, values = select_next(reference, report, candidates, infer_last=args.infer_last)
            if args.reply is None:
                report["nextProbe"] = plan
            else:
                with open(args.reply, encoding="utf-8-sig", newline="") as reply:
                    report = apply_reply(reference, received, report, plan, values, reply)
        print(json.dumps(report, separators=(",", ":")))
    except (ValueError, OSError, csv.Error) as error:
        sys.exit(str(error))

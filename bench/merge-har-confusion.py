"""Encode or merge disjoint six-class sensor confusion packets in activity ID order 1 through 6."""
import argparse
import json
from pathlib import Path
import re


CELLS = [(i, j) for i in range(6) for j in range(6) if i != j]


def encode(worker, matrix):
    if not isinstance(worker, str) or not worker.strip():
        raise ValueError("expected a nonblank worker ID")
    if not isinstance(matrix, list) or len(matrix) != 6:
        raise ValueError("expected a six-by-six confusion matrix")
    for i, row in enumerate(matrix, 1):
        if not isinstance(row, list) or len(row) != 6 or any(type(n) is not int or n < 0 for n in row):
            raise ValueError(f"activity {i}: expected six nonnegative integer counts")
    bits = 0
    counts = []
    for k, (i, j) in enumerate(CELLS):
        if matrix[i][j]:
            bits |= 1 << k
            counts.append(matrix[i][j])
    return [worker, list(map(sum, matrix)), f"{bits:08x}", counts]


def decode(packet):
    if not isinstance(packet, list) or len(packet) != 4:
        raise ValueError("expected [worker, totals, mask, counts]")
    worker, totals, mask, counts = packet
    if not isinstance(worker, str) or not worker.strip():
        raise ValueError("expected a nonblank worker ID")
    if not isinstance(totals, list) or len(totals) != 6 or any(type(n) is not int or n < 0 for n in totals):
        raise ValueError("expected six nonnegative integer class totals")
    if not isinstance(mask, str) or not re.fullmatch(r"[0-3][0-9a-fA-F]{7}", mask):
        raise ValueError("expected an eight-digit hexadecimal mask with only the 30 error bits settable")
    bits = int(mask, 16)
    if not isinstance(counts, list) or len(counts) != bits.bit_count():
        raise ValueError("expected one count per set mask bit")
    if any(type(n) is not int or n <= 0 for n in counts):
        raise ValueError("expected positive integer error counts")
    matrix = [[0] * 6 for _ in totals]
    positions = [cell for k, cell in enumerate(CELLS) if bits & (1 << k)]
    for (i, j), n in zip(positions, counts, strict=True):
        matrix[i][j] = n
    for i, total in enumerate(totals):
        correct = total - sum(matrix[i])
        if correct < 0:
            raise ValueError(f"errors exceed the total for activity {i + 1}")
        matrix[i][i] = correct
    return worker, matrix


def parse_expected_totals(rows):
    totals = {}
    for worker, *values in rows:
        if not worker.strip() or worker in totals:
            raise ValueError("expected worker IDs must be nonblank and distinct")
        if len(values) != 6 or any(not re.fullmatch(r"[0-9]+", value) for value in values):
            raise ValueError(f"{worker}: expected six nonnegative integer class totals")
        totals[worker] = list(map(int, values))
    return totals


def merge(lines, expected_workers=None, *, expected_totals=None):
    if expected_totals is not None:
        if expected_workers is not None:
            raise ValueError("use one expected roster")
        expected_workers = list(expected_totals)
    seen = set()
    pooled = [[0] * 6 for _ in range(6)]
    for number, line in enumerate(lines, 1):
        try:
            worker, matrix = decode(json.loads(line))
            if worker in seen:
                raise ValueError(f"duplicate worker ID {worker!r}")
            if expected_totals is not None and worker in expected_totals:
                actual = list(map(sum, matrix))
                if actual != expected_totals[worker]:
                    raise ValueError(f"{worker}: expected class totals {expected_totals[worker]}, got {actual}")
        except ValueError as exc:
            raise ValueError(f"line {number}: {exc}") from exc
        seen.add(worker)
        for dest, row in zip(pooled, matrix, strict=True):
            for i, n in enumerate(row):
                dest[i] += n
    if expected_workers is not None:
        roster = set(expected_workers)
        if len(roster) != len(expected_workers) or any(not worker.strip() for worker in roster):
            raise ValueError("expected worker IDs must be nonblank and distinct")
        if seen != roster:
            raise ValueError(f"worker roster mismatch: missing {sorted(roster - seen)!r}, "
                             f"unexpected {sorted(seen - roster)!r}")
    if not seen:
        raise ValueError("no worker packets")
    return {"workers": len(seen), "observations": sum(map(sum, pooled)), "matrix": pooled}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="JSONL packets, or a JSON matrix with --encode; rows actual, columns predicted")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--expect-worker", action="append", metavar="ID",
                      help="require exactly this roster; repeat once per assigned worker")
    mode.add_argument("--expect-totals", nargs=7, action="append", metavar=("ID", "N1", "N2", "N3", "N4", "N5", "N6"),
                      help="require this worker and its actual counts in activity ID order; repeat for every worker")
    mode.add_argument("--encode", metavar="WORKER", help="encode one six-by-six JSON matrix as a compact worker packet")
    args = parser.parse_args()
    try:
        with args.path.open(encoding="utf-8-sig") as stream:
            if args.encode is None:
                totals = parse_expected_totals(args.expect_totals) if args.expect_totals else None
                print(json.dumps(merge(stream, args.expect_worker, expected_totals=totals)))
            else:
                print(json.dumps(encode(args.encode, json.load(stream)), separators=(",", ":")))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Could not process {args.path}: {exc}\n")

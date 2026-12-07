"""Check whether a strict ranking can satisfy the supplied winner/loser rows."""
import argparse
import csv
from graphlib import CycleError, TopologicalSorter
import json
from pathlib import Path
import sys


def check(path, winner, loser):
    if winner == loser:
        raise ValueError("winner and loser columns must differ")
    graph = TopologicalSorter()
    first_line = {}
    comparisons = 0
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        for name in (winner, loser):
            if header.count(name) != 1:
                raise ValueError(f"expected exactly one header named {name!r}")
        left, right = header.index(winner), header.index(loser)
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"line {reader.line_num}: expected {len(header)} fields")
            a, b = row[left], row[right]
            if not a.strip() or not b.strip():
                raise ValueError(f"line {reader.line_num}: empty competitor name")
            comparisons += 1
            if (a, b) not in first_line:
                first_line[a, b] = reader.line_num
                graph.add(b, a)
    result = {"comparisons": comparisons, "distinctEdges": len(first_line)}
    try:
        order = list(graph.static_order())
    except CycleError as error:
        cycle = error.args[1]
        evidence = [{"winner": a, "loser": b, "line": first_line[a, b]}
                    for a, b in zip(cycle, cycle[1:])]
        return {**result, "consistent": False, "cycle": evidence}
    result.update(consistent=True, order=order, uniqueOrder=True)
    # A path between adjacent names in a valid order cannot have an intermediate node.
    for a, b in zip(order, order[1:]):
        if (a, b) not in first_line:
            result.update(uniqueOrder=False, swappableNeighbors=[a, b])
            break
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--winner", default="winner")
    parser.add_argument("--loser", default="loser")
    args = parser.parse_args()
    try:
        result = check(args.csv, args.winner, args.loser)
    except (OSError, ValueError, csv.Error) as error:
        print(f"Could not check rankings: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0 if result["consistent"] else 3


if __name__ == "__main__":
    sys.exit(main())

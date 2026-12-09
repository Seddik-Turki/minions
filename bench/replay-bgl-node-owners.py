"""Replay distinct-node tag rankings with disjoint worker ownership."""
import argparse
import hashlib
import json
import zipfile
from collections import Counter, defaultdict

PIN = "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"


def replay(source, workers):
    nodes = defaultdict(dict)
    day_loads = defaultdict(Counter)
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, node, _ = line.split(None, 4)
            month = date[:7]
            if tag == b"-" or node in (b"-", b"NULL") or not b"2005.07" <= month <= b"2005.12":
                continue
            nodes[month].setdefault(node, Counter())[tag] += 1
            day_loads[month][(int(date[-2:]) - 1) % workers] += 1

    results = []
    for month, roster in sorted(nodes.items()):
        local = [Counter() for _ in range(workers)]
        loads = [0] * workers
        for node, counts in roster.items():
            index = int.from_bytes(hashlib.sha256(node).digest(), "big") % workers
            loads[index] += sum(counts.values())
            local[index].update(counts.keys())
        # Only the count per tag crosses the worker boundary.
        total = Counter()
        for counts in local:
            total.update(counts)
        peak = max(total.values())
        results.append({
            "month": month.decode(), "taggedRows": sum(loads), "nodeOwnedRows": loads,
            "dateOwnedRows": [day_loads[month][i] for i in range(workers)],
            "workerTagCounts": sum(map(len, local)), "distinctNodesPerLeader": peak,
            "leaders": sorted(tag.decode() for tag in total if total[tag] == peak),
        })
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--workers", type=int, choices=range(1, 33), metavar="1..32", default=5)
    args = parser.parse_args()
    with open(args.archive, "rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != PIN:
            raise SystemExit("BGL archive differs from the pinned SHA-256")
        source.seek(0)
        print(json.dumps(replay(source, args.workers), indent=2))


if __name__ == "__main__":
    main()

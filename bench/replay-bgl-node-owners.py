"""Replay distinct-node tag rankings with disjoint worker ownership."""
import argparse
import hashlib
import json
import zipfile
from collections import Counter, defaultdict

PIN = "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"


def node_owner(node, workers):
    return int.from_bytes(hashlib.sha256(node).digest(), "big") % workers


def most_local_owners(sources, roster, balance=False):
    by_node = defaultdict(Counter)
    for sender, pairs in sources.items():
        for node, _ in pairs:
            by_node[node][sender] += 1
    eligible = {}
    for node, counts in by_node.items():
        best = max(counts.values())
        eligible[node] = [sender for sender, count in counts.items() if count == best]
    if not balance:
        return {node: min(senders) for node, senders in eligible.items()}, None
    weights = {node: sum(counts.values()) for node, counts in roster.items()}
    forced = Counter()
    for node, senders in eligible.items():
        if len(senders) == 1:
            forced[senders[0]] += weights[node]
    loads = Counter()
    owners = {}
    for node in sorted(roster, key=lambda n: (len(eligible[n]), -weights[n], n)):
        owner = min(eligible[node], key=lambda sender: (loads[sender], sender))
        owners[node] = owner
        loads[owner] += weights[node]
    return owners, max(forced.values(), default=0)


def transfer_counts(sources, expected_counts, owners):
    received = [set() for _ in expected_counts]
    raw_remote = remote_pairs = 0
    for sender, pairs in sources.items():
        for (node, tag), occurrences in pairs.items():
            destination = owners[node]
            if destination != sender:
                raw_remote += occurrences
                remote_pairs += 1
            received[destination].add((node, tag))
    for pairs, expected in zip(received, expected_counts, strict=True):
        assert Counter(tag for node, tag in pairs) == expected
    return {"remoteRows": raw_remote, "remoteDistinctPairs": remote_pairs}


def replay(source, workers, measure_transfers=False, owner_rule="hash"):
    nodes = defaultdict(dict)
    day_loads = defaultdict(Counter)
    sources = defaultdict(lambda: defaultdict(Counter))
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, node, _ = line.split(None, 4)
            month = date[:7]
            if tag == b"-" or node in (b"-", b"NULL") or not b"2005.07" <= month <= b"2005.12":
                continue
            nodes[month].setdefault(node, Counter())[tag] += 1
            sender = (int(date[-2:]) - 1) % workers
            day_loads[month][sender] += 1
            if measure_transfers or owner_rule != "hash":
                sources[month][sender][node, tag] += 1

    results = []
    for month, roster in sorted(nodes.items()):
        local = [Counter() for _ in range(workers)]
        loads = [0] * workers
        forced_peak = None
        if owner_rule != "hash":
            owners, forced_peak = most_local_owners(sources[month], roster, owner_rule == "balanced-local-pairs")
        else:
            owners = {node: node_owner(node, workers) for node in roster}
        for node, counts in roster.items():
            index = owners[node]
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
        if owner_rule != "hash":
            results[-1]["ownerRule"] = owner_rule
        if forced_peak is not None:
            results[-1]["forcedPeakRows"] = forced_peak
        if measure_transfers:
            results[-1]["transfers"] = transfer_counts(sources[month], local, owners)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--workers", type=int, choices=range(1, 33), metavar="1..32", default=5)
    parser.add_argument("--transfers", action="store_true",
                        help="measure remote rows and distinct node/tag pairs from cyclic date shards")
    parser.add_argument("--owner-rule", choices=("hash", "most-local-pairs", "balanced-local-pairs"), default="hash",
                        help="assign nodes by hash or minimize remote distinct pairs, optionally balancing tied owners by row load")
    args = parser.parse_args()
    with open(args.archive, "rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != PIN:
            raise SystemExit("BGL archive differs from the pinned SHA-256")
        source.seek(0)
        print(json.dumps(replay(source, args.workers, args.transfers, args.owner_rule), indent=2))


if __name__ == "__main__":
    main()

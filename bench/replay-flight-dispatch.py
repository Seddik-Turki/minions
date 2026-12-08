"""Replay monthly worker dispatch on the pinned nycflights13 export."""
import argparse
import csv
import hashlib
import itertools
import json
import subprocess
from collections import defaultdict
from pathlib import Path

PIN = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
INSTRUCTION = ("For each [day,destination] in this request, check the complete local flight table "
               "for the specified airport, year and month. Return [zero-based request index, "
               "first matching source row ID] for each key with a recorded arrival delay. "
               "Zero is a recorded delay. Omit a key only after checking all its rows.\n")

TOKENIZER = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const [instruction, packets, limit] = JSON.parse(fs.readFileSync(0, 'utf8'));
let requests = 0, replies = 0, withInstructions = 0;
let overLimit = 0, peak = null;
for (const [request, reply] of packets) {
  requests += enc.encode(request).length;
  const responseTokens = enc.encode(reply).length;
  replies += responseTokens;
  const inputTokens = enc.encode(instruction + request).length;
  const exchangeTokens = inputTokens + responseTokens;
  withInstructions += exchangeTokens;
  if (limit !== null) {
    if (exchangeTokens > limit) overLimit++;
    if (!peak || exchangeTokens > peak.exchangeTokens) {
      const [airport, year, month, keys] = JSON.parse(request);
      peak = {airport, year, month, keys: keys.length, inputTokens, responseTokens, exchangeTokens};
    }
  }
}
const totals = {requests, replies, withInstructions};
if (limit !== null) totals.exchangeBudget = {limit, overLimit, peak};
console.log(JSON.stringify(totals));
"""


def compact(value):
    return json.dumps(value, separators=(",", ":")) + "\n"


def replay(path, max_exchange_tokens=None, max_tickets=None):
    with path.open("rb") as stream:
        if hashlib.sha256(stream.read()).hexdigest() != PIN:
            raise ValueError("Expected the pinned nycflights13 flights.csv")

    candidates = set()
    witnesses = {airport: {} for airport in ("EWR", "JFK", "LGA")}
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            key = (row["month"], row["day"], row["dest"])
            if row["arr_delay"] == "":
                candidates.add(key)
            else:
                witnesses[row["origin"]].setdefault(key, int(row["rownames"]))

    orders = list(itertools.permutations(witnesses))
    january = {k for k in candidates if k[0] == "1"}

    def cost(keys, order):
        pending = set(keys)
        checks = 0
        for airport in order:
            checks += len(pending)
            pending.difference_update(witnesses[airport].keys() & pending)
        return checks

    global_order = min(orders, key=lambda o: (cost(january, o), o))
    priority = [global_order] + [o for o in orders if o != global_order]
    by_dest = defaultdict(set)
    for key in january:
        by_dest[key[2]].add(key)
    policy = {dest: min(priority, key=lambda o: cost(keys, o)) for dest, keys in by_dest.items()}
    results = {}
    for name in ("global", "byDestination"):
        packets = []
        checks = 0
        gaps = 0
        for month in range(2, 13):
            keys = {k for k in candidates if int(k[0]) == month}
            pending = keys.copy()
            for step in range(3):
                batches = defaultdict(list)
                for k in sorted(pending):
                    order = policy.get(k[2], global_order) if name == "byDestination" else global_order
                    batches[order[step]].append(k)
                for airport, airport_keys in batches.items():
                    width = max_tickets or len(airport_keys)
                    for start in range(0, len(airport_keys), width):
                        batch = airport_keys[start:start + width]
                        request = [airport, 2013, month, [[int(k[1]), k[2]] for k in batch]]
                        reply = [[i, witnesses[airport][k]] for i, k in enumerate(batch) if k in witnesses[airport]]
                        packets.append([compact(request), compact(reply)])
                        checks += len(batch)
                        for index, _ in reply:
                            pending.remove(batch[index])
            if pending != keys.difference(*witnesses.values()):
                raise ValueError("Dispatch verdict differs from complete airport tables")
            gaps += len(pending)
        run = subprocess.run(["node", "-e", TOKENIZER], input=json.dumps([INSTRUCTION, packets, max_exchange_tokens]),
                             text=True, stdout=subprocess.PIPE, check=True)
        results[name] = dict(assignments=len(packets), lookups=checks, gaps=gaps, tokens=json.loads(run.stdout))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--max-exchange-tokens", type=int,
                        help="count assignments whose instruction, request and reply exceed this token budget")
    parser.add_argument("--max-tickets", type=int, help="maximum tickets per worker assignment")
    args = parser.parse_args()
    if args.max_tickets is not None and args.max_tickets < 1:
        parser.error("--max-tickets must be positive")
    if args.max_exchange_tokens is not None and not 0 <= args.max_exchange_tokens <= 2**53 - 1:
        parser.error("--max-exchange-tokens must be a nonnegative JavaScript safe integer")
    try:
        print(json.dumps(replay(args.csv, args.max_exchange_tokens, args.max_tickets), indent=2))
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Replay failed: {exc}\n")

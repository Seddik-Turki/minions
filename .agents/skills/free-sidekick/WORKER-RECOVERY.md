# Reassigning work after a worker goes offline

Use this guide when each case belongs to one worker and the coordinator must redistribute unfinished cases after losing that worker. The replay uses aircraft IDs as cases and flight rows as units of work.

- **Only the roster is available.** Rendezvous hashing ranks the workers for each case. If the owner disappears, hand that case to the next worker in its ranking. Every surviving owner keeps its cases.
- **The coordinator has per-case estimates.** Freeze surviving assignments, count the estimated load already on each survivor, then place displaced cases from heaviest to lightest on the least-loaded survivor. In 88 monthly outages, previous-month counts lowered the busiest survivor's actual row count in 85 cases compared with the next hash choice. They increased it in three.
- **A worker reply has a hard size limit.** Give each block a month and starting position in a shared ordered roster. The recipient can request a missing block and restore replies in any order. With 256 aircraft per compressed block, the largest of 142 reply bodies cost 181 tokens with o200k_base. Reserve additional space for any tool or message framing.

Workload choice matters. In the Blue Gene/L log replay, using the previous month's counts beat the next hash choice in 40 of 40 tagged-row outages and 21 of 40 all-row outages. Counting nodes alone beat previous-month counts in 24 of the 40 all-row outages. Reproduce both workloads with `python bench/replay-bgl-recovery.py BGL.zip` from the package.

Before switching rules after one outage replay, score that choice on a later month. In the BGL all-row workload, the previous month's winning rule gave the lowest peak in only 3 of 32 subsequent outages. Add `--previous-winner` to the BGL replay to inspect the decisions.

## Finding a global leader from partial counts

Assign disjoint shards of the same snapshot. Ask each worker for its shard ID, its top tags with exact counts, and the largest count among omitted tags (zero if complete). Settle local ties in alphabetical order. A tag can win globally without appearing in any worker's top slot. For example, one shard reports A with 3 and another reports B with 3. If each omitted C with 2, C wins with 4.

For each reported tag, sum its reported counts for a lower bound. For an upper bound, add the omission bound from each shard that omitted it. A completely unseen tag can reach the sum of all omission bounds. Certify a sole winner only when its lower bound strictly exceeds every rival's upper bound, including the unseen bound. Then ask only the workers that omitted the winner with a positive bound for its count. When the bounds overlap, request the omitted counts and keep every tag tied for first in the reconstructed totals.

If a worker times out, its independently known total row count gives an upper bound on any missing tag count. Keep the result unresolved when the surviving evidence cannot settle it. Recovering the winner's identity can still leave its exact count unknown.

Replay this with `python bench/replay-bgl-tag-leaders.py BGL.zip --workers-per-month 5 --round-robin --top-tags 2 --resolve-ambiguous`. On six months of Blue Gene/L logs, two tags per worker gave six exact winners and counts in 872 message-body tokens. One tag cost 1,146 because August needed a larger follow-up.

## Run the study

Read the Python source through the MCP resource `sidekick://replays/aircraft-recovery.py` or use `bench/replay-aircraft-recovery.py` from the package. Save the pinned CSV locally as `flights.csv`. The replay verifies its SHA-256 before producing any results. [Pinned nycflights13 export](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv)

| Command from the package root | Result |
| --- | --- |
| `python bench/replay-aircraft-recovery.py flights.csv` | Compare three assignment policies across eight single-worker outages. |
| `python bench/replay-aircraft-recovery.py flights.csv --prior-month` | Compare forecast and actual peak row loads across 88 outages. |
| `python bench/replay-aircraft-recovery.py flights.csv --history-packets` | Export the eleven monthly workload histories for the token counters in `BENCHMARK.md`. |

These simulations measure assigned rows and serialized reply bodies. Worker speed, provider billing and elapsed recovery time require a live comparison.

"""Audit top-N population reports against the versioned Natural Earth place table."""
import hashlib
import json
import sqlite3
import sys
from collections import Counter
from itertools import accumulate
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b":
    sys.exit("Expected Natural Earth v5.1.2 ne_10m_populated_places.geojson")
places = [f["properties"] for f in json.loads(raw)["features"]]
rows = [(p["NE_ID"], p["POP_MAX"]) for p in places if p["POP_MAX"] > 0]
assert len({ident for ident, _ in rows}) == len(rows)
counts = Counter(pop for _, pop in rows)
scores = sorted(counts, reverse=True)
ends = list(accumulate(counts[s] for s in scores))
db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE places (id INTEGER PRIMARY KEY, pop INTEGER)")
db.executemany("INSERT INTO places VALUES (?,?)", rows)
ordered = db.execute("""SELECT id, pop,
    ROW_NUMBER() OVER (ORDER BY pop DESC, id),
    RANK() OVER (ORDER BY pop DESC),
    DENSE_RANK() OVER (ORDER BY pop DESC)
    FROM places ORDER BY pop DESC, id""").fetchall()
tied = []
for pos, (ident, pop, exact, rank, dense) in enumerate(ordered, start=1):
    assert pos == exact and scores[dense - 1] == pop
    assert rank == ends[dense - 1] - counts[pop] + 1
    if pos < ends[dense - 1]:
        tied.append(pos)
print("Eligible", len(rows), "excluded nonpositive", len(places) - len(rows),
      "distinct population values", len(scores), "cutoffs splitting ties", len(tied))
print("First 1000 cutoffs splitting ties", sum(pos <= 1000 for pos in tied))
for n in [10, 100, 500, 1000, tied[0]]:
    _, pop, _, _, dense = ordered[n-1]
    print("N", n, "cutoff population", pop, "exact rows", n,
          "rows including boundary ties", ends[dense-1], "rows in first N score groups", ends[n-1])
# Execute the worker's ranking rule and its tie-breaking counterexample.
def top_ids(order):
    return [row[0] for row in db.execute(f"""
        SELECT id FROM (SELECT id, RANK() OVER (ORDER BY {order}) AS rnk FROM places)
        WHERE rnk <= 1000 ORDER BY id""")]

with_ties = top_ids("pop DESC")
unique_ranks = top_ids("pop DESC, id")
cutoff = ordered[999][1]
assert with_ties == sorted(ident for ident, pop in rows if pop >= cutoff)
assert unique_ranks == sorted(row[0] for row in ordered[:1000])
print("RANK by pop / by pop and id:", len(with_ties), len(unique_ranks))
db.close()

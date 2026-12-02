"""Measure point-key collisions after half-even decimal export rounding."""
import hashlib
import json
import sys
import sqlite3
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_EVEN
from itertools import combinations
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b":
    sys.exit("Expected Natural Earth v5.1.2 ne_10m_populated_places.geojson")
points = {}
for feature in json.loads(raw, parse_float=Decimal, parse_int=Decimal)["features"]:
    geometry = feature["geometry"]
    assert geometry["type"] == "Point" and len(geometry["coordinates"]) == 2
    place_id = int(feature["properties"]["NE_ID"])
    assert place_id not in points
    points[place_id] = tuple(geometry["coordinates"])

for digits in [None, 5, 4, 3, 2, 1, 0]:
    groups = defaultdict(list)
    step = Decimal(1).scaleb(-digits) if digits is not None else None
    for place_id, point in points.items():
        if step is not None:
            point = tuple(value.quantize(step, rounding=ROUND_HALF_EVEN) for value in point)
        groups[point].append(place_id)
    pairs = {pair for ids in groups.values() for pair in combinations(sorted(ids), 2)}
    if digits is None:
        baseline = pairs
    print("decimals", digits, "keys", len(groups), "colliding groups", sum(len(ids) > 1 for ids in groups.values()),
          "pairs", len(pairs), "new pairs", len(pairs - baseline))
    if digits == 1 and pairs - baseline:
        for place_id in min(pairs - baseline):
            print("example", place_id, *points[place_id])

    if digits == 1:
        # Integer tenths avoid introducing another rounding policy in SQLite.
        rows = [(ident, int(x * 10), int(y * 10)) for (x, y), ids in groups.items() for ident in ids]
        for insert in ["INSERT", "INSERT OR IGNORE"]:
            with sqlite3.connect(":memory:") as db:
                db.execute("CREATE TABLE places (id INTEGER, x INTEGER, y INTEGER, UNIQUE(x,y))")
                try:
                    with db:
                        db.executemany(insert + " INTO places VALUES (?, ?, ?)", rows)
                    outcome = "committed"
                except sqlite3.IntegrityError:
                    outcome = "rolled back"
                print(insert, outcome, "rows", db.execute("SELECT count(*) FROM places").fetchone()[0])

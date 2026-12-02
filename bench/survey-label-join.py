"""Compare place-level sums after filtering on multilingual child rows."""
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b":
    sys.exit("Expected Natural Earth v5.1.2 ne_10m_populated_places.geojson")
places = [feature["properties"] for feature in json.loads(raw)["features"]]
db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE places (id INTEGER PRIMARY KEY, pop INTEGER)")
db.execute("CREATE TABLE labels (place_id INTEGER, lang TEXT, name TEXT, PRIMARY KEY(place_id,lang))")
expected = {}
for place in places:
    ident, pop = place["NE_ID"], place["POP_MAX"]
    if pop <= 0:
        continue
    db.execute("INSERT INTO places VALUES (?, ?)", (ident, pop))
    labels = [(ident, key, name) for key, name in place.items()
              if key.startswith("NAME_") and isinstance(name, str) and name.strip()]
    db.executemany("INSERT INTO labels VALUES (?, ?, ?)", labels)
    if any(name.startswith("San ") for _, _, name in labels):
        expected[ident] = pop

joined = """FROM places p JOIN labels l ON l.place_id=p.id WHERE substr(l.name,1,4)='San '"""
matches, distinct_ids, inflated, distinct_values = db.execute(
    "SELECT count(*), count(DISTINCT p.id), sum(p.pop), sum(DISTINCT p.pop) " + joined).fetchone()
selected = dict(db.execute("""SELECT id, pop FROM places p WHERE EXISTS
    (SELECT 1 FROM labels l WHERE l.place_id=p.id AND substr(l.name,1,4)='San ')"""))
assert selected == expected
grouped = db.execute("SELECT sum(pop) FROM (SELECT DISTINCT p.id,p.pop " + joined + ")").fetchone()[0]
assert grouped == sum(expected.values()) and distinct_ids == len(expected)
print("Eligible places", db.execute("SELECT count(*) FROM places").fetchone()[0],
      "eligible labels", db.execute("SELECT count(*) FROM labels").fetchone()[0])
print("Matching labels", matches, "matching IDs", distinct_ids, "distinct scores", len(set(expected.values())))
print("Joined sum", inflated, "distinct-value sum", distinct_values, "place-level sum", grouped)
# Replay the two worker predicates with the same schema and aggregate.
def worker_totals(connection):
    totals = []
    for predicate in ["l.name LIKE 'San %'", "l.name GLOB 'San *'"]:
        query = f"""SELECT COALESCE(SUM(p.pop), 0) FROM places p WHERE p.pop > 0
                    AND EXISTS (SELECT 1 FROM labels l WHERE l.place_id=p.id AND {predicate})"""
        totals.append(connection.execute(query).fetchone()[0])
    return totals


full = worker_totals(db)
assert full[1] == sum(expected.values())
print("Published corpus LIKE/GLOB", full)
db.execute("DELETE FROM labels")
db.execute("DELETE FROM places")
assert worker_totals(db) == [0, 0]
db.executemany("INSERT INTO places VALUES (?,?)", [(1,10), (2,10), (3,9), (4,-3), (5,100)])
db.executemany("INSERT INTO labels VALUES (?,?,?)", [
    (1,"a","San A"), (1,"b","San B"), (2,"a","San C"),
    (3,"a","san D"), (4,"a","San E"), (5,"a","Santa")
])
fixture = worker_totals(db)
assert fixture == [29, 20]
print("Case-sensitive fixture LIKE/GLOB", fixture)
db.close()

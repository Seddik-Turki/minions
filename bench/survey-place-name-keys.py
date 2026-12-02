"""Audit multilingual place-name indexes with Natural Earth 5.1.2 and Python 3.12."""
import hashlib
import json
import sqlite3
import sys
import unicodedata
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b":
    sys.exit("Expected Natural Earth v5.1.2 ne_10m_populated_places.geojson")
if unicodedata.unidata_version != "15.0.0":
    sys.exit("Use Python with Unicode 15.0.0")
places = [feature["properties"] for feature in json.loads(raw)["features"]]
assert len({place["NE_ID"] for place in places}) == len(places)
# Compare a last-write-wins import in both source orders using raw property values.
for fields in [("NAME",), ("ADM0_A3", "NAME"), ("ADM0_A3", "ADM1NAME", "NAME")]:
    keyed = [(tuple(p[field] for field in fields), p["NE_ID"]) for p in places]
    forward, reverse = dict(keyed), dict(reversed(keyed))
    conflicts = [key for key in forward if forward[key] != reverse[key]]
    print(fields, "keys", len(forward), "records lost", len(places) - len(forward),
          "order-dependent winners", len(conflicts))
    if len(fields) == 3:
        for key in conflicts:
            print("Repeated tuple", key, "source IDs", [ident for k, ident in keyed if k == key])

# Replay the same snapshot twice, preserving JSON null as SQL NULL.
source = [(p["NE_ID"], p["ADM0_A3"], p["ADM1NAME"], p["NAME"]) for p in places]
source_ids = Counter(row[0] for row in source)
null_region_ids = {ident for ident, _, region, _ in source if region is None}
for key in ("country, region, name", "id"):
    db = sqlite3.connect(":memory:")
    db.execute(f"CREATE TABLE places (id INTEGER NOT NULL, country TEXT, region TEXT, name TEXT, UNIQUE ({key}))")
    for attempt in (1, 2):
        db.executemany(f"""INSERT INTO places VALUES (?, ?, ?, ?)
            ON CONFLICT ({key}) DO UPDATE SET id=excluded.id, country=excluded.country,
            region=excluded.region, name=excluded.name""", source)
        imported = Counter(ident for ident, in db.execute("SELECT id FROM places"))
        missing = source_ids - imported
        extra = imported - source_ids
        print("SQLite key", key, "pass", attempt, "rows", imported.total(),
              "missing IDs", sorted(missing), "extra copies", extra.total())
        if key == "id":
            assert imported == source_ids
        else:
            assert set(missing) == {1159139819}
            assert extra == (Counter(null_region_ids) if attempt == 2 else Counter())
    db.close()

names = [(place["NE_ID"], field, name) for place in places for field, name in place.items()
         if field.startswith("NAME_") and isinstance(name, str) and name.strip()]
print("places", len(places), "language fields", len({field for _, field, _ in names}), "labels", len(names))
nfc = lambda value: unicodedata.normalize("NFC", value)
for scoped in (True, False):
    for policy, key in [("lower", str.lower), ("fold", str.casefold), ("NFC after fold", lambda s: nfc(s.casefold()))]:
        groups = defaultdict(set)
        changed = 0
        for ident, field, name in names:
            normalized = key(name)
            changed += normalized != name.lower()
            groups[(field if scoped else "", normalized)].add(ident)
        scoped_pairs = {(field, pair) for (field, _), ids in groups.items()
                        for pair in combinations(sorted(ids), 2)}
        pairs = {pair for _, pair in scoped_pairs}
        if policy == "lower":
            baseline = pairs
            baseline_scoped = scoped_pairs
        print("language scoped", scoped, policy, "changed labels", changed, "ambiguous keys",
              sum(len(ids) > 1 for ids in groups.values()), "distinct place pairs", len(pairs),
              "new pairs", len(pairs - baseline), "lost pairs", len(baseline - pairs),
              "new pairs within scope", sorted(scoped_pairs - baseline_scoped),
              "lost pairs within scope", sorted(baseline_scoped - scoped_pairs))

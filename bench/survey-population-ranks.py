"""Audit top-N population reports against the versioned Natural Earth place table."""
import argparse
from decimal import Decimal
import hashlib
import json
import sqlite3
import sys
from collections import Counter, defaultdict
from itertools import accumulate
from pathlib import Path
from tempfile import TemporaryDirectory

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("fixture", type=Path)
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--viewport", action="store_true", help="compute a bounding box for a local GeoJSON collection of points")
mode.add_argument("--longitude-spans", action="store_true", help="compare linear and shortest circular spans of place longitudes by ADM0_A3")
mode.add_argument("--ambiguous-rows", choices=["name", "country", "region"],
                  help="Emit JSON Lines for records sharing a name, name-country, or name-country-region key")
mode.add_argument("--dedup-chunks", type=int, metavar="ROWS", help="Audit keep-first summaries of population-ordered chunks by exact name")
mode.add_argument("--dedup-order", action="store_true", help="Compare keeping the first or last source record for each place key")
mode.add_argument("--place", help="Return matching NAME records as JSON (exact, case-sensitive)")
parser.add_argument("--country", help="Restrict the lookup by ADM0_A3")
parser.add_argument("--region", help="Restrict the lookup by ADM1NAME")
args = parser.parse_args()
if args.place is None and (args.country is not None or args.region is not None):
    parser.error("--country and --region require --place")

def viewport(points):
    if not points:
        return None
    values = sorted({lon for lon, lat in points})
    west, east = values[0], values[-1]
    linear = east - west
    circular = linear
    if len(values) > 1:
        # The best crossing box omits the largest interior gap. Sum its two
        # dateline-side segments to avoid subtracting a near-full turn from 360.
        left, right = max(zip(values, values[1:]), key=lambda gap: gap[1] - gap[0])
        crossing = (180 - right) + (left + 180)
        if crossing < linear:
            west, east = right, left
            circular = crossing
    latitudes = [lat for lon, lat in points]
    return {"linearDegrees": float(linear), "shortestArcDegrees": float(circular),
            "bbox": list(map(float, [west, min(latitudes), east, max(latitudes)]))}


def point_positions(document):
    if not isinstance(document, dict) or document.get("type") != "FeatureCollection" or not isinstance(document.get("features"), list):
        raise ValueError("expected a GeoJSON FeatureCollection with a features array")
    positions = []
    for index, feature in enumerate(document["features"]):
        geometry = feature.get("geometry") if isinstance(feature, dict) and feature.get("type") == "Feature" else None
        if not isinstance(geometry, dict) or geometry.get("type") != "Point":
            raise ValueError(f"feature {index}: expected a Point geometry")
        coords = geometry.get("coordinates")
        if not isinstance(coords, list) or len(coords) < 2 or any(
            type(v) not in (int, Decimal) or not Decimal(v).is_finite() for v in coords
        ):
            raise ValueError(f"feature {index}: expected finite numeric coordinates")
        lon, lat = coords[:2]
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError(f"feature {index}: longitude or latitude out of range")
        positions.append((lon, lat))
    return positions


try:
    raw = args.fixture.read_bytes()
except OSError as error:
    parser.error(str(error))
if args.viewport:
    try:
        positions = point_positions(json.loads(raw, parse_float=Decimal))
    except (ValueError, UnicodeError) as error:
        parser.error(str(error))
    print(json.dumps({"points": len(positions), "viewport": viewport(positions)}))
    sys.exit(0)
if hashlib.sha256(raw).hexdigest() != "9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b":
    sys.exit("Expected Natural Earth v5.1.2 ne_10m_populated_places.geojson")
if args.longitude_spans:
    groups = defaultdict(list)
    for feature in json.loads(raw, parse_float=Decimal)["features"]:
        assert feature["geometry"]["type"] == "Point"
        groups[feature["properties"]["ADM0_A3"]].append(feature["geometry"]["coordinates"])
    changed = []
    for code, points in sorted(groups.items()):
        bounds = viewport(points)
        if bounds["shortestArcDegrees"] < bounds["linearDegrees"]:
            changed.append({"code": code, "places": len(points), **bounds})
    print(json.dumps({"places": sum(map(len, groups.values())), "groups": len(groups), "shorterAcrossDateline": changed}))
    sys.exit(0)

places = [f["properties"] for f in json.loads(raw)["features"]]
if args.ambiguous_rows:
    key_fields = {"name": ("NAME",), "country": ("NAME", "ADM0_A3"),
                  "region": ("NAME", "ADM0_A3", "ADM1NAME")}[args.ambiguous_rows]
    keys = [tuple(place[field] for field in key_fields) for place in places]
    frequencies = Counter(keys)
    for index, (key, place) in enumerate(zip(keys, places)):
        if frequencies[key] > 1:
            row = {"featureIndex": index, **{f: place[f] for f in ("NE_ID", "NAME", "ADM0_A3", "ADM1NAME", "POP_MAX")}}
            sys.stdout.buffer.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
    sys.exit(0)

if args.dedup_chunks is not None:
    if args.dedup_chunks < 1:
        parser.error("--dedup-chunks requires a positive row count")
    ordered = sorted(places, key=lambda p: (-p["POP_MAX"], p["NE_ID"]))
    expected, chunks = {}, []
    for position, place in enumerate(ordered):
        if position % args.dedup_chunks == 0:
            chunks.append({})
        key = place["NAME"]
        record = (position, place["NE_ID"])
        expected.setdefault(key, record)
        chunks[-1].setdefault(key, record)
    earliest, arrival_first = {}, {}
    for chunk in reversed(chunks):
        for key, record in chunk.items():
            if key not in earliest or record[0] < earliest[key][0]:
                earliest[key] = record
            arrival_first.setdefault(key, record)
    assert earliest == expected
    print(json.dumps({"rows": len(ordered), "chunkSize": args.dedup_chunks, "chunks": len(chunks),
                      "returnedRows": sum(map(len, chunks)), "globalKeys": len(expected),
                      "reverseArrivalWrongIds": sum(arrival_first[k][1] != v[1] for k, v in expected.items())}))
    sys.exit(0)

if args.dedup_order:
    results = []
    population_order = sorted(places, key=lambda p: (-p["POP_MAX"], p["NE_ID"]))
    id_order = sorted(places, key=lambda p: p["NE_ID"])
    for fields in [("NAME",), ("NAME", "ADM0_A3"), ("NAME", "ADM0_A3", "ADM1NAME")]:
        first, last = {}, {}
        for place in places:
            key = tuple(place[field] for field in fields)
            first.setdefault(key, place)
            last[key] = place
        lowest_id, largest_population = {}, {}
        for place in id_order:
            lowest_id.setdefault(tuple(place[field] for field in fields), place["NE_ID"])
        for place in population_order:
            largest_population.setdefault(tuple(place[field] for field in fields), place["NE_ID"])
        changed = [key for key in first if first[key]["NE_ID"] != last[key]["NE_ID"]]
        results.append({"keyFields": fields, "retained": len(first), "dropped": len(places) - len(first),
                        "changedRecordIds": len(changed),
                        "archiveFirstDiffersFromLowestId": sum(first[k]["NE_ID"] != lowest_id[k] for k in first),
                        "populationFirstDiffersFromLowestId": sum(largest_population[k] != lowest_id[k] for k in first),
                        "changedPopulationValues": sum(first[k]["POP_MAX"] != last[k]["POP_MAX"] for k in changed)})
    print(json.dumps(results, indent=2))
    sys.exit(0)

if args.place is not None:
    filters = {"NAME": args.place}
    if args.country is not None:
        filters["ADM0_A3"] = args.country
    if args.region is not None:
        filters["ADM1NAME"] = args.region
    hits = [(index, place) for index, place in enumerate(places)
            if all(place[field] == value for field, value in filters.items())]
    matches = [{field: place[field] for field in ("NE_ID", "NAME", "ADM0_A3", "ADM1NAME")}
               for _, place in sorted(hits, key=lambda hit: hit[1]["NE_ID"])]
    report = {"filters": filters, "count": len(matches), "matches": matches}
    if len(hits) > 1:
        report["archiveOrder"] = {
            policy: {"featureIndex": index, "NE_ID": place["NE_ID"], "POP_MAX": place["POP_MAX"]}
            for policy, (index, place) in (("keepFirst", hits[0]), ("keepLast", hits[-1]))
        }
    print(json.dumps(report))
    sys.exit(0)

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
# Walk the same immutable table under the same total order with two cursor shapes.
def pages(connection, page_size, include_id):
    where = ""
    params = ()
    previous_end = None
    while True:
        batch = connection.execute("SELECT id, pop FROM places " + where +
                           " ORDER BY pop DESC, id ASC LIMIT ?", (*params, page_size)).fetchall()
        if not batch:
            return
        first_id, first_pop = batch[0]
        last_id, last_pop = batch[-1]
        # Negate the descending score so normal tuple order matches the SQL order.
        first_key = (-first_pop, first_id) if include_id else (-first_pop,)
        if previous_end is not None and first_key <= previous_end:
            raise AssertionError(f"Cursor failed to advance: previous={previous_end}, next={first_key}")
        previous_end = (-last_pop, last_id) if include_id else (-last_pop,)
        yield [ident for ident, _ in batch]
        if include_id:
            where = "WHERE pop < ? OR (pop = ? AND id > ?)"
            params = (last_pop, last_pop, last_id)
        else:
            where = "WHERE pop < ?"
            params = (last_pop,)


db.execute("CREATE INDEX by_score ON places(pop DESC, id ASC)")
expected = [ident for ident, _, _, _, _ in ordered]
for size in [10, 50, 100, 500, 1000]:
    partial = [ident for page in pages(db, size, False) for ident in page]
    complete = [ident for page in pages(db, size, True) for ident in page]
    assert complete == expected
    returned = set(partial)
    assert partial == [ident for ident in expected if ident in returned]
    print("Page size", size, "score-only missing", len(expected) - len(partial),
          "score-and-ID missing", len(expected) - len(complete))

# Two real connections, one committed update between the first and second reads.
db.commit()
with TemporaryDirectory() as folder:
    for snapshot in [False, True]:
        filename = Path(folder) / f"places-{snapshot}.sqlite"
        reader = sqlite3.connect(filename)
        writer = sqlite3.connect(filename)
        try:
            db.backup(writer)
            assert writer.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
            if snapshot:
                reader.execute("BEGIN")
            sequence = pages(reader, 100, True)
            first_page = next(sequence)
            assert first_page == expected[:100]
            demoted, promoted = expected[0], expected[100]
            with writer:
                writer.executemany("UPDATE places SET pop=? WHERE id=?",
                                   [(1, demoted), (scores[0] + 1, promoted)])
            result = first_page + [ident for page in sequence for ident in page]
            counts_seen = Counter(result)
            duplicates = {ident for ident, count in counts_seen.items() if count > 1}
            missing = set(expected) - counts_seen.keys()
            assert len(result) == len(expected)
            if snapshot:
                assert result == expected
            else:
                assert duplicates == {demoted} and missing == {promoted}
            print("Single read transaction", snapshot, "rows", len(result),
                  "duplicates", sorted(duplicates), "missing", sorted(missing))
        finally:
            reader.close()
            writer.close()


# Compare the largest listed place with the capital flag in each ADM0_A3 group.
# Keep every tied winner and distinguish missing flags from observed disagreement.


groups = defaultdict(list)
group_rows = []
for place in places:
    if place["POP_MAX"] <= 0:
        continue
    code, ident = place["ADM0_A3"], place["NE_ID"]
    groups[code].append(place)
    group_rows.append((code, ident, place["POP_MAX"], place["ADM0CAP"]))

db.execute("CREATE TABLE capital_check (code TEXT, id INTEGER, pop INTEGER, capital INTEGER)")
db.executemany("INSERT INTO capital_check VALUES (?,?,?,?)", group_rows)
ranked_ids = defaultdict(set)
for code, ident in db.execute("""
    SELECT code, id FROM (
        SELECT code, id, RANK() OVER (PARTITION BY code ORDER BY pop DESC) AS position
        FROM capital_check
    ) WHERE position = 1
"""):
    ranked_ids[code].add(ident)

outcomes = Counter()
for code, members in sorted(groups.items()):
    maximum = max(p["POP_MAX"] for p in members)
    winners = [p for p in members if p["POP_MAX"] == maximum]
    assert ranked_ids[code] == {p["NE_ID"] for p in winners}
    capitals = [p for p in members if p["ADM0CAP"] == 1]
    outcome = ("no flagged capital" if not capitals else
               "winner includes flagged capital" if any(p["ADM0CAP"] == 1 for p in winners)
               else "winner excludes flagged capital")
    outcomes[outcome] += 1
    if code == "AUS":
        evidence = {label: [(p["NE_ID"], p["NAME"], p["POP_MAX"]) for p in records]
                    for label, records in [("winners", winners), ("flagged", capitals)]}
        print("AUS evidence", json.dumps(evidence, ensure_ascii=True))
print("Capital check by ADM0_A3", dict(sorted(outcomes.items())))
# Audit exact place-name lookups over the whole fixture, including unranked places.
db.execute("CREATE TABLE gazetteer (id INTEGER PRIMARY KEY, name TEXT, country TEXT, region TEXT)")
db.executemany("INSERT INTO gazetteer VALUES (?,?,?,?)",
               [(p["NE_ID"], p["NAME"], p["ADM0_A3"], p["ADM1NAME"]) for p in places])
for fields in [("NAME",), ("NAME", "ADM0_A3"), ("NAME", "ADM0_A3", "ADM1NAME")]:
    counts = Counter(tuple(p[field] for field in fields) for p in places)
    ambiguous = [n for n in counts.values() if n > 1]
    sql_fields = ", ".join(("name", "country", "region")[:len(fields)])
    sql_counts = db.execute(f"""
        SELECT COUNT(*), COALESCE(SUM(n), 0) FROM
        (SELECT COUNT(*) AS n FROM gazetteer GROUP BY {sql_fields} HAVING COUNT(*) > 1)
    """).fetchone()
    assert sql_counts == (len(ambiguous), sum(ambiguous))
    print("Ambiguous exact keys", fields, "groups", len(ambiguous), "records", sum(ambiguous))
    if len(fields) == 3:
        for key, count in counts.items():
            if count > 1:
                ids = sorted(p["NE_ID"] for p in places if tuple(p[field] for field in fields) == key)
                print("Unresolved regional key", key, "candidate IDs", ids)
print("Springfield candidates", db.execute(
    "SELECT id, country, region FROM gazetteer WHERE name = ? ORDER BY id",
    ("Springfield",)).fetchall())
db.close()

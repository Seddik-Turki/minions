"""Verify distinct-row bounds from a complete per-constraint violation histogram."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
from itertools import product
import json
from pathlib import Path
import sqlite3


def survey():
    db = sqlite3.connect(":memory:")
    db.executescript("""
        PRAGMA foreign_keys = OFF;
        CREATE TABLE person(id INTEGER PRIMARY KEY);
        INSERT INTO person VALUES (1);
        CREATE TABLE ticket(id INTEGER PRIMARY KEY, owner REFERENCES person,
                            reviewer REFERENCES person, author REFERENCES person) WITHOUT ROWID;
    """)
    observed = defaultdict(set)
    states = 0
    for masks in product(range(8), repeat=4):
        db.execute("DELETE FROM ticket")
        rows = [(i, *(2 if mask & bit else 1 for bit in (1, 2, 4)))
                for i, mask in enumerate(masks)]
        db.executemany("INSERT INTO ticket VALUES (?, ?, ?, ?)", rows)
        counts = [0, 0, 0]
        for constraint, count in db.execute("""
            SELECT fkid, count(*) FROM pragma_foreign_key_check('ticket') GROUP BY fkid
        """):
            counts[constraint] = count
        affected, = db.execute("""
            SELECT count(*) FROM ticket WHERE owner = 2 OR reviewer = 2 OR author = 2
        """).fetchone()
        observed[tuple(counts)].add(affected)
        states += 1
    db.close()
    for counts, impacts in observed.items():
        assert impacts == set(range(max(counts), min(4, sum(counts)) + 1)), (counts, impacts)
    assert states == 4096 and len(observed) == 125
    return {"states": states, "distinctHistograms": len(observed),
            "exactImpactKnown": sum(len(impacts) == 1 for impacts in observed.values()),
            "possibleImpactForCounts222": sorted(observed[2, 2, 2])}


def table_report(path, table):
    uri = path.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        if not any(row[:3] == ("main", table, "table") for row in db.execute("PRAGMA main.table_list")):
            raise ValueError("expected the exact name of an ordinary table in the main database")
        identifier = '"' + table.replace('"', '""') + '"'
        size, = db.execute(f"SELECT count(*) FROM main.{identifier}").fetchone()
        counts = Counter()
        row_ids = set()
        missing_row_id = False
        for _, row_id, _, constraint in db.execute(f"PRAGMA main.foreign_key_check({identifier})"):
            counts[constraint] += 1
            if row_id is None:
                missing_row_id = True
            else:
                row_ids.add(row_id)
    violations = sum(counts.values())
    if missing_row_id:
        minimum, maximum = max(counts.values()), min(size, violations)
    else:
        minimum = maximum = len(row_ids)
    return {"tableRows": size, "violations": violations,
            "byFailedConstraint": [{"id": key, "count": counts[key]} for key in sorted(counts)],
            "distinctAffectedRows": {"minimum": minimum, "maximum": maximum}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, help="existing SQLite database to scan read-only")
    parser.add_argument("--table", help="exact child table name (main schema)")
    args = parser.parse_args()
    if (args.database is None) != (args.table is None):
        parser.error("--database and --table must be supplied together")
    try:
        result = table_report(args.database, args.table) if args.database is not None else survey()
    except (sqlite3.Error, OSError, ValueError) as error:
        parser.exit(1, f"Could not produce an impact report: {error}\n")
    print(json.dumps(result, indent=2))

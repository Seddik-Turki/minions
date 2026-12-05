"""Verify distinct-row bounds from a complete per-constraint violation histogram."""
from collections import defaultdict
from itertools import product
import json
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


if __name__ == "__main__":
    print(json.dumps(survey(), indent=2))

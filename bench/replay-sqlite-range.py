"""Compare two equivalent date predicates on a fixed-width ISO date corpus."""
import datetime
import sqlite3


def run(db, predicate, parameters):
    sql = "SELECT stamp, id FROM events WHERE " + predicate + " ORDER BY stamp, id"
    plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + sql, parameters)]
    steps = 0
    def progress():
        nonlocal steps
        steps += 1
        return 0
    db.set_progress_handler(progress, 1)
    try:
        rows = list(db.execute(sql, parameters))
    finally:
        db.set_progress_handler(None, 0)
    return rows, plan, steps


def replay():
    db = sqlite3.connect(":memory:", cached_statements=0)
    try:
        db.execute("CREATE TABLE events(id INTEGER PRIMARY KEY, stamp TEXT NOT NULL, payload TEXT)")
        start = datetime.date(2024, 1, 1)
        db.executemany("INSERT INTO events VALUES (?, ?, ?)",
                       ((i, (start + datetime.timedelta(days=i % 366)).isoformat(), "x" * 64)
                        for i in range(36600)))
        db.execute("CREATE INDEX by_stamp ON events(stamp)")
        db.execute("ANALYZE")
        scan = run(db, "substr(stamp, 1, 7) = ?", ("2024-02",))
        seek = run(db, "stamp >= ? AND stamp < ?", ("2024-02-01", "2024-03-01"))
        expected = sorted(((start + datetime.timedelta(days=i % 366)).isoformat(), i)
                          for i in range(36600) if 31 <= i % 366 < 60)
        assert scan[0] == seek[0] == expected
        for name, (rows, plan, steps) in [("prefix", scan), ("range", seek)]:
            print(sqlite3.sqlite_version, name, plan, len(rows), "rows;", steps, "progress callbacks")

        # Import two month-only values. Equal row counts can hide exchanged records.
        db.executemany("INSERT INTO events(id, stamp) VALUES (?, ?)",
                       [(36600, "2024-02"), (36601, "2024-03")])
        prefix = "substr(stamp, 1, 7) = ?"
        reference, _, _ = run(db, prefix, ("2024-02",))
        day_range, _, _ = run(db, "stamp >= ? AND stamp < ?", ("2024-02-01", "2024-03-01"))
        assert len(reference) == len(day_range) == 2901
        assert set(reference) - set(day_range) == {("2024-02", 36600)}
        assert set(day_range) - set(reference) == {("2024-03", 36601)}
        month_range = run(db, "stamp >= ? AND stamp < ?", ("2024-02", "2024-03"))
        db.execute("CREATE INDEX by_prefix_stamp ON events(substr(stamp, 1, 7), stamp)")
        db.execute("ANALYZE")
        indexed_prefix = run(db, prefix, ("2024-02",))
        print("day-range mismatch: omitted 36600 and included 36601 despite equal counts")
        for name, (rows, plan, steps) in [("month range", month_range), ("indexed prefix", indexed_prefix)]:
            assert rows == reference
            print(sqlite3.sqlite_version, name, plan, len(rows), "rows;", steps, "progress callbacks")
    finally:
        db.close()


if __name__ == "__main__":
    replay()

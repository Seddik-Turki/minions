"""Compare retry deduplication keys within one pinned nycflights13 CSV export."""
import argparse
import csv
import hashlib
import sqlite3
from pathlib import Path


def replay(path):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
            raise ValueError("Unexpected flights.csv digest")
    fields = ("rownames", "year", "month", "day", "carrier", "flight", "origin", "dest", "sched_dep_time")
    db = sqlite3.connect(":memory:")
    db.execute("create table flights (" + ", ".join(fields) + ")")
    with path.open(encoding="utf-8", newline="") as stream:
        db.executemany("insert into flights values (?,?,?,?,?,?,?,?,?)",
                       (tuple(row[key] for key in fields) for row in csv.DictReader(stream)))
    # Deliver the two inclusive ranges in source order, with 1,000 rows in both.
    db.execute("""create view delivered as
                  select * from flights where cast(rownames as integer) <= 101000
                  union all
                  select * from flights where cast(rownames as integer) >= 100001""")
    for table in ("flights", "delivered"):
        print(table, "rows", db.execute("select count(*) from " + table).fetchone()[0])
        for key in ("year,month,day,carrier,flight",
                    "year,month,day,carrier,flight,origin,dest,sched_dep_time", "rownames"):
            query = f"select count(*) from (select {key} from {table} group by {key})"
            print(key, db.execute(query).fetchone()[0])
    db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    replay(parser.parse_args().flights)

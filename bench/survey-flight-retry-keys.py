"""Compare retry deduplication keys within one pinned nycflights13 CSV export."""
import argparse
import csv
import hashlib
import heapq
import sqlite3
from pathlib import Path


def report_retry_sample(db):
    def ranked_ids(first, last):
        for (row_id,) in db.execute("select cast(rownames as integer) from flights "
                                    "where cast(rownames as integer) between ? and ?", (first, last)):
            priority = hashlib.sha256(f"minions-flight-sample-v1/{row_id}".encode()).digest()
            yield priority, row_id

    size = 600
    reference = heapq.nsmallest(size, ranked_ids(1, 336776))
    left = heapq.nsmallest(size, ranked_ids(1, 101000))
    right = heapq.nsmallest(size, ranked_ids(100001, 336776))
    for label, candidates in (("overlap", left + right), ("retry", left + right + left)):
        naive = heapq.nsmallest(size, candidates)
        merged = heapq.nsmallest(size, set(candidates))
        assert merged == reference
        print(f"Sample {label}: {len(set(naive))} distinct IDs before deduplication, "
              f"{len(merged)} after deduplicating candidates before selection")
    shards = (left, right)
    for page_size in (16, 32, 64, 128):
        offsets = [0, 0]
        seen = set()
        pending = [0, 1]
        rounds = 0
        while pending:
            rounds += 1
            for i in pending:
                page = shards[i][offsets[i]:offsets[i] + page_size]
                seen.update(page)
                offsets[i] += len(page)
            winners = heapq.nsmallest(size, seen)
            open_shards = [i for i, shard in enumerate(shards) if offsets[i] < len(shard)]
            if len(winners) < size:
                pending = sorted(open_shards, key=lambda i: shards[i][offsets[i]-1])[:1]
            else:
                pending = [i for i in open_shards if shards[i][offsets[i]-1] < winners[-1]]
        assert winners == reference
        print(f"Page size {page_size}: {offsets} candidates, {rounds} rounds")
    ordered_ids = "".join(f"{row_id}\n" for _, row_id in reference)
    print("Ordered sample SHA-256:", hashlib.sha256(ordered_ids.encode()).hexdigest())


def report_service_date_join(db):
    db.execute("""create unique index service_key on flights
                  (printf('%04d-%02d-%02d', year, month, day), origin, carrier, flight)""")
    rows = db.execute("""
        with paired as (
            select case when b.rownames is null then 'unmatched'
                        when a.rownames = b.rownames then 'same row'
                        else 'wrong row' end as pairing,
                   cast(nullif(a.dep_delay, '') as integer) >= 15 as actual_late,
                   cast(nullif(b.dep_delay, '') as integer) >= 15 as joined_late
            from flights a left join flights b
              on substr(a.time_hour, 1, 10) = printf('%04d-%02d-%02d', b.year, b.month, b.day)
             and a.origin = b.origin and a.carrier = b.carrier and a.flight = b.flight
        )
        select pairing, count(*), count(actual_late), count(joined_late),
               sum(coalesce(actual_late, 0)), sum(coalesce(joined_late, 0)),
               count(*) filter (where actual_late = 1 and joined_late = 0),
               count(*) filter (where actual_late = 0 and joined_late = 1)
        from paired group by pairing order by pairing
    """)
    print("Pairing | flights | source observed | joined observed | source late | joined late | late to below threshold | below threshold to late")
    for row in rows:
        print(" | ".join(map(str, row)))


def replay(path):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42":
            raise ValueError("Unexpected flights.csv digest")
    fields = ("rownames", "year", "month", "day", "carrier", "flight", "origin", "dest", "sched_dep_time", "time_hour", "dep_delay")
    db = sqlite3.connect(":memory:")
    db.execute("create table flights (" + ", ".join(fields) + ")")
    with path.open(encoding="utf-8", newline="") as stream:
        placeholders = ", ".join("?" for _ in fields)
        db.executemany(f"insert into flights values ({placeholders})",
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
    # rowid starts at one and follows CSV insertion order in the flights table.
    for width in (100, 1000, 10000):
        repeated, visible = db.execute("""
            select count(*), count(case when rows_in_key > chunks then 1 end)
            from (
                select count(*) as rows_in_key, count(distinct ((rowid - 1) / ?)) as chunks
                from flights group by year, month, day, carrier, flight having count(*) > 1
            )
        """, (width,)).fetchone()
        print(f"{width} rows per chunk: {visible} repeated keys visible locally, "
              f"{repeated - visible} visible only across chunks")
        # First exchange one date and row count per chunk/date pair. Only dates
        # seen in multiple chunks can contain a key shared between workers.
        summary_rows, shared_dates, detail_rows = db.execute("""
            with chunk_dates as (
                select year, month, day, (rowid - 1) / ? as chunk, count(*) as n
                from flights group by year, month, day, chunk
            ), dates as (
                select count(*) as chunks, sum(n) as n from chunk_dates
                group by year, month, day
            )
            select sum(chunks), count(case when chunks > 1 then 1 end),
                   sum(case when chunks > 1 then n else 0 end) from dates
        """, (width,)).fetchone()
        print(f"Date screening: {summary_rows} chunk/date counts, "
              f"{shared_dates} shared dates, {detail_rows} source rows to compare")
    # Two projections from this same export have a known one-to-one correspondence.
    # Returning the first lookup row prevents fanout, but can silently select another departure.
    pair_counts = db.execute("""
        with lookup as (
            select year, month, day, carrier, flight, count(*) as matches,
                   min(cast(rownames as integer)) as first_id
            from flights group by year, month, day, carrier, flight
        )
        select sum(matches), count(*), sum(cast(f.rownames as integer) != first_id)
        from flights as f join lookup using (year, month, day, carrier, flight)
    """).fetchone()
    print("Schedule-to-outcome join: all candidate pairs %d, first-match rows %d, "
          "first-match wrong source IDs %d" % pair_counts)
    # Only groups with repeated base keys can still collide after adding a field.
    for field in ("origin", "dest", "sched_dep_time"):
        remaining, = db.execute(f"""
            select coalesce(sum(rows - distinct_values), 0) from (
                select count(*) as rows, count(distinct {field}) as distinct_values
                from flights group by year, month, day, carrier, flight having count(*) > 1
            )
        """).fetchone()
        print(f"Adding {field}: {remaining} source rows still lost by first-match selection")
    # Binary membership for a single carrier, one outcome per source row.
    for carrier in ("HA", "OO", "B6"):
        first, second, shared, total = db.execute("""
            select sum(id <= 101000), sum(id >= 100001),
                   sum(id between 100001 and 101000), count(*)
            from (select cast(rownames as integer) as id from flights where carrier = ?)
        """, (carrier,)).fetchone()
        # From the two counts alone, overlap hits must fit both exclusive regions.
        min_shared = max(0, first - 100000, second - 235776)
        max_shared = min(1000, first, second)
        print(f"{carrier}: batch counts {first} and {second}, "
              f"union bounds {first + second - max_shared}..{first + second - min_shared}, "
              f"shared hits {shared}, actual union {total}")
        assert first + second - shared == total
    report_retry_sample(db)
    report_service_date_join(db)
    db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    replay(parser.parse_args().flights)

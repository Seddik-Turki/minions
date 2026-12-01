"""Audit service-day departure times in a local GTFS Schedule ZIP."""
import argparse
import csv
from hashlib import file_digest
from io import TextIOWrapper
import json
from pathlib import Path
from zipfile import ZipFile


def survey(path):
    before, after = set(), set()
    rows = blank = overnight = early = late = 0
    with ZipFile(path) as archive, archive.open("stop_times.txt") as stream:
        reader = csv.DictReader(TextIOWrapper(stream, encoding="utf-8-sig", newline=""))
        if not {"departure_time", "trip_id"} <= set(reader.fieldnames or []):
            raise ValueError("stop_times.txt needs departure_time and trip_id")
        for row in reader:
            rows += 1
            value = row["departure_time"]
            if not value:
                blank += 1
                continue
            hour, minute, second = map(int, value.split(":"))
            if hour < 0 or not 0 <= minute < 60 or not 0 <= second < 60:
                raise ValueError(f"invalid departure at record {rows}: {value}")
            if hour >= 24:
                overnight += 1
                after.add(row["trip_id"])
            else:
                before.add(row["trip_id"])
            early += hour < 2
            late += 24 <= hour < 26
    with path.open("rb") as source:
        digest = file_digest(source, "sha256").hexdigest()
    return dict(sha256=digest, stopTimeRows=rows, blankDepartures=blank,
                departuresAtOrAfter24=overnight, tripsWithDeparturesAtOrAfter24=len(after),
                tripsWithDeparturesOnBothSidesOf24=len(before & after),
                departuresFrom00To02=early, departuresFrom24To26=late)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    print(json.dumps(survey(parser.parse_args().archive), indent=2))

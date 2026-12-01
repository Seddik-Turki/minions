"""Audit service-day departure times in a local GTFS Schedule ZIP."""
import argparse
import csv
from datetime import date, timedelta
from hashlib import file_digest
from io import TextIOWrapper
import json
from pathlib import Path
from zipfile import ZipFile


def records(archive, name):
    with archive.open(name) as stream, TextIOWrapper(stream, encoding="utf-8-sig", newline="") as text:
        yield from csv.DictReader(text)


def active_services(archive, day):
    stamp = day.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[day.weekday()]
    active = set()
    if "calendar.txt" in archive.namelist():
        for row in records(archive, "calendar.txt"):
            if row["start_date"] <= stamp <= row["end_date"] and row[weekday] == "1":
                active.add(row["service_id"])
    if "calendar_dates.txt" in archive.namelist():
        for row in records(archive, "calendar_dates.txt"):
            if row["date"] == stamp:
                if row["exception_type"] == "1":
                    active.add(row["service_id"])
                elif row["exception_type"] == "2":
                    active.discard(row["service_id"])
                else:
                    raise ValueError(f"unknown calendar exception {row['exception_type']}")
    elif "calendar.txt" not in archive.namelist():
        raise ValueError("date comparison requires a GTFS service calendar")
    return active


def survey(path, day=None):
    before, after = set(), set()
    rows = blank = overnight = early = late = 0
    with ZipFile(path) as archive, archive.open("stop_times.txt") as stream:
        if day:
            previous = active_services(archive, day - timedelta(days=1))
            current = active_services(archive, day)
            services = {r["trip_id"]: r["service_id"] for r in records(archive, "trips.txt")}
            current_count = previous_count = 0
            pickup_types = dict.fromkeys(('0', '1', '2', '3'), 0)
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
            if day and (hour < 2 or 24 <= hour < 26):
                service = services[row["trip_id"]]
                on_current = hour < 2 and service in current
                on_previous = hour >= 24 and service in previous
                current_count += on_current
                previous_count += on_previous
                if on_current or on_previous:
                    pickup = row.get("pickup_type") or "0"
                    if pickup not in pickup_types:
                        raise ValueError(f"unknown pickup_type {pickup} at record {rows}")
                    pickup_types[pickup] += 1
            early += hour < 2
            late += 24 <= hour < 26
    with path.open("rb") as source:
        digest = file_digest(source, "sha256").hexdigest()
    result = dict(sha256=digest, stopTimeRows=rows, blankDepartures=blank,
                departuresAtOrAfter24=overnight, tripsWithDeparturesAtOrAfter24=len(after),
                tripsWithDeparturesOnBothSidesOf24=len(before & after),
                departuresFrom00To02=early, departuresFrom24To26=late)
    if day:
        result["twoServiceDayWindow"] = dict(date=day.isoformat(), currentService00To02=current_count,
                                             previousService24To26=previous_count, pickupTypeCounts=pickup_types)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--date", type=date.fromisoformat, help="Compare active previous-day 24:00–26:00 and same-day 00:00–02:00 stop records")
    args = parser.parse_args()
    print(json.dumps(survey(args.archive, args.date), indent=2))

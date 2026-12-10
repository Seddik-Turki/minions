"""Audit service-day departure times in a local GTFS Schedule ZIP."""
import argparse
import csv
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP, localcontext
from hashlib import file_digest
from io import TextIOWrapper
from itertools import zip_longest
import json
import re
from pathlib import Path
from zipfile import BadZipFile, ZipFile


def records(archive, name, required=(), *, one_of=(), with_lines=False):
    if archive.namelist().count(name) > 1:
        raise ValueError(f"repeated ZIP member {name}")
    with archive.open(name) as stream, TextIOWrapper(stream, encoding="utf-8-sig", newline="") as text:
        if not required and not one_of and not with_lines:
            yield from csv.DictReader(text)
            return
        reader = csv.reader(text, strict=True)
        header = next(reader, [])
        for field in required:
            if field not in header:
                raise ValueError(f"{name} is missing column {field}")
        if one_of and not any(field in header for field in one_of):
            raise ValueError(f"{name} needs a location column: {', '.join(one_of)}")
        if len(set(header)) != len(header):
            raise ValueError(f"{name} has duplicate column names")
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"{name}:{reader.line_num}: row width differs from header")
            record = dict(zip(header, row))
            yield (reader.line_num, record) if with_lines else record


def coordinate(value, bound, field, places=None):
    try:
        number = Decimal(value)
    except InvalidOperation:
        number = None
    if number is None or not number.is_finite() or not -bound <= number <= bound:
        raise ValueError(f"Invalid {field}: {value!r}")
    if places is not None and number.as_tuple().exponent < -places:
        with localcontext() as context:
            context.prec = max(context.prec, places + 4)
            number = number.quantize(Decimal((0, (1,), -places)), rounding=ROUND_HALF_UP)
    return number


def stops_at_coordinates(path, latitude, longitude, places=None):
    point = coordinate(latitude, 90, "latitude", places), coordinate(longitude, 180, "longitude", places)
    stops = []
    with ZipFile(path) as archive:
        for row in records(archive, "stops.txt", ("stop_id", "stop_name", "stop_lat", "stop_lon")):
            if row.get("location_type", "") not in ("", "0") or not row["stop_lat"] or not row["stop_lon"]:
                continue
            position = (coordinate(row["stop_lat"], 90, f"{row['stop_id']} latitude", places),
                        coordinate(row["stop_lon"], 180, f"{row['stop_id']} longitude", places))
            if position == point:
                stops.append({"stopId": row["stop_id"], "stopName": row["stop_name"],
                              "parentStation": row.get("parent_station", ""), "platformCode": row.get("platform_code", "")})
    result = {"latitude": latitude, "longitude": longitude, "stops": sorted(stops, key=lambda stop: stop["stopId"])}
    if places is not None:
        result["coordinateDecimals"] = places
    return result


def declared_coverage(archive, previous, current):
    info = {}
    if "feed_info.txt" in archive.namelist():
        rows = list(records(archive, "feed_info.txt"))
        if len(rows) != 1:
            raise ValueError("feed_info.txt must contain one feed information row")
        info = rows[0]

    bounds = []
    for field in ("feed_start_date", "feed_end_date"):
        value = info.get(field)
        if value:
            try:
                if len(value) != 8 or not value.isascii() or not value.isdecimal():
                    raise ValueError
                value = date.fromisoformat(value)
            except ValueError:
                raise ValueError(f"Invalid {field} in feed_info.txt: {value!r}") from None
        bounds.append(value or None)
    start, end = bounds
    if start and end and start > end:
        raise ValueError("feed_start_date follows feed_end_date")
    status = "undeclared"
    if (start and previous < start) or (end and current > end):
        status = "outside"
    elif start and end:
        status = "covered"
    return dict(status=status, start=start.isoformat() if start else None,
                end=end.isoformat() if end else None)


def active_services(archive, day):
    stamp = day.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[day.weekday()]
    active = set()
    if "calendar.txt" in archive.namelist():
        required = ("service_id", "start_date", "end_date", weekday)
        for row in records(archive, "calendar.txt", required):
            if row["start_date"] <= stamp <= row["end_date"]:
                flag = row[weekday]
                if flag not in ("0", "1"):
                    raise ValueError(f"Invalid {weekday} flag {flag!r} for service {row['service_id']!r} in calendar.txt")
                if flag == "1":
                    active.add(row["service_id"])
    if "calendar_dates.txt" in archive.namelist():
        exceptions = {}
        for row in records(archive, "calendar_dates.txt", ("date", "service_id", "exception_type")):
            if row["date"] != stamp:
                continue
            service, code = row["service_id"], row["exception_type"]
            if code not in ("1", "2"):
                raise ValueError(f"unknown calendar exception {code!r} for service {service!r} on {stamp}")
            if exceptions.setdefault(service, code) != code:
                raise ValueError(f"Conflicting calendar exceptions for service {service!r} on {stamp}")
            if code == "1":
                active.add(service)
            else:
                active.discard(service)
    elif "calendar.txt" not in archive.namelist():
        raise ValueError("date comparison requires a GTFS service calendar")
    return active


def accessibility_visits(archive, active):
    trip_services = {}
    for row in records(archive, "trips.txt", ("trip_id", "service_id")):
        trip = row["trip_id"]
        if not trip:
            raise ValueError("trips.txt: empty trip_id")
        if trip in trip_services:
            raise ValueError(f"trips.txt: duplicate trip_id {trip!r}")
        if not row["service_id"]:
            raise ValueError(f"trips.txt: empty service_id for trip {trip!r}")
        trip_services[trip] = row["service_id"]
    stops = {}
    for r in records(archive, "stops.txt", ("stop_id",)):
        sid = r["stop_id"]
        if not sid or sid in stops:
            raise ValueError(f"empty or duplicate stop_id {sid!r}")
        stops[sid] = r
    visits = defaultdict(Counter)
    locations = ("stop_id", "location_group_id", "location_id")
    for r in records(archive, "stop_times.txt", ("trip_id",), one_of=locations):
        sid = r.get("stop_id")
        trip = r["trip_id"]
        if trip not in trip_services:
            raise ValueError(f"stop_times.txt: unknown trip_id {trip!r}")
        if trip_services[trip] not in active:
            continue
        group, zone = r.get("location_group_id"), r.get("location_id")
        if bool(sid) + bool(group) + bool(zone) != 1:
            raise ValueError(f"stop_times.txt: trip {trip!r} needs exactly one populated location field")
        if not sid or r.get("start_pickup_drop_off_window") or r.get("end_pickup_drop_off_window"):
            continue
        pickup = r.get("pickup_type") or "0"
        if pickup not in ("0", "1", "2", "3"):
            raise ValueError(f"invalid pickup_type {pickup!r}")
        if pickup == "0":
            visits[trip_services[trip]][sid] += 1
    unknown = set()
    for sid in {sid for counts in visits.values() for sid in counts}:
        current = sid
        seen = set()
        while current:
            if current in seen or current not in stops:
                raise ValueError(f"unresolved stop hierarchy for {sid!r} at {current!r}")
            seen.add(current)
            stop = stops[current]
            flag = stop.get("wheelchair_boarding") or "0"
            if flag not in ("0", "1", "2"):
                raise ValueError(f"invalid wheelchair_boarding {flag!r} at {current!r}")
            if flag != "0":
                break
            current = stop.get("parent_station")
        else:
            unknown.add(sid)
    return stops, visits, unknown


def accessibility_calendar(archive, first, last):
    if last < first:
        raise ValueError("end date precedes start date")
    if declared_coverage(archive, first, last)["status"] == "outside":
        raise ValueError("service date outside declared coverage")
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        yield day, active_services(archive, day)


def accessibility_profiles(path, first, last):
    with ZipFile(path) as archive:
        active_by_day = dict(accessibility_calendar(archive, first, last))
        active = set().union(*active_by_day.values())
        _, by_service, unknown = accessibility_visits(archive, active)
    profiles = defaultdict(list)
    for day, services in active_by_day.items():
        counts = Counter()
        for service in services:
            counts.update(by_service.get(service, {}))
        profile = tuple(sorted((sid, n) for sid, n in counts.items() if sid in unknown))
        profiles[profile].append(day.isoformat())
    return [{"serviceDates": days, "stopCounts": profile} for profile, days in profiles.items()]


def accessibility_shortlist(path, day, limit, through=None):
    with ZipFile(path) as archive:
        service_days = Counter()
        for _, services in accessibility_calendar(archive, day, through or day):
            service_days.update(services)
        stops, by_service, unknown_ids = accessibility_visits(archive, service_days)
    visits = Counter()
    for service, counts in by_service.items():
        for sid, pickups in counts.items():
            visits[sid] += pickups * service_days[service]
    unknown = {sid: visits[sid] for sid in unknown_ids}
    ordered = sorted(unknown, key=lambda sid: (-unknown[sid], sid))
    ranked = ordered[:limit]
    cutoff = unknown[ranked[-1]] if ranked else None
    omitted_at_cutoff = sum(unknown[sid] == cutoff for sid in ordered[limit:])
    period = {"serviceDate": day.isoformat()} if through is None else {
        "startDate": day.isoformat(), "endDate": through.isoformat(), "serviceDays": (through - day).days + 1}
    return {**period, "regularPickupRows": sum(visits.values()),
            "unknownStops": len(unknown), "unknownPickupRows": sum(unknown.values()),
            "selectedPickupRows": sum(unknown[sid] for sid in ranked),
            "cutoffPickupRows": cutoff, "omittedAtCutoff": omitted_at_cutoff,
            "stops": [{"stopId": sid, "name": stops[sid].get("stop_name"), "pickupRows": unknown[sid]}
                      for sid in ranked]}


def trip_transfers(path, from_trip, to_trip):
    if not from_trip.strip() or not to_trip.strip():
        raise ValueError("Both trip IDs must be nonblank")
    with ZipFile(path) as archive:
        matches = [row for row in records(archive, "transfers.txt", ("transfer_type",))
                   if row.get("from_trip_id") == from_trip and row.get("to_trip_id") == to_trip]
    result = dict(fromTripId=from_trip, toTripId=to_trip, exactTripPairRules=matches)
    if not matches:
        result["interpretation"] = "No rule names this ordered pair. Whether a rider can stay aboard is unknown from this lookup."
    return result


def station_visits(path, station_id):
    children = {}
    direct = 0
    name = None
    with ZipFile(path) as archive:
        for stop in records(archive, "stops.txt", ("stop_id", "stop_name")):
            kind = stop.get("location_type") or "0"
            if stop["stop_id"] == station_id and kind == "1":
                name = stop["stop_name"]
            elif stop.get("parent_station") == station_id and kind == "0":
                children[stop["stop_id"]] = 0
        if name is None:
            raise ValueError(f"unknown station ID: {station_id}")
        for visit in records(archive, "stop_times.txt", ("stop_id",)):
            key = visit["stop_id"]
            if key == station_id:
                direct += 1
            elif key in children:
                children[key] += 1
    return dict(stationId=station_id, stationName=name, directRows=direct,
                totalRows=direct + sum(children.values()),
                childStops=[dict(stopId=key, rows=children[key]) for key in sorted(children)])


def stop_sequence(row):
    sequence = row["stop_sequence"]
    if not sequence.isascii() or not sequence.isdecimal():
        raise ValueError(f"invalid stop_sequence {sequence!r} for trip {row['trip_id']} at stop {row['stop_id']}")
    return int(sequence)


def read_trip_visits(path, *trip_ids, include_windows=False):
    visits = {trip: {} for trip in trip_ids}
    required = ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time")
    with ZipFile(path) as archive:
        for line, row in records(archive, "stop_times.txt", required, with_lines=True):
            trip = row["trip_id"]
            if trip not in visits:
                continue
            sequence = stop_sequence(row)
            if sequence in visits[trip]:
                first_line, _ = visits[trip][sequence]
                raise ValueError(f"stop_times.txt:{line}: repeated stop_sequence {sequence} for trip {trip}; "
                                 f"first record ends at stop_times.txt:{first_line}")
            visit = {field: row[field] for field in ("stop_id", "arrival_time", "departure_time")}
            for field in ("pickup_type", "drop_off_type"):
                visit[field] = row.get(field) or "0"
            if include_windows:
                visit["hasWindow"] = bool(row.get("start_pickup_drop_off_window") or row.get("end_pickup_drop_off_window"))
            visits[trip][sequence] = (line, visit)

    for trip, rows in visits.items():
        if not rows:
            raise ValueError(f"no stop times for trip {trip!r}")
    return {trip: [(sequence, rows[sequence][1]) for sequence in sorted(rows)] for trip, rows in visits.items()}


def direct_ride(path, trip, origin, destination, *, service_date=None, via=None):
    if not all(value.strip() for value in (trip, origin, destination)):
        raise ValueError("trip and stop IDs must be nonblank")
    result = {"tripId": trip, "boardingStop": origin, "alightingStop": destination, "witness": None}
    if via is not None:
        result["viaStop"] = via
    if service_date is not None:
        with ZipFile(path) as archive:
            if declared_coverage(archive, service_date, service_date)["status"] == "outside":
                raise ValueError("Service date is outside the declared feed coverage")
            services = [row["service_id"] for row in records(archive, "trips.txt", ("trip_id", "service_id"))
                        if row["trip_id"] == trip]
            if len(services) != 1 or not services[0]:
                raise ValueError(f"Expected one trips.txt row with a service_id for trip {trip!r}")
            scheduled = services[0] in active_services(archive, service_date)
            result.update(serviceDate=service_date.isoformat(), serviceId=services[0], scheduled=scheduled)
            if not scheduled:
                return result
    visits = read_trip_visits(path, trip, include_windows=True)[trip]
    result["witness"] = ride_witness(visits, origin, destination, via)
    return result


def ride_witness(visits, origin, destination, via=None):
    boarding = waypoint = None
    for seq, row in visits:
        if row["hasWindow"]:
            continue
        if row["stop_id"] == destination and row["drop_off_type"] == "0" and boarding is not None:
            if via is None:
                return {"boardSequence": boarding, "alightSequence": seq}
            if waypoint is not None:
                return {"boardSequence": boarding, "viaSequence": waypoint, "alightSequence": seq}
        if row["stop_id"] == via and boarding is not None and waypoint is None:
            waypoint = seq
        if row["stop_id"] == origin and row["pickup_type"] == "0" and boarding is None:
            boarding = seq
    return None


def shared_places(path, left, right, day, *, regular_handoff=False):
    if not left.strip() or not right.strip() or left == right:
        raise ValueError("Supply two distinct nonblank route IDs")
    by_route = {left: {}, right: {}}
    visited = {left: set(), right: set()}
    with ZipFile(path) as archive:
        if declared_coverage(archive, day, day)["status"] == "outside":
            raise ValueError("Service date is outside the declared feed coverage")
        routes = {row["route_id"] for row in records(archive, "routes.txt", ("route_id",))}
        for route in by_route:
            if route not in routes:
                raise ValueError(f"Unknown route ID {route!r}")
        active = active_services(archive, day)
        selected = {}
        for row in records(archive, "trips.txt", ("trip_id", "route_id", "service_id")):
            if row["route_id"] in by_route and row["service_id"] in active:
                trip = row["trip_id"]
                if not trip or trip in selected:
                    raise ValueError(f"Empty or repeated selected trip ID {trip!r}")
                selected[trip] = row["route_id"]
        parents = {}
        for row in records(archive, "stops.txt", ("stop_id",)):
            stop = row["stop_id"]
            if not stop or stop in parents:
                raise ValueError(f"Empty or repeated stop ID {stop!r}")
            parents[stop] = row.get("parent_station") or stop
        for row in records(archive, "stop_times.txt", ("trip_id", "stop_id")):
            route = selected.get(row["trip_id"])
            if route is None:
                continue
            stop = row["stop_id"]
            if stop not in parents or parents[stop] not in parents:
                raise ValueError(f"Unknown stop or parent for scheduled stop {stop!r}")
            place = parents[stop]
            visited[route].add(place)
            if regular_handoff:
                field = "drop_off_type" if route == left else "pickup_type"
                code = row.get(field) or "0"
                if code not in ("0", "1", "2", "3"):
                    raise ValueError(f"Invalid {field} {code!r} for stop {stop!r}")
                if code != "0":
                    continue
            by_route[route].setdefault(place, set()).add(stop)
    trip_counts = Counter(selected.values())
    common = sorted(by_route[left].keys() & by_route[right].keys())
    result = {"routeIds": [left, right], "serviceDate": day.isoformat(),
            "routeCoverage": {r: {"scheduledTrips": trip_counts[r], "visitedPlaces": len(visited[r])}
                              for r in by_route},
            "sharedPlaces": [{"placeId": p, "stopIdsByRoute": {r: sorted(by_route[r][p]) for r in by_route}}
                             for p in common]}
    if regular_handoff:
        result["regularHandoff"] = {"dropOffRoute": left, "pickupRoute": right}
    return result


def route_ride(path, route, direction, origin, destination, day, *, via=None, endpoint_counts=False):
    if direction not in ("0", "1") or not all(v.strip() for v in (route, origin, destination)):
        raise ValueError("supply nonblank route and stop IDs and direction 0 or 1")
    with ZipFile(path) as archive:
        if declared_coverage(archive, day, day)["status"] == "outside":
            raise ValueError("Service date is outside the declared feed coverage")
        active = active_services(archive, day)
        selected, seen = [], set()
        for row in records(archive, "trips.txt", ("trip_id", "route_id", "direction_id", "service_id")):
            trip = row["trip_id"]
            if not trip or trip in seen:
                raise ValueError(f"trips.txt: empty or repeated trip_id {trip!r}")
            seen.add(trip)
            if row["route_id"] == route and row["direction_id"] == direction and row["service_id"] in active:
                selected.append(trip)
    result = {"routeId": route, "directionId": direction, "serviceDate": day.isoformat(),
              "boardingStop": origin, "alightingStop": destination, "scheduledTrips": len(selected),
              "matchingTrips": 0, "witness": None}
    if via is not None:
        result["viaStop"] = via
    if endpoint_counts:
        counts = {"boarding": 0, "alighting": 0, "both": 0, "inOrder": 0}
        result["endpointTrips"] = counts
    if selected:
        for trip, visits in read_trip_visits(path, *sorted(selected), include_windows=True).items():
            witness = ride_witness(visits, origin, destination, via)
            if endpoint_counts:
                board = any(not row["hasWindow"] and row["stop_id"] == origin and row["pickup_type"] == "0"
                            for _, row in visits)
                alight = any(not row["hasWindow"] and row["stop_id"] == destination and row["drop_off_type"] == "0"
                             for _, row in visits)
                counts["boarding"] += board
                counts["alighting"] += alight
                counts["both"] += board and alight
                ordered = witness
                if via is not None and witness is None and board and alight:
                    ordered = ride_witness(visits, origin, destination)
                counts["inOrder"] += ordered is not None
            if witness is not None:
                result["matchingTrips"] += 1
                if result["witness"] is None:
                    result["witness"] = {"tripId": trip, **witness}
    return result


def read_comparison_trip(path, trip, side):
    try:
        return read_trip_visits(path, trip)[trip]
    except OSError as error:
        raise ValueError(f"{side} feed: {error.strerror}") from error
    except (ValueError, KeyError, BadZipFile, csv.Error) as error:
        raise ValueError(f"{side} feed: {error}") from error


def service_seconds(visit, field, side):
    sequence, row = visit
    return clock_seconds(row[field], f"{side} stop_sequence {sequence} needs a service-day {field}")


def clock_seconds(clock, diagnostic):
    if not re.fullmatch(r"[0-9]+:[0-5][0-9]:[0-5][0-9]", clock):
        raise ValueError(f"{diagnostic}, got {clock!r}")
    hour, minute, second = map(int, clock.split(":"))
    return hour * 3600 + minute * 60 + second


def departure_gap(path, pattern, stop, first, last, day):
    if not pattern.strip() or not stop.strip():
        raise ValueError("expected a nonblank pattern and stop")
    start = clock_seconds(first, "expected a service-day start time")
    end = clock_seconds(last, "expected a service-day end time")
    if end <= start:
        raise ValueError("end time must follow start time")
    start_found = end_found = False
    witness = None
    with ZipFile(path) as archive:
        active = active_services(archive, day)
        trips = {r["trip_id"] for r in records(archive, "trips.txt", ("trip_id", "service_id", "route_pattern_id"))
                 if r["service_id"] in active and r["route_pattern_id"] == pattern}
        for row in records(archive, "stop_times.txt", ("trip_id", "stop_id", "departure_time")):
            if row["trip_id"] not in trips or row["stop_id"] != stop or row.get("pickup_type", "") not in ("", "0"):
                continue
            clock = row["departure_time"]
            seconds = clock_seconds(clock, f"trip {row['trip_id']} at {stop} needs a departure_time")
            start_found |= seconds == start
            end_found |= seconds == end
            if start < seconds < end and (witness is None or seconds < witness[0]):
                witness = (seconds, clock)
    return dict(serviceDate=day.isoformat(), routePatternId=pattern, stopId=stop,
                start=first, end=last, startFound=start_found, endFound=end_found,
                secondsBetween=end-start, firstInterveningDeparture=witness[1] if witness else None,
                consecutive=start_found and end_found and witness is None)


def clock_shift(before, after):
    shift = (service_seconds(after[0], "departure_time", "right")
             - service_seconds(before[0], "departure_time", "left"))
    result = dict(seconds=shift, firstException=None)
    for position, (left, right) in enumerate(zip_longest(before, after), 1):
        if left is None or right is None:
            result["firstException"] = dict(position=position, field="visit", missingSide="left" if left is None else "right")
            break
        for field in ("stop_id", "pickup_type", "drop_off_type", "arrival_time", "departure_time"):
            clock_field = field in ("arrival_time", "departure_time")
            if clock_field:
                actual = service_seconds(right, field, "right")
                predicted = service_seconds(left, field, "left") + shift
                matches = actual == predicted
            else:
                matches = left[1][field] == right[1][field]
            if not matches:
                exception = dict(position=position, field=field, left=left[1][field], right=right[1][field])
                if clock_field:
                    hours, remainder = divmod(abs(predicted), 3600)
                    minutes, seconds = divmod(remainder, 60)
                    sign = "-" if predicted < 0 else ""
                    exception.update(stopId=right[1]["stop_id"],
                                     predictedRight=f"{sign}{hours:02d}:{minutes:02d}:{seconds:02d}")
                result["firstException"] = exception
                return result
    return result


def compare_trip_visits(path, left, right, against_feed=None, *, check_shift=False):
    if against_feed is None:
        visits = read_trip_visits(path, left, right)
        before, after = visits[left], visits[right]
    else:
        before = read_comparison_trip(path, left, "left")
        after = read_comparison_trip(against_feed, right, "right")
    result = dict(leftTrip=left, rightTrip=right, leftVisits=len(before), rightVisits=len(after),
                  firstDifference=None)
    for position, (a, b) in enumerate(zip_longest(before, after), 1):
        if a is None or b is None or a[1] != b[1]:
            result["firstDifference"] = dict(position=position,
                left=None if a is None else dict(stop_sequence=a[0], **a[1]),
                right=None if b is None else dict(stop_sequence=b[0], **b[1]))
            break
    if check_shift:
        result["clockShift"] = clock_shift(before, after)
    return result


def trip_matches(path, route, direction, stop, clock, service_date, *, arrivals=False, previous_call=None, next_call=None, drop_off_stop=None, exclude_trip=None):
    clock_field = "arrival_time" if arrivals else "departure_time"
    clock_key = "arrivalTime" if arrivals else "departureTime"
    permission_field = "drop_off_type" if arrivals else "pickup_type"
    if direction not in ("0", "1"):
        raise ValueError("Direction must be 0 or 1")
    if not clock:
        raise ValueError(f"Expected a nonempty {clock_field}")
    with ZipFile(path) as archive:
        coverage = declared_coverage(archive, service_date, service_date)
        if coverage["status"] == "outside":
            raise ValueError("Service date is outside the declared feed coverage")
        active = active_services(archive, service_date)
        trips = {r["trip_id"]: r["service_id"]
                 for r in records(archive, "trips.txt", ("trip_id", "service_id", "route_id", "direction_id"))
                 if r["route_id"] == route and r["direction_id"] == direction and r["service_id"] in active}
        drop_off_calls = defaultdict(list)
        schedules = defaultdict(dict)
        matches = defaultdict(set)
        for r in records(archive, "stop_times.txt", ("trip_id", "stop_id", "stop_sequence", clock_field)):
            trip = r["trip_id"]
            if trip not in trips:
                continue
            seq = stop_sequence(r)
            if seq in schedules[trip]:
                raise ValueError(f"Duplicate stop_sequence {seq} for trip {trip}")
            schedules[trip][seq] = (r["stop_id"], r[clock_field])
            if drop_off_stop is not None and r["stop_id"] == drop_off_stop:
                code = r.get("drop_off_type") or "0"
                if code not in ("0", "1", "2", "3"):
                    raise ValueError(f"Unknown drop_off_type {code!r} at stop {drop_off_stop}")
                if code == "0":
                    drop_off_calls[trip].append((seq, r.get("arrival_time") or None, r["departure_time"] or None))
            if schedules[trip][seq] == (stop, clock):
                permission = r.get(permission_field) or "0"
                if permission not in ("0", "1", "2", "3"):
                    raise ValueError(f"Unknown {permission_field} {permission!r} at stop {stop}")
                if permission == "0":
                    matches[trip].add(seq)
    visits = []
    for trip in sorted(matches):
        sequence = sorted(schedules[trip])
        for i, seq in enumerate(sequence):
            if seq not in matches[trip]:
                continue
            def call_at(position):
                if not 0 <= position < len(sequence):
                    return None
                adjacent = sequence[position]
                stop_id, time = schedules[trip][adjacent]
                return {"stopSequence": adjacent, "stopId": stop_id, clock_key: time or None}
            visits.append(dict(tripId=trip, serviceId=trips[trip], stopSequence=seq,
                               previousCall=call_at(i - 1), nextCall=call_at(i + 1)))
    result = dict(serviceDate=service_date.isoformat(), declaredCoverage=coverage, routeId=route,
                  directionId=direction, stopId=stop)
    result[clock_key] = clock
    filters = {}
    for field, pair in (("previousCall", previous_call), ("nextCall", next_call)):
        if pair is not None:
            stop_id, time = pair
            if not stop_id or not time:
                raise ValueError("Adjacent call filters require a nonempty stop ID and scheduled time")
            filters[field] = {"stopId": stop_id, clock_key: time}
    if filters or drop_off_stop is not None or exclude_trip is not None:
        result.update(unfilteredTrips=len(matches), unfilteredVisits=len(visits))
    if exclude_trip is not None:
        result["excludedTripId"] = exclude_trip
        visits = [visit for visit in visits if visit["tripId"] != exclude_trip]
    if drop_off_stop is not None:
        result["dropOffStop"] = drop_off_stop
        for calls in drop_off_calls.values():
            calls.sort()
        reachable = []
        for visit in visits:
            calls = drop_off_calls.get(visit["tripId"], [])
            pos = bisect_right(calls, visit["stopSequence"], key=lambda call: call[0])
            if pos < len(calls):
                seq, arrival, departure = calls[pos]
                visit["firstRegularDropOff"] = {"stopSequence": seq, "arrivalTime": arrival}
                if arrival is None and departure is not None:
                    visit["firstRegularDropOff"]["arrivalNoLaterThanDeparture"] = departure
                visit["lastRegularDropOffSequence"] = calls[-1][0]
                reachable.append(visit)
        visits = reachable
    if filters:
        result["callFilters"] = filters
        visits = [v for v in visits if all(v[field] is not None and
                  v[field]["stopId"] == call["stopId"] and v[field][clock_key] == call[clock_key]
                  for field, call in filters.items())]
    result.update(distinctTrips=len({v["tripId"] for v in visits}), visits=visits)
    if result["distinctTrips"] > 1:
        resolving = []
        for field in ("previousCall", "nextCall"):
            owners = {}
            for visit in visits:
                call = visit[field]
                if not call or not call["stopId"] or not call[clock_key]:
                    break
                clue = (call["stopId"], call[clock_key])
                if owners.setdefault(clue, visit["tripId"]) != visit["tripId"]:
                    break
            else:
                resolving.append(field)
        result["tripResolvingCalls"] = resolving
    return result


def routes_boarding_at(archive, active, stop):
    trips = {}
    for row in records(archive, "trips.txt", ("route_id", "trip_id", "service_id")):
        trip = row["trip_id"]
        if not trip or trip in trips:
            raise ValueError(f"trips.txt: empty or repeated trip_id {trip!r}")
        trips[trip] = row["route_id"] if row["service_id"] in active else None
    boarding = set()
    for row in records(archive, "stop_times.txt", ("trip_id", "stop_id")):
        if row["stop_id"] != stop:
            continue
        trip = row["trip_id"]
        if trip not in trips:
            raise ValueError(f"stop_times.txt: unknown trip_id {trip!r}")
        pickup = row.get("pickup_type") or "0"
        if pickup not in ("0", "1", "2", "3"):
            raise ValueError(f"invalid pickup_type {pickup!r}")
        if trips[trip] is not None and pickup == "0" and not row.get("start_pickup_drop_off_window"):
            boarding.add(trips[trip])
    return boarding


def route_names(path, name, *, service_date=None, boarding_stop=None):
    if boarding_stop is not None and (not boarding_stop.strip() or service_date is None):
        raise ValueError("boarding stop lookup requires a nonblank stop ID and service date")
    if not name.strip():
        raise ValueError("supply a nonblank route name")
    matches = []
    seen = set()
    with ZipFile(path) as archive:
        for row in records(archive, "routes.txt", ("route_id",)):
            route = row["route_id"]
            if not route or route in seen:
                raise ValueError(f"routes.txt: empty or repeated route_id {route!r}")
            seen.add(route)
            short = row.get("route_short_name", "")
            long = row.get("route_long_name", "")
            if not short and not long:
                raise ValueError(f"routes.txt: no short or long name for route {route!r}")
            if name in (short, long):
                matches.append({"routeId": route, "shortName": short, "longName": long})
        result = {"name": name}
        if service_date is not None:
            if declared_coverage(archive, service_date, service_date)["status"] == "outside":
                raise ValueError("Service date is outside the declared feed coverage")
            active = active_services(archive, service_date)
            scheduled = {row["route_id"] for row in records(archive, "trips.txt", ("route_id", "service_id"))
                         if row["service_id"] in active}
            result.update(serviceDate=service_date.isoformat(), unfilteredRoutes=len(matches))
            matches = [row for row in matches if row["routeId"] in scheduled]
            if boarding_stop is not None:
                result.update(boardingStop=boarding_stop, scheduledRoutes=len(matches))
                boarding = routes_boarding_at(archive, active, boarding_stop)
                matches = [row for row in matches if row["routeId"] in boarding]
    result["routes"] = sorted(matches, key=lambda r: r["routeId"])
    return result


def normalized_stop_name(name):
    return "".join(char for char in name.casefold() if char.isalnum())


def route_stops(path, route, direction, name, *, drop_off_examples=False, service_date=None, normalize_name=False, by_code=False, count_pickup_trips=False):
    if direction not in ("0", "1"):
        raise ValueError("Direction must be 0 or 1")
    with ZipFile(path) as archive:
        if by_code and (not name.strip() or normalize_name):
            raise ValueError("Stop code lookup requires a nonblank exact code")
        key = normalized_stop_name(name) if normalize_name else name
        if normalize_name and not key:
            raise ValueError("Normalized stop name requires a letter or digit")
        candidates = {}
        fields = ("stop_id", "stop_name", "stop_code") if by_code else ("stop_id", "stop_name")
        for row in records(archive, "stops.txt", fields):
            if row.get("location_type", "") not in ("", "0"):
                continue
            original = row["stop_name"]
            value = row["stop_code"] if by_code else original
            if (normalized_stop_name(value) if normalize_name else value) == key:
                candidates[row["stop_id"]] = (row.get("parent_station") or None, original)
        trip_fields = ("trip_id", "route_id", "direction_id")
        active = None
        if service_date is not None:
            coverage = declared_coverage(archive, service_date, service_date)
            if coverage["status"] == "outside":
                raise ValueError("Service date is outside the declared feed coverage")
            active = active_services(archive, service_date)
            trip_fields += ("service_id",)
        trips = {r["trip_id"] for r in records(archive, "trips.txt", trip_fields)
                 if r["route_id"] == route and r["direction_id"] == direction
                 and (active is None or r["service_id"] in active)}
        pickups = defaultdict(Counter)
        regular_trips = defaultdict(set)
        drop_offs = defaultdict(Counter)
        examples = defaultdict(dict)
        required = ("trip_id", "stop_id", "stop_sequence") if drop_off_examples else ("trip_id", "stop_id")
        for r in records(archive, "stop_times.txt", required):
            stop = r["stop_id"]
            if stop in candidates and r["trip_id"] in trips:
                for field, counts in (("pickup_type", pickups), ("drop_off_type", drop_offs)):
                    code = r.get(field) or "0"
                    if code not in ("0", "1", "2", "3"):
                        raise ValueError(f"Unknown {field} {code!r} at stop {stop}")
                    counts[stop][code] += 1
                if count_pickup_trips and r.get("pickup_type", "") in ("", "0"):
                    regular_trips[stop].add(r["trip_id"])
                if drop_off_examples:
                    sequence = stop_sequence(r)
                    drop_code = r.get("drop_off_type") or "0"
                    if drop_code not in examples[stop]:
                        examples[stop][drop_code] = dict(tripId=r["trip_id"], stopSequence=sequence)
    stops = []
    for stop in sorted(pickups):
        entry = dict(stopId=stop, parentStation=candidates[stop][0], scheduledRows=sum(pickups[stop].values()),
                     pickupTypeCounts=dict(sorted(pickups[stop].items())),
                     dropOffTypeCounts=dict(sorted(drop_offs[stop].items())))
        if count_pickup_trips:
            entry["regularPickupTrips"] = len(regular_trips[stop])
        if normalize_name or by_code:
            entry["stopName"] = candidates[stop][1]
        if drop_off_examples:
            entry["dropOffExamples"] = dict(sorted(examples[stop].items()))
        stops.append(entry)
    result = dict(routeId=route, directionId=direction)
    result["stopCode" if by_code else "stopName"] = name
    result["stops"] = stops
    if count_pickup_trips:
        result["regularPickupTripsAcrossStops"] = len(set().union(*regular_trips.values()))
    if service_date is not None:
        result.update(serviceDate=service_date.isoformat(), declaredCoverage=coverage)
    return result


def stop_visits(path, trip_id, stop_id, *, headsigns=False, departure=None):
    visits = []
    required = ("trip_id", "stop_id", "stop_sequence")
    if departure is not None:
        required += ("departure_time",)
    with ZipFile(path) as archive:
        for row in records(archive, "stop_times.txt", required):
            if row["trip_id"] != trip_id or row["stop_id"] != stop_id:
                continue
            sequence = stop_sequence(row)
            if departure is not None and row["departure_time"] != departure:
                continue
            visits.append(dict(stopSequence=sequence, arrivalTime=row.get("arrival_time") or None,
                               departureTime=row.get("departure_time") or None,
                               timepoint=row.get("timepoint") or None,
                               pickupType=row.get("pickup_type") or None,
                               dropOffType=row.get("drop_off_type") or None))
            if headsigns:
                visits[-1]["stopHeadsign"] = row.get("stop_headsign") or None
        if headsigns and visits:
            matches = [r.get("trip_headsign") or None for r in records(archive, "trips.txt", ("trip_id",))
                       if r["trip_id"] == trip_id]
            if len(matches) != 1:
                raise ValueError(f"Expected one trips.txt row for {trip_id!r}, found {len(matches)}")
            for visit in visits:
                stop_label = visit["stopHeadsign"]
                visit["tripHeadsign"] = matches[0]
                visit["effectiveHeadsign"] = stop_label or matches[0]
                visit["headsignSource"] = "stop_headsign" if stop_label else "trip_headsign" if matches[0] else None
    visits.sort(key=lambda visit: visit["stopSequence"])
    return dict(tripId=trip_id, stopId=stop_id, visits=visits)


def boarding_counts(served, regular, conditional):
    return dict(scheduled=len(served), regular=len(regular), conditionalOnly=len(conditional - regular),
                noPickup=len(served - regular - conditional))


def survey(path, day=None, *, boarding_stops=False, boarding_places=False):
    before, after = set(), set()
    rows = blank = overnight = early = late = 0
    with ZipFile(path) as archive:
        if day:
            prior_day = day - timedelta(days=1)
            coverage = declared_coverage(archive, prior_day, day)
            previous = active_services(archive, prior_day)
            current = active_services(archive, day)
            services = {r["trip_id"]: r["service_id"] for r in records(archive, "trips.txt")}
            current_count = previous_count = 0
            pickup_types = dict.fromkeys(('0', '1', '2', '3'), 0)
        required = ("trip_id", "departure_time")
        if boarding_stops or boarding_places:
            required += ("stop_id",)
            served, regular, conditional = set(), set(), set()
        for row in records(archive, "stop_times.txt", required):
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
                    if boarding_stops or boarding_places:
                        stop = row["stop_id"]
                        if not stop.strip():
                            raise ValueError(f"missing stop_id at record {rows} in boarding window")
                        served.add(stop)
                        if pickup == "0":
                            regular.add(stop)
                        elif pickup in ("2", "3"):
                            conditional.add(stop)
            early += hour < 2
            late += 24 <= hour < 26
        if boarding_places:
            parents = {}
            for row in records(archive, "stops.txt", ("stop_id",)):
                stop = row["stop_id"]
                if stop in parents:
                    raise ValueError(f"duplicate stop_id {stop!r} in stops.txt")
                parents[stop] = row.get("parent_station") or stop
            for stop in served:
                if stop not in parents or parents[stop] not in parents:
                    raise ValueError(f"unresolved stop or parent for {stop!r} in stops.txt")
            place_counts = boarding_counts(*({parents[stop] for stop in ids}
                                             for ids in (served, regular, conditional)))
    with path.open("rb") as source:
        digest = file_digest(source, "sha256").hexdigest()
    result = dict(sha256=digest, stopTimeRows=rows, blankDepartures=blank,
                departuresAtOrAfter24=overnight, tripsWithDeparturesAtOrAfter24=len(after),
                tripsWithDeparturesOnBothSidesOf24=len(before & after),
                departuresFrom00To02=early, departuresFrom24To26=late)
    if day:
        result["twoServiceDayWindow"] = dict(date=day.isoformat(), declaredFeedCoverage=coverage,
                                             currentService00To02=current_count,
                                             previousService24To26=previous_count, pickupTypeCounts=pickup_types)
        if boarding_stops:
            result["twoServiceDayWindow"]["boardingStops"] = boarding_counts(served, regular, conditional)
        if boarding_places:
            result["twoServiceDayWindow"]["boardingPlaces"] = place_counts
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--accessibility-profiles", nargs=2, type=date.fromisoformat, metavar=("START", "END"),
                      help="Group service dates with identical unknown-boarding stop pickup counts (inclusive)")
    parser.add_argument("--through", type=date.fromisoformat, metavar="END",
                        help="With --accessibility-shortlist, total pickups from --service-date through END inclusive")
    mode.add_argument("--accessibility-shortlist", type=int, metavar="N",
                      help="Rank stops with unknown wheelchair boarding by regular fixed-stop pickup rows")
    mode.add_argument("--trip-transfers", nargs=2, metavar=("FROM_TRIP_ID", "TO_TRIP_ID"),
                      help="List raw transfers.txt rules naming this exact ordered pair of trips")
    mode.add_argument("--station-visits", metavar="STATION_ID",
                      help="Count scheduled records on a station ID and its direct child stops or platforms")
    mode.add_argument("--departure-gap", nargs=4, metavar=("PATTERN", "STOP", "START", "END"),
                      help="check consecutive distinct listed regular-pickup departures on --service-date")
    mode.add_argument("--trip-matches", nargs=4, metavar=("ROUTE_ID", "DIRECTION_ID", "STOP_ID", "TIME"),
                      help="Find regular-pickup calls at the exact recorded time and show the preceding and following calls")
    mode.add_argument("--route-name", metavar="NAME", help="List every route with this exact short or long name")
    parser.add_argument("--normalize-stop-name", action="store_true",
                        help="case-fold route-stop names and retain only letters and digits, returning each original spelling")
    mode.add_argument("--route-stop-code", nargs=3, metavar=("ROUTE_ID", "DIRECTION_ID", "STOP_CODE"),
                      help="look up scheduled stops by exact rider-facing stop_code")
    mode.add_argument("--stops-at-coordinates", nargs=2, metavar=("LATITUDE", "LONGITUDE"),
                      help="list boarding stop IDs at an exact numeric coordinate pair")
    mode.add_argument("--route-stops", nargs=3, metavar=("ROUTE_ID", "DIRECTION_ID", "STOP_NAME"),
                      help="List scheduled stop/platform IDs matching the exact name, route and direction")
    parser.add_argument("--check-clock-shift", action="store_true",
                        help="compare trips after shifting clocks by the first departure difference, in seconds")
    parser.add_argument("--against-feed", type=Path, metavar="ZIP",
                        help="read the right trip of --compare-trip-visits from a second feed")
    parser.add_argument("--endpoint-counts", action="store_true",
                        help="with --route-ride, count trips allowing boarding, alighting, both, and both in order before any via-stop filter")
    parser.add_argument("--regular-handoff", action="store_true",
                        help="With --shared-places, require regular drop-off on LEFT_ROUTE and pickup on RIGHT_ROUTE")
    mode.add_argument("--shared-places", nargs=2, metavar=("LEFT_ROUTE", "RIGHT_ROUTE"),
                      help="Find common fixed stops or direct parent stations on --service-date")
    mode.add_argument("--route-ride", nargs=4, metavar=("ROUTE_ID", "DIRECTION_ID", "BOARD_STOP_ID", "ALIGHT_STOP_ID"),
                      help="Find a direct-ride witness across scheduled trips on --service-date")
    mode.add_argument("--direct-ride", nargs=3, metavar=("TRIP_ID", "BOARD_STOP_ID", "ALIGHT_STOP_ID"),
                      help="Return an ordered regular boarding and alighting witness on one trip")
    mode.add_argument("--compare-trip-visits", nargs=2, metavar=("LEFT_TRIP", "RIGHT_TRIP"),
                      help="show the first differing stop visit in numeric sequence order")
    mode.add_argument("--stop-visits", nargs=2, metavar=("TRIP_ID", "STOP_ID"),
                      help="List scheduled occurrences in sequence order with raw times and pickup codes")
    mode.add_argument("--date", type=date.fromisoformat, help="Compare active previous-day 24:00 to 26:00 and same-day 00:00 to 02:00 stop records")
    parser.add_argument("--at-departure", metavar="HH:MM:SS",
                        help="With --stop-visits, keep all visits with this exact recorded departure clock")
    parser.add_argument("--headsigns", action="store_true",
                        help="With --stop-visits, show the stop override, trip default and effective label")
    parser.add_argument("--count-pickup-trips", action="store_true",
                        help="count distinct regular-pickup trips at each stop and across all matching stops")
    parser.add_argument("--drop-off-examples", action="store_true",
                        help="With --route-stops, show the first scheduled visit in file order per stop and drop-off code")
    parser.add_argument("--arrivals", action="store_true",
                        help="with --trip-matches, match arrival clocks and regular drop-off; adjacent clues use arrival clocks too")
    parser.add_argument("--previous-call", nargs=2, metavar=("STOP_ID", "TIME"),
                        help="With --trip-matches, require this exact preceding scheduled call")
    parser.add_argument("--exclude-trip", metavar="TRIP_ID", help="omit every visit of this exact trip ID from --trip-matches")
    parser.add_argument("--drop-off-stop", metavar="STOP_ID",
                        help="With departure --trip-matches, require regular drop-off at this exact stop later on the same trip")
    parser.add_argument("--next-call", nargs=2, metavar=("STOP_ID", "TIME"),
                        help="With --trip-matches, require this exact following scheduled call")
    parser.add_argument("--via-stop", metavar="STOP_ID",
                        help="Require a fixed intermediate stop visit on the same trip, strictly between boarding and alighting")
    parser.add_argument("--service-date", type=date.fromisoformat, metavar="YYYY-MM-DD",
                        help="Select trips scheduled on this service date for route, trip or accessibility lookups")
    parser.add_argument("--boarding-stop", metavar="STOP_ID",
                        help="Limit a dated route-name lookup to regular pickup at this exact stop")
    parser.add_argument("--boarding-stops", action="store_true",
                        help="With --date, count distinct stops by the best pickup available in the window")
    parser.add_argument("--boarding-places", action="store_true",
                        help="With --date, group stops by direct parent station or standalone stop ID")
    parser.add_argument("--coordinate-decimals", type=int, metavar="PLACES",
                        help="with --stops-at-coordinates, round both points to this many decimal places, halves away from zero")
    args = parser.parse_args()
    if args.coordinate_decimals is not None and (args.coordinate_decimals < 0 or not args.stops_at_coordinates):
        parser.error("--coordinate-decimals requires --stops-at-coordinates and nonnegative places")
    if args.boarding_stop is not None and (args.route_name is None or not args.service_date or not args.boarding_stop.strip()):
        parser.error("--boarding-stop requires --route-name, --service-date and a nonblank stop ID")
    if args.boarding_places and not args.date:
        parser.error("--boarding-places requires --date")
    if args.boarding_stops and not args.date:
        parser.error("--boarding-stops requires --date")
    if args.check_clock_shift and not args.compare_trip_visits:
        parser.error("--check-clock-shift requires --compare-trip-visits")
    if args.against_feed is not None and not args.compare_trip_visits:
        parser.error("--against-feed requires --compare-trip-visits")
    if args.at_departure is not None:
        if not args.stop_visits:
            parser.error("--at-departure requires --stop-visits")
        if not re.fullmatch(r"[0-9]+:[0-5][0-9]:[0-5][0-9]", args.at_departure):
            parser.error("--at-departure requires a service-day clock such as 25:10:00")
    if args.headsigns and not args.stop_visits:
        parser.error("--headsigns requires --stop-visits")
    if (args.previous_call or args.next_call) and not args.trip_matches:
        parser.error("--previous-call and --next-call require --trip-matches")
    if args.exclude_trip is not None and (not args.trip_matches or not args.exclude_trip.strip()):
        parser.error("--exclude-trip requires --trip-matches and a nonblank trip ID")
    if args.drop_off_stop is not None and (not args.trip_matches or args.arrivals or not args.drop_off_stop):
        parser.error("--drop-off-stop requires departure --trip-matches and a nonempty stop ID")
    if args.arrivals and not args.trip_matches:
        parser.error("--arrivals requires --trip-matches")
    if args.departure_gap and not args.service_date:
        parser.error("--departure-gap requires --service-date")
    if args.trip_matches and not args.service_date:
        parser.error("--trip-matches requires --service-date")
    if args.through and args.accessibility_shortlist is None:
        parser.error("--through requires --accessibility-shortlist")
    if args.accessibility_shortlist is not None and (args.accessibility_shortlist < 1 or not args.service_date):
        parser.error("--accessibility-shortlist requires a positive N and --service-date")
    if args.via_stop is not None and (not args.via_stop.strip() or not (args.direct_ride or args.route_ride)):
        parser.error("--via-stop requires a nonblank stop ID and --direct-ride or --route-ride")
    if args.endpoint_counts and not args.route_ride:
        parser.error("--endpoint-counts requires --route-ride")
    if args.regular_handoff and not args.shared_places:
        parser.error("--regular-handoff requires --shared-places")
    if args.shared_places and not args.service_date:
        parser.error("--shared-places requires --service-date")
    if args.route_ride and not args.service_date:
        parser.error("--route-ride requires --service-date")
    route_stop_query = args.route_stops or args.route_stop_code
    if args.service_date and not (args.shared_places or args.route_ride or args.direct_ride or args.route_name is not None or route_stop_query or args.trip_matches or args.departure_gap or args.accessibility_shortlist):
        parser.error("--service-date requires --shared-places, --route-ride, --direct-ride, --route-name, --route-stops, --route-stop-code, --trip-matches, --departure-gap or --accessibility-shortlist")
    if args.normalize_stop_name and not args.route_stops:
        parser.error("--normalize-stop-name requires --route-stops")
    if args.count_pickup_trips and not route_stop_query:
        parser.error("--count-pickup-trips requires --route-stops or --route-stop-code")
    if args.drop_off_examples and not route_stop_query:
        parser.error("--drop-off-examples requires --route-stops or --route-stop-code")
    if args.departure_gap or args.stops_at_coordinates or args.accessibility_profiles or args.route_name is not None or args.accessibility_shortlist is not None or args.station_visits is not None or args.stop_visits or route_stop_query or args.trip_transfers or args.trip_matches or args.compare_trip_visits or args.direct_ride or args.route_ride or args.shared_places:
        try:
            if args.stops_at_coordinates:
                label = "stop coordinates"
                result = stops_at_coordinates(args.archive, *args.stops_at_coordinates, places=args.coordinate_decimals)
            elif args.accessibility_profiles:
                label = "accessibility profiles"
                result = accessibility_profiles(args.archive, *args.accessibility_profiles)
            elif args.accessibility_shortlist is not None:
                label = "accessibility shortlist"
                result = accessibility_shortlist(args.archive, args.service_date, args.accessibility_shortlist, args.through)
            elif args.route_name is not None:
                label = "route names"
                result = route_names(args.archive, args.route_name, service_date=args.service_date, boarding_stop=args.boarding_stop)
            elif args.station_visits is not None:
                label = "station visits"
                result = station_visits(args.archive, args.station_visits)
            elif args.shared_places:
                label = "shared places"
                result = shared_places(args.archive, *args.shared_places, args.service_date, regular_handoff=args.regular_handoff)
            elif args.route_ride:
                label = "route ride"
                result = route_ride(args.archive, *args.route_ride, args.service_date, via=args.via_stop,
                                    endpoint_counts=args.endpoint_counts)
            elif args.direct_ride:
                label = "direct ride"
                result = direct_ride(args.archive, *args.direct_ride, service_date=args.service_date, via=args.via_stop)
            elif args.compare_trip_visits:
                label = "trip visit comparison"
                result = compare_trip_visits(args.archive, *args.compare_trip_visits, against_feed=args.against_feed,
                                             check_shift=args.check_clock_shift)
            elif args.trip_transfers:
                label = "trip transfers"
                result = trip_transfers(args.archive, *args.trip_transfers)
            elif args.departure_gap:
                label = "scheduled departure gap"
                result = departure_gap(args.archive, *args.departure_gap, args.service_date)
            elif args.trip_matches:
                label = "scheduled trip matches"
                result = trip_matches(args.archive, *args.trip_matches, args.service_date,
                                      arrivals=args.arrivals, previous_call=args.previous_call, next_call=args.next_call,
                                      drop_off_stop=args.drop_off_stop, exclude_trip=args.exclude_trip)
            elif route_stop_query:
                label = "route stops"
                result = route_stops(args.archive, *route_stop_query, by_code=bool(args.route_stop_code), drop_off_examples=args.drop_off_examples,
                                     service_date=args.service_date, normalize_name=args.normalize_stop_name,
                                     count_pickup_trips=args.count_pickup_trips)
            else:
                label = "stop visits"
                result = stop_visits(args.archive, *args.stop_visits, headsigns=args.headsigns, departure=args.at_departure)
        except (OSError, ValueError, KeyError, BadZipFile, csv.Error) as error:
            parser.exit(1, f"Could not read {label}: {error}\n")
    else:
        try:
            result = survey(args.archive, args.date, boarding_stops=args.boarding_stops, boarding_places=args.boarding_places)
        except (OSError, ValueError, KeyError, BadZipFile, csv.Error) as error:
            parser.exit(1, f"Could not read schedule: {error}\n")
    if args.accessibility_profiles:
        print(json.dumps(result, separators=(",", ":")))
    else:
        print(json.dumps(result, indent=2))

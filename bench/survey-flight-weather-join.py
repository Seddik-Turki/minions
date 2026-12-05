"""Audit join cardinality on pinned nycflights13 flight and hourly weather CSVs."""
import argparse
from bisect import bisect_right
import csv
import hashlib
import json
import sqlite3
import subprocess
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation
from datetime import datetime, timedelta
from pathlib import Path


def counts(path, digest, keys):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected input digest for {path.name}")
    totals = [Counter() for _ in keys]
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            for columns, counter in zip(keys, totals):
                counter[tuple(row[column] for column in columns)] += 1
    return totals


def compare_record_ids(flights, weather, timestamp_columns, calendar_columns, rank_missing_hours=False):
    timestamp_ids = defaultdict(list)
    calendar_ids = defaultdict(list)
    freezing_by_row = {}

    def key(row, columns):
        return tuple(row[column] for column in columns)

    with weather.open(encoding="utf-8", newline="") as stream:
        for row_number, row in enumerate(csv.DictReader(stream), start=1):
            timestamp_ids[key(row, timestamp_columns)].append(row_number)
            calendar_ids[key(row, calendar_columns)].append(row_number)
            temp = finite_decimal(row["temp"]) if row["temp"] else None
            freezing_by_row[row_number] = "unknown" if temp is None else "freezing" if temp <= 32 else "above"

    matched = missing = different = 0
    departure_coverage = Counter()
    hour_matches = Counter()
    freezing_pairs = Counter()
    unknown_hour_weights = Counter()
    next_day_departures = 0
    with flights.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            by_timestamp = timestamp_ids.get(key(row, timestamp_columns), ())
            departure_coverage[bool(row["dep_time"]), bool(by_timestamp)] += 1
            if row["dep_time"]:
                elapsed_minutes = int(row["minute"]) + int(row["dep_delay"])
                actual_hour = datetime.fromisoformat(row["time_hour"].replace("Z", "+00:00")) + timedelta(hours=elapsed_minutes // 60)
                actual_stamp = actual_hour.strftime("%Y-%m-%dT%H:00:00Z")
                actual_ids = timestamp_ids.get((row["origin"], actual_stamp), ())
                if by_timestamp and actual_ids:
                    outcome = "same" if by_timestamp == actual_ids else "different"
                elif by_timestamp:
                    outcome = "scheduledOnly"
                elif actual_ids:
                    outcome = "actualOnly"
                else:
                    outcome = "neither"
                hour_matches[outcome] += 1
                scheduled = freezing_by_row[by_timestamp[0]] if len(by_timestamp) == 1 else "unknown"
                actual = freezing_by_row[actual_ids[0]] if len(actual_ids) == 1 else "unknown"
                freezing_pairs[scheduled, actual] += 1
                if scheduled == "unknown":
                    unknown_hour_weights[row["origin"], row["time_hour"]] -= 1
                if actual == "unknown":
                    unknown_hour_weights[row["origin"], actual_stamp] += 1
                next_day_departures += int(row["hour"]) * 60 + elapsed_minutes >= 1440
            by_calendar = calendar_ids.get(key(row, calendar_columns), ())
            if by_timestamp != by_calendar:
                different += 1
            elif by_timestamp:
                matched += 1
            else:
                missing += 1
    print(f"Matched row IDs: {matched} flights agree, {missing} unmatched under both, "
          f"{different} differ.")
    for recorded, label in ((True, "recorded"), (False, "missing")):
        print(f"Departure time {label}: {departure_coverage[recorded, True]} with weather at the scheduled hour, "
              f"{departure_coverage[recorded, False]} without.")
    print("Scheduled versus actual departure hour, weather record IDs:", dict(sorted(hour_matches.items())))
    print("Departures delayed into a later local date:", next_day_departures)
    print("Temperature at or below 32 F (scheduled, actual):", dict(sorted(freezing_pairs.items())))
    known_net = sum(n * (int(actual == "freezing") - int(scheduled == "freezing"))
                    for (scheduled, actual), n in freezing_pairs.items())
    lower = known_net + sum(min(weight, 0) for weight in unknown_hour_weights.values())
    upper = known_net + sum(max(weight, 0) for weight in unknown_hour_weights.values())
    print(f"Actual minus scheduled freezing count across recorded departures: {lower} to {upper} "
          f"({len(unknown_hour_weights)} unknown airport-hours, known contribution {known_net}).")


    if rank_missing_hours:
        width = upper - lower
        print("origin,utcHour,actualMinusScheduledFlights,widthAfterResolvingThroughThisRow")
        for (origin, stamp), weight in sorted(unknown_hour_weights.items(),
                                              key=lambda item: (-abs(item[1]), item[0])):
            if weight:
                width -= abs(weight)
                print(f"{origin},{stamp},{weight},{width}")


def audit(flights, weather, rank_missing_hours=False):
    keys = [("time_hour",), ("origin", "time_hour"), ("origin", "year", "month", "day", "hour")]
    left = counts(flights, "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42", keys)
    right = counts(weather, "e69580cc3c18070692b6bf2f52e890803a313507c23283b15f06dbbae86451cf", keys)
    print(f"Input: {left[0].total()} flights and {right[0].total()} weather records.")
    for columns, flight_counts, weather_counts in zip(keys, left, right):
        matches = Counter()
        for key, n in flight_counts.items():
            matches[weather_counts[key]] += n
        inner = sum(n * multiplicity for multiplicity, n in matches.items())
        print(f"{'+'.join(columns)}: {matches[0]} unmatched flights, "
              f"{sum(n for m, n in matches.items() if m > 1)} with multiple matches; "
              f"inner join {inner} rows, left join {inner + matches[0]} rows.")

    compare_record_ids(flights, weather, keys[1], keys[2], rank_missing_hours)


def field_packets(assignments):
    groups = defaultdict(list)
    for flight_id, airport, stamp, value in assignments:
        groups[airport, stamp, value].append(flight_id)
    packets = [[*key, flight_ids] for key, flight_ids in groups.items()]
    def encode(rows):
        return json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    flat = encode(assignments)
    grouped = encode(packets)
    decoded = ((flight_id, airport, stamp, value) for airport, stamp, value, ids in json.loads(grouped)
               for flight_id in ids)
    if Counter(decoded) != Counter(map(tuple, json.loads(flat))):
        raise ValueError("Grouped packet changed the flight assignments")
    return flat, grouped, set(groups)


def packet_token_totals(payloads, budget=None):
    # Compact JSON escapes embedded newlines, so each line is exactly one worker input.
    script = ("const enc=require('js-tiktoken').getEncoding('o200k_base');"
              "const lines=require('node:fs').readFileSync(0,'utf8').split('\\n');"
              "console.log(JSON.stringify(lines.filter(Boolean).map(line=>enc.encode(line).length)))")
    counts = json.loads(subprocess.check_output(["node", "-e", script], input=b"\n".join(payloads)))
    return summarize_packet_tokens(counts, budget)


def summarize_packet_tokens(counts, budget):
    flat, grouped = counts[::2], counts[1::2]
    result = {"flatTokens": sum(flat), "groupedTokens": sum(grouped)}
    if budget is not None:
        result["payloadBudget"] = {"tokens": budget}
        for name, values in (("flat", flat), ("grouped", grouped)):
            result["payloadBudget"][name] = {
                "largestPacketTokens": max(values, default=None),
                "packetsOverBudget": sum(value > budget for value in values),
            }
    return result



def field_packet_sizes(assignments, tokens=False, batch_size=None, budget=None):
    flat, grouped, all_keys = field_packets(assignments)
    sizes = {"flatBytes": len(flat), "groupedBytes": len(grouped)}
    if tokens:
        sizes.update(packet_token_totals([flat, grouped]))
    if batch_size is not None:
        batches = {"maxFlights": batch_size, "packets": 0, "readingGroups": 0, "flatBytes": 0, "groupedBytes": 0}
        previous_keys = set()
        adjacent_only_count = 0
        payloads = []
        for start in range(0, len(assignments), batch_size):
            rows = assignments[start:start + batch_size]
            flat_packet, grouped_packet, keys = field_packets(rows)
            adjacent_only_count += len(keys - previous_keys)
            previous_keys = keys
            batches["packets"] += 1
            batches["readingGroups"] += len(keys)
            batches["flatBytes"] += len(flat_packet)
            batches["groupedBytes"] += len(grouped_packet)
            if tokens:
                payloads.extend((flat_packet, grouped_packet))
        batches["repeatedReadingGroups"] = batches["readingGroups"] - len(all_keys)
        batches["adjacentOnlyDistinct"] = adjacent_only_count
        batches["returnsAfterGap"] = adjacent_only_count - len(all_keys)
        if tokens:
            batches.update(packet_token_totals(payloads, budget))
        sizes["batches"] = batches
    return sizes


def finite_decimal(value):
    try:
        number = Decimal(value)
    except InvalidOperation:
        raise ValueError(f"Expected a numeric field value, got {value!r}") from None
    if not number.is_finite():
        raise ValueError("Expected a finite field value")
    return number


def threshold_pair(temp, gust, gust_factor=1):
    has_temp, has_gust = temp.strip() not in ("M", ""), gust.strip() not in ("M", "")
    if (has_temp and finite_decimal(temp) < 80) or (has_gust and finite_decimal(gust) * gust_factor < 30):
        return "below"
    return "confirmed" if has_temp and has_gust else "unknown"


def joint_weather_maxima(weather, include_candidates=False):
    candidates = []
    counts = dict.fromkeys(("ruledOut", "bothMaximaMeet", "missingMaximum"), 0)
    with weather.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            temp, gust = row["temp"].strip(), row["wind_gust"].strip()
            state = threshold_pair(temp, gust)
            if state == "below":
                counts["ruledOut"] += 1
            elif state == "confirmed":
                counts["bothMaximaMeet"] += 1
                if include_candidates:
                    candidates.append({"origin": row["origin"], "hourUtc": row["time_hour"],
                                       "hourlyTempF": temp, "hourlyGustMph": gust})
            else:
                counts["missingMaximum"] += 1
    if include_candidates:
        counts["candidates"] = candidates
    return counts


def missing_maxima_reports(weather, reports):
    unresolved = {}
    with weather.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            temp, gust = row["temp"].strip(), row["wind_gust"].strip()
            if threshold_pair(temp, gust) != "unknown":
                continue
            unresolved[row["origin"], row["time_hour"][:13].replace("T", " ")] = []
    with reports.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            stamp = datetime.strptime(row["valid"], "%Y-%m-%d %H:%M")
            key = row["station"], stamp.strftime("%Y-%m-%d %H")
            if stamp.minute > 51 or key not in unresolved:
                continue
            temp, gust = row["tmpf"].strip(), row["gust"].strip()
            unresolved[key].append(threshold_pair(temp, gust, Decimal("1.15078")))
    counts = dict.fromkeys(("confirmed", "allReturnedRowsBelow", "incomplete", "noReports"), 0)
    for outcomes in unresolved.values():
        if "confirmed" in outcomes:
            counts["confirmed"] += 1
        elif "unknown" in outcomes:
            counts["incomplete"] += 1
        elif outcomes:
            counts["allReturnedRowsBelow"] += 1
        else:
            counts["noReports"] += 1
    return counts


def joint_archive_coverage(weather, reports):
    """Trace each qualifying station-hour back to its exported maxima."""
    published = {}
    with weather.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            key = row["origin"], row["time_hour"][:13].replace("T", " ")
            published[key] = threshold_pair(row["temp"], row["wind_gust"])
    hours = set()
    qualifying_rows = 0
    with reports.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            stamp = datetime.strptime(row["valid"], "%Y-%m-%d %H:%M")
            if stamp.minute <= 51 and threshold_pair(row["tmpf"], row["gust"], Decimal("1.15078")) == "confirmed":
                hours.add((row["station"], stamp.strftime("%Y-%m-%d %H")))
                qualifying_rows += 1
    categories = {"confirmed": "bothMaximaMeet", "unknown": "missingMaximum", "below": "ruledOut"}
    totals = dict.fromkeys([*categories.values(), "absentHour"], 0)
    for key in hours:
        totals[categories.get(published.get(key), "absentHour")] += 1
    return {"qualifyingReports": qualifying_rows, "qualifyingHours": len(hours), "hourlyScreen": totals}


def compare_nearest_weather(flights, weather, max_age_minutes=None, field=None, measure_packets=False, tokens=False, threshold=None, hourly_cutoff=False, batch_size=None, budget=None, means=False):
    """Compare nearest and latest-at-or-before at the scheduled departure minute."""
    def utc_second(stamp):
        return int(datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp())

    if threshold is not None:
        flights_by_origin = Counter()
    need_values = measure_packets or threshold is not None or means
    if need_values:
        if field is None:
            raise ValueError("Field measurements require a weather field")
        field_values = {}
        assignments = []
    by_origin = defaultdict(list)
    populated = defaultdict(list)
    with weather.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if field is not None and field not in (reader.fieldnames or []):
            raise ValueError(f"Unknown weather field: {field}")
        for row in reader:
            stamp = utc_second(row["time_hour"])
            by_origin[row["origin"]].append(stamp)
            if field is not None and row[field].strip():
                populated[row["origin"]].append(stamp)
                if need_values:
                    key = row["origin"], stamp
                    if key in field_values and field_values[key] != row[field]:
                        raise ValueError(f"Conflicting {field} values for {key}")
                    field_values[key] = row[field]
    for times in populated.values():
        times.sort()
    for times in by_origin.values():
        times.sort()

    counts = dict.fromkeys(("flights", "nearestFuture", "pastFutureTies", "noPrior",
                            "noWeather", "exactMatches"), 0)
    if hourly_cutoff:
        cutoff_counts = dict.fromkeys(("beforeLastIncludedMinute", "atLastIncludedMinute",
                                       "afterLastIncludedMinute", "noPriorHour"), 0)
        counts["hourlyAggregateCutoff"] = cutoff_counts
    if field is not None:
        uses_by_origin_time = Counter()
        field_counts = {"field": field, "latestPopulated": 0, "earlierPopulatedOnly": 0, "noEligibleValue": 0}
        counts["fieldCoverage"] = field_counts
    if max_age_minutes is not None:
        counts["priorFreshness"] = {"maxAgeMinutes": max_age_minutes, "within": 0, "tooOld": 0}
    with flights.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            counts["flights"] += 1
            if threshold is not None:
                flights_by_origin[row["origin"]] += 1
            when = utc_second(row["time_hour"]) + 60 * int(row["minute"])
            times = by_origin[row["origin"]]
            index = bisect_right(times, when)
            prior = times[index - 1] if index else None
            later = times[index] if index < len(times) else None
            if hourly_cutoff:
                if prior is None:
                    cutoff_counts["noPriorHour"] += 1
                else:
                    minutes_since_label = (when - prior) // 60
                    # nycflights13 includes reports through minute 51 of the labeled hour.
                    if minutes_since_label < 51:
                        cutoff_counts["beforeLastIncludedMinute"] += 1
                    elif minutes_since_label == 51:
                        cutoff_counts["atLastIncludedMinute"] += 1
                    else:
                        cutoff_counts["afterLastIncludedMinute"] += 1
            counts["noWeather"] += not times
            counts["noPrior"] += prior is None
            counts["exactMatches"] += prior == when
            if prior is not None and max_age_minutes is not None:
                within = when - prior <= 60 * max_age_minutes
                counts["priorFreshness"]["within" if within else "tooOld"] += 1
            if field is not None:
                values = populated[row["origin"]]
                position = bisect_right(values, when)
                latest_value = values[position - 1] if position else None
                if latest_value is None or (max_age_minutes is not None and when - latest_value > 60 * max_age_minutes):
                    field_counts["noEligibleValue"] += 1
                else:
                    key = row["origin"], latest_value
                    uses_by_origin_time[key] += 1
                    if measure_packets:
                        assignments.append((int(row["rownames"]), *key, field_values[key]))
                    category = "latestPopulated" if latest_value == prior else "earlierPopulatedOnly"
                    field_counts[category] += 1
            if later is not None:
                if prior is None or later - when < when - prior:
                    counts["nearestFuture"] += 1
                elif later - when == when - prior:
                    counts["pastFutureTies"] += 1
    if field is not None:
        counts["fieldReuse"] = {
            "eligibleFlights": uses_by_origin_time.total(),
            "distinctAirportTimestamps": len(uses_by_origin_time),
            "maxFlightsPerAirportTimestamp": max(uses_by_origin_time.values(), default=0)}
    if means:
        flight_sum = reading_sum = Decimal(0)
        for key, uses in uses_by_origin_time.items():
            value = finite_decimal(field_values[key])
            flight_sum += uses * value
            reading_sum += value
        counts["fieldMeans"] = {
            "perEligibleFlight": str(flight_sum / uses_by_origin_time.total()) if uses_by_origin_time else None,
            "perAssignedReading": str(reading_sum / len(uses_by_origin_time)) if uses_by_origin_time else None,
        }
    if threshold is not None:
        eligible = Counter()
        qualifying = Counter()
        qualifying_readings = 0
        for key, uses in uses_by_origin_time.items():
            origin, _ = key
            eligible[origin] += uses
            if finite_decimal(field_values[key]) >= threshold:
                qualifying[origin] += uses
                qualifying_readings += 1
        by_airport = {}
        for origin, total in sorted(flights_by_origin.items()):
            unknown = total - eligible[origin]
            by_airport[origin] = {"flights": total, "eligible": eligible[origin], "unknown": unknown,
                                  "minimumQualifying": qualifying[origin],
                                  "maximumQualifying": qualifying[origin] + unknown}
        counts["fieldThreshold"] = {"atLeast": str(threshold), "qualifyingFlights": qualifying.total(),
                                    "qualifyingReadings": qualifying_readings, "byOrigin": by_airport}
    if measure_packets:
        counts["fieldPacketSizes"] = field_packet_sizes(assignments, tokens, batch_size, budget)
    return counts


def verify_sql(flights, weather, sql, visibility_below=None):
    def records(path, include_visibility=False):
        with path.open(encoding="utf-8", newline="") as stream:
            for row in csv.DictReader(stream):
                key = (int(row["rownames"]), row["origin"], row["time_hour"])
                if include_visibility:
                    yield (*key, float(row["visib"]) if row.get("visib") else None)
                else:
                    yield key

    db = sqlite3.connect(":memory:")
    try:
        db.execute("CREATE TABLE flights (flight_id INTEGER PRIMARY KEY, origin TEXT, time_hour TEXT)")
        db.execute("CREATE TABLE weather (weather_id INTEGER PRIMARY KEY, origin TEXT, time_hour TEXT, visib REAL)")
        db.executemany("INSERT INTO flights VALUES (?,?,?)", records(flights))
        db.executemany("INSERT INTO weather VALUES (?,?,?,?)", records(weather, include_visibility=True))
        by_key = {(origin, hour): wid for wid, origin, hour, vis in records(weather, include_visibility=True)
                  if visibility_below is None or (vis is not None and vis < visibility_below)}
        expected = {fid: by_key.get((origin, hour)) for fid, origin, hour in records(flights)}
        db.execute("PRAGMA query_only = ON")
        result = db.execute(sql)
        if [col[0] for col in result.description] != ["flight_id", "weather_id"]:
            raise ValueError("Expected columns flight_id and weather_id")
        count = missing = 0
        for flight_id, weather_id in result:
            if flight_id not in expected:
                raise ValueError(f"Unexpected or duplicate flight {flight_id}")
            if expected.pop(flight_id) != weather_id:
                raise ValueError(f"Wrong weather for flight {flight_id}")
            count += 1
            missing += weather_id is None
        if expected:
            raise ValueError(f"Missing {len(expected)} flight IDs")
        print(f"Verified worker SQL: {count} unique flight IDs, {missing} null weather IDs.")
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("flights", type=Path)
    parser.add_argument("weather", type=Path)
    parser.add_argument("--rank-missing-hours", action="store_true",
                        help="List unknown temperatures in order of their effect on the freezing-count interval")
    parser.add_argument("--verify-sql", action="store_true", help="Verify the saved worker query in SQLite")
    parser.add_argument("--verify-host-sql", action="store_true", help="Verify both saved Claude Code queries")
    parser.add_argument("--verify-visibility-sql", action="store_true", help="Check the low-visibility enrichment query")
    parser.add_argument("--nearest-weather", action="store_true",
                        help="Compare nearest and prior same-airport readings at scheduled departure, preferring past on ties")
    parser.add_argument("--max-weather-age-minutes", type=int, metavar="N",
                        help="Also count prior observations at most N minutes old at scheduled departure")
    parser.add_argument("--weather-field", metavar="COLUMN",
                        help="Count flights with a nonblank value at the latest prior timestamp or only earlier, honoring the age limit")
    parser.add_argument("--field-packet-sizes", action="store_true",
                        help="Measure compact JSON bytes for flat and grouped eligible flight assignments")
    parser.add_argument("--field-batch-size", type=int, metavar="N",
                        help="Also measure grouped bytes within consecutive batches of N eligible flights")
    parser.add_argument("--field-payload-budget", type=int, metavar="TOKENS",
                        help="Count serialized flat and grouped packets above this inclusive token allowance")
    parser.add_argument("--tokens", action="store_true",
                        help="Also measure field packets with js-tiktoken o200k_base")
    parser.add_argument("--field-means", action="store_true",
                        help="Compare a numeric field averaged per eligible flight and per distinct assigned reading")
    parser.add_argument("--field-at-least", type=finite_decimal, metavar="VALUE",
                        help="Count eligible flights and distinct assigned readings meeting an inclusive threshold")
    parser.add_argument("--hourly-cutoff", action="store_true",
                        help="Compare departure minutes with the last included minute of the selected weather hour")
    parser.add_argument("--joint-maxima", action="store_true",
                        help="Screen airport-hours for simultaneous temperature >=80 F and gust >=30 mph")
    parser.add_argument("--joint-maxima-candidates", action="store_true",
                        help="Include station, UTC hour and published values for each double-threshold candidate")
    parser.add_argument("--joint-missing-reports", type=Path, metavar="ASOS_CSV",
                        help="Check missing-maximum candidates against UTC station/valid/tmpf/gust reports")
    parser.add_argument("--joint-archive-coverage", type=Path, metavar="ASOS_CSV",
                        help="Trace every qualifying raw station-hour to its hourly screen category")
    args = parser.parse_args()
    if args.field_means and args.weather_field is None:
        parser.error("--field-means requires --weather-field")
    if args.field_at_least is not None and args.weather_field is None:
        parser.error("--field-at-least requires --weather-field")
    if args.field_payload_budget is not None and (args.field_payload_budget < 0 or not args.tokens or args.field_batch_size is None):
        parser.error("--field-payload-budget requires a nonnegative allowance, --tokens and --field-batch-size")
    if args.field_batch_size is not None and (args.field_batch_size < 1 or not args.field_packet_sizes):
        parser.error("--field-batch-size requires a positive size and --field-packet-sizes")
    if args.tokens and not args.field_packet_sizes:
        parser.error("--tokens requires --field-packet-sizes")
    if args.field_packet_sizes and args.weather_field is None:
        parser.error("--field-packet-sizes requires --weather-field")
    if args.max_weather_age_minutes is not None and args.max_weather_age_minutes < 0:
        parser.error("--max-weather-age-minutes must be nonnegative")
    audit(args.flights, args.weather, args.rank_missing_hours)
    if args.joint_archive_coverage is not None:
        print(json.dumps(joint_archive_coverage(args.weather, args.joint_archive_coverage)))
    if args.joint_missing_reports is not None:
        print(json.dumps(missing_maxima_reports(args.weather, args.joint_missing_reports)))
    if args.joint_maxima or args.joint_maxima_candidates:
        print(json.dumps(joint_weather_maxima(args.weather, args.joint_maxima_candidates)))
    if args.nearest_weather or args.hourly_cutoff or args.max_weather_age_minutes is not None or args.weather_field is not None:
        print(json.dumps(compare_nearest_weather(args.flights, args.weather, args.max_weather_age_minutes, args.weather_field, args.field_packet_sizes, args.tokens, args.field_at_least, args.hourly_cutoff, args.field_batch_size, args.field_payload_budget, means=args.field_means)))
    if args.verify_sql:
        report = Path(__file__).with_name("receipts") / "flight-weather-sql.json"
        sql = json.loads(report.read_text(encoding="utf-8"))["answer"]
        verify_sql(args.flights, args.weather, sql)
    if args.verify_host_sql:
        report = Path(__file__).with_name("receipts") / "flight-weather-host-sql.json"
        for run in json.loads(report.read_text(encoding="utf-8"))["runs"]:
            print(run["arm"])
            sql = run["answer"].strip()
            if sql.startswith("```sql\n") and sql.endswith("\n```"):
                sql = sql[7:-4]
            verify_sql(args.flights, args.weather, sql)
    if args.verify_visibility_sql:
        report = Path(__file__).with_name("receipts") / "flight-visibility-sql.json"
        answer = json.loads(report.read_text(encoding="utf-8"))["answer"]
        sql = answer.strip().removeprefix("```sql\n").removesuffix("\n```")
        verify_sql(args.flights, args.weather, sql, visibility_below=3)

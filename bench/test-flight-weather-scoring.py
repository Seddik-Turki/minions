"""Negative controls for the flight-weather SQL scorer (standard library only)."""
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest


class FlightWeatherScoringTest(unittest.TestCase):
    def test_freezing_bounds_share_unknowns_by_airport_and_hour(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from itertools import product

        compare = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["compare_record_ids"]
        # A and C have no reading at 06:00. B has a row with a blank temperature.
        flights_by_hour = [("A", 5, 6), ("A", 5, 6), ("B", 6, 7), ("C", 5, 6), ("C", 6, 7)]
        known = {("A", 5): 40, ("B", 7): 32, ("C", 5): 40, ("C", 7): 40}
        differences = []
        for assignment in product((False, True), repeat=3):
            frozen = {key: temp <= 32 for key, temp in known.items()}
            frozen.update({(site, 6): value for site, value in zip("ABC", assignment)})
            differences.append(sum(frozen[site, actual] - frozen[site, scheduled]
                                   for site, scheduled, actual in flights_by_hour))
        with tempfile.TemporaryDirectory() as directory:
            flights, weather = (Path(directory) / name for name in ("flights.csv", "weather.csv"))
            weather.write_text("origin,time_hour,hour,temp\n" + "".join(
                f"{site},2013-01-01T{hour:02}:00:00Z,{hour},{temp}\n"
                for (site, hour), temp in {**known, ("B", 6): ""}.items()))
            flights.write_text("origin,time_hour,hour,dep_time,minute,dep_delay\n" + "".join(
                f"{site},2013-01-01T{start:02}:00:00Z,{start},{end * 100},0,{60 * (end - start)}\n"
                for site, start, end in flights_by_hour))
            output = StringIO()
            with redirect_stdout(output):
                compare(flights, weather, ("origin", "time_hour"), ("origin", "hour"), rank_missing_hours=True)
        self.assertEqual(output.getvalue().splitlines()[-2:],
                         ["A,2013-01-01T06:00:00Z,2,1", "B,2013-01-01T06:00:00Z,-1,0"])
        self.assertIn(f"departures: {min(differences)} to {max(differences)} "
                      "(3 unknown airport-hours, known contribution 1).", output.getvalue())

    def test_nearest_weather_can_use_future_observations(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["compare_nearest_weather"]
        with tempfile.TemporaryDirectory() as name:
            flights, weather = (Path(name) / filename for filename in ("flights.csv", "weather.csv"))
            flights.write_text("origin,time_hour,minute\n" + "".join(
                f"{origin},2013-01-01T05:00:00Z,{minute}\n"
                for origin, minute in [("A", 0), ("A", 30), ("A", 31), ("B", 15), ("C", 0)]))
            weather.write_text("origin,time_hour\nA,2013-01-01T06:00:00Z\nA,2013-01-01T05:00:00Z\nB,2013-01-01T06:00:00Z\n")
            self.assertEqual(compare(flights, weather), dict(flights=5, nearestFuture=2, pastFutureTies=1,
                                                             noPrior=2, noWeather=1, exactMatches=1))
            for limit, within, too_old in [(0, 1, 2), (30, 2, 1), (31, 3, 0)]:
                report = compare(flights, weather, max_age_minutes=limit)
                self.assertEqual(report["priorFreshness"], {"maxAgeMinutes": limit, "within": within, "tooOld": too_old})
                self.assertEqual(within + too_old + report["noPrior"], report["flights"])

    def test_joint_candidates_keep_station_hour_and_original_precision(self):
        screen = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["joint_weather_maxima"]
        with tempfile.TemporaryDirectory() as name:
            weather = Path(name) / "weather.csv"
            weather.write_text("origin,time_hour,temp,wind_gust\n"
                               "A,2013-01-01T05:00:00Z,80.00,30.0\n"
                               "B,2013-01-01T05:00:00Z,80,\n"
                               "C,2013-01-01T05:00:00Z,,29.9\n")
            counts = dict(ruledOut=1, bothMaximaMeet=1, missingMaximum=1)
            self.assertEqual(screen(weather), counts)
            self.assertEqual(screen(weather, True), {**counts, "candidates": [
                dict(origin="A", hourUtc="2013-01-01T05:00:00Z", hourlyTempF="80.00", hourlyGustMph="30.0")]})

    def test_missing_maxima_require_a_joint_witness_on_one_eligible_report(self):
        check = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["missing_maxima_reports"]
        with tempfile.TemporaryDirectory() as name:
            weather, raw = (Path(name) / f for f in ("weather.csv", "raw.csv"))
            weather.write_text("origin,time_hour,temp,wind_gust\n" + "".join(
                f"{site},2013-01-01T05:00:00Z,81,\n" for site in "ABCD"))
            raw.write_text("station,valid,tmpf,gust\nA,2013-01-01 05:00,M,M\n"
                           "A,2013-01-01 05:51,80,27\nB,2013-01-01 05:51,79,M\n"
                           "C,2013-01-01 05:51,80,M\nD,2013-01-01 05:52,80,27\n")
            self.assertEqual(check(weather, raw),
                             dict(confirmed=1, allReturnedRowsBelow=1, incomplete=1, noReports=1))

    def test_archive_coverage_includes_unlisted_and_below_threshold_hours(self):
        check = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["joint_archive_coverage"]
        with tempfile.TemporaryDirectory() as name:
            weather, raw = (Path(name) / f for f in ("weather.csv", "raw.csv"))
            weather.write_text("origin,time_hour,temp,wind_gust\n"
                               "A,2013-01-01T05:00:00Z,80,30\nB,2013-01-01T05:00:00Z,81,\n"
                               "C,2013-01-01T05:00:00Z,79,35\n")
            raw.write_text("station,valid,tmpf,gust\n" + "".join(
                f"{site},2013-01-01 05:{minute},80,27\n"
                for site, minute in [("A","10"), ("A","51"), ("B","10"), ("C","10"), ("D","10"), ("E","52")]))
            self.assertEqual(check(weather, raw), dict(qualifyingReports=5, qualifyingHours=4,
                             hourlyScreen=dict(bothMaximaMeet=1, missingMaximum=1, ruledOut=1, absentHour=1)))

    def test_archived_joint_weather_witnesses(self):
        from decimal import Decimal
        path = Path(__file__).with_name("receipts") / "weather-joint-station-reports.json"
        cases = json.loads(path.read_text(encoding="utf-8"))["cases"]
        self.assertEqual(len({(c["origin"], c["hourUtc"]) for c in cases}), 10)
        counts = []
        for case in cases:
            witnesses = []
            for stamp, temp, gust in case["reports"]:
                self.assertEqual(stamp[:13].replace(" ", "T"), case["hourUtc"][:13])
                self.assertLessEqual(int(stamp[-2:]), 51)
                if temp != "M" and gust != "M" and Decimal(temp) >= 80 and Decimal(gust) * Decimal("1.15078") >= 30:
                    witnesses.append(stamp)
            self.assertEqual(witnesses, case["qualifyingTimesUtc"])
            counts.append(len(witnesses))
        self.assertEqual((sum(counts), counts.count(0)), (10, 1))
        self.assertEqual(sum(len(c["reports"]) for c in cases), 16)

    def test_aggregate_minute_cutoff(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["compare_nearest_weather"]
        with tempfile.TemporaryDirectory() as name:
            flights, weather = (Path(name) / filename for filename in ("flights.csv", "weather.csv"))
            flights.write_text("origin,time_hour,minute\n" + "".join(
                f"{origin},2013-01-01T{hour}:00:00Z,{minute}\n"
                for origin, hour, minute in [("A", "05", 50), ("A", "05", 51), ("A", "05", 52),
                                             ("A", "06", 0), ("B", "05", 10)]))
            weather.write_text("origin,time_hour\nA,2013-01-01T05:00:00Z\n")
            self.assertEqual(compare(flights, weather, hourly_cutoff=True)["hourlyAggregateCutoff"],
                             dict(beforeLastIncludedMinute=1, atLastIncludedMinute=1,
                                  afterLastIncludedMinute=2, noPriorHour=1))

    def test_field_coverage_counts_zero_and_respects_age(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["compare_nearest_weather"]
        with tempfile.TemporaryDirectory() as name:
            flights, weather = (Path(name) / filename for filename in ("flights.csv", "weather.csv"))
            flights.write_text("origin,time_hour,minute\n" + "".join(
                f"A,2013-01-01T05:00:00Z,{minute}\n" for minute in (0, 10, 11)))
            weather.write_text("origin,time_hour,gust\nA,2013-01-01T05:00:00Z,0\nA,2013-01-01T05:10:00Z, \n")
            report = compare(flights, weather, 10, "gust")
            self.assertEqual(report["fieldCoverage"],
                             dict(field="gust", latestPopulated=1, earlierPopulatedOnly=1, noEligibleValue=1))
            self.assertEqual(report["fieldReuse"], dict(eligibleFlights=2, distinctAirportTimestamps=1,
                                                       maxFlightsPerAirportTimestamp=2))
            with weather.open("a") as stream:
                stream.write("B,2013-01-01T05:00:00Z,0\n")
            with flights.open("a") as stream:
                stream.write("B,2013-01-01T05:00:00Z,0\n")
            self.assertEqual(compare(flights, weather, 10, "gust")["fieldReuse"],
                             dict(eligibleFlights=3, distinctAirportTimestamps=2, maxFlightsPerAirportTimestamp=2))
            for cutoff, expected in [(0, (3, 2)), (1, (0, 0))]:
                result = compare(flights, weather, 10, "gust", threshold=cutoff)["fieldThreshold"]
                self.assertEqual((result["qualifyingFlights"], result["qualifyingReadings"]), expected)
            with flights.open("a") as stream:
                stream.write("C,2013-01-01T05:00:00Z,0\n")
            airports = compare(flights, weather, 10, "gust", threshold=0)["fieldThreshold"]["byOrigin"]
            self.assertEqual(airports, {
                "A": dict(flights=3, eligible=2, unknown=1, minimumQualifying=2, maximumQualifying=3),
                "B": dict(flights=1, eligible=1, unknown=0, minimumQualifying=1, maximumQualifying=1),
                "C": dict(flights=1, eligible=0, unknown=1, minimumQualifying=0, maximumQualifying=1)})
            with self.assertRaisesRegex(ValueError, "Unknown weather field"):
                compare(flights, weather, 10, "absent")

    def test_field_means_keep_assignment_weights_and_distinct_reading_ids(self):
        compare = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["compare_nearest_weather"]
        with tempfile.TemporaryDirectory() as name:
            flights, weather = (Path(name) / filename for filename in ("flights.csv", "weather.csv"))
            flights.write_text("origin,time_hour,minute\n" + "".join(
                f"A,2013-01-01T05:00:00Z,{minute}\n" for minute in (0, 1, 10, 20, 50)))
            weather.write_text("origin,time_hour,gust\n"
                               "A,2013-01-01T05:00:00Z,0\n"
                               "A,2013-01-01T05:10:00Z,12\n"
                               "A,2013-01-01T05:20:00Z,12\n")
            report = compare(flights, weather, 1, "gust", means=True)
            self.assertEqual(report["fieldMeans"], dict(perEligibleFlight="6", perAssignedReading="8"))
            self.assertEqual(report["fieldCoverage"]["noEligibleValue"], 1)
            flights.write_text("origin,time_hour,minute\nA,2013-01-01T05:00:00Z,50\n")
            empty = compare(flights, weather, 1, "gust", means=True)
            self.assertEqual(empty["fieldMeans"], dict(perEligibleFlight=None, perAssignedReading=None))

    def test_packet_budget_counts_each_layout_at_the_inclusive_boundary(self):
        summarize = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["summarize_packet_tokens"]
        result = summarize([9, 6, 7, 7, 6, 8], 7)
        self.assertEqual(result["flatTokens"], 22)
        self.assertEqual(result["groupedTokens"], 21)
        self.assertEqual(result["payloadBudget"], {"tokens": 7,
            "flat": {"largestPacketTokens": 9, "packetsOverBudget": 1},
            "grouped": {"largestPacketTokens": 8, "packetsOverBudget": 1}})
        self.assertEqual(summarize([], 0)["payloadBudget"]["flat"], {"largestPacketTokens": None, "packetsOverBudget": 0})

    def test_grouped_field_packet_sizes(self):
        measure = runpy.run_path(str(Path(__file__).with_name("survey-flight-weather-join.py")))["field_packet_sizes"]
        rows = [(2, "A", 0, "0"), (3, "B", 0, "0"), (4, "A", 0, "0")]
        flat = b'[[2,"A",0,"0"],[3,"B",0,"0"],[4,"A",0,"0"]]'
        grouped = b'[["A",0,"0",[2,4]],["B",0,"0",[3]]]'
        self.assertEqual(measure(rows), {"flatBytes": len(flat), "groupedBytes": len(grouped)})
        self.assertEqual(measure([]), {"flatBytes": 2, "groupedBytes": 2})
        split = measure(rows, batch_size=2)["batches"]
        self.assertEqual((split["packets"], split["readingGroups"], split["repeatedReadingGroups"]), (2, 3, 1))
        expected = [b'[["A",0,"0",[2]],["B",0,"0",[3]]]', b'[["A",0,"0",[4]]]']
        self.assertEqual(split["groupedBytes"], sum(map(len, expected)))
        self.assertEqual(measure(rows, batch_size=3)["batches"]["groupedBytes"], len(grouped))
        self.assertEqual(measure([], batch_size=2)["batches"]["packets"], 0)
        # A, B, A is one return after a gap when each flight is a packet.
        singles = measure(rows, batch_size=1)["batches"]
        self.assertEqual((singles["adjacentOnlyDistinct"], singles["returnsAfterGap"]), (3, 1))
        self.assertEqual((split["adjacentOnlyDistinct"], split["returnsAfterGap"]), (2, 0))

    def test_worker_field_layouts(self):
        path = Path(__file__).parent / "receipts" / "weather-field-layouts.json"
        fixture = json.loads(path.read_text(encoding="utf-8"))
        layouts = {}
        for run in fixture["runs"]:
            rows = json.loads(run["terminalOutput"].splitlines()[1])
            if run["layout"] == "grouped":
                rows = [[fid, airport, stamp, gust] for airport, stamp, gust, ids in rows for fid in ids]
            layouts[run["layout"]] = sorted(rows)
            eligible = [row for row in rows if row[3] >= 20]
            key = [len(eligible), len({(r[1], r[2]) for r in eligible}), sorted(r[0] for r in eligible)]
            self.assertEqual(key, fixture["expected"])
            answer, _ = json.JSONDecoder().raw_decode(run["answer"])
            self.assertEqual(answer, key)
            with self.assertRaises(json.JSONDecodeError):
                json.loads(run["answer"])
        self.assertEqual(layouts["flat"], layouts["grouped"])

    def test_publication_cutoff_receipt(self):
        path = Path(__file__).parent / "receipts" / "weather-publication-cutoff.json"
        fixture = json.loads(path.read_text(encoding="utf-8"))
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        for table, schema in zip(("flights", "weather"), fixture["terminalOutput"].splitlines()):
            db.execute("CREATE TABLE " + schema)
            rows = fixture[table]
            placeholders = ",".join("?" for _ in rows[0])
            db.executemany(f"INSERT INTO {table} VALUES ({placeholders})", rows)
        db.execute("PRAGMA query_only = ON")
        for run, expected_errors in zip(fixture["runs"], ([2, 3], []), strict=True):
            sql = run["answer"].removeprefix("```sql\n").removesuffix("\n```")
            rows = list(db.execute(sql))
            errors = [expected[0] for row, expected in zip(rows, fixture["expected"], strict=True)
                      if list(row) != expected]
            self.assertEqual(errors, expected_errors)

    def test_visibility_receipt(self):
        bench = Path(__file__).parent
        verify = runpy.run_path(str(bench / "survey-flight-weather-join.py"))["verify_sql"]
        receipt = json.loads((bench / "receipts/flight-visibility-sql.json").read_text(encoding="utf-8"))
        sql = receipt["answer"].strip().removeprefix("```sql\n").removesuffix("\n```")
        with tempfile.TemporaryDirectory() as name:
            flights = Path(name) / "flights.csv"
            weather = Path(name) / "weather.csv"
            flights.write_text("rownames,origin,time_hour\n1,JFK,01\n2,JFK,02\n3,LGA,01\n4,LGA,02\n",
                               encoding="utf-8")
            weather.write_text("rownames,origin,time_hour,visib\n9,JFK,01,2.9\n10,JFK,02,3\n11,LGA,01,\n",
                               encoding="utf-8")
            verify(flights, weather, sql, visibility_below=3)
            base = ("SELECT flight_id, weather_id FROM flights f LEFT JOIN weather w "
                    "ON f.origin = w.origin AND f.time_hour = w.time_hour ")
            for clause, reason in [
                ("AND w.visib <= 3", "Wrong weather"),
                ("AND COALESCE(w.visib, 0) < 3", "Wrong weather"),
                ("WHERE w.visib < 3", "Missing"),
            ]:
                with self.subTest(clause=clause), self.assertRaisesRegex(ValueError, reason):
                    verify(flights, weather, base + clause, visibility_below=3)

    def test_invalid_queries(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            script = Path(__file__).with_name("survey-flight-weather-join.py")
            verify = runpy.run_path(str(script))["verify_sql"]
            flights, weather = root / "flights.csv", root / "weather.csv"
            flights.write_text("rownames,origin,time_hour\n1,JFK,01\n2,LGA,01\n", encoding="utf-8")
            weather.write_text("rownames,origin,time_hour\n9,JFK,01\n", encoding="utf-8")
            for query, reason in [
                ("SELECT 1 AS id, 9 AS weather_id", "columns"),
                ("SELECT 1 AS flight_id, 9 AS weather_id", "Missing"),
                ("SELECT flight_id, 9 AS weather_id FROM flights", "Wrong weather"),
                ("SELECT 1 AS flight_id, 9 AS weather_id FROM flights", "duplicate"),
            ]:
                with self.subTest(query=query):
                    with self.assertRaisesRegex(ValueError, reason):
                        verify(flights, weather, query)


if __name__ == "__main__":
    unittest.main()

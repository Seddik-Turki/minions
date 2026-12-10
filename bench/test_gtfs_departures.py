import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class ScheduledTripMatchTest(unittest.TestCase):
    def test_departure_gap_requires_both_endpoints_and_checks_inside(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,service_id,route_pattern_id\na,S,P\nb,S,Q\nc,T,P\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,departure_time,pickup_type\n"
                              "a,X,25:30:00,0\na,X,25:00:00,\na,X,25:00:00,0\na,X,25:04:00,1\n"
                              "b,X,25:05:00,0\nc,X,25:06:00,0\na,Y,25:07:00,0\na,X,25:45:00,0\n")
            cli = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--service-date", "2026-12-07", "--departure-gap", "P", "X", "25:00:00"]
            for end, found, consecutive, middle in [("25:30:00", True, True, None),
                                                   ("25:45:00", True, False, "25:30:00"),
                                                   ("25:10:00", False, False, None)]:
                report = json.loads(subprocess.check_output(cli + [end]))
                self.assertEqual((report["endFound"], report["consecutive"], report["firstInterveningDeparture"]),
                                 (found, consecutive, middle))

    def test_display_coordinates_round_half_away_from_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name,stop_lat,stop_lon,location_type\n"
                              "edge,Edge,1.25,-1.25,0\nexact,Exact,1.30,-1.30,0\n"
                              "inner,Inner,1.249999,-1.249999,0\nstation,Station,1.30,-1.30,1\n")
            cli = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path]
            point = ["--stops-at-coordinates", "1.3", "-1.3"]
            exact = json.loads(subprocess.check_output(cli + point))
            self.assertEqual([row["stopId"] for row in exact["stops"]], ["exact"])
            self.assertNotIn("coordinateDecimals", exact)
            rounded = json.loads(subprocess.check_output(cli + point + ["--coordinate-decimals", "1"]))
            self.assertEqual(rounded["coordinateDecimals"], 1)
            self.assertEqual([row["stopId"] for row in rounded["stops"]], ["edge", "exact"])
            for options in [["--coordinate-decimals", "1"], point + ["--coordinate-decimals", "-1"]]:
                run = subprocess.run(cli + options, capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (2, b""))

    def test_regular_handoff_filters_each_stop_before_grouping_by_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("routes.txt", "route_id\nA\nB\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,service_id\nX,A,S\nY,B,S\n")
                feed.writestr("stops.txt", "stop_id,parent_station\np,\na,p\nb,p\nc,p\nd,p\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,pickup_type,drop_off_type\n"
                              "X,a,1,\nX,b,1,2\nY,c,0,1\nY,d,3,1\n")
            cli = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path]
            day = ["--service-date", "2026-12-07"]
            plain = json.loads(subprocess.check_output(cli + ["--shared-places", "A", "B"] + day))
            def filtered(left, right):
                return json.loads(subprocess.check_output(cli + ["--shared-places", left, right, "--regular-handoff"] + day))
            forward = filtered("A", "B")
            self.assertEqual(forward["sharedPlaces"], [{"placeId": "p", "stopIdsByRoute": {"A": ["a"], "B": ["c"]}}])
            self.assertEqual(forward["routeCoverage"], plain["routeCoverage"])
            self.assertEqual(plain["sharedPlaces"][0]["stopIdsByRoute"], {"A": ["a", "b"], "B": ["c", "d"]})
            self.assertEqual(filtered("B", "A")["sharedPlaces"], [])
            invalid = subprocess.run(cli + ["--regular-handoff"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))

    def test_dated_shared_places_keeps_per_route_stops_and_ignores_inactive_trips(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("routes.txt", "route_id\nA\nB\nC\nD\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,service_id\nX,A,S\nY,B,S\nZ,B,T\nW,D,S\n")
                feed.writestr("stops.txt", "stop_id,parent_station\np,\na,p\nb,p\ns,\nu,\nz,\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id\nX,a\nY,b\nX,s\nY,s\nX,a\nX,u\nZ,u\nW,z\n")
            cli = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path, "--shared-places"]
            day = ["--service-date", "2026-12-07"]
            result = json.loads(subprocess.check_output(cli + ["A", "B"] + day))
            self.assertEqual(result["sharedPlaces"], [
                {"placeId": "p", "stopIdsByRoute": {"A": ["a"], "B": ["b"]}},
                {"placeId": "s", "stopIdsByRoute": {"A": ["s"], "B": ["s"]}}])
            self.assertEqual(result["routeCoverage"]["A"], {"scheduledTrips": 1, "visitedPlaces": 3})
            for route, trips, places in [("C", 0, 0), ("D", 1, 1)]:
                empty = json.loads(subprocess.check_output(cli + ["A", route] + day))
                self.assertEqual(empty["sharedPlaces"], [])
                self.assertEqual(empty["routeCoverage"][route], {"scheduledTrips": trips, "visitedPlaces": places})
            for args, code in [(["A", "B"], 2), (["A", "Q"] + day, 1), (["A", "A"] + day, 1)]:
                result = subprocess.run(cli + args, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (code, b""))

    def test_direct_ride_needs_regular_visits_in_order_on_one_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,arrival_time,departure_time,pickup_type,drop_off_type,start_pickup_drop_off_window\n"
                              "T,A,104,,,0,0,\nT,B,75,,,0,1,\nT,B,9,,,0,0,\nT,A,50,,,0,0,\n"
                              "T,B,120,,,0,0,\nT,A,12,,,2,0,\nT,B,60,,,0,0,08:00:00\nU,C,1,,,0,0,\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path, "--direct-ride", "T"]
            for stops, expected in [(("A","B"), (50,120)), (("A","A"), (50,104)), (("A","C"), None)]:
                witness = json.loads(subprocess.check_output(cmd + list(stops)))["witness"]
                self.assertEqual(witness, dict(zip(("boardSequence","alightSequence"),expected)) if expected else None)

            for via, expected in [("B", {"boardSequence": 50, "viaSequence": 75, "alightSequence": 104}),
                                  ("A", None), ("C", None)]:
                result = json.loads(subprocess.check_output(cmd + ["A", "A", "--via-stop", via]))
                self.assertEqual(result["viaStop"], via)
                self.assertEqual(result["witness"], expected)

    def test_dated_direct_ride_distinguishes_inactive_trip_and_absent_witness(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("feed_info.txt", "feed_start_date,feed_end_date\n20261207,20261209\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,service_id\nT,S\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,arrival_time,departure_time\nT,A,5,,\nT,B,20,,\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path, "--direct-ride"]
            for dest,day,active,witness in [("B","07",True,{"boardSequence":5,"alightSequence":20}),
                                            ("C","07",True,None), ("B","08",False,None)]:
                result = json.loads(subprocess.check_output(cmd + ["T","A",dest,"--service-date","2026-12-"+day]))
                self.assertEqual((result["serviceId"], result["scheduled"], result["witness"]), ("S", active, witness))
            for trip,day in [("T","10"),("unknown","07")]:
                result = subprocess.run(cmd + [trip,"A","B","--service-date","2026-12-"+day], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (1, b""))

    def test_route_ride_counts_only_ordered_active_trips_and_selects_stable_witness(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nB,R,0,S\nZ,R,0,S\nA,R,0,S\nX,R,1,S\nC,R,0,OFF\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,arrival_time,departure_time\n"
                              "A,b,30,,\nA,a,0,,\nB,a,2,,\nB,b,9,,\nZ,b,1,,\nZ,a,2,,\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--route-ride","R","0","a","b","--service-date"]
            result = json.loads(subprocess.check_output(cmd + ["2026-12-07"]))
            self.assertEqual((result["scheduledTrips"],result["matchingTrips"]), (3,2))
            self.assertEqual(result["witness"], {"tripId":"A","boardSequence":0,"alightSequence":30})
            self.assertNotIn("endpointTrips", result)
            for via, expected in [([], 2), (["--via-stop", "missing"], 0)]:
                detailed = json.loads(subprocess.check_output(cmd + ["2026-12-07", "--endpoint-counts", *via]))
                self.assertEqual(detailed["endpointTrips"], {"boarding":3,"alighting":3,"both":3,"inOrder":2})
                self.assertEqual(detailed["matchingTrips"], expected)
            inactive = json.loads(subprocess.check_output(cmd + ["2026-12-08"]))
            self.assertEqual((inactive["scheduledTrips"],inactive["matchingTrips"],inactive["witness"]), (0,0,None))

    def test_route_name_keeps_all_short_and_long_matches(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("routes.txt", "route_id,route_short_name,route_long_name\n"
                              "B,Town,Town\nA,01,Town\nC,town,Elsewhere\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path, "--route-name"]
            rows = json.loads(subprocess.check_output(cmd + ["Town"]))["routes"]
            self.assertEqual(rows, [{"routeId": "A", "shortName": "01", "longName": "Town"},
                                    {"routeId": "B", "shortName": "Town", "longName": "Town"}])
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["TOWN"]))["routes"], [])

    def test_route_name_boarding_stop_keeps_active_regular_visits(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("routes.txt", "route_id,route_short_name\nA,Bus\nB,Bus\nC,Bus\n")
                feed.writestr("trips.txt", "route_id,trip_id,service_id\nA,T,S\nB,U,S\nB,V,OFF\nC,W,OFF\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,pickup_type\nT,01,\nT,01,0\nU,01,2\nU,1,0\nV,01,0\nW,01,0\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path, "--route-name", "Bus"]
            for stop, ids in [("01", ["A"]), ("1", ["B"]), ("X", [])]:
                result = json.loads(subprocess.check_output(cmd + ["--service-date", "2026-12-07", "--boarding-stop", stop]))
                self.assertEqual((result["unfilteredRoutes"], result["scheduledRoutes"], result["boardingStop"]), (3, 2, stop))
                self.assertEqual([r["routeId"] for r in result["routes"]], ids)
            self.assertEqual(subprocess.run(cmd + ["--boarding-stop", "01"], capture_output=True).returncode, 2)

    def test_route_name_applies_service_exceptions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("routes.txt", "route_id,route_short_name\nA,Bus\nB,Bus\n")
                feed.writestr("trips.txt", "route_id,service_id\nA,BASE\nB,EXTRA\n")
                feed.writestr("calendar.txt", "service_id,start_date,end_date,monday,tuesday\nBASE,20261201,20261210,1,0\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nBASE,20261207,2\nEXTRA,20261207,1\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--route-name", "Bus", "--service-date"]
            for day, ids in [("2026-12-07", ["B"]), ("2026-12-08", [])]:
                result = json.loads(subprocess.check_output(cmd + [day]))
                self.assertEqual((result["serviceDate"], result["unfilteredRoutes"]), (day, 2))
                self.assertEqual([row["routeId"] for row in result["routes"]], ids)

    def test_accessibility_shortlist_counts_active_regular_rows_and_inherits_flags(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "service_id,trip_id\nS,T\nOFF,U\n")
                feed.writestr("stops.txt", "stop_id,parent_station,wheelchair_boarding\n"
                              "A,,0\nB,,\nP,,1\nC,P,0\nD,P,2\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,pickup_type\n"
                              "T,B,0\nT,A,\nT,B,0\nT,A,0\nT,C,0\nT,D,0\nT,B,2\nU,B,0\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--accessibility-shortlist", "1", "--service-date", "2026-12-07"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result["regularPickupRows"], 6)
            self.assertEqual((result["unknownStops"], result["unknownPickupRows"]), (2, 4))
            self.assertEqual(result["stops"], [{"stopId": "A", "name": None, "pickupRows": 2}])
            self.assertEqual(result["selectedPickupRows"], 2)
            self.assertEqual((result["cutoffPickupRows"], result["omittedAtCutoff"]), (2, 1))
            cmd[cmd.index("--accessibility-shortlist") + 1] = "3"
            all_stops = json.loads(subprocess.check_output(cmd))
            self.assertEqual((all_stops["cutoffPickupRows"], all_stops["omittedAtCutoff"]), (2, 0))
            cmd[-1] = "2026-12-08"
            empty = json.loads(subprocess.check_output(cmd))
            self.assertEqual((empty["cutoffPickupRows"], empty["omittedAtCutoff"]), (None, 0))

    def test_range_shortlist_weights_services_by_active_dates(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\n"
                              "S,20261207,1\nS,20261208,1\nS,20261209,1\nT,20261208,1\n")
                feed.writestr("trips.txt", "trip_id,service_id\ns,S\nt,T\n")
                feed.writestr("stops.txt", "stop_id,wheelchair_boarding\nA,0\nB,0\nC,1\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id\ns,A\ns,C\nt,B\nt,B\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--accessibility-shortlist", "1", "--service-date", "2026-12-07", "--through"]
            result = json.loads(subprocess.check_output(cmd + ["2026-12-10"]))
            self.assertEqual((result["startDate"], result["endDate"], result["serviceDays"]),
                             ("2026-12-07", "2026-12-10", 4))
            self.assertEqual((result["regularPickupRows"], result["unknownPickupRows"]), (8, 5))
            self.assertEqual(result["stops"], [{"stopId": "A", "name": None, "pickupRows": 3}])

    def test_accessibility_queue_distinguishes_flexible_service_from_missing_locations(self):
        cases = [
            ("trip_id", "T", "needs a location column"),
            ("trip_id", "", "needs a location column"),
            ("trip_id,stop_id", "T,", "exactly one populated location"),
            ("trip_id,stop_id,location_id", "T,A,Z", "exactly one populated location"),
            ("trip_id,location_group_id,location_id", "T,G,Z", "exactly one populated location"),
            ("trip_id,location_group_id", "T,G", None),
            ("trip_id,location_id", "T,Z", None),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            for header, row, error in cases:
                with self.subTest(header=header, row=row):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                        feed.writestr("trips.txt", "trip_id,service_id\nT,S\n")
                        feed.writestr("stops.txt", "stop_id,wheelchair_boarding\nA,0\n")
                        feed.writestr("stop_times.txt", header + "\n" + row)
                    result = subprocess.run([sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"),
                                             path, "--accessibility-shortlist", "1", "--service-date", "2026-12-07"],
                                            capture_output=True)
                    if error:
                        self.assertEqual((result.returncode, result.stdout), (1, b""))
                        self.assertIn(error.encode(), result.stderr)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(json.loads(result.stdout)["regularPickupRows"], 0)

    def test_accessibility_profiles_preserve_empty_and_nonconsecutive_dates(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\nT,20261209,1\n")
                feed.writestr("trips.txt", "trip_id,service_id\ns,S\nt,T\n")
                feed.writestr("stops.txt", "stop_id,wheelchair_boarding\nA,0\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id\ns,A\nt,A\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"),
                   path, "--accessibility-profiles"]
            result = json.loads(subprocess.check_output(cmd + ["2026-12-07", "2026-12-09"]))
            self.assertEqual(result, [
                {"serviceDates": ["2026-12-07", "2026-12-09"], "stopCounts": [["A", 1]]},
                {"serviceDates": ["2026-12-08"], "stopCounts": []}])
            bad = subprocess.run(cmd + ["2026-12-09", "2026-12-07"], capture_output=True)
            self.assertEqual((bad.returncode, bad.stdout), (1, b""))
            self.assertIn(b"end date precedes start date", bad.stderr)

    def test_accessibility_shortlist_rejects_unresolvable_trip_joins(self):
        cases = [
            ("T,S", "missing", "stop_times.txt: unknown trip_id 'missing'"),
            ("T,S", "", "stop_times.txt: unknown trip_id ''"),
            ("T,S\nT,OFF", "T", "trips.txt: duplicate trip_id 'T'"),
            ("T,S\nT,S", "T", "trips.txt: duplicate trip_id 'T'"),
            (",S", "", "trips.txt: empty trip_id"),
            ("T,", "T", "trips.txt: empty service_id for trip 'T'"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--accessibility-shortlist", "1", "--service-date", "2026-12-07"]
            for roster, referenced, diagnostic in cases:
                with self.subTest(roster=roster, referenced=referenced):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                        feed.writestr("trips.txt", f"trip_id,service_id\n{roster}\n")
                        feed.writestr("stops.txt", "stop_id\nA\n")
                        feed.writestr("stop_times.txt", f"trip_id,stop_id\n{referenced},A\n")
                    result = subprocess.run(cmd, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(diagnostic, result.stderr)

    def test_destination_must_allow_regular_dropoff_after_this_boarding_visit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,0,S\n")
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,departure_time,drop_off_type\n"
                              "T,22,D,,3\nT,20,A,08:00,0\nT,10,D,,\nT,2,A,08:00,1\nT,1,D,,0\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--trip-matches", "R", "0", "A", "08:00", "--service-date", "2026-12-07", "--drop-off-stop", "D"]
            result = json.loads(subprocess.check_output(cmd))
            self.assertEqual(result["unfilteredVisits"], 2)
            cancelled = json.loads(subprocess.check_output(cmd + ["--exclude-trip", "T"]))
            self.assertEqual((cancelled["unfilteredVisits"], cancelled["distinctTrips"], cancelled["visits"]),
                             (2, 0, []))
            self.assertEqual(cancelled["excludedTripId"], "T")
            unrelated = json.loads(subprocess.check_output(cmd + ["--exclude-trip", "t"]))
            self.assertEqual(unrelated["visits"], result["visits"])

            visit, = result["visits"]
            self.assertEqual((visit["stopSequence"], visit["lastRegularDropOffSequence"]), (2, 10))
            self.assertEqual(visit["firstRegularDropOff"], {"stopSequence": 10, "arrivalTime": None})
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["--previous-call", "A", "08:00"]))["visits"], [])
            self.assertEqual(subprocess.run(cmd + ["--arrivals"], capture_output=True).returncode, 2)

    def test_loop_destination_arrival_uses_first_eligible_later_visit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,0,S\n")
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,departure_time,arrival_time,drop_off_type\n"
                              "T,30,D,24:12:00,24:10:00,0\nT,3,D,,24:01:00,1\nT,20,A,24:00:00,,0\n"
                              "T,10,D,24:00:00,,0\nT,2,A,24:00:00,,0\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--trip-matches", "R", "0", "A", "24:00:00", "--service-date", "2026-12-07", "--drop-off-stop", "D"]
            first, second = json.loads(subprocess.check_output(cmd))["visits"]
            self.assertEqual(first["firstRegularDropOff"], {"stopSequence": 10, "arrivalTime": None,
                                                            "arrivalNoLaterThanDeparture": "24:00:00"})
            self.assertEqual(second["firstRegularDropOff"], {"stopSequence": 30, "arrivalTime": "24:10:00"})
            self.assertEqual([v["lastRegularDropOffSequence"] for v in (first, second)], [30, 30])

    def test_arrival_filters_use_dropoff_and_adjacent_arrival_clocks(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,0,S\nU,R,0,S\n")
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,arrival_time,departure_time,pickup_type,drop_off_type\n"
                              "T,1,A,08:00:00,08:02:00,0,0\nT,2,B,08:10:00,,1,0\n"
                              "U,1,B,08:10:00,08:10:00,0,1\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path,
                   "--trip-matches", "R", "0", "B", "08:10:00", "--service-date", "2026-12-07"]
            departure, = json.loads(subprocess.check_output(cmd))["visits"]
            self.assertEqual(departure["tripId"], "U")
            def arrivals(previous):
                return json.loads(subprocess.check_output(cmd + ["--arrivals", "--previous-call", "A", previous]))
            result = arrivals("08:00:00")
            self.assertEqual(result["arrivalTime"], "08:10:00")
            visit, = result["visits"]
            self.assertEqual(visit["tripId"], "T")
            self.assertEqual(visit["previousCall"]["arrivalTime"], "08:00:00")
            self.assertEqual(arrivals("08:02:00")["visits"], [])

    def test_check_clock_shift_handles_service_day_boundaries_and_exceptions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,arrival_time,departure_time,pickup_type\n"
                              "A,1,X,23:58:00,23:59:00,0\nA,2,Y,24:02:00,24:03:00,0\n"
                              "B,5,X,24:00:00,24:01:00,0\nB,9,Y,24:04:00,24:05:00,0\n"
                              "C,1,X,23:58:00,23:59:00,1\nD,1,X,23:58:00,23:59:00,0\n"
                              "E,1,X,,23:59:00,0\n"
                              "F,1,X,24:00:00,24:01:00,0\nF,2,Y,24:05:00,24:06:00,0\n"
                              "G,1,X,00:00:00,00:00:00,0\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), path]
            def shift(left, right):
                return json.loads(subprocess.check_output(cmd + ["--compare-trip-visits", left, right,
                                                                 "--check-clock-shift"]))["clockShift"]
            self.assertEqual(shift("A", "B"), {"seconds": 120, "firstException": None})
            self.assertEqual(shift("B", "A"), {"seconds": -120, "firstException": None})
            self.assertEqual(shift("A", "F")["firstException"], {
                "position": 2, "field": "arrival_time", "left": "24:02:00", "right": "24:05:00",
                "stopId": "Y", "predictedRight": "24:04:00"})
            self.assertEqual(shift("A", "G")["firstException"]["predictedRight"], "-00:01:00")
            self.assertEqual(shift("A", "C")["firstException"]["field"], "pickup_type")
            self.assertEqual(shift("A", "D")["firstException"], {"position": 2, "field": "visit", "missingSide": "right"})
            missing = subprocess.run(cmd + ["--compare-trip-visits", "A", "E", "--check-clock-shift"],
                                     capture_output=True, text=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertEqual(missing.stdout, "")
            self.assertIn("right stop_sequence 1 needs a service-day arrival_time", missing.stderr)

    def test_compare_same_trip_id_in_separate_feeds(self):
        with tempfile.TemporaryDirectory() as tmp:
            old, new = (Path(tmp) / name for name in ("old.zip", "new.zip"))
            for path, time in ((old, "24:01:00"), (new, "24:03:00")):
                with ZipFile(path, "w") as feed:
                    feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,arrival_time,departure_time\n"
                                  f"T,20,B,{time},{time}\nT,5,A,23:57:00,23:57:00\n")
            cmd = [sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"), old,
                   "--compare-trip-visits", "T", "T"]
            self.assertIsNone(json.loads(subprocess.check_output(cmd))["firstDifference"])
            result = json.loads(subprocess.check_output(cmd + ["--against-feed", new]))
            diff = result["firstDifference"]
            self.assertEqual((diff["position"], diff["left"]["stop_id"]), (2, "B"))
            self.assertEqual((diff["left"]["arrival_time"], diff["right"]["arrival_time"]),
                             ("24:01:00", "24:03:00"))

    def test_cross_feed_errors_identify_the_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            valid, empty, missing = (Path(tmp) / name for name in ("ok.zip", "empty.zip", "missing.zip"))
            header = "trip_id,stop_sequence,stop_id,arrival_time,departure_time\n"
            for path, row in ((valid, "T,1,A,08:00:00,08:00:00\n"), (empty, "")):
                with ZipFile(path, "w") as feed:
                    feed.writestr("stop_times.txt", header + row)
            for left, right, side in ((empty, valid, "left"), (valid, empty, "right"),
                                      (missing, valid, "left"), (valid, missing, "right")):
                with self.subTest(left=left, right=right):
                    run = subprocess.run([sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"),
                                          left, "--compare-trip-visits", "T", "T", "--against-feed", right],
                                         capture_output=True, text=True)
                    self.assertEqual(run.returncode, 1)
                    self.assertEqual(run.stdout, "")
                    self.assertIn(f"{side} feed:", run.stderr)
                    self.assertNotIn(tmp, run.stderr)
                    if empty in (left, right):
                        self.assertIn("no stop times for trip 'T'", run.stderr)

    def test_cross_feed_bad_row_reports_its_physical_end_after_blank_lines(self):
        header = "trip_id,stop_sequence,stop_id,arrival_time,departure_time\r\n"
        with tempfile.TemporaryDirectory() as tmp:
            valid, broken = (Path(tmp) / name for name in ("ok.zip", "broken.zip"))
            for path, data in [(valid, "T,1,A,08:00:00,08:00:00\r\n"),
                               (broken, '\r\n\r\nT,1,"two\r\nlines",08:00:00\r\n')]:
                with ZipFile(path, "w") as feed:
                    feed.writestr("stop_times.txt", header + data)
            script = Path(__file__).with_name("survey-gtfs-departures.py")
            for left, right, side in [(valid, broken, "right"), (broken, valid, "left")]:
                run = subprocess.run([sys.executable, script, left, "--compare-trip-visits", "T", "T",
                                      "--against-feed", right], capture_output=True, text=True)
                self.assertEqual((run.returncode, run.stdout), (1, ""))
                self.assertIn(f"{side} feed: stop_times.txt:5: row width differs", run.stderr)

    def test_duplicate_sequence_cites_both_records_in_the_affected_feed(self):
        header = "trip_id,stop_sequence,stop_id,arrival_time,departure_time\r\n"
        clean_row = "T,2,A,08:00:00,08:00:00\r\n"
        conflict = '\r\nT,02,"B\r\nplatform",09:00:00,09:00:00\r\n'
        with tempfile.TemporaryDirectory() as tmp:
            clean, repeated = (Path(tmp) / name for name in ("clean.zip", "repeated.zip"))
            for path, rows in ((clean, clean_row), (repeated, clean_row + conflict)):
                with ZipFile(path, "w") as feed:
                    feed.writestr("stop_times.txt", header + rows)
            script = Path(__file__).with_name("survey-gtfs-departures.py")
            for left, right, side in ((clean, repeated, "right"), (repeated, clean, "left")):
                run = subprocess.run([sys.executable, script, left, "--compare-trip-visits", "T", "T",
                                      "--against-feed", right], capture_output=True, text=True)
                self.assertEqual((run.returncode, run.stdout), (1, ""))
                self.assertIn(f"{side} feed: stop_times.txt:5: repeated stop_sequence 2 for trip T", run.stderr)
                self.assertIn("first record ends at stop_times.txt:2", run.stderr)

    def test_duplicate_stop_times_cannot_choose_a_trip_version_by_zip_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            clean = Path(tmp) / "clean.zip"
            repeated = Path(tmp) / "repeated.zip"
            header = "trip_id,stop_sequence,stop_id,arrival_time,departure_time\n"
            rows = [header + f"T,1,A,{clock},{clock}\n" for clock in ("08:00:00", "09:00:00")]
            with ZipFile(clean, "w") as feed:
                feed.writestr("stop_times.txt", rows[0])
            for order in (rows, rows[::-1]):
                with ZipFile(repeated, "w") as feed:
                    feed.writestr("stop_times.txt", order[0])
                    with self.assertWarns(UserWarning):
                        feed.writestr("stop_times.txt", order[1])
                for left, right, side in ((clean, repeated, "right"), (repeated, clean, "left")):
                    run = subprocess.run([sys.executable, Path(__file__).with_name("survey-gtfs-departures.py"),
                                          left, "--compare-trip-visits", "T", "T", "--against-feed", right],
                                         capture_output=True, text=True)
                    self.assertEqual(run.returncode, 1)
                    self.assertEqual(run.stdout, "")
                    self.assertIn(f"{side} feed: repeated ZIP member stop_times.txt", run.stderr)

    def test_adjacent_constraints_apply_to_one_visit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,1,S\nU,R,1,S\n")
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,departure_time\n"
                              "T,1,P,08:00:00\nT,2,A,08:00:00\nT,3,X,08:00:00\n"
                              "T,4,A,08:00:00\nT,5,N,08:00:00\n"
                              "U,1,P,08:00:00\nU,2,A,08:00:00\nU,3,Y,08:00:00\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path),
                   "--trip-matches", "R", "1", "A", "08:00:00", "--service-date", "2026-12-07"]
            def find(*args):
                return json.loads(subprocess.check_output(cmd + list(args)))
            prev = ["--previous-call", "P", "08:00:00"]
            nxt = ["--next-call", "N", "08:00:00"]
            self.assertEqual(find()["tripResolvingCalls"], ["nextCall"])
            self.assertEqual(find(*prev)["tripResolvingCalls"], ["nextCall"])
            self.assertNotIn("tripResolvingCalls", find(*nxt))
            self.assertEqual(find(*prev)["distinctTrips"], 2)
            self.assertEqual(find(*nxt)["visits"][0]["stopSequence"], 4)
            combined = find(*prev, *nxt)
            self.assertEqual((combined["unfilteredTrips"], combined["unfilteredVisits"]), (2, 3))
            self.assertEqual((combined["distinctTrips"], combined["visits"]), (0, []))

    def test_repeated_boardings_and_next_call_in_numeric_sequence_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nS,20261207,1\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,1,S\nU,R,1,X\n")
                feed.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id,departure_time,pickup_type\n"
                              "T,20,A,25:00:00,0\nT,10,B,,1\nT,2,A,25:00:00,\nU,1,A,25:00:00,0\n"
                              "T,15,A,25:00:00,2\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--trip-matches", "R", "1", "A", "25:00:00"]
            self.assertEqual(subprocess.run(cmd, capture_output=True).returncode, 2)
            report = json.loads(subprocess.check_output(cmd + ["--service-date", "2026-12-07"]))
            self.assertEqual(report["distinctTrips"], 1)
            self.assertEqual([v["stopSequence"] for v in report["visits"]], [2, 20])
            self.assertEqual(report["visits"][0]["nextCall"],
                             {"stopSequence": 10, "stopId": "B", "departureTime": None})
            self.assertIsNone(report["visits"][1]["nextCall"])
            self.assertIsNone(report["visits"][0]["previousCall"])
            self.assertEqual(report["visits"][1]["previousCall"],
                             {"stopSequence": 15, "stopId": "A", "departureTime": "25:00:00"})


class TripTransferTest(unittest.TestCase):
    def test_only_returns_rules_for_the_ordered_pair(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--trip-transfers"]
            with ZipFile(path, "w") as feed:
                feed.writestr("transfers.txt", "from_trip_id,to_trip_id,transfer_type,from_stop_id\n"
                              "A,B,4,X\n,B,2,Y\nB,A,5,Z\nA,B,2,Q\n")
            def rules(a, b):
                return json.loads(subprocess.check_output(cmd + [a, b]))["exactTripPairRules"]
            self.assertEqual([(r["transfer_type"], r["from_stop_id"]) for r in rules("A", "B")],
                             [("4", "X"), ("2", "Q")])
            self.assertEqual([r["transfer_type"] for r in rules("B", "A")], ["5"])
            empty = json.loads(subprocess.check_output(cmd + ["A", "C"]))
            self.assertEqual(empty["exactTripPairRules"], [])
            self.assertIn("unknown from this lookup", empty["interpretation"])
            with ZipFile(path, "w") as feed:
                feed.writestr("transfers.txt", "from_stop_id,to_stop_id,transfer_type\nX,Y,2\n")
            self.assertEqual(rules("A", "B"), [])


class DepartureSurveyTest(unittest.TestCase):
    def test_headsign_is_resolved_for_each_visit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path)]
            def write(trips):
                with ZipFile(path, "w") as feed:
                    feed.writestr("trips.txt", trips)
                    feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,stop_headsign\n"
                                  "T,S,3,\nT,S,1,Pier\n")
            write("trip_id,trip_headsign\nT,Loop\n")
            args = [*cmd, "--stop-visits", "T", "S"]
            plain = json.loads(subprocess.check_output(args))["visits"]
            self.assertNotIn("effectiveHeadsign", plain[0])
            visits = json.loads(subprocess.check_output([*args, "--headsigns"]))["visits"]
            self.assertEqual([(v["stopSequence"], v["stopHeadsign"], v["tripHeadsign"],
                               v["effectiveHeadsign"], v["headsignSource"]) for v in visits],
                             [(1, "Pier", "Loop", "Pier", "stop_headsign"),
                              (3, None, "Loop", "Loop", "trip_headsign")])
            write("trip_id\nT\n")
            blank = json.loads(subprocess.check_output([*args, "--headsigns"]))["visits"][1]
            self.assertIsNone(blank["effectiveHeadsign"])
            self.assertIsNone(blank["headsignSource"])
            for trips in ("trip_id\n", "trip_id\nT\nT\n"):
                write(trips)
                bad = subprocess.run([*args, "--headsigns"], capture_output=True)
                self.assertEqual((bad.returncode, bad.stdout), (1, b""))

    def test_missing_field_and_blank_departure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path)]
            header = "trip_id,stop_id,departure_time\n"
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", header + "T,S,12:00:00\nT,S\n")
            short = subprocess.run(cmd, capture_output=True)
            self.assertEqual((short.returncode, short.stdout), (1, b""))
            self.assertIn(b"stop_times.txt:3: row width differs", short.stderr)
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", header + "T,S,12:00:00\nT,S,\n")
            survey = json.loads(subprocess.check_output(cmd))
            self.assertEqual((survey["stopTimeRows"], survey["blankDepartures"]), (2, 1))


    def test_two_day_declared_coverage(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--date", "2026-12-12"]
            for bounds, status in [(("20261211", "20261212"), "covered"),
                                   (("20261212", "20261213"), "outside"),
                                   (("", "20261211"), "outside"),
                                   (("", "20261212"), "undeclared"), (None, "undeclared")]:
                with self.subTest(bounds=bounds):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("stop_times.txt", "trip_id,departure_time\nT,25:00:00\n")
                        feed.writestr("trips.txt", "trip_id,service_id\nT,A\n")
                        feed.writestr("calendar_dates.txt", "service_id,date,exception_type\n")
                        if bounds:
                            feed.writestr("feed_info.txt", "feed_start_date,feed_end_date\n"
                                          + ",".join(bounds) + "\n")
                    window = json.loads(subprocess.check_output(cmd))["twoServiceDayWindow"]
                    self.assertEqual(window["declaredFeedCoverage"]["status"], status)
                    self.assertEqual(window["previousService24To26"], 0)
                    self.assertEqual(window["currentService00To02"], 0)

    def test_boarding_stops_merge_across_service_days(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("trips.txt", "trip_id,service_id\nF,Friday\nS,Saturday\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\n"
                              "Friday,20261211,1\nSaturday,20261212,1\n")
                feed.writestr("stop_times.txt", "trip_id,departure_time,stop_id,pickup_type\n"
                              "F,24:00:00,A,2\nS,00:00:00,A,\nF,25:00:00,B,1\n"
                              "S,01:59:59,B,3\nS,01:00:00,C,1\nS,02:00:00,D,0\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--date", "2026-12-12"]
            plain = json.loads(subprocess.check_output(cmd))["twoServiceDayWindow"]
            result = json.loads(subprocess.check_output(cmd + ["--boarding-stops"]))["twoServiceDayWindow"]
            self.assertEqual(result.pop("boardingStops"), dict(scheduled=3, regular=1, conditionalOnly=1, noPickup=1))
            self.assertEqual(result, plain)
            with ZipFile(path, "a") as feed:
                feed.writestr("stops.txt", "stop_id,parent_station\nA,P\nB,P\nP,\nC,\n")
            both = json.loads(subprocess.check_output(cmd + ["--boarding-stops", "--boarding-places"]))
            window = both["twoServiceDayWindow"]
            self.assertEqual(window["boardingStops"]["scheduled"], 3)
            self.assertEqual(window["boardingPlaces"], dict(scheduled=2, regular=1, conditionalOnly=0, noPickup=1))



class StopVisitsTest(unittest.TestCase):
    def test_departure_filter_keeps_each_matching_sequence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,departure_time\n"
                              "T,S,8,25:10:00\nT,S,2,25:02:00\nT,S,6,25:10:00\nU,S,1,25:10:00\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--stop-visits", "T", "S", "--at-departure"]
            for clock, expected in [("25:10:00", [6, 8]), ("25:02:00", [2]), ("01:10:00", [])]:
                visits = json.loads(subprocess.check_output([*cmd, clock]))["visits"]
                self.assertEqual([visit["stopSequence"] for visit in visits], expected)

    def test_raw_flags_for_each_visit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--stop-visits", "T", "S"]
            header = "trip_id,stop_id,stop_sequence,departure_time"
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", header + ",timepoint,pickup_type,drop_off_type\n"
                              "T,S,2,25:01:00,1,1,0\nT,S,1,25:00:00,0,0,1\nT,S,3,25:02:00,,,\n")
            visits = json.loads(subprocess.check_output(cmd))["visits"]
            self.assertEqual([v["dropOffType"] for v in visits], ["1", "0", None])
            self.assertEqual([v["timepoint"] for v in visits], ["0", "1", None])
            with ZipFile(path, "w") as feed:
                feed.writestr("stop_times.txt", header + "\nT,S,1,25:00:00\n")
            visit = json.loads(subprocess.check_output(cmd))["visits"][0]
            self.assertIsNone(visit["timepoint"])
            self.assertIsNone(visit["dropOffType"])


class RouteStopsTest(unittest.TestCase):
    def test_weekday_flag_is_binary_for_service_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path),
                   "--route-stops", "R", "0", "Main", "--service-date", "2026-12-10"]
            for flag in ("0", "1", "2", "", "true"):
                with self.subTest(flag=flag):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("stops.txt", "stop_id,stop_name\nS,Main\n")
                        feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nT,R,0,W\n")
                        feed.writestr("stop_times.txt", "trip_id,stop_id\nT,S\n")
                        feed.writestr("calendar.txt", "service_id,start_date,end_date,monday,tuesday,wednesday,thursday,friday,saturday,sunday\n"
                                      f"W,20261201,20261212,0,0,0,{flag},0,0,0\n")
                    result = subprocess.run(cmd, capture_output=True, text=True)
                    if flag in ("0", "1"):
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(len(json.loads(result.stdout)["stops"]), int(flag))
                    else:
                        self.assertEqual(result.returncode, 1)
                        self.assertEqual(result.stdout, "")
                        self.assertIn(f"Invalid thursday flag {flag!r} for service 'W'", result.stderr)

    def test_pickup_trip_count_deduplicates_only_regular_visits_per_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name\nA,Main\nB,Main\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id\nT,R,0\nU,R,0\nV,R,0\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,pickup_type\nT,A,1\nT,A,0\nT,A,\nU,A,0\nV,A,2\nT,B,3\nT,B,0\nV,B,0\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--route-stops", "R", "0", "Main"]
            report = json.loads(subprocess.check_output(cmd + ["--count-pickup-trips"]))
            self.assertEqual(report["regularPickupTripsAcrossStops"], 3)
            rows = report["stops"]
            self.assertEqual([(r["stopId"], r["scheduledRows"], r["regularPickupTrips"]) for r in rows],
                             [("A", 5, 2), ("B", 3, 2)])
            self.assertEqual([r.pop("regularPickupTrips") for r in rows], [2, 2])
            self.assertEqual(rows, json.loads(subprocess.check_output(cmd))["stops"])

    def test_stop_code_matches_text_and_returns_all_scheduled_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name,stop_code\nA,Main,01\nB,Elm,01\n01,Park,1\nZ,End,\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id\nT,R,0\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id\nT,A\nT,B\nT,01\nT,Z\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--route-stop-code", "R", "0"]
            for code, ids in [("01", ["A", "B"]), ("1", ["01"]), ("Z", [])]:
                report = json.loads(subprocess.check_output(cmd + [code]))
                self.assertEqual(report["stopCode"], code)
                self.assertEqual([row["stopId"] for row in report["stops"]], ids)
            self.assertNotEqual(subprocess.run(cmd + [""], capture_output=True).returncode, 0)

    def test_normalized_route_stop_lookup_preserves_every_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name\nA,Main St.\nB,Main St\nC,Main-St\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id\nT,R,0\nU,R,1\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id\nT,A\nT,B\nU,C\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--route-stops", "R", "0"]
            exact = json.loads(subprocess.check_output(cmd + ["Main St"]))["stops"]
            self.assertEqual([r["stopId"] for r in exact], ["B"])
            self.assertNotIn("stopName", exact[0])
            rows = json.loads(subprocess.check_output(cmd + ["MAIN ST", "--normalize-stop-name"]))["stops"]
            self.assertEqual([(r["stopId"], r["stopName"]) for r in rows], [("A", "Main St."), ("B", "Main St")])
            invalid = subprocess.run(cmd + ["...", "--normalize-stop-name"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (1, b""))

    def test_route_stops_reports_conflicting_and_invalid_calendar_exceptions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            conflict = "Conflicting calendar exceptions for service 'S' on 20261210"
            invalid = "unknown calendar exception ' 2' for service 'S' on 20261210"
            for codes, expected in [(("1", "2"), conflict), (("2", "1"), conflict), ((" 2",), invalid)]:
                with self.subTest(codes=codes):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("stops.txt", "stop_id,stop_name\n01,Main\n")
                        feed.writestr("calendar_dates.txt", "service_id,date,exception_type\n"
                                      + "".join(f"S,20261210,{code}\n" for code in codes))
                    cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                           str(path), "--route-stops", "R", "0", "Main", "--service-date", "2026-12-10"]
                    result = subprocess.run(cmd, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, "")
                    self.assertEqual(result.stderr.strip(), f"Could not read route stops: {expected}")

    def test_service_date_applies_additions_removals_and_feed_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name\nS,Main\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id,service_id\nDateLike,R,0,W\nOther,R,0,E\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,drop_off_type\nDateLike,S,1,0\nOther,S,5,1\n")
                feed.writestr("calendar.txt", "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nW,0,0,0,1,0,0,0,20261210,20261210\n")
                feed.writestr("calendar_dates.txt", "service_id,date,exception_type\nW,20261210,2\nE,20261210,1\n")
                feed.writestr("feed_info.txt", "feed_start_date,feed_end_date\n20261201,20261212\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path),
                   "--route-stops", "R", "0", "Main", "--drop-off-examples", "--service-date"]
            result = json.loads(subprocess.check_output(cmd + ["2026-12-10"]))
            self.assertEqual(result["serviceDate"], "2026-12-10")
            self.assertEqual(result["declaredCoverage"]["status"], "covered")
            self.assertEqual(result["stops"][0]["dropOffExamples"], {"1": {"tripId": "Other", "stopSequence": 5}})
            outside = subprocess.run(cmd + ["2026-12-13"], capture_output=True)
            self.assertNotEqual(outside.returncode, 0)
            self.assertIn(b"outside the declared feed coverage", outside.stderr)

    def test_drop_off_examples_keep_first_visit_per_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name\nS,Main\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id\n01,R,0\n")
                feed.writestr("stop_times.txt", "trip_id,stop_id,stop_sequence,drop_off_type\n"
                              "01,S,3,1\n01,S,5,\n01,S,7,0\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")), str(path)]
            stop = json.loads(subprocess.check_output(
                cmd + ["--route-stops", "R", "0", "Main", "--drop-off-examples"]))["stops"][0]
            self.assertEqual(stop["dropOffExamples"], {
                "0": {"tripId": "01", "stopSequence": 5}, "1": {"tripId": "01", "stopSequence": 3}})
            self.assertEqual(stop["dropOffTypeCounts"], {"0": 2, "1": 1})
            invalid = subprocess.run(cmd + ["--drop-off-examples"], capture_output=True)
            self.assertEqual(invalid.returncode, 2)
            self.assertIn(b"requires --route-stops", invalid.stderr)

    def test_only_scheduled_exact_matches(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name,location_type,parent_station\n"
                              "2,Main,0,P\n01,Main,,\nP,Main,1,\nU,Main,0,\nL,main,0,\n")
                feed.writestr("trips.txt", "trip_id,route_id,direction_id\nT,R,0\nD,R,1\nA,A,0\n")
                feed.writestr("stop_times.txt", "stop_id,trip_id,pickup_type,drop_off_type\n2,T,1,\n01,T,3,2\n2,T,,1\nP,T,0,0\nL,T,0,0\nU,D,0,0\nU,A,0,0\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--route-stops", "R", "0"]
            result = json.loads(subprocess.check_output(cmd + ["Main"]))
            self.assertEqual(result, dict(routeId="R", directionId="0", stopName="Main", stops=[
                dict(stopId="01", parentStation=None, scheduledRows=1, pickupTypeCounts={"3": 1}, dropOffTypeCounts={"2": 1}),
                dict(stopId="2", parentStation="P", scheduledRows=2, pickupTypeCounts={"0": 1, "1": 1}, dropOffTypeCounts={"0": 1, "1": 1})]))
            self.assertEqual(json.loads(subprocess.check_output(cmd + ["MAIN"]))["stops"], [])


class StationVisitsTest(unittest.TestCase):
    def test_station_scope_and_missing_station(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", "stop_id,stop_name,location_type,parent_station\n"
                              "01,Union,1,\n1,Other,1,\nA,Alpha,0,01\nB,Beta,,01\n"
                              "E,Entrance,2,01\nC,Other platform,0,1\n")
                feed.writestr("stop_times.txt", "stop_id\n01\nA\nA\nC\nE\n")
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--station-visits"]
            result = json.loads(subprocess.check_output(cmd + ["01"]))
            self.assertEqual(result, {"stationId": "01", "stationName": "Union", "directRows": 1,
                                      "totalRows": 3, "childStops": [{"stopId": "A", "rows": 2},
                                                                    {"stopId": "B", "rows": 0}]})
            missing = subprocess.run(cmd + ["A"], capture_output=True)
            self.assertEqual((missing.returncode, missing.stdout), (1, b""))
            self.assertIn(b"unknown station ID", missing.stderr)

    def test_incomplete_headers_cannot_establish_zero_visits(self):
        stops = "stop_id,stop_name,location_type,parent_station\nS,Union,1,\n"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feed.zip"
            cmd = [sys.executable, str(Path(__file__).with_name("survey-gtfs-departures.py")),
                   str(path), "--station-visits", "S"]
            for timetable in ("", "trip_id\n", "stop_id,stop_id\nS,X\n", "trip_id,stop_id\nT\n",
                              "stop_id\nS\nX,Y\n"):
                with self.subTest(timetable=timetable):
                    with ZipFile(path, "w") as feed:
                        feed.writestr("stops.txt", stops)
                        feed.writestr("stop_times.txt", timetable)
                    result = subprocess.run(cmd, capture_output=True)
                    self.assertEqual((result.returncode, result.stdout), (1, b""))
                    self.assertIn(b"stop_times.txt", result.stderr)
            with ZipFile(path, "w") as feed:
                feed.writestr("stops.txt", stops)
                feed.writestr("stop_times.txt", "stop_id\n")
            self.assertEqual(json.loads(subprocess.check_output(cmd))["totalRows"], 0)

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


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

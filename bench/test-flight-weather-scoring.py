"""Negative controls for the flight-weather SQL scorer (standard library only)."""
from pathlib import Path
import runpy
import tempfile
import unittest


class FlightWeatherScoringTest(unittest.TestCase):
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

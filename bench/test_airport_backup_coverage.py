import sqlite3
import unittest
from pathlib import Path


class AirportBackupCoverageTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE flights(year, month, day, carrier, dest, origin, dep_time)")

    def reports(self):
        sql = Path(__file__).with_name("compare-airport-backup-coverage.sql").read_text(encoding="utf-8")
        statement = ""
        results = []
        for line in sql.splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                cursor = self.db.execute(statement)
                row, = cursor.fetchall()
                results.append(dict(zip([column[0] for column in cursor.description], row)))
                statement = ""
        self.assertFalse(statement.strip())
        return results

    def test_no_eligible_pairs_returns_integer_counts(self):
        self.db.execute("INSERT INTO flights VALUES (2013, 1, 1, 'A', 'X', 'JFK', '0900')")
        reports = self.reports()
        self.assertEqual([len(row) for row in reports], [6, 4, 5])
        for report in reports:
            for value in report.values():
                self.assertIs(type(value), int)
                self.assertEqual(value, 0)

    def test_day_with_all_departure_times_missing_remains_in_denominator(self):
        for month in range(1, 13):
            for origin in ("JFK", "LGA"):
                self.db.execute("INSERT INTO flights VALUES (2013, ?, 1, 'A', 'X', ?, '0900')", (month, origin))
        self.db.executemany("INSERT INTO flights VALUES (2013, 1, 2, 'A', 'X', ?, ?)",
                            [("JFK", None), ("LGA", " ")])
        self.db.execute("INSERT INTO flights VALUES (2013, 1, 3, 'A', 'X', 'JFK', '1000')")
        annual, scheduled, recorded = self.reports()
        self.assertEqual(annual, dict(total=1, without_ewr=1, without_jfk=1, without_lga=1,
                                      survive_any_one=1, seen_at_multiple_airports=1))
        self.assertEqual(scheduled, dict(pairs=1, covered_on_every_scheduled_day=0, pair_days=14,
                                         exposed_pair_days=1))
        self.assertEqual(recorded, dict(scheduled_pairs=1, scheduled_backup=0, recorded_backup=0,
                                        days_without_recorded_departure=1, days_losing_scheduled_backup=1))

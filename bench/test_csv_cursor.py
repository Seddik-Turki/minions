import base64
import hashlib
import tempfile
from datetime import date
from io import StringIO
from pathlib import Path
import runpy
import unittest

cursor = runpy.run_path(str(Path(__file__).with_name("audit-csv-cursor.py")))
audit = cursor["audit"]


class CursorTest(unittest.TestCase):
    def test_equivalent_offsets_and_lexical_ids(self):
        text = ("id,time\n2,2025-01-01T00:00:00Z\n"
                "10,2025-01-01T01:00:00+01:00\n3,2025-01-01T00:00:00.000001Z\n")
        result = audit(StringIO(text), "time", "id", 1, True)
        self.assertEqual(result["skippedIds"], ["2"])
        self.assertEqual((result["timestampOnlyPages"], result["timestampAndIdPages"]), (2, 3))

    def test_ambiguous_inputs(self):
        for text in ["id,id,time\n", "id,time\nx,2025-01-01T01:00:00\n",
                     "id,time\nx,2025-01-01T00:00:00.1234567Z\n",
                     "id,time\nx,2025-01-01T00:00:00Z\nx,2025-01-01T00:00:01Z\n"]:
            with self.subTest(text=text), self.assertRaises(ValueError):
                audit(StringIO(text), "time", "id", 1)

    def test_daily_corrections_cancel_after_utc_conversion(self):
        rows = ("id,old,new\na,2025-01-02T00:30:00+01:00,2025-01-03T12:00:00Z\n"
                "b,2025-01-03T00:00:00Z,2025-01-02T00:00:00Z\n")
        result = cursor["daily_corrections"](StringIO(rows), "old", "id", "new")
        self.assertEqual(result, [["2025-01-01", -1], ["2025-01-02", 1]])
        self.assertEqual(cursor["daily_corrections"](StringIO(rows), "old", "id", "old"), [])

    def test_grouped_corrections_preserve_opposing_changes(self):
        rows = ("id,old,new,g\na,2025-01-01T00:00:00Z,2025-01-02T00:00:00Z,007\n"
                "b,2025-01-02T00:00:00Z,2025-01-01T00:00:00Z,\n")
        corrections = cursor["daily_corrections"]
        self.assertEqual(corrections(StringIO(rows), "old", "id", "new"), [])
        self.assertEqual(corrections(StringIO(rows), "old", "id", "new", "g"),
                         [("2025-01-01", {"": 1, "007": -1}), ("2025-01-02", {"": -1, "007": 1})])
        with self.assertRaisesRegex(ValueError, "exactly one column"):
            corrections(StringIO(rows), "old", "id", "new", "missing")

    def test_weekly_routes_use_utc_and_preserve_empty_weeks(self):
        rows = ("id,t,owner\na,2025-01-06T00:30:00+01:00,2024-01-01T00:00:00Z\n"
                "b,2025-01-05T23:59:00Z,2024-01-01T00:00:00Z\n"
                "c,2025-01-13T00:00:00Z,2024-06-01T00:00:00Z\n")
        sunday = date(2025, 1, 5)
        def export(start, weeks):
            return cursor["weekly_routes"](StringIO(rows), "t", "id", "owner", start, weeks)
        result = export(sunday, 3)
        self.assertEqual(result[:4], ["2024-01-01", 153, sunday.isoformat(), 3])
        self.assertEqual(base64.b64decode(result[4]), bytes([1, 1, 0, 1, 153, 1]))
        self.assertEqual(base64.b64decode(export(date(2025, 1, 12), 1)[4]), bytes([0]))
        for start, weeks in [(date(2025, 1, 6), 1), (sunday, 0)]:
            with self.assertRaises(ValueError):
                export(start, weeks)

    def test_snapshot_pin_checks_exact_bytes(self):
        payload = b"\xef\xbb\xbfid,value\r\na,first\r\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "snapshot.csv"
            path.write_bytes(payload)
            pin = hashlib.sha256(payload).hexdigest().upper()
            with cursor["open_snapshot"](path, pin) as source:
                path.write_bytes(payload.replace(b"first", b"other"))
                self.assertEqual(source.read(), "id,value\r\na,first\r\n")
            for changed in (path.read_bytes(), payload[3:], payload.replace(b"\r\n", b"\n")):
                path.write_bytes(changed)
                with self.assertRaisesRegex(ValueError, "CSV SHA-256 differs"):
                    with cursor["open_snapshot"](path, pin):
                        self.fail("A different snapshot was accepted")
            with self.assertRaisesRegex(ValueError, "64-digit"):
                with cursor["open_snapshot"](path, "abc"):
                    self.fail("A malformed pin was accepted")

    def test_whole_groups(self):
        text = "id,time\n" + "".join(
            f"{s}-{i},2025-01-01T00:00:0{s}Z\n"
            for s, size in enumerate([2, 3, 2]) for i in range(size))
        for cap, expected in [(2, (1, None)), (3, (0, 3)), (5, (0, 2))]:
            report = audit(StringIO(text), "time", "id", cap, whole_groups=True)
            self.assertEqual(report["wholeGroups"], {"minimumPageSize": 3,
                             "oversizedGroups": expected[0], "pages": expected[1]})
        empty = audit(StringIO("id,time\n"), "time", "id", 1, whole_groups=True)
        self.assertEqual(empty["wholeGroups"], {"minimumPageSize": 0, "oversizedGroups": 0, "pages": 0})

    def test_partition_day_counts(self):
        header = "id,event,updated\n"
        data = ("a,2024-04-03T23:30:00-02:00,2024-06-12T00:30:00+02:00\n"
                "b,2024-04-04T01:00:00Z,2024-06-11T17:00:00Z\n")
        def report(text):
            return audit(StringIO(text), "updated", "id", 1, partition_time_column="event")
        self.assertEqual(report(header + data)["partitionDayCounts"], {"2024-04-04": {"2024-06-11": 2}})
        self.assertEqual(report(header)["partitionDayCounts"], {})
        self.assertNotIn("partitionDayCounts", audit(StringIO(header + data), "updated", "id", 1))
        for bad in [header.replace("event", "other"), header + data.replace("-02:00", ""),
                    header + data + data]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                report(bad)

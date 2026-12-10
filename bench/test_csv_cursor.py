from io import StringIO
from pathlib import Path
import runpy
import unittest

audit = runpy.run_path(str(Path(__file__).with_name("audit-csv-cursor.py")))["audit"]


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

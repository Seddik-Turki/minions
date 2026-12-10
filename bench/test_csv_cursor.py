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

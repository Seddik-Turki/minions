import io
from pathlib import Path
import runpy
import unittest

summarize = runpy.run_path(str(Path(__file__).with_name("group-csv-bearings.py")))["summarize"]


def groups(rows):
    return summarize(io.StringIO("g,a,s\n" + rows), ["g"], "a", "s")


class CompassTests(unittest.TestCase):
    def test_wraparound_and_eligibility(self):
        north, empty = groups("a,350,1\na,10,3\na,180,0\na,,1\nb,180,\n")
        self.assertEqual((north["observed"], north["sector"]), (2, "N"))
        self.assertAlmostEqual(north["sumSin"], 0)
        self.assertEqual((empty["observed"], empty["degrees"], empty["sector"]), (0, None, None))

    def test_cancellation_and_sector_boundaries(self):
        cancelled, edge, north = groups("a,90,1\na,270,1\nb,22.5,1\nc,360,1\n")
        self.assertIsNone(cancelled["degrees"])
        self.assertIsNone(cancelled["sector"])
        self.assertAlmostEqual(edge["degrees"], 22.5)
        self.assertIsNone(edge["sector"])
        self.assertEqual(north["degrees"], 0)

    def test_bad_measurements(self):
        for row in ("a,361,1", "a,-1,1", "a,NaN,1", "a,1,inf", "a,1"):
            with self.subTest(row=row), self.assertRaises(ValueError):
                groups(row)

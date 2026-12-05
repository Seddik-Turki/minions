import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("survey-population-ranks.py")


class ViewportTest(unittest.TestCase):
    def lookup(self, points):
        features = [{"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": p}}
                    for p in points]
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "places.geojson"
            source.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
            report = json.loads(subprocess.check_output([sys.executable, SCRIPT, source, "--viewport"]))
        self.assertEqual(report["points"], len(points))
        return report["viewport"]

    def test_tiny_nonzero_span(self):
        bounds = self.lookup([(0, 0), (1e-28, 0)])
        self.assertEqual(bounds["shortestArcDegrees"], 1e-28)
        self.assertEqual(bounds["bbox"], [0, 0, 1e-28, 0])

    def test_smallest_covering_arc(self):
        rng = random.Random(20261205)
        collections = [[(180, 3), (-180, -3)], [(0, 0)], [(-90, 0), (90, 1)], [(179, -2), (-179, 8)]]
        for _ in range(32):
            collections.append([(rng.randint(-180, 180), rng.randint(-90, 90))
                                for _ in range(rng.randint(1, 24))])
        for points in collections:
            with self.subTest(points=points):
                bounds = self.lookup(points)
                west, south, east, north = bounds["bbox"]
                # Try each point as the west edge and walk east to the farthest point.
                expected = min(max((lon - start) % 360 for lon, _ in points) for start, _ in points)
                self.assertEqual(bounds["shortestArcDegrees"], expected)
                self.assertEqual((east - west) % 360, expected)
                self.assertEqual((south, north), (min(y for _, y in points), max(y for _, y in points)))
                self.assertTrue(all((lon - west) % 360 <= expected for lon, _ in points))

    def test_empty_collection(self):
        self.assertIsNone(self.lookup([]))


if __name__ == "__main__":
    unittest.main()

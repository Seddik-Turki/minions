"""Offline CLI checks for ranking redacted event exports."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class EventLookupTest(unittest.TestCase):
    def test_id_only_export_supports_counts_and_ties(self):
        script = Path(__file__).with_name("survey-loghub-levels.py")
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "events.csv"
            command = [sys.executable, str(script), str(source)]
            source.write_text("EventId\nE2\nE1\nE3\nE1\n", encoding="utf-8-sig")
            report = json.loads(subprocess.check_output(command + ["--top-events", "2"]))
            self.assertEqual(report["events"], [{"eventId": "E1", "matches": 2}, {"eventId": "E2", "matches": 1}])
            self.assertEqual((report["records"], report["distinctEvents"], report["omittedAtCutoff"]), (4, 3, 1))
            lookup = subprocess.run(command + ["--event-id", "E1"], capture_output=True)
            self.assertEqual(lookup.returncode, 2)
            self.assertIn(b"LineId", lookup.stderr)
            self.assertEqual(lookup.stdout, b"")


if __name__ == "__main__":
    unittest.main()

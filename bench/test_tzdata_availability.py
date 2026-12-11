import io
from datetime import datetime
from pathlib import Path
import runpy
import struct
import unittest
from zoneinfo import ZoneInfo


survey = runpy.run_path(str(Path(__file__).with_name("survey-tzdata.py")))
availability = survey["availability"]


def transition(before, after):
    """One TZif v1 transition at 01:00 UTC on 2025-10-26, independent of system tzdata."""
    header = b"TZif\0" + bytes(15) + struct.pack(">6I", 0, 0, 0, 1, 2, 4)
    timestamp = int(datetime.fromisoformat("2025-10-26T01:00+00:00").timestamp())
    records = struct.pack(">iB", timestamp, 1) + struct.pack(">iBBiBB", before, 0, 0, after, 0, 2)
    return ZoneInfo.from_file(io.BytesIO(header + records + b"A\0B\0"))


def check(zone, start, end, minutes):
    return availability(zone, *(datetime.fromisoformat("2025-10-26T" + t) for t in (start, end)), minutes)


class AvailabilityTests(unittest.TestCase):
    def test_retry_key_requires_evidence_for_a_fold(self):
        zone = transition(7200, 3600)
        resolve = survey["retry_key"]
        local = "2025-10-26T02:30"
        with self.assertRaisesRegex(ValueError, "occurs twice"):
            resolve("weekly", zone, local)
        for suffix, utc in [("+02:00", "00:30"), ("+01:00", "01:30")]:
            self.assertEqual(resolve("weekly", zone, local + suffix),
                             ["weekly", f"2025-10-26T{utc}:00+00:00"])
        with self.assertRaisesRegex(ValueError, "does not match"):
            resolve("weekly", zone, local + "Z")
        with self.assertRaisesRegex(ValueError, "does not exist"):
            resolve("weekly", transition(0, 1800), "2025-10-26T01:15")
        self.assertEqual(resolve("weekly", zone, "2025-10-26T05:00"),
                         resolve("weekly", zone, "2025-10-26T05:00+01:00"))

    def test_reversed_clock_across_folds(self):
        zone = transition(7200, 3600)
        report = check(zone, "02:45", "02:15", 30)
        self.assertEqual((report["status"], report["startUtc"]), ("fits", "2025-10-26T00:45:00+00:00"))
        self.assertEqual((report["validPairs"], report["nonpositivePairs"]), (1, 3))
        self.assertEqual(check(zone, "02:45", "02:15", 31)["status"], "too_short")
        ordinary = check(zone, "04:45", "04:15", 1)
        self.assertEqual((ordinary["status"], ordinary["nonpositivePairs"]), ("invalid_window", 1))

    def test_repeated_two_hours(self):
        zone = transition(7200, 0)
        for minutes, status in [(60, "clarify_start"), (90, "clarify_fit"), (200, "too_short")]:
            with self.subTest(minutes=minutes):
                r = check(zone, "01:30", "02:30", minutes)
                self.assertEqual((r["status"], r["startUtc"], r["validPairs"], r["nonpositivePairs"]),
                                 (status, None, 3, 1))

    def test_gap_and_shortened_window(self):
        zone = transition(0, 1800)
        gap = check(zone, "00:30", "01:15", 15)
        self.assertEqual((gap["status"], gap["endCandidates"], gap["nonpositivePairs"]),
                         ("invalid_window", [], 0))
        self.assertEqual(check(zone, "00:30", "01:30", 30)["status"], "fits")
        self.assertEqual(check(zone, "00:30", "01:30", 31)["status"], "too_short")

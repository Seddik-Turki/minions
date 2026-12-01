"""Offline regression checks for the shared Claude benchmark receipt recorder."""
import runpy
import unittest
from pathlib import Path

worker_measurements = runpy.run_path(str(Path(__file__).with_name("compare-migration-host.py")))["worker_measurements"]


class WorkerMeasurementsTest(unittest.TestCase):
    def test_failed_attempt_evidence(self):
        receipt = {"status": "unavailable", "attempts": [
            {"requests": 1, "inputTokens": 0, "inputTokensReported": True,
             "outputTokensReported": False, "error": "private text"},
            None, "malformed",
        ]}
        summary = worker_measurements(receipt)
        self.assertEqual(summary["attemptCount"], 3)
        self.assertEqual(summary["attemptUsage"], [
            {"requests": 1, "inputTokens": 0, "inputTokensReported": True, "outputTokensReported": False},
            {}, {},
        ])


if __name__ == "__main__":
    unittest.main()

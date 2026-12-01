"""Offline regression checks for the shared Claude benchmark receipt recorder."""
import json
import runpy
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

host = runpy.run_path(str(Path(__file__).with_name("compare-migration-host.py")))
worker_measurements = host["worker_measurements"]


class WorkerMeasurementsTest(unittest.TestCase):
    def test_failed_attempt_evidence(self):
        receipt = {"status": "unavailable", "attempts": [
            {"requests": 1, "inputTokens": 0, "inputTokensReported": True,
             "outputTokensReported": False, "error": "private text"},
            None, 17, "inputTokens",
        ]}
        summary = worker_measurements(receipt)
        self.assertEqual(summary["attemptCount"], 4)
        self.assertEqual(summary["attemptUsage"], [
            {"requests": 1, "inputTokens": 0, "inputTokensReported": True, "outputTokensReported": False},
            {}, {}, {},
        ])


    def test_zero_null_and_absent_usage(self):
        attempts = [{"outputTokens": 0}, {"outputTokens": None}, {}]
        summary = worker_measurements({"status": "failed", "attempts": attempts})
        self.assertEqual(summary["attemptUsage"], attempts)

    def test_compact_success_and_failure_in_host_stream(self):
        compact = {
            "status": "completed", "served": {"provider": "fixture", "model": "test"},
            "servedAttemptUsage": {"inputTokens": 12, "outputTokens": 0, "complete": True},
            "attemptCount": 1,
        }
        failure = {"status": "unavailable", "attempts": [42, {"requests": 2, "error": "private detail"}]}
        results = [{"type": "text", "text": json.dumps(dict(receipt, delegationId=str(i)))}
                   for i, receipt in enumerate([compact, failure])]
        parts = [None, 17, "private noise", {"type": "image"}, results[0], results[1]["text"]]
        events = [{"type": "user", "message": {"content": [{"type": "tool_result", "content": parts}]}},
                  {"type": "result", "is_error": False, "result": "parent recovered"}]
        stream = "\n".join(map(json.dumps, events))
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stream, "")):
            run = host["run_host"](Path("."), "delegated", "offline fixture")
        self.assertTrue(run["completed"])
        success, failed = run["workers"]
        self.assertEqual(success, compact)
        self.assertEqual(failed["attemptCount"], 2)
        self.assertEqual(failed["attemptUsage"], [{}, {"requests": 2}])
        self.assertNotIn("private detail", json.dumps(run))


if __name__ == "__main__":
    unittest.main()

"""Offline regression checks for the shared Claude benchmark receipt recorder."""
import json
import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

host = runpy.run_path(str(Path(__file__).with_name("compare-migration-host.py")))
worker_measurements = host["worker_measurements"]


class WorkerMeasurementsTest(unittest.TestCase):
    def test_checkout_evidence_survives_missing_git_and_local_edits(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "bin").mkdir()
            for name in ("bin/free-sidekick.mjs", "worker.mjs", "server.mjs"):
                (root / name).write_bytes(b"")
            before = host["checkout_provenance"](root)
            self.assertIsNone(before["headCommit"])
            self.assertEqual(before["sourceSha256"]["worker.mjs"],
                             "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
            (root / "worker.mjs").write_bytes(b"updated")
            after = host["checkout_provenance"](root)
            self.assertNotEqual(before["sourceSha256"]["worker.mjs"], after["sourceSha256"]["worker.mjs"])
            self.assertEqual(before["sourceSha256"]["server.mjs"], after["sourceSha256"]["server.mjs"])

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


    def test_failure_diagnostics_keep_known_codes_without_provider_text(self):
        failed = worker_measurements({"reasonCode": "routes_exhausted", "attemptReason": "text_tool_call",
                                     "attempts": [{"reason": "round_limit"}, {"reason": "text_tool_call"},
                                                  {"reason": "private text"}, {"reason": ["unexpected"]}]})
        self.assertEqual(failed["reasonCode"], "routes_exhausted")
        self.assertEqual(failed["attemptReason"], "text_tool_call")
        self.assertEqual(failed["attemptUsage"], [{"reason": "round_limit"}, {"reason": "text_tool_call"}, {}, {}])
        unknown = worker_measurements({"reasonCode": "private text", "attemptReason": {}})
        self.assertNotIn("reasonCode", unknown)
        self.assertNotIn("attemptReason", unknown)

    def test_provider_diagnostics_are_allowlisted(self):
        for reason in ("quota_exhausted", "credentials_rejected", "access_denied", "model_unavailable",
                       "upstream_error", "blocked_until_reset"):
            receipt = worker_measurements({"reasonCode": reason, "attempts": [
                {"reason": reason, "providerCode": "tool_use_failed"},
                {"providerCode": "private_customer_name"}, {"providerCode": ["invalid"]}]})
            self.assertEqual(receipt["reasonCode"], reason)
            self.assertEqual(receipt["attemptUsage"], [{"reason": reason, "providerCode": "tool_use_failed"}, {}, {}])

    def test_host_stream_tolerates_noise_and_missing_fields(self):
        parts = ["private banner", "null", "", json.dumps({"message": {"content": None}}),
                 json.dumps({"message": {"content": [{"type": "tool_use"}, {"type": "tool_use", "name": "Read"}]}})]
        for result in ([], [{"type": "result", "is_error": False, "result": "answer", "usage": None,
                             "permission_denials": None}]):
            stream = "\n".join(parts + list(map(json.dumps, result)))
            with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stream, "")):
                run = host["run_host"](Path("."), "direct", "offline fixture")
            self.assertEqual(run["completed"], bool(result))
            self.assertEqual(run["calls"], ["Read"])
            self.assertEqual(run["skippedStreamLines"], 2)
            self.assertTrue(all(value is None for value in run["usage"].values()))
            self.assertNotIn("private banner", json.dumps(run))
            if result:
                self.assertIsNone(run["permissionDenials"])
                self.assertEqual(run["answer"], "answer")

    def test_host_timeout_keeps_worker_receipt_and_unknown_host_usage(self):
        receipt = {"delegationId": "d1", "status": "completed", "served": {"provider": "fixture", "model": "test"},
                   "servedAttemptUsage": {"inputTokens": 40, "outputTokens": 7, "complete": True}, "attemptCount": 1}
        events = [{"type": "assistant", "message": {"content": [{"type": "tool_use", "name": host["TOOL"]}]}},
                  {"type": "user", "message": {"content": [{"type": "tool_result",
                                                            "content": [{"type": "text", "text": json.dumps(receipt)}]}]}}]
        partial = "\n".join(map(json.dumps, events)) + '\n{"type": "assistant", "message": {"content": [{"type": "te'
        for stdout in (partial, partial.encode("utf8"), None):
            timeout = subprocess.TimeoutExpired(["claude"], host["HOST_TIMEOUT_SECONDS"], output=stdout)
            with patch("subprocess.run", side_effect=timeout):
                run = host["run_host"](Path("."), "delegated", "offline fixture")
            self.assertFalse(run["completed"])
            self.assertTrue(run["hostTimeout"])
            self.assertEqual(run["stop"], "host_timeout")
            self.assertEqual(run["answer"], "")
            self.assertIsNone(run["durationMs"])
            self.assertIsNone(run["permissionDenials"])
            self.assertTrue(all(value is None for value in run["usage"].values()))
            if stdout is None:
                self.assertEqual((run["calls"], run["workers"], run["skippedStreamLines"]), ([], [], 0))
                continue
            self.assertEqual(run["calls"], [host["TOOL"]])
            self.assertEqual(run["skippedStreamLines"], 1)
            expected = dict(receipt)
            del expected["delegationId"]
            self.assertEqual(run["workers"], [expected])

    def test_timeout_is_written_before_benchmark_stops(self):
        direct = subprocess.CompletedProcess([], 0, json.dumps({"type": "result", "is_error": False}), "")
        receipt = {"delegationId": "fixture", "status": "completed", "servedAttemptUsage": {"inputTokens": 41}}
        event = {"message": {"content": [{"type": "tool_result", "content": json.dumps(receipt)}]}}
        timeout = subprocess.TimeoutExpired(["claude"], 240, output=json.dumps(event) + '\n{"type":')
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "report.json"
            with patch("sys.argv", ["benchmark", str(report)]), patch("builtins.print"), \
                    patch.dict(host["main"].__globals__, {"checkout_provenance": lambda root: {}}), \
                    patch("subprocess.run", side_effect=[direct, timeout]):
                with self.assertRaisesRegex(SystemExit, "Host stopped: host_timeout"):
                    host["main"]()
            runs = json.loads(report.read_bytes())["runs"]
        self.assertEqual([run["completed"] for run in runs], [True, False])
        self.assertEqual(runs[1]["workers"][0]["servedAttemptUsage"], {"inputTokens": 41})
        self.assertEqual(runs[1]["skippedStreamLines"], 1)

    def test_completed_run_reports_no_host_timeout(self):
        stream = json.dumps({"type": "result", "is_error": False, "result": "ok"})
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stream, "")):
            run = host["run_host"](Path("."), "direct", "offline fixture")
        self.assertTrue(run["completed"])
        self.assertFalse(run["hostTimeout"])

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

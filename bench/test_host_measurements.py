"""Offline regression checks for the shared Claude benchmark receipt recorder."""
import json
import os
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

host = runpy.run_path(str(Path(__file__).with_name("compare-migration-host.py")))
worker_measurements = host["worker_measurements"]
# runpy returns a copy of the module namespace; patch the dict the functions actually read.
host = host["run_host"].__globals__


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

    def test_cache_evidence_preserves_reported_zero_and_excludes_unreported_fields(self):
        attempts = [
            {"openCodeCache": {"read": {"tokens": 24, "reportedSteps": 2, "detail": "private"},
                               "write": {"tokens": 0, "reportedSteps": 1}, "other": "private"}},
            {"openCodeCache": {"read": {"tokens": True, "reportedSteps": 1},
                               "write": {"tokens": 4, "reportedSteps": 0}}},
            {"openCodeCache": None}, {},
        ]
        for status in ("completed", "unavailable"):
            summary = worker_measurements({"status": status, "attempts": attempts})
            self.assertEqual(summary["attemptUsage"], [
                {"openCodeCache": {"read": {"tokens": 24, "reportedSteps": 2},
                                   "write": {"tokens": 0, "reportedSteps": 1}}}, {}, {}, {},
            ])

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
            with patch.dict(host, {"run_bounded": lambda *args: (stream, 0, False)}):
                run = host["run_host"](Path("."), "direct", "offline fixture")
            self.assertEqual(run["completed"], bool(result))
            self.assertEqual(run["calls"], ["Read"])
            self.assertEqual(run["skippedStreamLines"], 2)
            self.assertTrue(all(value is None for value in run["usage"].values()))
            self.assertNotIn("private banner", json.dumps(run))
            if result:
                self.assertIsNone(run["permissionDenials"])
                self.assertEqual(run["answer"], "answer")

    def test_unicode_separators_inside_result_are_evidence(self):
        answer = "caf\u00e9 \u3010file:2\u3011\u2028next\u0085line\u2029end"
        event = {"type": "result", "is_error": False, "result": answer}
        stream = json.dumps(event, ensure_ascii=False) + "\r\n"
        with patch.dict(host, {"run_bounded": lambda *args: (stream, 0, False)}):
            run = host["run_host"](Path("."), "direct", "offline fixture")
        self.assertTrue(run["completed"])
        self.assertEqual(run["answer"], answer)
        self.assertEqual(run["skippedStreamLines"], 0)

    def test_host_timeout_keeps_worker_receipt_and_unknown_host_usage(self):
        receipt = {"delegationId": "d1", "status": "completed", "served": {"provider": "fixture", "model": "test"},
                   "servedAttemptUsage": {"inputTokens": 40, "outputTokens": 7, "complete": True}, "attemptCount": 1}
        events = [{"type": "assistant", "message": {"content": [{"type": "tool_use", "name": host["TOOL"]}]}},
                  {"type": "user", "message": {"content": [{"type": "tool_result",
                                                            "content": [{"type": "text", "text": json.dumps(receipt)}]}]}}]
        partial = "\n".join(map(json.dumps, events)) + '\n{"type": "assistant", "message": {"content": [{"type": "te'
        for stdout in (partial, ""):
            with patch.dict(host, {"run_bounded": lambda *args: (stdout, None, True)}):
                run = host["run_host"](Path("."), "delegated", "offline fixture")
            self.assertFalse(run["completed"])
            self.assertTrue(run["hostTimeout"])
            self.assertEqual(run["stop"], "host_timeout")
            self.assertEqual(run["answer"], "")
            self.assertIsNone(run["durationMs"])
            self.assertIsNone(run["permissionDenials"])
            self.assertTrue(all(value is None for value in run["usage"].values()))
            if not stdout:
                self.assertEqual((run["calls"], run["workers"], run["skippedStreamLines"]), ([], [], 0))
                continue
            self.assertEqual(run["calls"], [host["TOOL"]])
            self.assertEqual(run["skippedStreamLines"], 1)
            expected = dict(receipt)
            del expected["delegationId"]
            self.assertEqual(run["workers"], [expected])

    def test_timeout_is_written_before_benchmark_stops(self):
        direct = (json.dumps({"type": "result", "is_error": False}), 0, False)
        receipt = {"delegationId": "fixture", "status": "completed", "servedAttemptUsage": {"inputTokens": 41}}
        event = {"message": {"content": [{"type": "tool_result", "content": json.dumps(receipt)}]}}
        timeout = (json.dumps(event) + '\n{"type":', None, True)
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "report.json"
            with patch("sys.argv", ["benchmark", str(report)]), patch("builtins.print"), \
                    patch.dict(host["main"].__globals__, {"checkout_provenance": lambda root: {}}), \
                    patch.dict(host, {"run_bounded": lambda *args, runs=iter([direct, timeout]): next(runs)}):
                with self.assertRaisesRegex(SystemExit, "Host stopped: host_timeout"):
                    host["main"]()
            runs = json.loads(report.read_bytes())["runs"]
        self.assertEqual([run["completed"] for run in runs], [True, False])
        self.assertEqual(runs[1]["workers"][0]["servedAttemptUsage"], {"inputTokens": 41})
        self.assertEqual(runs[1]["skippedStreamLines"], 1)

    def test_completed_run_reports_no_host_timeout(self):
        stream = json.dumps({"type": "result", "is_error": False, "result": "ok"})
        with patch.dict(host, {"run_bounded": lambda *args: (stream, 0, False)}):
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
        with patch.dict(host, {"run_bounded": lambda *args: (stream, 0, False)}):
            run = host["run_host"](Path("."), "delegated", "offline fixture")
        self.assertTrue(run["completed"])
        success, failed = run["workers"]
        self.assertEqual(success, compact)
        self.assertEqual(failed["attemptCount"], 2)
        self.assertEqual(failed["attemptUsage"], [{}, {"requests": 2}])
        self.assertNotIn("private detail", json.dumps(run))


# A synthetic host: prints a tool call and one complete worker receipt, starts a child that inherits
# stdout and stderr, records both PIDs, prints a truncated line and then stalls. No provider is contacted.
SYNTHETIC_HOST = r"""
import json, os, subprocess, sys, time
receipt = {"delegationId": "synthetic", "status": "completed", "servedAttemptUsage": {"inputTokens": 9}}
event = {"message": {"content": [{"type": "tool_result", "content": json.dumps(receipt)}]}}
print(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": sys.argv[2]}]}}))
print(json.dumps(event), flush=True)
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
with open(sys.argv[1], "w") as pids:
    pids.write(f"{child.pid} {os.getpid()}")
sys.stdout.write('{"type": "assistant", "message": {"content": [{"type": "te')
sys.stdout.flush()
time.sleep(float(sys.argv[3]))
"""


def alive(pid):
    if sys.platform == "linux":
        # A subreaper can retain a terminated child until waitpid. Signal 0 still finds its PID.
        try:
            stat = Path(f"/proc/{pid}/stat").read_bytes()
        except ProcessLookupError:
            return False
        except FileNotFoundError:
            if Path("/proc/self/stat").exists():
                return False
        else:
            # The parenthesized process name may itself contain spaces and closing parentheses.
            return stat.rsplit(b") ", 1)[1].split(maxsplit=1)[0] not in (b"Z", b"X")
    if os.name != "nt":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True
    import ctypes
    kernel = ctypes.windll.kernel32
    handle = kernel.OpenProcess(0x00100000 | 0x1000, False, pid)  # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        return kernel.WaitForSingleObject(handle, 0) == 0x102  # WAIT_TIMEOUT: still running
    finally:
        kernel.CloseHandle(handle)


class BoundedHostTest(unittest.TestCase):
    def run_synthetic(self, host_sleep, deadline):
        real = host["run_bounded"]
        with tempfile.TemporaryDirectory() as tmp:
            pids = Path(tmp) / "pids"
            script = Path(tmp) / "host.py"
            script.write_text(SYNTHETIC_HOST, encoding="utf8")
            synthetic = [sys.executable, str(script), str(pids), host["TOOL"], str(host_sleep)]
            bystander = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
            child = None
            try:
                started = time.monotonic()
                with patch.dict(host, {"HOST_TIMEOUT_SECONDS": deadline,
                                       "run_bounded": lambda args, cwd, timeout: real(synthetic, cwd, timeout)}):
                    run = host["run_host"](Path(tmp), "delegated", "offline fixture")
                elapsed = time.monotonic() - started
                child, parent = map(int, pids.read_text().split())
                states = {"parent": alive(parent), "child": alive(child), "bystander": alive(bystander.pid)}
            finally:
                bystander.kill()
                bystander.wait()
                if child and alive(child):
                    subprocess.run(["taskkill", "/F", "/PID", str(child)] if os.name == "nt" else ["kill", str(child)],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return run, elapsed, states

    def test_timeout_returns_despite_descendant_holding_output(self):
        run, elapsed, states = self.run_synthetic(host_sleep=60, deadline=2)
        print(f"\nsynthetic host timeout: deadline 2 s, returned after {elapsed:.2f} s", file=sys.stderr)
        self.assertLess(elapsed, 5)
        self.assertTrue(run["hostTimeout"])
        self.assertEqual(run["stop"], "host_timeout")
        self.assertEqual(run["calls"], [host["TOOL"]])
        self.assertEqual([(w["status"], w["servedAttemptUsage"]) for w in run["workers"]],
                         [("completed", {"inputTokens": 9})])
        self.assertEqual(run["skippedStreamLines"], 1)
        self.assertEqual(states, {"parent": False, "child": False, "bystander": True})

    def test_exited_host_is_not_held_open_by_descendant(self):
        run, elapsed, states = self.run_synthetic(host_sleep=0, deadline=30)
        print(f"\nsynthetic host exit with live descendant: returned after {elapsed:.2f} s", file=sys.stderr)
        self.assertLess(elapsed, 10)
        self.assertFalse(run["hostTimeout"])
        self.assertEqual(len(run["workers"]), 1)
        self.assertFalse(states["parent"])
        self.assertTrue(states["bystander"])


if __name__ == "__main__":
    unittest.main()

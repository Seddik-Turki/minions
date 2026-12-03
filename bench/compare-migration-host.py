"""Run five matched Claude Code pairs on the fixed MDN migration-claims rubric."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MODEL = "claude-sonnet-5-5"
TOOL = "mcp__free-sidekick__delegate"
HOST_TIMEOUT_SECONDS = 240


def run(arm, fixture):
    with tempfile.TemporaryDirectory() as d:
        workspace = Path(d)
        evidence = "\n".join(fixture["evidence"])
        (workspace / "evidence.txt").write_text(evidence, encoding="utf8")
        config = {"mcpServers": {"free-sidekick": {"command": shutil.which("node"),
                  "args": [str(ROOT / "bin/free-sidekick.mjs"), "serve", "--workspace", d]}}}
        (workspace / "mcp.json").write_text(json.dumps(config), encoding="utf8")
        instruction = ("Answer directly from the supplied evidence without calling tools." if arm == "direct" else
                       "Delegate the investigation once to free-sidekick with onlyRoute groq, files [evidence.txt], "
                       "and the ten claims. Check the returned findings against the evidence before answering.")
        return run_host(workspace, arm, fixture["task"] + "\n" + evidence + "\n" + instruction)


# Export recognized diagnostic codes only. Provider error messages can contain source material.
DIAGNOSTIC_CODES = frozenset("""
    text_tool_call round_limit empty_answer output_limit tool_calls_failed worker_error
    tool_probe_failed request_rejected context_too_large timeout transient_network cooldown
    rate_limited paid_usage_reported consent_required cancelled route_disabled capability_mismatch
    all_models_excluded no_routes_configured no_confidential_route retry_after_reset
    route_attempt_limit routes_exhausted time_budget quota_exhausted credentials_rejected
    access_denied model_unavailable upstream_error blocked_until_reset
""".split())


PROVIDER_CODES = frozenset(("tool_use_failed", "context_length_exceeded", "invalid_request_error", "consent_required"))


def diagnostic_fields(record, *keys):
    return {key: record[key] for key in keys
            if isinstance(record.get(key), str) and record[key] in DIAGNOSTIC_CODES}


def cache_measurements(attempt):
    cache = attempt.get("openCodeCache")
    if not isinstance(cache, dict):
        return {}
    measured = {}
    for direction in ("read", "write"):
        row = cache.get(direction)
        if not isinstance(row, dict):
            continue
        tokens, steps = row.get("tokens"), row.get("reportedSteps")
        if type(tokens) is int and tokens >= 0 and type(steps) is int and steps > 0:
            measured[direction] = {"tokens": tokens, "reportedSteps": steps}
    return measured


def worker_measurements(receipt):
    """Keep usage evidence from full failure receipts as well as compact successes."""
    summary = {key: receipt.get(key) for key in ("status", "served", "servedAttemptUsage", "attemptCount")}
    summary.update(diagnostic_fields(receipt, "reasonCode", "attemptReason"))
    attempts = receipt.get("attempts")
    if isinstance(attempts, list):
        summary["attemptCount"] = len(attempts)
        fields = ("platform", "route", "model", "requests", "httpAttempts", "inputTokens",
                  "outputTokens", "inputTokensReported", "outputTokensReported", "usageComplete")
        summary["attemptUsage"] = []
        for attempt in attempts:
            measurement = {}
            if isinstance(attempt, dict):
                measurement.update({key: attempt[key] for key in fields if key in attempt})
                measurement.update(diagnostic_fields(attempt, "reason"))
                cache = cache_measurements(attempt)
                if cache:
                    measurement["openCodeCache"] = cache
                code = attempt.get("providerCode")
                if isinstance(code, str) and code in PROVIDER_CODES:
                    measurement["providerCode"] = code
            summary["attemptUsage"].append(measurement)
    return summary


def checkout_provenance(root):
    """Identify the benchmark checkout and the exact bytes of the three server sources."""
    hashes = {}
    for name in ("bin/free-sidekick.mjs", "server.mjs", "worker.mjs"):
        hashes[name] = hashlib.sha256((root / name).read_bytes()).hexdigest()
    commit = None
    if (root / ".git").exists():
        try:
            rev = subprocess.run(["git", "-C", str(root), "rev-parse", "--verify", "HEAD"],
                                 capture_output=True, text=True, timeout=5)
            if rev.returncode == 0 and re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", rev.stdout.strip()):
                commit = rev.stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            pass
    return {"headCommit": commit, "sourceSha256": hashes}


def kill_tree(proc):
    """Terminate the process tree rooted at a process this script launched, never unrelated processes."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, subprocess.TimeoutExpired):
        pass
    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=2)


def run_bounded(args, cwd, timeout):
    """Return (stdout, returncode, timed_out) within about timeout seconds.

    Output goes to files rather than pipes, so a descendant that inherits the handle (such as the MCP
    server) cannot hold the call open after the host exits or is killed. On timeout the launched tree is
    terminated. Bytes are decoded leniently so a stream cut mid-character still yields its complete lines.
    """
    group = {} if os.name == "nt" else {"start_new_session": True}
    with tempfile.TemporaryFile() as out:
        proc = subprocess.Popen(args, cwd=cwd, stdout=out, stderr=subprocess.DEVNULL, **group)
        timed_out = False
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            kill_tree(proc)
        except BaseException:
            kill_tree(proc)  # An interrupted benchmark must not leave its host running.
            raise
        out.seek(0)
        return out.read().decode("utf8", "replace"), None if timed_out else proc.returncode, timed_out


def run_host(workspace, arm, prompt, builtins="", allowed=(TOOL,)):
    provenance = checkout_provenance(ROOT)
    args = ["claude", "-p", prompt, "--model", MODEL, "--strict-mcp-config", "--mcp-config",
            "mcp.json", "--tools", builtins, "--allowedTools", *allowed,
            "--output-format", "stream-json", "--verbose", "--no-session-persistence"]
    # Partial output survives a timeout: a worker receipt may already have arrived before the host stalled.
    stdout, returncode, timed_out = run_bounded(args, workspace, HOST_TIMEOUT_SECONDS)
    events = []
    skipped = 0
    for line in stdout.splitlines():
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except ValueError:
            skipped += 1
            continue
        if isinstance(event, dict):
            events.append(event)
        else:
            skipped += 1
    final = next((e for e in reversed(events) if e.get("type") == "result"), {})
    calls, workers = [], []
    for event in events:
        message = event.get("message")
        if not isinstance(message, dict):
            continue
        content = message.get("content")
        if not isinstance(content, list):
            continue
        for item in content:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "tool_use" and isinstance(item.get("name"), str):
                calls.append(item["name"])
            if item.get("type") == "tool_result":
                content = item.get("content", [])
                parts = content if isinstance(content, list) else [content]
                for part in parts:
                    text = part.get("text") if isinstance(part, dict) else part
                    if not isinstance(text, str):
                        continue
                    try:
                        w = json.loads(text)
                    except ValueError:
                        continue
                    if isinstance(w, dict) and "delegationId" in w:
                        workers.append(worker_measurements(w))
    final_usage = final.get("usage") if isinstance(final.get("usage"), dict) else {}
    usage = {k: final_usage.get(k) for k in
             ["input_tokens","cache_read_input_tokens","cache_creation_input_tokens","output_tokens"]}
    denials = final.get("permission_denials", [] if final else None)
    ok = not timed_out and returncode == 0 and final.get("is_error") is False
    return {"arm": arm, "benchmarkCheckout": provenance, "completed": ok, "answer": final.get("result", "") if ok else "",
            "usage": usage, "durationMs": final.get("duration_ms"), "calls": calls, "workers": workers,
            "stop": "host_timeout" if timed_out else final.get("terminal_reason"),
            "hostTimeout": timed_out, "skippedStreamLines": skipped,
            "permissionDenials": len(denials) if isinstance(denials, list) else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    fixture = json.loads((ROOT / "bench/receipts/browser-migration-claims.json").read_bytes())
    if output.exists():
        raise SystemExit("Choose a new output file")
    report = {"model": MODEL, "runs": []}
    for repeat in range(1, 6):
        for arm in (["direct","delegated"] if repeat % 2 else ["delegated","direct"]):
            result = run(arm, fixture)
            report["runs"].append({"repeat": repeat, **result})
            output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
            print(repeat, arm, result["completed"], result["calls"], result["usage"], flush=True)
            if not result["completed"]:
                raise SystemExit("Host stopped: " + str(result["stop"]))


if __name__ == "__main__":
    main()

# Long-session evidence: the "Name That LLM" Codex thread

Source: one Codex Desktop thread (`rollout-2026-11-09T16-58-41-…jsonl`, 259 MB, 9–21 Nov 2026), audited with `bench/session-audit.mjs`; per-day data in `bench/session-audit-name-that-llm.json`. From 18 Nov the thread was told to use free workers first (its own `Invoke-FreeRouterWorkers.ps1` / OpenCode runners over the FreeLLMAPI router; the same idea as Free Sidekick, not the MCP server itself).

| | Before (9–17 Nov) | After free workers (18–21 Nov) | Change |
|---|---:|---:|---:|
| Model requests / tasks | 5,183 / 243 | 5,920 / 634 | |
| Free-worker runs | 0 | 482 | |
| Raw tool output entering context, per request | 3.2 KB | 1.7 KB | **−47%** |
| Large dumps (>20 KB) per 1,000 requests | 42.1 | 3.5 | **−92%** |
| Requests between context compactions | 216 | 423 | **~2× longer** |
| Billed input tokens per task | 5.20M | 2.37M | **−54%** |
| Average context per request | 244K | 254K | ≈ same |

## Why the short benchmarks missed it

Each request in a long session resends the whole context. In a 20-turn benchmark task, a 50 KB log read once costs little. In a session of thousands of requests, the same log stays in the context, is resent with every later request until a compaction removes it, and compactions themselves lose working detail and cause rework. Keeping raw logs out of the lead's context (free worker reads, lead gets a short evidence card) shows up as:
- far fewer large dumps in the context (−92%),
- the context filling half as fast (compactions every ~423 requests instead of ~216),
- less paid input per task (−54%).

The per-request context size stays near the same level because the host fills the window up to its compaction threshold either way; the gain is how much *work* fits before that happens.

## Caveats

This is an observational before/after comparison within one thread, not a controlled experiment. The work changed over time: after 17 Nov the thread ran many more and smaller automated tasks (634 vs 243), which by itself lowers tokens per task. The raw-output and compaction measures are less sensitive to that, but the −54% per task should be read as an upper bound.

## A controlled long-session benchmark (proposed)

Same scripted workload, run twice in one long session each (with and without sidekicks): about 40 sequential steps on one repository, each producing large outputs (full test suites, build logs, profiling dumps, CI logs of 50–500 KB), where later steps depend on earlier findings. Measure total billed tokens, compactions, wall time and final correctness. The SWE-bench and LongBench subsets measured single short tasks, where the parent's cheap grep beats delegation; this would measure the setting where the sidekick is meant to help.

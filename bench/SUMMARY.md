# Free Sidekick vs. no sidekick: SWE-bench Verified subset (2026-11-21)

**Setup.** 12 SWE-bench Verified tasks, graded by the official harness (Docker, in WSL):
- **Easy**: 6 tasks rated "15 min – 1 hour", one per repo (Django, SymPy, Sphinx, pytest, scikit-learn, xarray), first by ID.
- **Hard**: 6 tasks rated "1–4 hours" (Django, SymPy, Sphinx, pytest, xarray, pylint). Agents could run the real test suite inside the official SWE-bench image through `run_tests.mjs`; each run's output was also saved to `test-logs/`.

Parent: **Claude Code 2.1.328 with Opus 5.5** (`claude-opus-5-5`), headless, same prompt in every arm. One run per task and arm, so differences of ±15% are within run-to-run noise.

| Arm | What changes |
|---|---|
| native | no sidekick |
| free | sidekick installed (skill, CLAUDE.md line, MCP server); the model decides |
| free + explicit | as *free*, plus a human-style line: "use the free sidekicks for long logs and large files" |
| free (lean) | easy tasks re-run after shrinking the sidekick tool definitions 5× |

## Results (Claude Opus 5.5)

| Subset | Arm | Resolved | Cost (API-equivalent) | Parent tokens | Wall time | Sidekick calls |
|---|---|---:|---:|---:|---:|---:|
| Easy | native | 6/6 | $1.13 | 1.00M | 107 s | 0 |
| Easy | free | 6/6 | $0.92 | 1.15M | 120 s | 0 |
| Easy | free (lean) | 6/6 | $0.86 | 1.22M | 123 s | 0 |
| Hard | native | 5/6 | $1.76 | 2.53M | 568 s | 0 |
| Hard | free | 5/6 | $1.49 | 2.05M | 432 s | 0 |
| Hard | free + explicit | **6/6** | $1.69 | 2.56M | 538 s | **0** |

Both misses were the same task (pytest-dev__pytest-10356).

## What this shows

1. **Opus 5.5 never used the sidekick**, not even when the prompt told it to. The tools were connected and listed. Opus runs narrow tests and reads only the lines it needs, so there was never a long log worth handing off.
2. **No quality cost.** Resolution is the same within noise (11/12, 11/12, 12/12). The extra 6/6 in the explicit arm is one task and should not be read as an effect.
3. **No meaningful dollar effect for Claude.** Cost differences (−15% to +4%) track prompt-cache state and run variance, not delegation. The installed sidekick (tool definitions and skill) adds no visible cost for Claude, because its tool definitions are prompt-cached.
4. **Codex is different** (partial data, ungraded for the hard round). Sol 6.2 reran full test suites and read 80–200 KB logs itself. It did delegate when told to (4–7 calls per hard task), but its parent tokens still went *up*, e.g. pylint 0.51M (native) → 1.67M (explicit), because each delegation added turns and Codex still re-read files. Before the lean tool surface, merely installing the sidekick doubled Codex's tokens (tool definitions resent on every request).

## Implications for the product

- For a strong, frugal parent like Opus 5.5 on bug-fix tasks, the sidekick is harmless but not useful. The value case has to come from genuinely huge inputs (multi-MB logs, long CI output, big generated files, screenshots), parallel research, or weaker or verbose parents.
- Delegation must *replace* the parent's own reading to save tokens. Codex delegated and then read anyway. The skill should say "do not re-read what the worker summarized; check only the cited lines", and the result should be compact enough to make that natural.
- Keep the tool surface lean: tool definitions are paid on every request by hosts without prompt caching.

## Next experiment (suggested)

Large-output tasks where reading is the cost: for example the Terminal-Bench log-analysis tasks or synthetic "find the root cause in a 5 MB CI log" tasks, with Opus 5.5 native vs free + explicit, 5 tasks, about 10 minutes.

Raw data: `bench/RESULTS.md` (per-run table), `bench/runs/<arm>/<task>/` (transcripts, patches, metrics), harness reports `bench/<label>.<label>.json`.

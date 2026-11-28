# free-sidekick reference

Read this only when you need a detail the short skill does not cover.

## Inputs
- `files`: workspace-relative paths. Save long command output to a log first and pass the log path.
- `terminalOutput`: a short raw capture (CR progress lines are kept as separate records).
- `images`: up to three PNG/JPEG paths; a vision model is chosen automatically.
- `publicDocs`: up to three public GitHub file or repository URLs; add `#L10-L20` to expose only those lines. With the full tool set, `discover_docs` finds document paths in a repository.
- `requestKey`: Choose one key per assignment. If the initial response is lost, resend the same task, inputs, route options and key in the same MCP process. You can omit `background` on the retry and set `compact: false` to receive the full receipt for the original job. Reuse works while the job is retained. Completed handles expire after 15 minutes and can be evicted earlier at the 128-job limit. Use a fresh key to rerun after inputs change.

## Captured command output
If you lose a receipt, read the MCP resource `sidekick://workspace/captures` or run `free-sidekick captures list --workspace <project>` to find retained stdout and stderr paths. If the list is truncated, use its last ID with `sidekick://workspace/captures/before/<id>` or the CLI option `--before <id>` for the next page. When you know the job ID or failure signature, search the relevant stream for that marker.

When the opt-in capture hook is installed, a large Bash or PowerShell result is replaced by a short receipt:

```text
[minions capture] 182344 bytes of stdout and 9120 bytes of stderr in local capture.
stdout: minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stdout
stderr: minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stderr
```

Pass the relevant stream paths unchanged in `files`. For example, when test names are in stdout and diagnostics are in stderr, ask for the evidence linking them.

```json
{"task": "Which test is marked failed in stdout? If stderr names that test, cite the diagnostic as well. Cite file and line for each finding.",
 "files": ["minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stdout",
           "minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stderr"]}
```

Check the answer against `sourceLines`. Separate streams preserve line order within each file. Cross-stream ordering needs timestamps or another explicit link. Captures are unredacted. Share only authorized files, keep secrets local, and use `confidential: true` for approved private code.

Claude Code may instead keep a short preview and write the full result to its own file, named in `persistedOutputPath`. That file is outside the workspace, so `delegate.files` cannot read it, and the hook leaves it untouched. Read a narrow range with the host's file tool, or ask the user before copying it into the workspace.

A failing command can skip the hook entirely. If you need its full output, redirect the first run to a fresh workspace file, for example `npm test > build.log 2>&1`. This preserves the command’s exit status. An existing failure may already have a usable log.

## Choosing models
- Omit `prefer` normally; the router matches modality, task fit, recent success and cooldowns, and fails over on its own.
- `prefer: "<id>"` tries a route first and lets other providers take over; `onlyRoute: "<id>"` uses only that route, disables failover and native fallback, and returns `unavailable` with a reason if it cannot run.
- For an answer that matters, start two background workers on different models, or repeat with `excludeModels` set to the first `served.model`.
- `confidential: true` limits the work to providers documented not to train on free-tier inputs (fewer models).
- MODELS.md lists every model's strengths, limits and provider policies.

## Edits and follow-ups
- `proposeEdit: true` (optionally `editFile`) returns `proposedEdit` {file, line, before, after}. Check `before` against the current line and test before applying.
- `follow_up` with `delegationId`, `afterTurn` (the returned turn) and a new `task` reuses the same inputs; the worker sees its previous answer.

## Receipts and status
- Results are compact by default (answer, served model, attempt count). Set `compact: false` on `delegate` or `wait_many` for the full receipt. For HTTP workers, `httpAttempts` counts chat requests attempted, including failed rounds. The existing `requests` count tracks model responses accepted for usage accounting. CLI workers and older receipts can omit `httpAttempts`. Use provider-reported limits to check remaining quota.
- `sourceLines` quote cited lines from the supplied logs, local source files and public documents. For GitHub line-range inputs, line numbers refer to the original document. Compare each claim with the quoted text.
- `review_answer` with `accepted`/`incorrect` after you verified an answer improves future routing.
- Before choosing a worker for a specific task, read `sidekick://session/capabilities` to compare enabled models, cooldowns and recent results by task kind. An absent task history means Minions has no recorded evidence for that model on that task. When present, `capabilityNotes` gives the source and recording time of the latest observation for each capability.
- To record a capability change from the default tool set, run `free-sidekick capabilities note <route-id> <capability> supported|unsupported --source <official-provider-url> --workspace <project>` from the host shell. Verify the provider documentation first. An unsupported capability excludes the route from tasks that require it. A supported note restores eligibility within the capabilities the harness implements.
- With `SIDEKICK_TOOLS=full`: `capabilities` (models, cooldowns, history), `session_usage` (worker tokens, quota headers), `cancel`, `list_workspace`, `discover_openrouter`, `remember_capability`.

## Status codes
- `completed`: use the answer after checking its evidence.
- `native_fallback`: every free model failed; use your native subagent once if the user's cost preference allows, otherwise do it yourself.
- `unavailable`: see `reasonCode` (`time_budget`, `no_routes_configured`, `no_confidential_route`, `capability_mismatch`, `retry_after_reset`); report `reason`/`retryAt`, do not loop.
- `needs_input`: supply the missing artifact or continue without the worker.

## Provider research and integration

1. Start from the user's constraint, such as zero spend, no API key, vision, or a specific data policy. For screenshot tasks, read `sidekick://providers/free/vision` for exact model IDs with advertised image input. Read `sidekick://providers/free` for general catalog leads, or read `sidekick://providers/changes` for the last saved comparison. Use the changed fields and their previous and current values to focus your research. The CLI equivalent is `free-sidekick providers changes`. Use `providers refresh` when current catalog data is needed. From a checkout, use `node bin/free-sidekick.mjs` for the CLI.
2. Use the parent host's web search to find additional leads. Search for the required feature together with “free API tier” or “keyless inference”. Include providers with daily quotas: their standard token prices can exclude them from a zero-price catalog. Follow leads to the provider's own pricing, API reference, model list and data-use terms. If web access is unavailable, identify that gap and give the user the evidence available locally.
3. Read the MCP resource `sidekick://providers/inspect/<id>` for a named lead, for example `sidekick://providers/inspect/groq`. In a terminal, `free-sidekick providers inspect <id>` gives the same report; add `--offline` to use only the saved catalog. An absent ID is a valid research result. Check the provider and model identifiers, API protocol, tool calling, supported inputs, authentication, quota/reset, overage behavior and treatment of submitted data. Classify the offer as a renewable free allowance, one-time trial credit, or paid access. Check payment-method requirements and what happens at expiry. Save a public finding with `free-sidekick providers note <id> --source <official-https-url> --checked-at YYYY-MM-DD --claim "finding"`. Include uncertainties in the claim. Later sessions can read it with `providers inspect <id> --offline` or the provider dossier MCP resource. Keep account details and credentials out of these notes. Distinguish advertised capabilities from observed tool use. An unverified spending cap matters when the user requires zero cost.
4. Present a concrete choice. For example, “Provider X offers model Y under these limits [source]. May I use your free account to send one synthetic file for a tool-use probe?” Reuse consent that already covers that provider, data and action. Let the user complete sign-in and enter credentials through the supported setup flow. Ask separately before enabling automatic use or sending project data when the existing consent covers only a synthetic probe.
5. For an OpenRouter candidate with an exact free model ID, check current endpoints with `discover_openrouter` when available, or the CLI command `free-sidekick discover openrouter`. A matching ID can be used directly as `onlyRoute` with a configured OpenRouter key, even before Minions adds a route name. For a supported route, run `free-sidekick probe <route-id> --workspace <project>` within that scope and check the served model and evidence. For an unsupported provider, explain which adapter or route is missing. If implementation is authorized, use the closest provider and route definitions as examples, cover request and response handling with a synthetic fixture, then verify the exact integration with an authorized probe. Never use a catalog-supplied endpoint as a destination for an existing key. Report the result and what, if anything, was enabled.
6. When a provider changes, revisit the affected assumption against its official docs. For example, loss of image support calls for a capability update on that exact model; loss of free access calls for removing it from free selection. Explain the impact on existing routing and obtain consent for any new provider, account, cost or data scope.

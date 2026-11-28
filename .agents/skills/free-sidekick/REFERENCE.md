# free-sidekick reference

Read this only when you need a detail the short skill does not cover.

## Inputs
- `files`: workspace-relative paths. Save long command output to a log first and pass the log path.
- `terminalOutput`: a short raw capture (CR progress lines are kept as separate records).
- `images`: up to three PNG/JPEG paths; a vision model is chosen automatically.
- `publicDocs`: up to three public GitHub file or repository URLs; add `#L10-L20` to expose only those lines. With the full tool set, `discover_docs` finds document paths in a repository.
- `requestKey`: Choose one key per assignment. If the initial response is lost, resend the same task, inputs, route options and key in the same MCP process. You can omit `background` on the retry and set `compact: false` to receive the full receipt for the original job. Reuse works while the job is retained. Completed handles expire after 15 minutes and can be evicted earlier at the 128-job limit. Use a fresh key to rerun after inputs change.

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
- With `SIDEKICK_TOOLS=full`: `capabilities` (models, cooldowns, history), `session_usage` (worker tokens, quota headers), `cancel`, `list_workspace`, `discover_openrouter`, `remember_capability`.

## Status codes
- `completed`: use the answer after checking its evidence.
- `native_fallback`: every free model failed; use your native subagent once if the user's cost preference allows, otherwise do it yourself.
- `unavailable`: see `reasonCode` (`time_budget`, `no_routes_configured`, `no_confidential_route`, `capability_mismatch`, `retry_after_reset`); report `reason`/`retryAt`, do not loop.
- `needs_input`: supply the missing artifact or continue without the worker.

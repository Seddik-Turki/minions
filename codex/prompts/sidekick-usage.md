---
description: Show what free Sidekick workers did and how much capture output stayed out of this context, like /usage
argument-hint: PERIOD=session|today|7d|30d|all
---

When the user supplies comparable baseline and Minions runs and asks for measured savings, run `free-sidekick usage compare baseline.jsonl minions.jsonl --worker-history observations.ndjson` with their files, baseline first. For a saved paired summary, run `free-sidekick usage compare paired.json`. Check that both answers satisfy the task. Report the combined host and worker token totals and the signed `baselineMinusMinionsCacheInclusivePercent`: positive means fewer tokens with Minions, negative means more. A null percentage means the comparison has missing usage or a zero baseline. If `initialUserTextMatch` is null, the inputs lack evidence to verify a prompt match. For a period report, use the dashboard below.

Show the Free Sidekick usage dashboard for the period $PERIOD (default: the summary's `defaultPeriod`, normally 7d).

Read `sidekick://usage/panel/<period>` from the `free-sidekick` server first, substituting the requested period (default `7d`). Display its text directly. If session attribution is unavailable, say so and read the seven-day panel. For a server without this panel resource, use the fallback below.

1. Read the MCP resource `sidekick://usage/summary` from the free-sidekick server. If it is unavailable, run `free-sidekick usage --json` (from a checkout: `node bin/free-sidekick.mjs usage --json`).
2. Take `periods[<period>]`. If it is `null` (for example `session` when this host session cannot be attributed), say so and show `7d` instead.
3. Present one compact panel, in this order:
   - **Measured**: delegations (`completed`, `failed`, `cancelled`, `unknownOutcome`), `attempts`, worker tokens (`workerInputTokens` in, `workerOutputTokens` out; add "partly unreported" when `attemptsWithIncompleteUsage` is above 0), `openCodeReportedCostUsd` as the OpenCode-reported subtotal in USD alongside `openCodeAttemptsWithoutCost` as the count of attempts missing cost, captures with `captureBytesRemoved` as capture payload bytes removed, and the top three `models`.
   - **Estimated** (label each line "estimate"): `parentInputTokensEquivalent` as the parent input those removed bytes would roughly equal, and `parentInputCostEquivalentUsd` only when it is not null.
4. Copy numbers exactly. Show `null` as "unknown", never as 0. Do not add a savings percentage, a total "saved", or a comparison the data does not contain: the estimate is a size equivalent, not measured billing.
5. If the period has no activity, say so in one line and offer the `all` period.

Do not call `delegate` or any other worker tool for this prompt.

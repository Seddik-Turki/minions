---
description: Show what free Sidekick workers did and how much capture output stayed out of this context, like /usage
argument-hint: PERIOD=session|today|7d|30d|all
---

Show the Free Sidekick usage dashboard for the period $PERIOD (default: the summary's `defaultPeriod`, normally 7d).

Read `sidekick://usage/panel/<period>` from the `free-sidekick` server first, substituting the requested period (default `7d`). Display its text directly. If the displayed model rows account for fewer attempts than the headline, read `sidekick://usage/summary` for the same period and render the panel from that snapshot. Show the five models with the most attempts and an Other models subtotal for the remaining rows, summing attempts, reported input and output tokens, and attempts with incomplete usage. If session attribution is unavailable, say so and read the seven-day panel. For a server without this panel resource, use the fallback below. For an older panel showing zero alongside incomplete usage, consult the summary before interpreting that zero.

For failure counts across providers, read `sidekick://usage/reasons/<period>` or run `free-sidekick usage --since <period> --reasons`. On an older installation, read `periods[period].measured.unsuccessfulReasons` from the period summary. Each count represents attempts. An empty object means zero unsuccessful attempts, while null means session attribution is unavailable.

When the question names a provider, read `sidekick://usage/models/<period>/<provider>` first for model attempts, tokens and answer reviews. The equivalent CLI command is `free-sidekick usage --since <period> --provider <provider>`. If neither lookup is available or the provider is unspecified, read the full list in `periods[period].measured.models` from `sidekick://usage/summary/<period>`. For a CLI fallback, run `usage --since <period> --json-period`. Older versions provide the same rows in `sidekick://usage/summary` or `usage --json`. Match the provider and model fields requested, including rows grouped under Other models in the panel. Use each matching row's `unsuccessfulAttempts` for failed or cancelled attempts, their reported input and output tokens, and incomplete usage. These are included in the model total. If an older report lacks that subtotal, report the breakdown as unavailable. Token counts alone cannot establish a dollar cost.

When `completedWithUnsuccessfulAttempts` is positive, show how many completed turns had an unsuccessful attempt recorded in the selected period. This is a subset of completed turns.

When rendering a JSON summary, check input and output separately for each total, model and unsuccessful-attempt subtotal. If there were attempts and `attemptsWithInputTokens` is zero, display input as unknown. Apply `attemptsWithOutputTokens` to output the same way. A positive reporting count makes a zero subtotal a reported zero. When either reporting count is below the number of attempts, show both counts with their denominator, for example "input on 2/2 attempts, output on 1/2 attempts". Sum the reporting counts when grouping other models. Older summaries may omit these fields. If usage is incomplete and a legacy subtotal is zero, display “0 reported, coverage unknown” for that direction.

1. Read the MCP resource `sidekick://usage/summary` from the free-sidekick server. If it is unavailable, run `free-sidekick usage --json`. From a Minions checkout, run `node bin/free-sidekick.mjs usage --json`. In a separate project with no CLI on PATH, find the Minions installer’s `free-sidekick` registration in the installed Codex MCP configuration. Use its Node executable and first argument (the Minions CLI script) to run `usage --workspace "<project>" --json`.
2. Take `periods[<period>]`. If it is `null` (for example `session` when this host session cannot be attributed), say so and show `7d` instead.
3. Present one compact panel, in this order:
   - **Measured**: delegations (`completed`, `failed`, `cancelled`, `unknownOutcome`), `attempts`, worker tokens (`workerInputTokens` in, `workerOutputTokens` out; add "partly unreported" when `attemptsWithIncompleteUsage` is above 0), `openCodeReportedCostUsd` as the OpenCode-reported subtotal in USD alongside `openCodeAttemptsWithoutCost` as the count of attempts missing cost, captures with `captureBytesRemoved` as capture payload bytes removed, and the five models with the most attempts plus the remaining subtotal.
   - Within measured worker tokens, show the `unsuccessfulAttempts` subtotal when present, including its attempt count and incomplete-usage count.
   - **Estimated** (label each line "estimate"): `parentInputTokensEquivalent` as the parent input those removed bytes would roughly equal, and `parentInputCostEquivalentUsd` only when it is not null.
4. Copy numbers exactly. For measured fields, show `null` as "unknown". If `measured.captures` is zero, say there were no measured captures in this workspace for the period. Show the estimated dollar line only when captures were measured and `parentInputCostEquivalentUsd` is non-null. Do not add a savings percentage, a total "saved", or a comparison the data does not contain: the estimate is a size equivalent, not measured billing.
5. If the period has no activity, say so in one line and offer the `all` period.

Do not call `delegate` or any other worker tool for this prompt.

When comparing quality after failover, use each model’s `crossProviderRecoveryReviews` for the selected period. Count unreviewed recovered turns in the denominator. Assuming recorded verdicts are correct, the possible fraction correct ranges from accepted / total to (accepted + unreviewed) / total. Report overlapping ranges as inconclusive for a strict ranking. With zero recovered turns, the fraction is undefined.

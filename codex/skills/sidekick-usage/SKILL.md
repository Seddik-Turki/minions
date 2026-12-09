---
name: sidekick-usage
description: Show Minions worker usage, capture sizes, and estimated parent input equivalents for a requested period.
---

When the user supplies comparable baseline and Minions runs and asks for measured savings, run `free-sidekick usage compare baseline.jsonl minions.jsonl --worker-history observations.ndjson` with their files, baseline first. For a saved paired summary, run `free-sidekick usage compare paired.json`. Check that both answers satisfy the task. Report the combined host and worker token totals and the signed `baselineMinusMinionsCacheInclusivePercent`: positive means fewer tokens with Minions, negative means more. A null percentage means the comparison has missing usage or a zero baseline. If `initialUserTextMatch` is null, the inputs lack evidence to verify a prompt match.

Read `sidekick://usage/panel/<period>` from the `free-sidekick` MCP server (use `7d` by default, or `all` for all time). Display its text directly. On older servers, read `sidekick://usage/summary` and select the requested period. Report the measured delegation outcomes, attempts, reported worker tokens, OpenCode cost subtotal and missing cost reports, and capture payload bytes removed. Show the parent input equivalent as an estimate. Include the estimated dollar equivalent only when a price was configured.

If the resource is unavailable, run `free-sidekick usage --since 7d` with the requested period substituted. From a Minions checkout use `node bin/free-sidekick.mjs usage`. If the user's project is separate and the CLI is absent from PATH, use the Node executable and Minions script in the installed Codex MCP registration to run `usage --workspace "<project>" --since <period>`. Display the resulting panel. If session attribution is unavailable, say so and show the seven-day period. This report uses local history and requires no worker delegation.

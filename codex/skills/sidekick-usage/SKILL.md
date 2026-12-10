---
name: sidekick-usage
description: Show Minions worker usage, capture sizes, and estimated parent input equivalents for a requested period.
---

Read `sidekick://usage/panel/<period>` from the `free-sidekick` MCP server (use `7d` by default, or `all` for all time). Display its text directly. If the displayed model rows account for fewer attempts than the headline, read `sidekick://usage/summary` for the same period and render the panel from that snapshot. Show the five models with the most attempts and an Other models subtotal for the remaining rows, summing attempts, reported input and output tokens, and attempts with incomplete usage. On older servers, read `sidekick://usage/summary` and select the requested period. Report the measured delegation outcomes, attempts, reported worker tokens, OpenCode cost subtotal and missing cost reports, and capture payload bytes removed. Show the parent input equivalent as an estimate. Include the estimated dollar equivalent only when a price was configured.

If the resource is unavailable, run `free-sidekick usage --since 7d` with the requested period substituted. From a Minions checkout use `node bin/free-sidekick.mjs usage`. If the user's project is separate and the CLI is absent from PATH, use the Node executable and Minions script in the installed Codex MCP registration to run `usage --workspace "<project>" --since <period>`. Display the resulting panel. If session attribution is unavailable, say so and show the seven-day period. This report uses local history and requires no worker delegation.

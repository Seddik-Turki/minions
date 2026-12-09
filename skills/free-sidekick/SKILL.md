---
name: free-sidekick
description: Zero-cost subagents. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs. Discover and evaluate new free providers, guide consent-based setup, and adapt when provider terms or models change.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a worker on a free route that reads the inputs itself and returns a short finding with file:line citations. The parent still uses its own tokens to delegate and verify the answer.

**Choose the cheapest way to verify the answer.** For a known request ID, symbol, or failure signature, start with one targeted search and read the few matching lines. A large file alone is a poor reason to delegate. Consider a free worker for a bounded investigation that would otherwise take several parent tool calls or broad reads, especially when it can return the specific facts or edit plus citations you need. If checking the result would require rereading everything, do the direct investigation yourself. Honor an explicit delegation request. For independent questions use `background: true` and `wait_many`.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

When a follow-up lookup takes an identifier from a worker answer, read the exact ID from the cited source field and pass it through as a string. A worker can identify the right job while changing a hyphen in its prose. If the cited row contains multiple IDs, select the field the next tool expects. If the excerpt cuts off the ID, reopen that row before continuing.

For a CSV review, compute exact counts and joins locally. When a worker needs to interpret individual records, select the columns used to group, filter and answer the question before sizing batches. Preserve blank fields and carry a source row ID when the answer needs citations. For example, a review of missing arrival delays by date and destination needs the origin column only if the question also asks which airport was affected.

When delegating a terminal capture, use `preferProbe: "unrecovered_job"` if the worker must distinguish a failed job from one that later recovered. Use `preferProbe: "search_coverage"` if it must decide whether every assigned partition finished searching. For a global zero-match claim, check the expected partition roster and the completion evidence for each partition. A timeout leaves the result unresolved unless other evidence settles it. For an audit sample built from disjoint CSV shards, the packaged `bench/sample-csv-ids.py --merge --retry-plan` calculates which packets need more IDs. When a worker needs to interpret a sampling report, use `preferProbe: "sample_cutoff"` and check its recommendation against that plan. For other terminal tasks, omit the hint.

When workers summarize disjoint partitions, choose fields the parent can combine. For a mean per record, return the signed sum and the count of eligible records per group. Add both across partitions and divide once. Count observed zeroes and exclude missing values from both terms. For the busiest hour, return counts in the same hour order from every partition, sum by hour, and keep all ties. A global winner can rank second in every partition.

For a long log with a known identifier, try a targeted native search first, even when the evidence is near the end. In the matched Sonnet trace benchmark, delegation used fewer host tokens than reading then searching in four of five pairs where both answers correctly cited evidence near the end. Counting worker tokens as well, it used fewer in three of five. A single targeted search used fewer tokens than delegation in all five paired comparisons. If a worker can avoid a broad read, ask for a compact answer and check just the cited lines. Delegate when interpreting the relevant material would otherwise bring substantial output into the parent session. Group related questions about the same file into one delegation. For local source and log findings, compare each claim with the matching file, line number and text in the receipt's `sourceLines`. Minions copies those excerpts from the supplied input. For filtered or combined excerpts, retain a map from each capture line to its source revision, path and original line. Ask the worker for capture positions. Before citing the original, resolve each position locally and read the mapped text to check that it supports the claim. A heading or blank line cannot establish where code runs. For a missing, truncated or ambiguous excerpt, read the smallest passage that resolves the question. Claims about the absence of other errors may need a broader search. For totals, rankings, or exclusions across logs, use Grep or rg to collect the relevant records in each file. Check that the matches are complete before recomputing the result. Read surrounding lines if a match needs context.

When citing a fragment of a long UTF-8 source line, give the file revision or digest, one-based line, zero-based byte offset within that line, and byte length. Verify the slice against the original bytes before quoting it. A character index from a decoded string can point earlier in the byte stream when multibyte text precedes the excerpt.

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. Details: REFERENCE.md and MODELS.md beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

## Usage and savings

For measured savings on comparable runs, use `free-sidekick usage compare` with the baseline first and include worker usage. Check answer quality on both runs. The sidekick-usage instructions cover transcripts, paired summaries and missing evidence.

When asked what Minions did or saved, read `sidekick://usage/summary` and select the requested period (default `7d`). Report completed turns, attempts, reported worker tokens, OpenCode cost coverage and measured capture bytes. Label parent token and dollar equivalents as estimates. If session attribution is unavailable, say so before showing the seven-day view.

If the resource is unavailable, run `free-sidekick usage --since 7d`, substituting the requested period. From a Minions checkout use `node bin/free-sidekick.mjs usage --since 7d`. Use the printed panel directly. Reading usage needs no worker call.

## Reporting a Minions problem

Offer feedback when Minions itself misbehaves (a wrong route, a failed install step, a misleading receipt) or the user asks to report something, never for the user's own project or for expected provider limits. Investigate first, then follow **Reporting a Minions problem** in REFERENCE.md. Run `free-sidekick feedback preview` and show the user its exact output. File only after they agree to that issue: `feedback submit --consent <token>` sends nothing else. One yes covers one issue, and a changed text needs a new preview.

## Setup and provider updates

When the user asks for setup, run the installed `free-sidekick` command for their stated preference. From a checkout use `node bin/free-sidekick.mjs` in place of `free-sidekick`.

After the first verified worker, or when asked to expand coverage, run `free-sidekick providers coverage --workspace <project>`. Report this computer’s configured providers and missing setup. Offer a short list suited to the user’s tasks. For each chosen provider, confirm current free eligibility and overage behavior, guide private credential entry and verify a synthetic exact-route tool call. Separate configured, verified and quota-exhausted routes. A worker quota pays for delegated work only. Keep quotas in their original units and distinguish trials from renewable allowances.

- No preference: `connect --workspace <project>` tries any configured worker.
- Keyless hosted models through an installed OpenCode CLI: `connect opencode --workspace <project>`. It tries only OpenCode's free routes. Add `--model <route-id>` (for example `oc-deepseek`) for one route.
- OpenRouter: `connect openrouter --workspace <project>`. The user approves access in the browser.
- Local runtimes (Ollama, LM Studio, llama.cpp): `connect local --workspace <project>`. Add `--runtime ollama|lmstudio|llamacpp` and `--model <id>` for an explicitly requested runtime or model. For a runtime Minions does not list, or before loading models, follow **Local runtimes** in REFERENCE.md.

If `connect opencode` reports that the CLI is missing or disabled, or no route passes, report that to the user. Do not switch to OpenRouter or any other sign-in without their agreement. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

For a newly listed OpenRouter model, read `sidekick://providers/openrouter/probe-plan/7` to see which checks still need a verdict on fixture seed 7. When testing a batch under a provider request allowance, pass that allowance with `--max-requests` alongside `--max-checks`. Follow **Choosing models** in REFERENCE.md for the command and how to use the results.

When the user asks to discover a provider or adapt to a change, lead the investigation. Use your host's web search as well as the shared catalog. A request to research covers public lookups. Use the scope of consent already given for account access, probes and routing. Follow **Provider research and integration** in REFERENCE.md for the inspection command, evidence to collect, and how to handle a provider the catalog has never seen.

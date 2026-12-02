---
name: free-sidekick
description: Delegate to free worker models. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs. Discover and evaluate new free providers, guide consent-based setup, and adapt when provider terms or models change.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a worker on a free route that reads the inputs itself and returns a short finding with file:line citations. The parent still uses its own tokens to delegate and verify the answer.

**Choose the cheapest way to verify the answer.** For a known request ID, symbol, or failure signature, start with one targeted search and read the few matching lines. A large file alone is a poor reason to delegate. Consider a free worker for a bounded investigation that would otherwise take several parent tool calls or broad reads, especially when it can return the specific facts or edit plus citations you need. If checking the result would require rereading everything, do the direct investigation yourself. Honor an explicit delegation request. For independent questions use `background: true` and `wait_many`.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

For a failed CI job with no known signature, inspect the last 20 lines for the cause. If they only show an exit status, search for failure messages with nearby context. If both checks leave the cause unclear, a worker can inspect the full log and cite the decisive lines.

For a long log with a known identifier, try a targeted native search first, even when the evidence is near the end. In the matched Sonnet trace benchmark, explicit delegation beat read-then-search in four of five correct late-evidence pairs. It beat a single targeted search in none of the five. If a worker can avoid a broad read, ask for a compact answer and check just the cited lines. Delegate when interpreting the relevant material would otherwise bring substantial output into the parent session. Group related questions about the same file into one delegation. For local source and log findings, compare each claim with the matching file, line number and text in the receipt's `sourceLines`. Minions copies those excerpts from the supplied input. When they establish a finding, cite them directly. For a missing, truncated or ambiguous excerpt, read the smallest passage that resolves the question. Claims about the absence of other errors may need a broader search. For totals, rankings, or exclusions across logs, use Grep or rg to collect the relevant records in each file. Check that the matches are complete before recomputing the result. Read surrounding lines if a match needs context.

For a ranking from a filtered dataset, verify the query filters and carry them into the final sentence. A correct citation for the winning row cannot establish a ranking outside the sample.

For a research question spanning multiple passages, ask the worker to cite the evidence for each part. If a shortlist leaves a claim unsupported, widen the search or give the worker the full relevant sections. Check that the selected passages jointly support the answer. [Paper-review benchmarks](sidekick://benchmarks/topics/finding-supporting-paragraphs-across-a-research-paper)

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. For detailed guidance, find a phrase such as `sidekick://reference/find/page%20boundary`, search by keywords with `sidekick://reference/related/coverage%20branch%20digest`, or browse `sidekick://reference`, then open the matching workflow. The full REFERENCE.md and MODELS.md are beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

For classification batches, assign each input row a stable ID and ask for one ID and label per row. Check coverage with validate-batch.mjs as described in REFERENCE.md. Join validated IDs back to the input to recover exact identifiers, paths or commands.

For retrospective classification, filter recorded labels locally when they answer the question. When only titles are available, compare a local rule against previously labeled examples before delegating.

## Usage and savings

When asked what Minions did or saved, read `sidekick://usage/summary` and select the requested period (default `7d`). Report completed turns, attempts, reported worker tokens, OpenCode cost coverage and measured capture bytes. Label parent token and dollar equivalents as estimates. If session attribution is unavailable, say so before showing the seven-day view.

If the resource is unavailable, run `free-sidekick usage --since 7d`, substituting the requested period. From a Minions checkout use `node bin/free-sidekick.mjs usage --since 7d`. Use the printed panel directly. Reading usage needs no worker call.

## Reporting a Minions problem

Offer feedback when Minions itself misbehaves (a wrong route, a failed install step, a misleading receipt) or the user asks to report something, never for the user's own project or for expected provider limits. Investigate first, then follow **Reporting a Minions problem** in REFERENCE.md. Run `free-sidekick feedback preview` and show the user its exact output. File only after they agree to that issue: `feedback submit --consent <token>` sends nothing else. One yes covers one issue, and a changed text needs a new preview.

## Setup and provider updates

For installation or additional routes, read **Connecting a provider** in the adjacent REFERENCE.md, or open `sidekick://reference/connecting-a-provider` if MCP is already connected. Follow the user's provider preference, guide private credential entry, and verify a synthetic tool call on the selected route. Obtain consent before switching providers. For discovering providers or adapting to changes, use **Provider research and integration** in the same reference.

When asked what changed in free model quotas, read `sidekick://providers/leads/mnfst/changes` or run `free-sidekick providers leads changes --source mnfst`. This compares the last two successful observations offline. If the user wants current listings, run `free-sidekick providers sources refresh --source mnfst` first. A first snapshot establishes a baseline. For reported provider status and model counts, use the source `open-free-llm-api`.

A removal establishes only that a listing disappeared from that source. Verify changes to access, price or quota against official terms and local observations. Record confirmed findings with `providers note`. Obtain consent before creating accounts, entering keys, enabling routes or sharing project data. If a refresh fails, check `lastFailure.observedAt` and the last successful `observedAt` before relying on its rows.

Before repeating provider research, consult the dated findings at `sidekick://providers/research` or run `free-sidekick providers research`. To find providers outside the curated catalog, run `free-sidekick providers leads --uncatalogued` or read `sidekick://providers/leads/uncatalogued`. Follow a candidate’s comparison URI for its source claims. When the user names a model, look up its exact ID with `free-sidekick providers leads --model ID` to find provider candidates. When switching providers for the same ID, recheck the capabilities the task needs and the allowance on the destination account. To compare one provider across saved sources, run `free-sidekick providers leads --provider groq` or read `sidekick://providers/leads/provider/groq`. Each source retains its own dates, model scope and quota claims. For a survey of the entire catalog, read each saved source once and group the rows locally.

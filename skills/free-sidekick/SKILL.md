---
name: free-sidekick
description: Delegate to free worker models. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs. Discover and evaluate new free providers, guide consent-based setup, and adapt when provider terms or models change.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a worker on a free route that reads the inputs itself and returns a short finding with file:line citations. The parent still uses its own tokens to delegate and verify the answer.

**Choose the cheapest way to verify the answer.** For a known request ID, symbol, or failure signature, start with one targeted search and read the few matching lines. A large file alone is a poor reason to delegate. Consider a free worker for a bounded investigation that would otherwise take several parent tool calls or broad reads, especially when it can return the specific facts or edit plus citations you need. If checking the result would require rereading everything, do the direct investigation yourself. Honor an explicit delegation request. For independent questions use `background: true` and `wait_many`.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

For a failed CI job with no known signature, inspect the last 20 lines for the cause. If they only show an exit status, search for failure messages with nearby context. In a build with retries, look for recovery, the stage that exited and any skipped steps. Verify the failing input against its diagnostic line before reporting the cause. If both checks leave the cause unclear, a worker can inspect the full log and cite the decisive lines.

For a long log with a known identifier, try a targeted native search first, even when the evidence is near the end. In the matched Sonnet trace benchmark, explicit delegation beat read-then-search in four of five correct late-evidence pairs. It beat a single targeted search in none of the five. If a worker can avoid a broad read, ask for a compact answer and check just the cited lines. Delegate when interpreting the relevant material would otherwise bring substantial output into the parent session. Group related questions about the same file into one delegation. For local source and log findings, compare each claim with the matching file, line number and text in the receipt's `sourceLines`. Minions copies those excerpts from the supplied input. When they establish a finding, cite them directly. For a missing, truncated or ambiguous excerpt, read the smallest passage that resolves the question. Claims about the absence of other errors may need a broader search. For totals, rankings, or exclusions across logs, use Grep or rg to collect the relevant records in each file. Check that the matches are complete before recomputing the result. Read surrounding lines if a match needs context.

For a ranking from a filtered dataset, verify the query filters and carry them into the final sentence. A correct citation for the winning row cannot establish a ranking outside the sample.

For a research question spanning multiple passages, ask the worker to cite the evidence for each part. If a shortlist leaves a claim unsupported, widen the search or give the worker the full relevant sections. Check that the selected passages jointly support the answer. If a caption identifies a figure or table but omits the requested value, supply the actual page or image to a vision worker and check its cited row, column or axis. When two questions use the same paper, send shared passages once with stable IDs. Check the combined input against the worker's prompt limit and leave room for both answers. List the allowed IDs for each question and ask for separate citations or an explicit insufficient-evidence answer. Verify each answer against its own list. [Paper-review benchmarks](sidekick://benchmarks/topics/finding-supporting-paragraphs-across-a-research-paper)

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. For detailed guidance, find a phrase such as `sidekick://reference/find/page%20boundary`, search by keywords with `sidekick://reference/related/coverage%20branch%20digest`, or browse `sidekick://reference`, then open the matching workflow. Before MCP is connected, use `free-sidekick reference search <words>` and `free-sidekick reference read <returned-uri>`. The full REFERENCE.md and MODELS.md are beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

For classification batches, assign each input row a stable ID and ask for one ID and label per row. Check coverage with validate-batch.mjs as described in REFERENCE.md. Join validated IDs back to the input to recover exact identifiers, paths or commands.

For retrospective classification, filter recorded labels locally when they answer the question. When only titles are available, compare a local rule against previously labeled examples before delegating.

## Usage and savings

When asked what Minions did or saved, read `sidekick://usage/summary` and select the requested period (default `7d`). Report completed turns, attempts, reported worker tokens, OpenCode cost coverage and measured capture bytes. Label parent token and dollar equivalents as estimates. If session attribution is unavailable, say so before showing the seven-day view.

If the resource is unavailable, run `free-sidekick usage --since 7d`, substituting the requested period. From a Minions checkout use `node bin/free-sidekick.mjs usage --since 7d`. Use the printed panel directly. Reading usage needs no worker call.

## Reporting a Minions problem

Offer feedback when Minions itself misbehaves (a wrong route, a failed install step, a misleading receipt) or the user asks to report something, never for the user's own project or for expected provider limits. Investigate first, then follow **Reporting a Minions problem** in REFERENCE.md. Run `free-sidekick feedback preview` and show the user its exact output. File only after they agree to that issue: `feedback submit --consent <token>` sends nothing else. One yes covers one issue, and a changed text needs a new preview.

## Setup and provider updates

When the user has chosen a provider, read its setup resource (for Groq, `sidekick://providers/setup/groq`) or run `free-sidekick providers setup <id>` for its signup page and private setup command. For partially configured accounts, use the matching partial setup step. If the provider is unsupported, follow its dossier link for research. For installation or additional routes, read **Connecting a provider** in the adjacent REFERENCE.md, or open `sidekick://reference/connecting-a-provider` if MCP is already connected. Follow the user's provider preference, guide private credential entry, and verify a synthetic tool call on the selected route. Obtain consent before switching providers. For discovering providers or adapting to changes, use **Provider research and integration** in the same reference.

During free-route onboarding, when suitable routes run out, and during scheduled provider reviews, run `free-sidekick providers scout --due`. For recurring reviews, add `--summary`. For one candidate, use `providers leads --provider ID`. To compare source claims and offer terms across all candidates, use `providers leads --uncatalogued` once. Open the full scout for repository or feed details. When the task calls for particular model families, add `--models "family one,family two"` using their public names. Follow its search brief with the host web search even if the catalogs return candidates. Compare each lead's tier and category with its creditTerms when available. Verify whether inference is included, whether credits renew or expire, and whether a payment method or paid overage applies. Read the dated changelog, search for unlisted gateways and ended tiers, verify current official sources, and record leads with `providers note`. With no network use `sidekick://providers/scout` for saved evidence. Ask before account setup, key entry, route activation or data sharing.

For quotas, model availability or a changed listing, open `sidekick://reference/provider-research-and-integration/looking-up-saved-provider-claims` or find **Looking up saved provider claims** in REFERENCE.md. Check official terms and account observations before adapting a route. Ask before creating accounts, entering keys, enabling routes or sharing project data.

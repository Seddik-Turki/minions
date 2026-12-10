---
name: free-sidekick
description: Zero-cost subagents. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs. Discover and evaluate new free providers, guide consent-based setup, and adapt when provider terms or models change.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a worker on a free route that reads the inputs itself and returns a short finding with file:line citations. The parent still uses its own tokens to delegate and verify the answer.

**Choose a verifiable task.** For a known request ID, symbol, or failure signature, try a targeted native search first. In the matched trace benchmark explicit delegation beat a single targeted search in none of the five correct late-evidence pairs. Delegate a bounded read that would otherwise take broad inspection or several parent calls. Group questions about the same file. Handle short inputs, shell commands, edits and browsing yourself. Honor explicit delegation requests. Never send secrets. Set `confidential: true` for private code.

**Prepare the evidence.** Compute exact joins, counts and rankings locally when the records have usable keys. Use the local parser or command to establish test outcomes, Git patch equivalence and release-tree state, or recurring event times. Keep identifiers and source positions with those results. Delegate a bounded explanation when the remaining evidence needs interpretation. For version-specific API questions, select documentation applicable to the installed release and allow an unknown answer. Verify a recommendation with a distinguishing executable example. Use independent workers in parallel with `background: true` and collect them with `wait_many`.

**Check the answer.** Match each local source claim to the file, line and text in the receipt's `sourceLines`. Cite a sufficient excerpt directly. For missing, truncated or ambiguous evidence, read the smallest resolving passage. If you supplied a filtered excerpt, ask for excerpt row numbers and map them to the original lines yourself. Check the subject and version. Claims of absence, totals or exclusions require checking that the search covered the relevant records.

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. Details: REFERENCE.md and MODELS.md beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

For machine-readable answers, parse the entire reply. If the consumer accepts a Markdown wrapper, strip one enclosing JSON fence before parsing. Validate the expected fields and types. For batched classification, attach a stable ID to each item and verify that every returned ID occurs exactly once and has an allowed label. For a checked array of ID-label pairs, use the bundled validate-batch.mjs as described in REFERENCE.md. When a local classifier already exists, compare delegating its least-confident items with local-only routing on labeled examples. The measured gains varied across BANKING77 queues. See the guide topic on replicating the delegation budget.

For a known topic, search locally with `sidekick://guides/use-cases/search/{query}` (for example `line%20coverage`). Open a returned topic for the findings. To browse all tested examples, read `sidekick://guides/use-cases` and open the topic URI that matches the task. For a linked receipt, append `/outline` to see its byte size and fields. To read one value, append `/value/` and a percent-encoded JSON Pointer such as `%2Fbatches%2F0`. Open the full receipt when needed. For a visual finding, open the screenshot URI in the topic to inspect the original PNG. Open a linked replay URI to inspect the script that checked a finding. Reading topics, receipts, images and replay source uses local resources and requires no worker call.

For retrospective classification, filter recorded labels locally when they answer the question. When only titles are available, compare a local rule against previously labeled examples before delegating.

## Usage and savings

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

When the user asks to discover a provider or adapt to a change, lead the investigation. Use your host's web search as well as the shared catalog. A request to research covers public lookups. Use the scope of consent already given for account access, probes and routing. Follow **Provider research and integration** in REFERENCE.md for the inspection command, evidence to collect, and how to handle a provider the catalog has never seen.

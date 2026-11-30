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

For Node package entry points, run `import.meta.resolve` or `require.resolve` from the consumer with its actual Node version and condition flags. Give the worker the resolved path and ordered export map if the result still needs explanation.

For performance reviews, ask for the observed change and the line containing comparable measurements. Report missing timings as unknown. A plan change or a target speedup alone supports no claim about measured latency.

When reviewing a documentation claim, check what the cited passage establishes about the named objects and process. Different file hashes establish a byte-level difference. Two scans can still depict the same object. If the passage leaves both answers possible, report unknown.

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. For detailed guidance, list `sidekick://reference` and open the relevant section. The full REFERENCE.md and MODELS.md are beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

For classification batches, ask for exact source IDs and use the bundled validate-batch.mjs checker described in REFERENCE.md.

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
- Local runtimes (Ollama, LM Studio, llama.cpp): `connect local --workspace <project>`. Add `--runtime ollama|lmstudio|llamacpp` and `--model <id>` for an explicitly requested runtime or model. For offline-only delegation, read `sidekick://reference/local-runtimes/keeping-a-task-on-the-laptop`. Before loading a model or investigating an unlisted runtime, follow **Local runtimes** in REFERENCE.md.

If `connect opencode` reports that the CLI is missing or disabled, or no route passes, report that to the user. Do not switch to OpenRouter or any other sign-in without their agreement. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

When the user asks to discover a provider or adapt to a change, lead the investigation. Use your host's web search as well as the shared catalog. A request to research covers public lookups. Use the scope of consent already given for account access, probes and routing. Follow **Provider research and integration** in REFERENCE.md for the inspection command, evidence to collect, and how to handle a provider the catalog has never seen.

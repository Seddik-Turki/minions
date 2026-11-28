---
name: free-sidekick
description: Zero-cost subagents. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a free open model that reads the inputs itself and returns a short finding with file:line citations. Its reading costs you nothing.

**Delegate** when you would otherwise read a lot of raw text to find a little: long test or build output (save it to a log and pass the path in `files`), big source files, many files, screenshots. Also use it instead of a native read-only subagent. Use `background: true` plus `wait_many` for parallel questions.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

If a known error string or stage name narrows a large log to a few lines, try a targeted native search first. Delegate when interpreting the relevant material would otherwise bring substantial output into the parent session. Group related questions about the same file into one delegation. For local source and log findings, compare each claim with the matching file, line number and text in the receipt's `sourceLines`. Minions copies those excerpts from the supplied input. When they establish a finding, cite them directly. For a missing, truncated or ambiguous excerpt, read the smallest passage that resolves the question. Claims about the absence of other errors may need a broader search.

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. Details: REFERENCE.md and MODELS.md beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

## Setup and provider updates

When the user asks for setup, run the installed `free-sidekick` command for their stated preference. From a checkout use `node bin/free-sidekick.mjs` in place of `free-sidekick`.

- No preference: `connect --workspace <project>` tries any configured worker.
- Keyless hosted models through an installed OpenCode CLI: `connect opencode --workspace <project>`. It tries only OpenCode's free routes. Add `--model <route-id>` (for example `oc-deepseek`) for one route.
- OpenRouter: `connect openrouter --workspace <project>`. The user approves access in the browser.
- Local Ollama: `connect local --workspace <project>`. Add `--model <tag>` for an explicitly requested model.

If `connect opencode` reports that the CLI is missing or disabled, or no route passes, report that to the user. Do not switch to OpenRouter or any other sign-in without their agreement. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

When asked about available providers, read the MCP resource `sidekick://providers/free`. It shares a user-wide inventory across projects, refreshes on read after 24 hours, and marks older results stale if the catalog is offline. For an immediate update and model-by-model differences, run `free-sidekick providers refresh`. Inspect added and removed candidates against their official pricing and access docs. Also search official provider documentation for free tiers with quotas that a zero-price catalog can miss. Report sources, access requirements, limits, and whether tool use has been verified. A catalog listing alone is a lead. For supported OpenRouter candidates use the exact free ID with `probe`; for a new provider, verify its integration and pricing before offering it for automatic delegation. Refreshing saves the new inventory and reports changes since the last successful refresh.

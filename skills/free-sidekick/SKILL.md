---
name: free-sidekick
description: Zero-cost subagents. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a free open model that reads the inputs itself and returns a short finding with file:line citations. Its reading costs you nothing.

**Delegate** when you would otherwise read a lot of raw text to find a little: long test or build output (save it to a log and pass the path in `files`), big source files, many files, screenshots. Also use it instead of a native read-only subagent. Use `background: true` plus `wait_many` for parallel questions.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

**One call per file, then trust it.** Put all your questions about the same file into one `delegate` task rather than many small calls. Do not repeat the worker's search yourself: open only the specific lines it cites, and only when you need to confirm them. Re-reading what the worker already read doubles the cost.

**Always verify the cited lines**: free models are sometimes wrong. Check the lines it quotes (`sourceLines` for logs) before acting, then call `review_answer`. `wait_many` already blocks until a worker finishes or 50 s pass, so you rarely need to call it more than once per worker.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. Details: REFERENCE.md and MODELS.md beside this file.

For local-only work, set `onlyRoute: "ollama"` on the delegation. Report an unavailable local worker to the user. Use `prefer` when the user permits another provider to take over.

## Setup and provider updates

When the user asks for setup, run the installed `free-sidekick connect --workspace <project>` command. From a checkout use `node bin/free-sidekick.mjs` in place of `free-sidekick`. Follow a local or hosted preference with `connect local` or `connect openrouter`. Pass `--model <tag>` for an explicitly requested local model. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

When asked about available providers, read the MCP resource `sidekick://providers/free`. It shares a user-wide inventory across projects, refreshes on read after 24 hours, and marks older results stale if the catalog is offline. For an immediate update and model-by-model differences, run `free-sidekick providers refresh`. Inspect added and removed candidates against their official pricing and access docs. Also search official provider documentation for free tiers with quotas that a zero-price catalog can miss. Report sources, access requirements, limits, and whether tool use has been verified. A catalog listing alone is a lead. For supported OpenRouter candidates use the exact free ID with `probe`; for a new provider, verify its integration and pricing before offering it for automatic delegation. Refreshing saves the new inventory and reports changes since the last successful refresh.

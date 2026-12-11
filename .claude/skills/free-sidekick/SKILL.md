---
name: free-sidekick
description: Zero-cost subagents. Use instead of a native subagent (Agent, Explore, spawn_agent) for read-only work on long logs, test output, large source files, screenshots and public GitHub docs. Discover and evaluate new free providers, guide consent-based setup, and adapt when provider terms or models change.
---

# Free sidekicks

`delegate` hands a bounded, read-only question to a worker on a free route that reads the inputs itself and returns a short finding with file:line citations. The parent still uses its own tokens to delegate and verify the answer.

**Choose the cheapest way to verify the answer.** For a known request ID, symbol, or failure signature, start with one targeted search and read the few matching lines. A large file alone is a poor reason to delegate. Consider a free worker for a bounded investigation that would otherwise take several parent tool calls or broad reads, especially when it can return the specific facts or edit plus citations you need. If checking the result would require rereading everything, do the direct investigation yourself. Honor an explicit delegation request. For independent questions use `background: true` and `wait_many`.

**Do it yourself** when the relevant text is short or already in your context, or the step needs shell, edits or browsing (workers cannot run commands or change files). Never send secrets; set `confidential: true` for private code.

When an app in Docker Compose reports a missing variable, run `docker compose config --format json | free-sidekick compose-env SERVICE VARIABLE` from the Compose project. Use the same Compose files, profiles and environment-file flags as the launch. For checkout installs, replace `free-sidekick` with `node "/absolute/path/to/minions/bin/free-sidekick.mjs"`. Pipe directly so the tool result contains only the variable's status and identifiers. Keep the rendered configuration and variable values out of chat and worker inputs. For `absent`, inspect how the service declares that variable. For `empty`, check override precedence. For `unresolved`, check the interpolation inputs. For `set`, confirm which project and service launched the running app.

For a long log with a known identifier, try a targeted native search first, even when the evidence is near the end. In the matched Sonnet trace benchmark, explicit delegation beat read-then-search in four of five correct late-evidence pairs. It beat a single targeted search in none of the five. If a worker can avoid a broad read, ask for a compact answer and check just the cited lines. Delegate when interpreting the relevant material would otherwise bring substantial output into the parent session. Group related questions about the same file into one delegation. For local source and log findings, compare each claim with the matching file, line number and text in the receipt's `sourceLines`. Minions copies those excerpts from the supplied input. When they establish a finding, cite them directly. For a missing, truncated or ambiguous excerpt, read the smallest passage that resolves the question. Claims about the absence of other errors may need a broader search. For totals, rankings, or exclusions across logs, use Grep or rg to collect the relevant records in each file. Check that the matches are complete before recomputing the result. Read surrounding lines if a match needs context.

After checking the evidence, record the verdict with `review_answer` when available. If review is unavailable, deliver the verified finding. For parallel work, `wait_many` waits up to 50 seconds by default. Pass only unfinished worker IDs on the next wait.

If a call returns `native_fallback`, `unavailable` or an error, continue the task yourself (or with a native subagent if the user allows paid usage). A sidekick failure must never stop the task. Details: REFERENCE.md and MODELS.md beside this file.

When the user names a model, provider or keyless route, set `onlyRoute` to that route ID from the model list, for example `oc-nemotron` for keyless OpenCode or `ollama` for local-only work. Use `onlyRoute: "local"` for any connected local runtime (`ollama`, `lmstudio`, `llamacpp`, `docker-model-runner`) when the work must not leave the machine. If that worker is unavailable, report it to the user rather than switching routes. Use `prefer` only when the user permits another provider to take over.

## Usage and savings

When asked what Minions did or saved, read `sidekick://usage/summary` and select the requested period (default `7d`). Report completed turns, attempts, reported worker tokens, OpenCode cost coverage and measured capture bytes. Label parent token and dollar equivalents as estimates. If session attribution is unavailable, say so before showing the seven-day view.

If the resource is unavailable, run `free-sidekick usage --since 7d`, substituting the requested period. From a Minions checkout use `node bin/free-sidekick.mjs usage --since 7d`. Use the printed panel directly. Reading usage needs no worker call.

## Reporting a Minions problem

Offer feedback when Minions itself misbehaves (a wrong route, a failed install step, a misleading receipt) or the user asks to report something, never for the user's own project or for expected provider limits. Investigate first, then follow **Reporting a Minions problem** in REFERENCE.md. Run `free-sidekick feedback preview` and show the user its exact output. File only after they agree to that issue: `feedback submit --consent <token>` sends nothing else. One yes covers one issue, and a changed text needs a new preview.

## Setup and provider updates

For first-time project setup, run the matching `connect` command below with `--host codex` in Codex or `--host claude` in Claude Code and `--fallback FreeOnly`, unless the user requested different hosts or a different fallback policy. From a checkout, invoke `node "/absolute/path/to/minions/bin/free-sidekick.mjs"`. If the user needs a provider, explain the available choices and replay the selected `setupCommands` entry after consent.

When connect reports "No free worker is configured", ask the user the returned `onboarding.question` in chat and wait for their choice. Honor any existing local-only or provider preference. For Groq or Gemini, show the selected provider's official `signup` link. Guide one step at a time: sign in or create an account, confirm the free tier with billing disabled, then create the API key. Run that provider's `privateEntry` command in a terminal the user controls. If the host cannot present a private terminal, provide the command for the user's own terminal. Never request the key in chat. After entry, run the selected provider's `resume` command with its original working directory and arguments. For browser consent or local setup, use the corresponding `setupCommands` entry. If the user declines, stop setup. Report the serving provider and model after the read test, then complete the host verification below.

After registration, or when the user says “Verify Minions here,” call `verify_workspace` from the active host chat with the absolute path of the user’s project. For local-only verification, pass `local: true`. If the user names a local runtime, pass its ID in `runtime`. Report success when `sessionDelegation` is `verified` and name the serving provider and model. On `workspace_mismatch`, show the project the user requested (`requestedWorkspace`) and the project the server is serving (`boundWorkspace`). Check the host registration for the requested project. If the host reports a permission denial, say that permission was unavailable. Attribute it to the user only when the host confirms their decision. If the tool is unavailable, run `session-check --local` from the project for local-only verification, or `session-check` when any free worker is acceptable. For the CLI fallback to a specific local runtime, use `session-check --runtime ID`. Follow the printed prompt.

After the first verified worker, or when asked to expand coverage, run `free-sidekick providers coverage --workspace <project>`. Report this computer’s configured providers and missing setup. Offer a short list suited to the user’s tasks. For each chosen provider, confirm current free eligibility and overage behavior, guide private credential entry and verify a synthetic exact-route tool call. Separate configured, verified and quota-exhausted routes. A worker quota pays for delegated work only. Keep quotas in their original units and distinguish trials from renewable allowances.

- No preference: `connect --workspace <project>` tries any configured worker.
- Keyless hosted models through an installed OpenCode CLI: `connect opencode --workspace <project>`. It tries only OpenCode's free routes. Add `--model <route-id>` (for example `oc-deepseek`) for one route.
- OpenRouter: `connect openrouter --workspace <project>`. The user approves access in the browser.
- Local runtimes (Ollama, LM Studio, llama.cpp, Docker Model Runner): `connect local --workspace <project>`. Add `--runtime ollama|lmstudio|llamacpp|docker-model-runner` and `--model <id>` for an explicitly requested runtime or model. For a runtime Minions does not list, or before loading models, follow **Local runtimes** in REFERENCE.md.

If `connect opencode` reports that the CLI is missing or disabled, or no route passes, report that to the user. Do not switch to OpenRouter or any other sign-in without their agreement. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

When the user asks to discover a provider or adapt to a change, lead the investigation. Use your host's web search as well as the shared catalog. A request to research covers public lookups. Use the scope of consent already given for account access, probes and routing. Follow **Provider research and integration** in REFERENCE.md for the inspection command, evidence to collect, and how to handle a provider the catalog has never seen.

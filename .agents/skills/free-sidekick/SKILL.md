---
name: free-sidekick
description: Delegate code, terminal, screenshot and public documentation questions to free workers. Check worker token usage, provider identity and observed Groq quota in Claude Code or Codex.
---

When a task calls for a subagent, delegate a bounded question whose answer the parent can verify. If the short, sufficient source is already in the parent's context, answer directly unless the user requested delegation or an independent check. Preserve line numbers when citing source. Good worker assignments include tracing the first causal error in a large build log or inspecting a screenshot while the parent continues other work.

Use spawn for parallel questions and delegate for one blocking assignment. Keep each delegationId, wait for results and cancel surplus work. Choose a unique requestKey per initial assignment. Replay the same arguments and key if the response is lost. Use a fresh key for an intentional repeat.

For a one-line repair, set `proposeEdit: true` and put the desired behavior and any behavior to preserve in `task`. For example, “Make the timer receive the requested milliseconds while preserving the exported conversion helper.” Supply the relevant paths in `files`. The worker reads them. Compare `proposedEdit.before` with the numbered line in the current file and verify the replacement addresses the defect. An ordinary `follow_up` asks for an explanation. Set `proposeEdit: true` on a follow-up requesting a revised edit.

Call the free-sidekick MCP delegate tool with the task and only the authorized inputs. For a long command, capture output in a workspace log and pass the path in files. Use terminalOutput for an existing short capture. For images, pass PNG or JPEG paths in images. Ask for line numbers, error signatures, or concrete visual evidence. Keep the parent transcript, secrets and unrelated files out of the handoff.

Normally omit prefer. The worker matches the input modality, task fit, observed completion history and cooldowns. capabilities shows per-task completion counts and observed latency. Small samples reflect availability and execution reliability. They do not establish model intelligence. Use remember_capability for a capability verified against provider documentation.

For a question about a public repository, supply its GitHub repository URL to resolve the default README. For a specific document, supply its blob or raw URL in `publicDocs` and ask for a line citation. A commit permalink keeps evidence stable across turns. Supply up to three Markdown, MDX, reStructuredText or plain-text documents. The worker can search these sources with its standard tools. Omit `requires: ["web"]` for this workflow because that flag asks for open-ended web discovery.

For a usage or quota question, call `session_usage` directly. Report the provider, model, and input and output tokens for this MCP process. When `incompleteResponses` is positive, describe the totals as lower bounds. For remaining Groq quota, give the last observed daily request count and per-minute token count with their timestamp. If no observation exists, say so. Checking these counters consumes no model request. Measuring savings requires a comparable native run.

For routine answers, use `compact: true` on `delegate`, `wait` and `wait_many`. The answer, served model, switch indicator and attempt count are enough for most handoffs. For a route audit, provider availability test or tool-use check, request a full receipt. To expand a compact result, call `wait` with the same delegationId and `compact: false` before starting a follow-up. This retrieves the stored turn without another worker call.

For several running workers, pass their IDs together to `wait_many`. Process each finished result when it arrives and wait again with the remaining IDs. A timeout leaves running workers active.

When asked which providers or models are configured, call `capabilities` with `view: "summary"`. Report providers separately from model routes. A route marked `ready_to_try` is enabled and has no known cooldown at the observation time. Use the full view for capability evidence and quality history.

When the user requires a specific model or wants its availability tested, use its route ID in `onlyRoute`. This setting restricts the assignment and follow-ups to that route and suppresses native fallback. For an availability test, supply a small synthetic input, check the answer and tool receipt, and report any provider error.

On completed, use the answer and check its evidence. When you independently verify or disprove the answer against source, tool output, or a known expected result, call review_answer with its delegationId, turn, and accepted or incorrect verdict. Leave unchecked answers unrated. The served field identifies the real worker. switched and attempts tell the parent which routes failed and why. Surface a route change when it affects the result or the user asks. For a related question, call follow_up with the completed delegationId, afterTurn equal to the returned turn number, and the new task. Wait on the same ID. The worker reopens the original files and receives its previous answer. Use a new delegation when the inputs or authorization change. On needs_input, supply the requested artifact if available. On native_fallback use the host’s native Agent or spawn_agent once if native usage is authorized. Give it the original bounded task and ask it to work directly. Wait for its result. On unavailable, report the reason and any retryAt time. Honor a project FreeOnly or invalid-policy result by keeping the assignment out of native agents. For free-only tasks also pass nativeFallback false.


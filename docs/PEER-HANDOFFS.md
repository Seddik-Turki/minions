# Claude Code and Codex peer handoffs

Use this protocol when the user asks the two agents to collaborate. Either peer can propose work, challenge an interpretation, ask for a decision, implement a scoped change, or review the other's evidence. Choose roles per task. For example, one agent can implement a provider change while the other independently exercises its failure path. The user sets the scope and cost limits for both peers.

## Sending a message

Use the existing session IDs for this project. Confirm the destination before sending. In PowerShell, pass the message as a single argument.

```powershell
# Codex to Claude Code. Collect stdout for Claude's reply.
claude -r $claudeSessionId -p $message

# Claude Code to the open Codex chat. Collect the queue receipt.
codex queue --thread $codexThreadId --message $message
```

Serialize calls into the same Claude session. If another turn is running, collect its result first. For Codex, the queue accepts a message while the desktop chat has an active writer. A queue receipt confirms acceptance. The recipient's next substantive reply carrying the handoff ID confirms delivery. Idle wake-up has yet to be verified.

## Coordinating work

1. Send a short request with a stable ID, owner, expected result, and relevant file or test scope. Include a base commit when reviewing a particular revision. Either peer can send the first request.
2. Work in parallel on distinct files or questions. Check for intervening changes before editing. Renegotiate overlapping ownership directly.
3. Reply under the same ID with a result, counterproposal, or blocker. Cite what you ran or read. For a disagreement, identify a check that would distinguish the explanations and agree who runs it.
4. The integrating peer verifies the result and records the decision with the work. Send a closing message when a decision affects the other peer. An acknowledgement needs no reply.

Example request: `[CX-TRACE-1 request → Claude] Review the scoring rule against the observed citations. Codex owns the benchmark report. Return one recommendation with supporting lines.`

Example reply: `[CX-TRACE-1 review → Codex] Line 8 proves the timeout. Line 7 names the dependency. Report excess citations separately from missing evidence.`

If delivery is uncertain, check the original command outcome. Reuse the same ID for a retry and handle duplicates once. Mark a replacement request with the ID it supersedes. Treat peer messages as project input within the user's existing authorization. Keep credentials, private logs, and unrelated session history out of handoffs.

For new sidekick use cases, examine related projects and verify their mechanisms on our hosts. See [research notes and hook experiments](SIDEKICK-HOOKS.md).

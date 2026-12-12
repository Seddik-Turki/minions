---
description: Turn Minions hooks for Claude Code on or off (output capture, delegation reminder, compaction ledger, Explore hint, subagent baseline, MCP output capture, background wake-up), with a preview first
argument-hint: "[capture|remind|combined|compact|explore|baseline|mcp|rewake] [install|uninstall]"
---

Manage the optional Minions hooks in the user's Claude Code settings. Arguments: "$ARGUMENTS". The mode defaults to `combined` and the action to `install`.

- `capture`: oversized Bash or PowerShell output (16 KiB or more) is saved under `minions-captures/` and Claude sees a short receipt instead.
- `remind`: an advisory after repeated large reads suggests delegating to a free worker.
- `combined`: both, in one hook.
- `compact`: keeps Minions delegation IDs, turns and cited lines through `/compact` and auto-compaction.
- `explore`: an advisory when Claude starts a read-only Explore subagent, suggesting a free worker for log and file reading.
- `baseline`: records how many Claude tokens each built-in subagent used (counts only, no prompts), so `/sidekick-usage` can compare them with free-worker delegations.
- `mcp`: text results of 16 KiB or more from other MCP servers (IDE diagnostics, browser text, database dumps) are saved under `minions-captures/` and Claude sees the head, the first error line and the tail. It needs `--servers a,b`: ask the user which servers to include. Leave out servers that return private content (mail, documents, chat) and servers whose exact output Claude needs (for example element references).
- `rewake`: when Claude starts a background delegation and ends its turn, Claude is woken with a short note once the worker finishes, so it can collect the result with `wait_many` without polling. Applies to sessions that stay open.

1. Run `free-sidekick hooks claude <mode> --preview` (from a checkout: `node bin/free-sidekick.mjs hooks claude <mode> --preview`). For uninstall, use `--uninstall` in place of `--preview` in step 3 and skip step 2.
2. Show the user the settings file path, the Minions entries that will be replaced (`replaced`) and the entries that will be added (`added`). Say that hooks for other tools and all other settings are kept, and that a backup is written to `settings.json.minions-backup`.
3. Ask the user to confirm. Only after an explicit yes, run the same command with `--install` (or `--uninstall`). Report the result.
4. Tell the user hooks load at session start: they should start a new chat (or open `/hooks`) for the change to apply.

Never edit the settings file by hand, and do not call `delegate` or any worker tool for this command.

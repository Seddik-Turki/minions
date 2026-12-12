---
description: Show Minions activity for this chat in the Claude Code status line (opt in, reversible)
argument-hint: "[install|uninstall]"
---

Set up the Minions status line segment. It shows this chat's delegations, the tokens free workers reported, capture output kept out of the context, and setup checks counted separately. Rendering is local: it reads the receipt history and makes no network or model calls.

The action is "$ARGUMENTS" (default: install).

1. Run `free-sidekick statusline preview` (from a checkout: `node bin/free-sidekick.mjs statusline preview`). For uninstall, skip to step 4.
2. Show the user the settings file path, the current `statusLine` (if any) and the new command from the preview. If a status line already exists, explain that Minions keeps it: its output is shown first, unchanged, with the Minions line below, and uninstall restores it.
3. Ask the user to confirm. Install only after an explicit yes: run `free-sidekick statusline install`. Report the result and the backup path (`settings.json.minions-backup`).
4. For uninstall, run `free-sidekick statusline uninstall` and report what was restored.
5. Tell the user the line appears on the next status line refresh. If Minions moves to a new install path (for example after a plugin update), the line shows nothing until they run this command again.

Do not edit settings files by hand, and do not call `delegate` or any worker tool for this command.

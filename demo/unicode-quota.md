# Audit a byte quota with Minions

From the repository root, give Claude Code or Codex this task:

> Use Minions to inspect `demo/quota.cjs` and `demo/text.cjs`. Does the quota accept a message that is too large in UTF-8? Reproduce one case and cite the source line in each file that explains it.

Run the acceptance check locally with Node:

```sh
node demo/check-quota.mjs
```

The starter passes six of nine checks and exits 1. In your fork, change `fitsMessage(message, byteLimit)` to enforce the UTF-8 size of the exact input string. Run the same command again. The expected result is `9/9 byte-quota checks passed` and exit 0.

To compare an implementation kept in its own CommonJS file, export `fitsMessage` and pass the file path as the command's only argument. The checker runs offline. Its limits apply to the message text before any JSON encoding.

To check a candidate against your own UTF-8 file, run:

```sh
node demo/check-quota.mjs candidate.cjs --lines messages.txt --limit 80
```

Each physical line is one input. Line terminators are excluded, empty lines count, and an initial byte-order mark counts as part of the first message. Malformed UTF-8 stops the check. A verdict mismatch reports the first differing line and a final pass count. Omitting the candidate tests the starter.

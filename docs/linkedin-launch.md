# LinkedIn launch draft

## Post

I built Minions for those moments when my coding agent needs three lines from a build log. Claude Code or Codex can hand the log to a worker, get back the failed stage and its source lines, check them, and decide what to fix.

I tried it on a build that broke because `assets/icons/pause.svg` was missing. In one Claude Code comparison, both approaches found the missing file, the failed asset-manifest stage and the skipped packaging step. The native subagent run used 169,836 host tokens and the parent read the log twice. Minions used 50,118 tokens including its worker and retries. That’s 70.5% fewer recorded tokens in that pilot. We didn’t measure billing.

When is delegation worth it? In a separate 54-session Claude Code study, delegation beat direct inspection on token usage in 6 of 16 matched pairs where both answers passed. It took longer in all 16. For a quick lookup I’d let Claude search. For a longer investigation I’d give the worker a clear question and ask for evidence I can check.

Minions can use a free provider you connect or a tool-capable model on your machine. It can test a newly listed OpenRouter model on a sample task and use the result to guide future routing. You can also compare recorded token usage against your own baseline.

To try it, open Claude Code or Codex in your own project, paste the Minions repository link below, and say "use Minions." Ask it to verify setup by handing off one tool-backed task.

## Before publishing

Append the public checkout URL after verifying it opens while signed out. From that exact revision, run both commands offline with Node.js 22 or newer.

```sh
node bin/free-sidekick.mjs demo --build-log-pilot
node bin/free-sidekick.mjs demo --trace-study
```

The build-log figure compares one saved run per approach through a free gateway. A separate direct-read comparison on the same log used 48,067 tokens for the direct read and 49,280 for Minions. [Build-log receipt](../build-log-pilot.json) · [54-session receipt](../bench/receipts/matched-direct-vs-minions-2026-11-29.json)

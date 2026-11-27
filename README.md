<p align="center"><img src="assets/logo.svg" width="96" height="96" alt="Kick, the yellow Side-Kicks scout"></p>

<h1 align="center">Side-Kicks</h1>

<p align="center"><strong>Free research subagents for Claude Code and Codex.</strong></p>

Give your coding agent a long build log and ask which test failed first. Side-Kicks hands the reading to a free model and brings back the cause with a file and line number. Your main agent checks the evidence and writes the fix.

[Quickstart](#quickstart) · [Supported models](skills/free-sidekick/MODELS.md) · [Benchmarks](#what-the-benchmarks-show) · [Manual](docs/MANUAL.md)

## 🔎 Try it on a failing build

Save the output in your workspace, then ask Claude Code or Codex:

> Use a sidekick to read `test-logs/run-7.log`. Which test failed first, and what changed? Cite the line.

A worker can search the log, read nearby lines, and return a short finding. The same workflow works for source files, screenshots, and public GitHub docs. The parent keeps control of shell commands and edits. If a free route hits a limit, Side-Kicks tries another eligible model.

## Quickstart

You'll need Node.js 22+ and access to a free inference route. Workers use the provider's free quota. Your main Claude Code or Codex session uses its usual plan.

### Claude Code plugin

Run these commands inside Claude Code:

```text
/plugin marketplace add seddik-degla-ai/minions
/plugin install free-sidekick@free-sidekick
```

For a separate provider-key file, set `SIDEKICK_ENV_FILE` to its absolute path in the environment that launches Claude Code. The manual lists the supported key names and the keyless OpenCode option. [Provider setup](docs/MANUAL.md#keys)

### Project install for Codex or Claude Code

```sh
git clone https://github.com/seddik-degla-ai/minions.git
cd minions
node bin/free-sidekick.mjs install --workspace /path/to/your/project
```

Put a free-tier key such as `GROQ_API_KEY` in the Side-Kicks checkout's `.env`. From that checkout, run `node bin/free-sidekick.mjs doctor --workspace /path/to/your/project`, then start the host in your project.

## What the benchmarks show

**Large outputs are the use case.** In one long Codex thread, large tool dumps fell from 42 to 3.5 per 1,000 requests after free workers were introduced. That thread used a separate runner and the tasks changed over time. The audit documents the measurement and its limits. [Long-session audit](bench/LONG-SESSION.md)

**For short lookups, direct search can cost less.** On 12 LongBench questions, Codex answered 7 correctly using direct search and 8 with explicit Side-Kicks delegation. The latter used more parent tokens. On the SWE-bench subset Claude made zero worker calls, even when prompted to delegate. [LongBench results](bench/longbench/SUMMARY.md) · [SWE-bench results](bench/SUMMARY.md)

## Explore the repo

| If you want to… | Start here |
| --- | --- |
| Configure keys, privacy, routing, or fallback | [User manual](docs/MANUAL.md) |
| See what each worker handles | [Model guide](skills/free-sidekick/MODELS.md) |
| Understand when the parent delegates | [Delegation skill](skills/free-sidekick/SKILL.md) |
| Inspect the implementation | [MCP server](server.mjs) · [Worker tools and routing](worker.mjs) |

## License

All rights reserved. A license has yet to be selected.

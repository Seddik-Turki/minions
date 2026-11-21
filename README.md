<p align="center">
  <img src="assets/logo.svg" width="180" alt="Kick, the Side-Kicks mascot">
</p>

<h1 align="center">Side-Kicks</h1>

<p align="center"><b>Free subagents for Claude Code and Codex.</b><br>
<em>Your agent thinks. Its sidekicks read, for free.</em></p>

<p align="center">
  <img alt="Claude Code" src="https://img.shields.io/badge/Claude_Code-plugin-111111?style=flat-square">
  <img alt="Codex" src="https://img.shields.io/badge/Codex-MCP-111111?style=flat-square">
  <img alt="20+ free models" src="https://img.shields.io/badge/free_models-20%2B-111111?style=flat-square">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-%E2%89%A522-111111?style=flat-square">
</p>

<h3 align="center">Same accuracy, sometimes better · −54% paid input per task in long sessions</h3>

<p align="center">
  <img src="assets/results.svg" width="880" alt="Share solved without vs. with Side-Kicks: SWE-bench hard (Claude) 5/6 vs 6/6; LongBench v2 (Claude) 6/12 vs 7/12; LongBench v2 (Codex) 7/12 vs 8/12. Never lower.">
</p>

<p align="center">
  <img src="assets/long-session.svg" width="880" alt="One long Codex session after free sidekicks, as a share of before: large raw dumps 8%, paid input per task 46%, context fill rate 51%, raw tool output per request 53%.">
</p>

## Why

Long agent sessions pay for every log they ever read, on every request, until a compaction throws it away. Side-Kicks lets your paid model hand that reading to free models (Nemotron, DeepSeek, Codestral, GPT-OSS, Gemini…) and get back a few lines with `file:line` citations. The thinking stays with your best model; the reading becomes free.

## Install

```text
/plugin marketplace add seddik-degla-ai/minions
/plugin install free-sidekick@free-sidekick
```

or, for Claude Code or Codex in one project:

```sh
git clone https://github.com/seddik-degla-ai/minions.git && cd minions
node bin/free-sidekick.mjs install --workspace /path/to/project
```

Add at least one free key to `.env` (e.g. `NVIDIA_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`), then check with `node bin/free-sidekick.mjs doctor`.

## Use

Just work. For long logs, test output, big files or screenshots, your agent calls:

```js
delegate({ task: "First failing test and why?", files: ["test-logs/run-7.log"] })
// → "tests/test_mark.py:212 fails: marks from the 2nd base class are dropped (src/_pytest/mark/structures.py:358)"
```

It picks a fitting free model, fails over across 20+ free routes, never blocks your session, and keeps private code away from providers that train on inputs (`confidential: true`).

## More

- [Manual](docs/MANUAL.md): keys, tools, CLI, settings, adding providers
- [Long-session evidence](bench/LONG-SESSION.md) · [SWE-bench](bench/SUMMARY.md) · [LongBench v2](bench/longbench/SUMMARY.md)

## License

Not chosen yet. All rights reserved until a license file is added.

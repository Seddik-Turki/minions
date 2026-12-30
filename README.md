# Minions

<p align="center"><img src="assets/mission-crew.jpg" width="400" alt="The Minions crew handling a long printout"></p>

Give Claude Code or Codex a free worker to read a log, inspect a screenshot, or trace a bug. Your agent gets a short answer with citations and decides what to change.

## Quickstart

Open your project in Claude Code or Codex and paste this message.

```text
Use Minions in this project. Set it up with free workers and show me one verified delegation.
https://github.com/Seddik-Turki/minions
```

You need Node.js 22+ and access to a free worker. Enter keys in your terminal. Review the project MCP server when prompted, then ask **“Verify Minions in this project.”** A successful check returns the workspace, worker model and delegation ID.

[Terminal setup](GUIDE.md#terminal-setup) · [Claude Code plugin](GUIDE.md#claude-code-plugin) · [Other MCP clients](GUIDE.md#other-stdio-mcp-clients) · [Supported models](skills/free-sidekick/MODELS.md)

## Try it

> Use Minions to find the first failure in build.log. Quote the line and explain which later errors it caused.

For independent questions, ask your agent to delegate in parallel. For a known error string, search directly first. [Worked examples](GUIDE.md#diagnose-an-empty-pytest-selection) · [Benchmarks](BENCHMARK.md)

Hosted workers receive the inputs you share. For private files, choose a local worker and request local-only delegation. Your main agent uses its own allowance. [Privacy and routing](docs/MANUAL.md)

## Free Claude Code

We tested [Free Claude Code](https://github.com/Alishahryar1/free-claude-code) with NVIDIA Nemotron Ultra as both the parent and the Minions worker. The worker read a random marker from a test file and the parent returned the exact marker and delegation ID.

1. In Free Claude Code, configure a tool-capable model with free access and leave the fallback list empty. Check the provider’s billing settings.
2. From a separate Minions checkout, run these commands for an [NVIDIA Build](https://build.nvidia.com/explore/discover) worker. Enter your key at the private prompt.

   ```sh
   node bin/free-sidekick.mjs keys set nvidia
   node bin/free-sidekick.mjs connect nvidia --model nemotron --workspace "/path/to/your/project" --host claude --fallback FreeOnly
   ```

3. Start `fcc-claude` in your project, approve the `free-sidekick` server and ask it to delegate a test file read. Check the citation against the file. `FreeOnly` applies to Minions workers. Free Claude Code controls the parent model separately.

[Usage](GUIDE.md#check-your-minions-usage) · [Setup and examples](GUIDE.md) · [Daily provider catalog](docs/free-provider-catalog.json) · [MIT license](LICENSE)

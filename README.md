# Minions

<p align="center"><img src="assets/mission-crew.jpg" width="400" alt="The Minions crew handling a long printout"></p>

**Give your coding agent a team.** Assign one free worker the implementation, another the regression tests, and a third the review. Claude Code or Codex coordinates the work, checks each proposal against your source, applies the changes and runs the tests.

## Try a real assignment

> Our retry function waits twice as long as it should on the first attempt. Use Minions in parallel. Have one worker implement capped exponential backoff in `retry.js` and another write tests in `retry.test.js`. The first delay must equal the base. Zero must stay zero even for huge attempt numbers. Review both changes, apply them and run the tests.

Workers can draft complete functions and tests. On OpenCode and supported API routes, `proposeEdit: "block"` checks the original lines before returning a replacement. The lead reviews and applies changes. [See the worker assignment and results](GUIDE.md#delegate-an-implementation).

## Hand over a long log

Claude Code saves command output that is too long to show in a file. Ask a free worker to read the whole thing.

> Run the tests. If the output is too long to show, use Minions to find the first failure in the saved file. Cite the line.

In a real Claude Code chat with a synthetic 65 KB log, a free worker found the one failed job among 900 and cited its exact line. The log itself stayed out of the main chat, apart from a 2 KB preview. Hosted workers receive the log, so keep secrets out of it. [How it works](GUIDE.md#long-command-output-in-claude-code)

## Quickstart

Open your project in Claude Code or Codex and paste this message.

```text
Use Minions in this project. Set it up with free workers and show me one verified delegation.
https://github.com/Seddik-Turki/minions
```

You need Node.js 22+ and access to a free worker. Enter keys in your terminal. Review the project MCP server when prompted, then ask **“Verify Minions in this project.”** A successful check returns the workspace, worker model and delegation ID.

[Terminal setup](GUIDE.md#terminal-setup) · [Claude Code plugin](GUIDE.md#claude-code-plugin) · [Other MCP clients](GUIDE.md#other-stdio-mcp-clients) · [Supported models](skills/free-sidekick/MODELS.md)

Hosted workers receive the inputs you share. For private files, choose a local worker and request local-only delegation. Your main agent uses its own allowance. [Privacy and routing](docs/MANUAL.md)

## Free Claude Code

Configure a free parent model in [Free Claude Code](https://github.com/Alishahryar1/free-claude-code), clear its fallback list and check provider billing. With a Minions worker configured, run this from the Minions checkout.

```sh
node bin/free-sidekick.mjs fcc --workspace "/path/to/project"
```

Ask **“Verify Minions in this project.”** This session loads only Minions as external MCP and disables native worker fallback. [Launch options and parent recovery](GUIDE.md#free-claude-code)

[Usage](GUIDE.md#check-your-minions-usage) · [Setup and examples](GUIDE.md) · [Daily provider catalog](docs/free-provider-catalog.json) · [MIT license](LICENSE)

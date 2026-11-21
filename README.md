<p align="center">
  <img src="assets/logo.svg" width="200" alt="Side-Kicks logo: a small teal helper robot reading a log with a magnifying glass">
</p>

<h1 align="center">Side-Kicks</h1>

<p align="center"><em>Your agent thinks. Its sidekicks read. The reading is free.</em></p>

<p align="center">
  <img alt="Works with Claude Code" src="https://img.shields.io/badge/Claude_Code-plugin_%2B_MCP-111111?style=flat-square">
  <img alt="Works with Codex" src="https://img.shields.io/badge/Codex-MCP-111111?style=flat-square">
  <img alt="20+ free model routes" src="https://img.shields.io/badge/free_routes-20%2B-111111?style=flat-square">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-%E2%89%A522-111111?style=flat-square">
  <img alt="67 tests incl. fault injection" src="https://img.shields.io/badge/tests-67_passing-111111?style=flat-square">
</p>

<p align="center">
  Free subagents for <b>Claude Code</b> and <b>Codex</b>: free open models read the long logs, test output, big files and screenshots, and hand your paid model a short answer with line citations.
</p>

<p align="center">
  <b>−92% raw dumps in context · −54% paid input per task · 2× fewer compactions</b><br>
  <sub>Measured in one real long-running Codex session (5,183 requests before, 5,920 after). Method and caveats: <a href="bench/LONG-SESSION.md">bench/LONG-SESSION.md</a></sub>
</p>

<p align="center">
  <img src="assets/long-session.svg" width="880" alt="Bar chart. One long Codex session, after free sidekicks took over the reading, as a share of before: large raw dumps in context 8%, paid input per task 46%, context fill rate 51%, raw tool output per request 53%.">
</p>

---

## Why

A long agent session pays for everything it has ever read, again and again. Every request resends the whole context, so a 200 KB test log read at 10:00 is still being billed at 15:00, until a compaction throws it away along with details the agent needed.

Side-Kicks keeps that text out of the paid context. The paid model asks a bounded question ("what failed first in `test-logs/run-7.log`?"); a free model reads the log with its own read/search tools and answers in a few lines with `file:line` citations; the paid model checks only the cited lines.

## Before / after

| Without Side-Kicks | With Side-Kicks |
|---|---|
| `cat test-logs/run-7.log` → 180 KB enters the context and stays there | `delegate({task: "First failing test and its cause?", files: ["test-logs/run-7.log"]})` |
| Every later request resends those 180 KB | The context gains ~300 characters: the answer and the cited lines |
| Context fills, compacts, loses working detail | Compactions about half as often in our long-session measurement |

## How it works

```
 Claude Code / Codex  ──delegate──▶  Side-Kicks MCP server  ──▶  free model (Nemotron, Codestral, Cerebras, Groq, Gemini, DeepSeek via OpenCode…)
   (paid, thinks)     ◀─answer + file:line citations──┘            reads files with read / search / overview tools
```

- **Picks a model per task**: logs go to fast models, cross-file code questions to larger ones, screenshots to vision models. The router learns from your `review_answer` verdicts.
- **Fails over** across 20+ free routes on rate limits, outages, model 404s and broken answers; waits once when every model is briefly rate-limited; always returns within its time budget.
- **Never breaks your session**: every request gets a JSON-RPC answer, stray output goes to stderr, crashes are caught, and an unreadable history file only disables learning.
- **Read-only and scoped**: workers see only the files you pass; OpenCode workers run locked down in a temporary folder with no shell, no writes and no access outside it.
- **Small footprint**: 4 tools, about 800 tokens of tool definitions, so hosts that resend tools on every request barely notice it.

## Install

Requires Node.js 22+ and at least one free provider key (NVIDIA Build and Groq take a minute to create).

**Claude Code, every project (plugin)**

```text
/plugin marketplace add seddik-degla-ai/minions
/plugin install free-sidekick@free-sidekick
```

**Claude Code or Codex, one project**

```sh
git clone https://github.com/seddik-degla-ai/minions.git
cd minions
node bin/free-sidekick.mjs install --workspace /path/to/your/project
```

**Codex, every project**

```sh
node bin/free-sidekick.mjs install --scope user --host codex
```

Then open your project in a fresh Claude Code or Codex session and approve the `free-sidekick` MCP server when asked.

## Keys

Put free-tier keys in the checkout's `.env` (never committed). Common names are recognised:

```dotenv
NVIDIA_API_KEY=...        # NVIDIA Build: Nemotron 3 Ultra, Laguna
GROQ_API_KEY=...          # Groq free plan: GPT-OSS 120B, Qwen vision
CEREBRAS_API_KEY=...      # Cerebras: GPT-OSS 120B, Qwen 3.8
MISTRAL_API_KEY=...       # Mistral free plan: Codestral
GEMINI_API_KEY=...        # Google AI Studio (free tier trains on inputs)
OPENROUTER_API_KEY=...    # only :free models are used
CLOUDFLARE_API_TOKEN=...  # Workers AI daily allowance
CLOUDFLARE_ACCOUNT_ID=...
ZAI_API_KEY=...           # GLM Flash
COHERE_API_KEY=...        # trial key, 1,000 calls/month
UNOROUTER_API_KEY=...     # :free models
```

On Windows, `node bin/free-sidekick.mjs keys set <provider>` stores a key encrypted for your user instead. OpenCode's built-in free models (DeepSeek V4.1 Flash, Nemotron 3.5) need no key if the OpenCode CLI is installed.

Check everything with:

```sh
node bin/free-sidekick.mjs doctor
```

## Manual

### What your agent gets

| Tool | What it does |
|---|---|
| `delegate` | Hands a bounded, read-only question to a free model. Inputs: `files`, `terminalOutput`, `images`, `publicDocs`. Options: `background` (return an ID now), `prefer` (route ID), `confidential` (only providers that do not train on inputs), `proposeEdit` (one-line fix proposal). |
| `wait_many` | Collects background workers; blocks up to 50 s. `compact: false` returns the full receipt. |
| `follow_up` | Asks a related question on the same inputs; the worker sees its previous answer. |
| `review_answer` | Records whether a checked answer was right; future routing uses it. |

The installed skill (`skills/free-sidekick/SKILL.md`, with `MODELS.md` and `REFERENCE.md`) tells the agent when to delegate (long logs, test output, big files, screenshots) and when not to (short text already in context, anything needing shell or edits), to put all questions about one file into one call, and to verify cited lines instead of re-reading. `SIDEKICK_TOOLS=full` exposes nine more diagnostic tools.

### CLI

| Command | What it does |
|---|---|
| `install [--workspace DIR] [--scope project\|user] [--host claude,codex] [--fallback FreeOnly]` | Registers the MCP server, skill and a short instruction for Claude Code and Codex. Re-running is safe. |
| `doctor` | Checks Node, keys, providers and registrations; lists every enabled model. |
| `probe <route>` | Live tool-use check against one model (uses a little quota). |
| `keys set <provider> [--account ID]` | Saves a key (Windows: encrypted per user). |
| `reset <route>` | Clears a model's cooldown, e.g. after granting a provider consent. |
| `models --write` | Regenerates the model guide from `routes.json` and `providers.json`. |

### Settings

| Variable | Effect |
|---|---|
| `SIDEKICK_CONFIDENTIAL=1` | Every delegation behaves as `confidential: true`. |
| `SIDEKICK_TOOLS=full` | Expose all 13 tools instead of the lean 4. |
| `SIDEKICK_DELEGATE_BUDGET_MS` | Total time a delegation may take across failovers (default 240 s). |
| `SIDEKICK_OVH_ANONYMOUS=1` | Enable keyless OVH routes (very low anonymous quota). |
| `SIDEKICK_OPENCODE_CLI=0` | Disable the OpenCode worker. |

Adding a free provider is a data change: an entry in `providers.json` (endpoint, key variable, policy) and routes with a capability card in `routes.json`.

## Benchmarks, honestly

| Benchmark | Setup | Result |
|---|---|---|
| **Long Codex session** (real project, 12 days) | before vs. after free workers in one thread | −92% raw dumps, −54% paid input per task, 2× fewer compactions (observational) |
| **SWE-bench Verified**, 12 tasks | Claude Opus 5.5 and Codex Sol 6.2, with and without Side-Kicks, official harness | Same resolution rate; Opus never needed to delegate on short bug-fix tasks |
| **LongBench v2**, 12 questions (230–920 KB documents) | 72 runs, both hosts, three arms | Both hosts call the sidekicks (Codex unprompted); accuracy unchanged; on single short questions the parent's own grep is already cheap, so delegation did not lower cost |

Short, single-question tasks don't show the effect: there is too little reading to save. The savings come from long sessions, where every log the lead reads is paid for again on every later request. Full write-ups: [bench/LONG-SESSION.md](bench/LONG-SESSION.md), [bench/SUMMARY.md](bench/SUMMARY.md), [bench/longbench/SUMMARY.md](bench/longbench/SUMMARY.md).

## FAQ

**Is it really free?** Every route is a free tier, a `:free` model or a keyless endpoint. The router never sends a paid model ID, rejects responses served by a different model, and records the exact model that answered.

**Will free models get things wrong?** Sometimes. That's why answers come with `file:line` citations and the skill makes the lead check those lines before acting.

**What about my code's privacy?** Some free tiers train on inputs (Gemini, Mistral, OpenCode Zen). Pass `confidential: true` (or set `SIDEKICK_CONFIDENTIAL=1`) for private code, and never delegate secrets.

**What if every free model is down?** You get `native_fallback` or `unavailable` with a reason and a retry time, never a hung session. Your agent carries on by itself.

**Does it replace my agent?** No. Gateways like FreeLLMAPI or OmniRoute replace the *brain* with free models. Side-Kicks keeps your best model as the brain and gives it free readers.

## Development

```sh
npm test        # 67 tests, including fault injection (crashes, hangs, bad providers)
node bin/free-sidekick.mjs doctor
```

Background notes from earlier development are in [docs/NOTES.md](docs/NOTES.md).

## License

Not chosen yet. All rights reserved until a license file is added.

<p align="center"><img src="assets/mission-crew.jpg" width="460" alt="The Side-Kicks crew salutes, delivers a mission ticket, and hauls a long printout."></p>

**Give your coding agent a crew.** Claude Code or Codex assigns independent missions to free workers, keeps working, and collects short answers with evidence. A sidekick can trace a failure, check a screenshot, or follow a function across files. The main agent decides what matters and makes the change.

![Host tokens in two matched Claude Code pilots. Build log: 169,836 with a native child, 48,091 with Side-Kicks, both scored 3/3. Retry bug: 97,488 versus 48,424, and only the Side-Kicks fix preserved the helper.](assets/mission-results.svg)

**Compared with a native subagent: 72% fewer host tokens with the same build-log score, and 50% fewer on the timer bug, with a fix that preserved the helper.** One run per arm on each task. The bars count host-reported input and output tokens. Free workers used another 2,027 tokens on the log and 2,776 on the retry bug. **Compared with the parent reading the files itself, the savings were smaller or absent.** On the retry task a direct read also preserved the helper and used 71,985 host tokens, so Side-Kicks used 33% fewer. On the same build log a direct read used 48,067 host tokens and scored 3/3, while delegation used 48,182 and scored 2/3. Later Claude Opus 5.5 pairs on a 480-line log, a 5,000-line log and a three-file trace scored equally, but delegation used 135%, 34% and 1% more host tokens. [Measurements](BENCHMARK.md) · [Build-log receipts](build-log-pilot.json) · [Retry receipts](retry-delay-pilot.json)

[Quickstart](#quickstart) · [Supported models](skills/free-sidekick/MODELS.md) · [Long-session evidence](#what-the-benchmarks-show) · [Manual](docs/MANUAL.md)

## <img src="assets/mission-icon.jpg" width="38" alt=""> Send the crew

> The build failed after the timer change. Send one sidekick to find the first error in the build log and another to trace the timer units. While they work, check the caller. Bring back the lines that explain the failure.

The orchestrator gives each worker a bounded task and the files it needs. It can start several with `delegate({ background: true, ... })` and collect the first finished results with `wait_many`. Each server supports **eight active workers at a time**. As workers finish, the parent can send more missions, subject to provider quotas.

This keeps raw logs, screenshots and intermediate searches in worker sessions. The parent sees a finding it can check, leaving more context for the decisions that depend on earlier work.


### Tasks to try

| Ask your agent | What to check |
| --- | --- |
| “Review the changed translations. Flag wording that reverses an action or changes who can see something.” | Give the worker the source intent and rendered message pairs. A fluent reviewer checks flagged rows and samples the rest. [Translation trial](docs/WORKER-USE-CASES.md#rendered-localization-messages) |
| “Explain these recurring build failures using representative lines.” | Group repeated messages locally first. Give the worker original records for the unfamiliar groups, including values and units. [Log grouping trial](docs/WORKER-USE-CASES.md#spark-log-template-grouping) |
| “Compare this symptom with the issues GitHub found.” | Supply the candidate descriptions. Check prerequisites, timing and direction before treating two reports as duplicates. [Duplicate issue trial](docs/WORKER-USE-CASES.md#duplicate-candidates-with-maintainer-evidence) |
| “Transcribe this table screenshot. Include both levels of column headers and preserve blanks and zeros.” | One vision worker matched all 64 cells across two clean synthetic screenshots. Use the structured table if available. For an image-only table, check the returned cells against the source, especially when headers are tilted or hard to read. [Clean tables](docs/WORKER-USE-CASES.md#transcribing-a-screenshot-with-grouped-table-headers) · [Tilted tables](docs/WORKER-USE-CASES.md#reading-small-tilted-table-screenshots) |
| “Find where the team discussed this decision and show what they agreed on.” | Shortlist passages from an approved transcript. Have the worker pick one, then check the original turns for the decision. [Meeting retrieval trial](docs/WORKER-USE-CASES.md#checking-worker-reranking-across-six-other-meetings) · [Answer quality](docs/WORKER-USE-CASES.md#does-a-retrieved-meeting-passage-support-the-answer) |

For a known error string, use a local search first. For release checks, have the contract tool determine the version-specific verdict before asking a worker to explain a failure. The research guide includes missed errors, local baselines and replayable examples. [Use-case trials and receipts](docs/WORKER-USE-CASES.md)

## Quickstart

You'll need Node.js 22+ and access to a free inference route. Hosted workers use the provider's free allowance. Local workers use your hardware. Your main Claude Code or Codex session uses its usual plan.

### Ask your coding agent

Open your own project in Codex or Claude Code. If the host asks you to sign in, finish its normal sign-in first, then paste the message below. When inviting a tester, include the whole message so their agent can start even if its web lookup returns 404.

> Use Minions in this project: https://github.com/seddik-degla-ai/minions. Set it up with free workers and show me one verified delegation. If the link returns 404, look for bin/free-sidekick.mjs in nearby project folders. My checkout may have another name. Ask me for its path if you miss it. If I have no checkout, use Git to clone and guide me through any invitation or private sign-in. Follow the README in that checkout for this host and use FreeOnly.

**For the agent handling that request:**

1. Keep the absolute path to the user’s project. Check for Node.js 22+. Search nearby project folders for `bin/free-sidekick.mjs` and confirm the origin points to `github.com/seddik-degla-ai/minions` (HTTPS or SSH). Ask for the checkout path if the search misses it. If the user has no checkout, clone into a stable directory outside the project. The host registration references that directory. Git alone is sufficient. If an HTTPS clone needs authentication, check the effective credential helpers across scopes with `git config --show-scope --get-all credential.helper`. A configured helper can still require a private browser sign-in. On a machine with multiple GitHub accounts, a known GitHub username in `https://USERNAME@github.com/seddik-degla-ai/minions.git` can select the intended account. Keep tokens out of URLs and chat.
2. From the checkout, run `node bin/free-sidekick.mjs connect --workspace "<project>" --host codex --fallback FreeOnly`. In Claude Code use `--host claude`. Substitute the actual project path. If the user requested a particular provider, use its documented connection mode from the start.
3. If the probe fails, use its reason and `doctor --workspace "<project>"` to choose the next step. Reuse a working free route when available. If the user needs a provider account, explain the available free option and guide them through consent. For example, after they choose OpenRouter, rerun the same command with `connect openrouter` and keep the command running. Give the user the printed link to open on the same computer. Once they approve, collect the result from that same process. For a manually issued key, show the official signup page and use the private terminal prompt from `keys set <provider>`. Resume the probe after setup.
4. Check the connection receipt for `verified: true`, the serving provider and model, and the current host in `registeredHosts`. If the delegation tool is missing after registration, report the successful connection probe and ask the user to reopen the project. Claude Code may then ask for approval to start the project MCP server. Let the user review the `free-sidekick` entry in `.mcp.json` and decide whether to allow it. If Codex reports “Untrusted project-local configuration is disabled,” explain that it skipped the project’s MCP registration and let the user decide whether to trust the folder. Once the delegation tool is visible, call it with a short synthetic log and verify the cited line before reporting success.

### Terminal setup

Run these commands in a terminal opened in a Minions checkout (clone it as shown in [Project install](#project-install-for-codex-or-claude-code)). Pass your project folder in quotes, for example `"/home/you/projects/my app"` or `"C:\Users\you\projects\my app"`.

- `node bin/free-sidekick.mjs connect --workspace "/path/to/your/project"` tests an available worker and registers it with both hosts.
- For a first hosted worker, `node bin/free-sidekick.mjs connect openrouter --workspace "/path/to/your/project"` prints a browser authorization link and waits for approval. Minions handles the key exchange and verifies a free model can use a tool.
- With a compatible OpenCode CLI, `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` tests only its built-in free routes and needs no key. Setup checks that `opencode run --help` lists `--standalone`, `--model`, `--agent`, `--format` and `--archived`. Minions saves the verified executable path so a separately launched host can find it. Later delegations can still use other configured workers.
- For Ollama, LM Studio or llama.cpp, `node bin/free-sidekick.mjs connect local --workspace "/path/to/your/project"`. Add `--runtime ollama|lmstudio|llamacpp` to choose one.

Use `--workspace` to register a project. For user-wide Codex registration, use `--scope user --host codex`. With neither `--workspace` nor `--scope`, `connect` only tests a worker. `install` (below) registers the project without testing a worker. Registration records the Node executable and the checkout location so desktop hosts can launch Minions with a different PATH. Rerun `install` if either path moves. When you re-register, leave out `--fallback` to keep the project's saved fallback choice; passing it replaces that choice. Saved credentials and model settings are reused across projects.

After the first verified delegation, check provider coverage on this machine and tell the user which additional providers they can connect. Offer private setup for the providers they choose.

### Report a problem from your agent

Ask “investigate what went wrong with Minions and draft a GitHub issue for my review.” The agent can collect local evidence with `free-sidekick feedback evidence <delegation-id>`, reproduce the problem with synthetic input, and propose a fix or a next diagnostic step. Review the destination, title and full body before approving publication. The agent can return a link to an existing issue if the problem is already tracked.

### More free workers on this laptop

The first successful delegation proves one route works. Ask your agent “show my provider coverage and help me add more free workers.” Run `free-sidekick providers coverage` locally after setup. It lists integrated direct providers, keyless OpenCode routes, missing credentials and private setup commands. Keys saved on another laptop stay there. Groq and Cloudflare have independent accounts and quotas. Cerebras trial access can expire. A key alone cannot establish remaining allowance.

For each provider the user chooses, check current free terms and overage controls, guide private sign-in or key entry, and run a synthetic `probe <route-id>`. Report which model answered. The parent can delegate to eligible workers across providers. Its own Codex or Claude Code balance stays separate. Quotas measured in requests, credits and Cloudflare Neurons have no common monthly token total. For a new or changed provider, follow the [integration workflow](skills/free-sidekick/REFERENCE.md#provider-research-and-integration).

### Claude Code plugin

Run these commands inside Claude Code:

```text
/plugin marketplace add seddik-degla-ai/minions
/plugin install free-sidekick@free-sidekick
```

If Claude Code cannot authenticate to GitHub, open it in a clean local Minions checkout and use `/plugin marketplace add .` for the first command. Then run the same plugin install command.

For a separate provider-key file, set `SIDEKICK_ENV_FILE` to its absolute path in the environment that launches Claude Code. The manual lists the supported key names and the keyless OpenCode option. [Provider setup](docs/MANUAL.md#keys)

### Project install for Codex or Claude Code

```sh
git clone https://github.com/seddik-degla-ai/minions.git
cd minions
node bin/free-sidekick.mjs install --workspace "/path/to/your/project" --fallback FreeOnly
```

On Windows, pass the folder the same way, for example `--workspace "C:\Users\you\projects\my app"`. `install` only registers the project; it does not test a worker. With `FreeOnly`, Minions reports when its workers are unavailable. Choose a worker from the checkout before starting the host.

| Worker | How to connect |
| --- | --- |
| OpenCode | With a compatible OpenCode CLI, run `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` to test its built-in free routes in order and register the project, without collecting a key. |
| OpenRouter | Run `node bin/free-sidekick.mjs keys login openrouter` and approve the browser request. Check the remaining daily requests with `node bin/free-sidekick.mjs account status openrouter`. |
| Ollama, LM Studio, llama.cpp | Run `node bin/free-sidekick.mjs local list --runtime <ollama\|lmstudio\|llamacpp>`, then `local use <model> --runtime <runtime>` with a model that supports tools. |
| Antigravity Personal Free | Sign in to the Antigravity CLI with your personal Free account, then run `node bin/free-sidekick.mjs account enable antigravity --personal-free --workspace "/path/to/your/project"`. |

For a provider such as Groq, put your free-tier key in the checkout's `.env`. Run `node bin/free-sidekick.mjs doctor --workspace "/path/to/your/project"` to see which routes are available, then open your coding agent in that project. [Provider setup and discovery](docs/MANUAL.md#keys)

## Check your Minions usage

In Codex, type `$sidekick-usage` or ask “show my Minions usage.” To delegate work, ask “use Minions to investigate …”. In Claude Code, use `/sidekick-usage`. From a Minions checkout, run `node bin/free-sidekick.mjs usage --since 7d --workspace "<project>"`. Reading the dashboard makes no model call. With more than five active models, the panel names the five with the most attempts and combines the rest into one subtotal. Add `--json` to list every model for the selected period.

The panel shows completed delegations, retry attempts, reported worker tokens, OpenCode cost coverage, and bytes removed by output capture. Parent token equivalents are estimates. To see measured comparisons with direct reads and searches, see the [benchmarks](BENCHMARK.md).

## What the benchmarks show

For one known benchmark-receipt field, Claude Code used 13,376 host input tokens to read the field through MCP and 24,931 to read the full receipt. When given only the receipt URI and instructions to inspect its outline first, two more sessions averaged 18,579 input tokens versus 24,943 for a full read. All eight sessions answered correctly. Totals include cache reads and writes. [Matched resource lookups](BENCHMARK.md#retrieving-the-field-through-mcp)

**Search a known request ID first.** In 54 fresh Claude Sonnet 5.5 sessions, we compared direct inspection, Minions installed with delegation optional, and explicitly using a free worker. On the 6,010-line late-evidence fixture, explicit delegation used fewer host tokens in four of five repeats where both it and read-then-search passed the exact-answer and citation rubric (658,820 versus 734,285 tokens summed over those pairs). Against the installed parent doing one targeted search, delegation won zero of five equally correct pairs. Host totals include cache reads, cache creation and output. The [benchmark report](BENCHMARK.md) gives the full results, including failed answers and separate worker usage.

On a separate 5,000-line log with searchable error records, native search and Minions both scored 3/3. Native search used 252,039 host tokens and Minions used 337,793. [Search comparison](BENCHMARK.md#native-search-versus-delegation-on-a-5000-line-log)

**Large outputs are the use case.** In one long Codex thread, large tool dumps fell from 42 to 3.5 per 1,000 requests after free workers were introduced. That thread used a separate runner and the tasks changed over time. The audit documents the measurement and its limits. [Long-session audit](bench/LONG-SESSION.md)

![One long Codex thread using a separate free-worker runner: 92% fewer large dumps and 423 requests between compactions, up from 216.](assets/long-session.svg)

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

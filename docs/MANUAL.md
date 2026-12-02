# Side-Kicks manual

Use `node bin/free-sidekick.mjs connect --scope user --host codex` to verify a worker and register it for Codex across projects. A new user-level installation through `connect` defaults to `FreeOnly`. The user policy applies across Minions hosts. A project’s explicit fallback policy takes precedence. For Claude Code at user scope the command prints plugin installation instructions. The final `registeredHosts` field lists the hosts that the command registered directly.

Reinstalling updates skill files that still match the version Minions installed. It preserves locally edited files and differing files from older installations that have no recorded version. The installer prints the path of each preserved file so you can merge updates from the package’s `skills/free-sidekick/` directory.

## Keys

Put free-tier keys in the checkout's `.env` (ignored by git). Recognised names:

| Variable | Provider | Free models |
|---|---|---|
| `NVIDIA_API_KEY` | NVIDIA Build | Nemotron 3 Ultra, Laguna XS 2.1 |
| `GROQ_API_KEY` | Groq | GPT-OSS 120B, Qwen 3.8 vision |
| `CEREBRAS_API_KEY` | Cerebras Free Trial (trial account only) | GPT-OSS 120B, Qwen 3.8 27B |
| `GEMINI_API_KEY` | Google AI Studio | Gemini Flash / Flash-Lite (trains on inputs) |
| `OPENROUTER_API_KEY` | OpenRouter | `:free` models only |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | Workers AI | GPT-OSS 120B, GLM-4.7 Flash |
| `ZAI_API_KEY` | Z.ai | GLM Flash |
| `COHERE_API_KEY` | Cohere (trial) | Command A Plus |
| `UNOROUTER_API_KEY` | UnoRouter | `:free` models |

Run `node bin/free-sidekick.mjs account status groq --workspace /path/to/project` to read the last Groq limits saved for each model. Each observation includes its timestamp and the request or token windows Groq supplied. When a window includes a reset timestamp, `resetPassed` tells you whether that time has elapsed. The remaining count is the original observation. The command reads the same history as this workspace. Other projects or clients can use the allowance without updating that history. The command works offline and returns `quota_unknown` before the first observation. The MCP `capabilities` tool shows the same `resetPassed` flags in each route's `lastObservedQuota`, computed when you read it, so a passed reset means the saved count is out of date, not that the allowance has refilled.

Run `node bin/free-sidekick.mjs keys login openrouter` and open the printed authorization link on the same computer. Once you approve, Minions exchanges the single-use code and saves the key in its existing user credential store. An explicitly configured environment key takes precedence. This uses your existing account quota. [OpenRouter browser authorization](https://openrouter.ai/docs/guides/overview/auth/oauth)

On 2026-11-28, `node bin/free-sidekick.mjs probe oc-deepseek` completed on Windows using an installed OpenCode CLI, a fresh temporary user profile and no provider keys in the launch environment. The worker read a random code from a file and returned it in 6.1 seconds across two inference steps. In OpenCode attempt receipts, `modelIdentitySource: "requested_route"` identifies the model Minions requested. `openCodeReportedCost` sums cost across completed steps reported by the CLI. A missing step cost yields `null`. An interrupted attempt can report a subtotal for completed steps. A positive cost is OpenCode's own report, not a billing record, and it is visible only after the step that incurred it has finished. When one appears, Minions stops the CLI at that step, fails the attempt with `paid_usage_reported`, keeps the reported positive amount in `openCodeReportedCharge`, and withholds the answer. The route then stays blocked, with no expiry and across restarts, until `free-sidekick reset <route>`; skipped attempts show `blocked_until_reset` and that command. When another route then answers, compact receipts still list each reported charge in `openCodeReportedCharges` (route, model, reported cost) with a short note. The probe verifies tool use and the answer. It does not independently identify the upstream model or measure billing.

To check the Claude Code integration after project registration, create a small file named `marker.log` in the project and put a fresh verification word on line 2. In a new Claude Code session, ask:

> Use the Minions delegate tool to read the verification word from marker.log. Set onlyRoute to oc-deepseek and compact to false. Return the word and its file:line citation.

For text and terminal answers, `sourceLines` quotes the supplied evidence. An explicit line or range citation wholly outside a supplied file or excerpt can appear in `outOfRangeCitations`, with the requested and supplied line bounds. Check the original source before relying on that claim. The receipt includes up to six distinct out-of-range diagnostics and sets `outOfRangeCitationsTruncated` when additional distinct diagnostics were omitted.

Check the tool result for a completed OpenCode attempt, a recorded read, and a matching `sourceLines` entry. In a headless Claude Code test on 2026-11-28 with built-in tools disabled, the parent made one delegation and returned the correct random value and `marker.log:2`. OpenCode reported zero worker cost. The parent used its usual Claude plan.

A Codex host check on 2026-11-28 used a fresh temporary project with the installed Codex registration. `codex exec --json` ran ephemeral with a read-only sandbox, and config overrides supplied only the generated project server command and arguments so no other MCP servers loaded. With `onlyRoute` set to `oc-deepseek`, the worker did not complete, and a retry returned `retry_after_reset` with a cooldown; the parent ran no shell read. In a separate run pinned to `oc-nemotron`, the transcript showed one completed `free-sidekick` delegate call, one worker read, a matching `sourceLines` entry and the exact marker in the host's answer, with no shell event. The tester chose each pin; this was not automatic failover, and the check did not compare billing.

For a parent-side file-read check, keep the expected answer out of the prompt. Inspect the tool event, its exit status or read result, and the final IDs. In a Windows test with Codex CLI 0.171.0-alpha.13.2, the parent correctly selected local filtering, then its command returned exit -1 with `registered Core process has no package identity`. The CLI process exited 0 after reporting the file unreadable. Repeating the question with inline records verified the filtering decision only. Record file access as unverified in this case. The installed Minions worker has a separate read path, verified by the marker test above.

A follow-up Codex check tested automatic failover within one call. The isolated profile enabled only a Groq route, which received a synthetic HTTP 429, and the keyless OpenCode routes. In each of two runs the host made one delegate call with `prefer: "groq"` and no `onlyRoute`, ran no shell command, kept the marker out of the call arguments, and returned the correct marker and line. Minions switched to the live OpenCode Nemotron route inside that call, and the full receipt recorded its read. The second run requested a compact result, which reported `attemptCount: 2` and `previousAttempts` showing `groq`, `openai/gpt-oss-120b` and `rate_limited`, served by OpenCode. Unlike the pinned runs above, the router chose the replacement without any change from the tester. The 429 was synthetic, and the upstream model and billing were not independently verified.

Run `node bin/free-sidekick.mjs discover openrouter` to list free models with tool-capable, zero-price endpoints. This command needs no key and uses no inference quota. Provider inspection uses the shared inventory; this discovery command checks OpenRouter’s current endpoints. An exact free ID can be used without a named Minions route. With a direct OpenRouter free key configured and permission for a synthetic probe, test a returned model ID with `node bin/free-sidekick.mjs probe <publisher/model:free>`.

Direct OpenRouter worker requests set `provider.require_parameters` and zero price caps. This asks OpenRouter to choose an endpoint that supports the parameters on that round, including tools or tool choice when supplied. [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)

For long inputs, inspect `endpointLimits` on a discovered OpenRouter model. Each qualifying endpoint can publish a context window, maximum prompt tokens and maximum completion tokens. A null value means the limit is unknown. The model-level context window alone does not establish how many input tokens an endpoint accepts. When the worker has live discovery metadata, it caps its requested output tokens at the smallest published completion limit among qualifying endpoints. It never raises its normal output budget to match a larger limit.

Pass `--model publisher/model:free` to inspect one exact ID. During first-time `connect openrouter` setup, Minions checks for a qualifying endpoint before starting browser authorization, then rechecks availability after sign-in. Passing `--model` restricts both checks to that ID. When it cannot qualify, `exclusionReason` explains what the catalog or endpoint check found. A lookup error can be retried. Missing tool support or unconfirmed zero pricing calls for checking another candidate before signup.

Add `--compare` to compare explicit OpenRouter free-model IDs with the current models.dev directory. The JSON groups matches, endpoint-only IDs, directory-only IDs and unresolved endpoint lookups. A directory-only ID lacks a confirmed qualifying endpoint in this scan. If models.dev is unavailable, the command prints the OpenRouter results with `comparison: null` and a `comparisonError`, and exits with status 1. Account access still requires a probe.

Hosted onboarding tries at most three free models within a shared 90-second discovery and probing window after authorization. Each tool-use probe allows two inference rounds. When OpenRouter reports the remaining daily requests, Minions reduces the attempt count accordingly. The last verified model and configured routes take priority. Use `connect openrouter --model <publisher/model:free>` to select another candidate. When `connect openrouter` or `connect opencode` succeeds after earlier candidates failed, the JSON result adds `previousAttempts`, listing each failed route or model ID with a short reason code such as `served_mismatch` or `timeout`, and never raw errors or provider responses.

Check the configured account's daily request count with `node bin/free-sidekick.mjs account status openrouter`. This reads provider metadata without running a model. A tool-using delegation can consume several requests.

To include newly listed models in ordinary delegations, set `SIDEKICK_OPENROUTER_DISCOVERY=1` alongside the direct OpenRouter free key and restart the host. Minions shares one catalog lookup across workers for five minutes. When OpenRouter lists only text inputs for a model, automatic discovery and exact free-model ID assignments exclude that model from image tasks, even if its configured route still lists vision. A named route also uses an unexpired automatic-discovery result when one is already cached. Configured routes stay available during a catalog outage. Confidential tasks skip discovery.

On Windows, check the installed CLI with `opencode run --help`. If your npm global prefix is outside PATH, set `SIDEKICK_OPENCODE_BIN` to the full path of its `opencode.cmd` or `opencode.ps1`. Minions uses that location to find the package's native executable. Minions uses `--standalone` to start a private worker with its own permission settings. The Windows npm package `opencode-ai@1.19.6` omits this option. If your build omits it, choose a compatible OpenCode build or use `connect openrouter` for browser sign-in.

OpenCode's built-in free models (DeepSeek V4.1 Flash, Nemotron 3.5) need no key when the OpenCode CLI is installed. To set up a project with only these routes, run `node bin/free-sidekick.mjs connect opencode --workspace /path/to/project`. It tries the OpenCode routes in catalog order, skips OpenRouter sign-in and Ollama discovery, and registers the project after the first route returns a verified receipt for the requested model. Add `--model <route-id>`, for example `--model oc-deepseek`, or the OpenCode model ID to test one route. If the CLI is missing or disabled (`SIDEKICK_OPENCODE_CLI=0`), or no route passes, the command stops without registering anything; it does not fall back to account sign-in. Later delegations still use any configured worker. Use plain `connect` for automatic selection, `connect openrouter` for browser sign-in, or `connect local` for Ollama.

On Windows, `node bin/free-sidekick.mjs keys set <provider>` stores a key encrypted for your user instead of `.env`.

## Finding new free providers

Ask the host agent directly, for example: “Find a free vision worker outside my current providers. Check the provider’s own quota and overage terms, and ask me before connecting an account or sending a test file.” The parent uses its web search alongside the catalog. For a named provider, read `sidekick://providers/inspect/<id>` over MCP or run `free-sidekick providers inspect <id>` in a terminal. Both show what Minions already knows and which integration questions remain. For an unsupported ID, the dossier includes a `researchBrief` with search queries and the evidence to collect. Use it with the host search tool, record provider sources and observation dates, and flag unresolved questions before proposing a connection. A search can surface providers absent from the catalog.

For screenshot work, read `sidekick://providers/free/vision`. It lists exact model IDs advertising image input and tool calling at zero listed prices, grouped by provider. Within each provider, `namedVisionRouteMatches` counts models with a named Minions route marked for vision. Known subscription and local-runtime products are excluded. The response counts hosted candidates with unknown modalities separately. Verify account terms and actual image comprehension before delegating private screenshots.

Ask the host agent to find free workers. It can read `sidekick://providers/free` over MCP for candidate providers and their documentation links. The first read fetches the public catalog. Later reads reuse the user-wide snapshot for 24 hours. If a refresh fails, the resource reports the last observation time and marks the result stale.

In the MCP provider summary, `platform` gives the Minions integration ID and `namedRouteMatches` counts candidate models with a matching named route. Use these fields to choose which provider to inspect. A zero count can still include OpenRouter models selectable by exact free ID. Account access and quota require separate verification.

The CLI and MCP summaries include `byAccess` counts for catalog entries. `free_variant` identifies an explicit OpenRouter free variant. `paid_subscription` marks products with documented subscription requirements, and `local_runtime` identifies local inference. Listings without reviewed access terms are `unverified`. A free variant still needs a working account, quota, and tool-use probe.

Save a dated public observation with `free-sidekick providers note <id> --source <official-https-url> --checked-at YYYY-MM-DD --claim "finding"`. The provider dossier returns the ten newest local findings by check date and the total saved. These notes record what the researcher found and confer no permission to use an account.

Run `free-sidekick providers inspect zenmux --offline` to see dated provider sources for the GLM-4.6V Flash free listing, API access by account type and model fallback settings. The dossier identifies which facts still need verification before a worker can use that model.

Use `free-sidekick providers sources` to list discovery sources, their roles and the command for each. Run `free-sidekick providers sources refresh` to fetch public community free-tier leads. Read the saved result with `free-sidekick providers leads` or `sidekick://providers/leads`. For a smaller response, read `free-sidekick providers leads changes --source mnfst` or `sidekick://providers/leads/mnfst/changes`. This gives changed model IDs and quotas along with the source observation dates. For mnfst, changes to `listedProviderUrl` or `listedApiBaseUrl` flag onboarding instructions for review. Confirm a replacement against official documentation before directing a user there or sending credentials. The first observation establishes a baseline. Later observations report added providers, changes to listing fields, and providers removed from that source. Each row retains the source's verification date separately from the fetch time. Missing card, reset and training details remain unknown. Compare the source's claim with curated terms, current official documentation and local account observations before adapting a route. A missing listing alone cannot establish that a tier ended. When several providers disappear together, inspect the catalog change description for a revised inclusion rule. One upstream change removed six trials when the catalog narrowed its scope to permanent free tiers. Verify current access with each provider before changing routing.

In a replay of six consecutive versions of the mnfst catalog, the five change reports were 555–1,065 bytes of CLI output, compared with 21,532–22,963 bytes for the full reports. Two model removals, one new provider and two edits to descriptions mentioning card verification appeared across those five comparisons. These sizes measure the printed JSON. The catalog descriptions are community claims. [Compared catalog revisions](https://github.com/mnfst/awesome-free-llm-apis/compare/368fa8c08a7a6510e116c0b4455ab529f4f34968...96fcf4a2f93050b545eb35cca4d568cebf80d1e2)

Run `node bin/free-sidekick.mjs providers refresh` for a model-level comparison. It reports additions, removals, and changes to the documentation URL, advertised context limit, or input modalities of an existing listing. Read `sidekick://providers/changes` over MCP or run `node bin/free-sidekick.mjs providers changes` to inspect the last saved comparison offline. On first refresh, the resource labels the inventory as a baseline; its additions are the initial listings. Later refreshes record the observation time they were compared against. Reading the comparison preserves it for other agents and does not refresh the catalog. If a refresh fails or the catalog contains malformed records, `providers changes` still returns the last successfully saved comparison when one exists. Minions checks base prices and all advertised context tiers, including legacy long-context rates. A listing that acquires a nonzero price in any tier or loses tool support drops out of the candidate inventory. New direct providers still need a configured integration and verified access. OpenRouter can discover and route eligible free variants automatically when discovery is enabled. The agent checks official access terms and probes supported routes before recommending one. Each new host project can reuse the same provider settings, credentials and inventory.

Settings supplied by the launching process take precedence over the checkout configuration file (or `SIDEKICK_ENV_FILE`), followed by saved user settings. The Antigravity workspace enable/disable choice takes precedence for that workspace.

## Local workers: Ollama, LM Studio and llama.cpp

Three named local routes share one harness: `ollama`, `lmstudio` and `llamacpp`. Each serves one selected model, sends no credential and talks only to a loopback origin. The default origins are `http://127.0.0.1:11434` (Ollama), `http://127.0.0.1:1234` (LM Studio local server) and `http://127.0.0.1:8080` (`llama-server`). For LM Studio and llama.cpp, set `SIDEKICK_LMSTUDIO_URL` or `SIDEKICK_LLAMACPP_URL` to another `http://127.0.0.1:PORT` (or `localhost`, `[::1]`) origin. Any other host, scheme, path or credential is refused and nothing is requested.

Run `node bin/free-sidekick.mjs local list [--runtime ollama|lmstudio|llamacpp]` to see what the runtime reports, then `local use <model> [--runtime ...]` to save a selection. `local use` for LM Studio and llama.cpp sends one synthetic function-calling request and saves the model only if it answers with the requested tool call; for Ollama it checks that the model has local weights and advertises tools. `local off [--runtime ...]` clears the saved model. You can also set `SIDEKICK_OLLAMA_MODEL`, `SIDEKICK_LMSTUDIO_MODEL` or `SIDEKICK_LLAMACPP_MODEL` in the checkout's `.env` or launch environment. LM Studio needs its local server running with the model available; `llama-server` needs a chat template that supports tools (`--jinja` in builds where it is not the default). Restart the MCP session after changing a selection.

At startup the route is registered once the runtime lists the selected model; no inference runs then, so MCP initialization is not delayed. `local use` and `connect local` run the tool-call probe before saving anything, and LM Studio and llama.cpp routes also run it once before the first request that would send them task data. A model that fails it receives nothing and the route is withdrawn. `connect local --workspace DIR [--runtime R] [--model ID]` also runs a real delegation and registers the project only after a verified receipt. `--model` is exact: with `--runtime` it names that runtime's model, and without `--runtime` it is the original Ollama flag and never selects another runtime's model. Without `--model`, `connect local` checks the runtimes in order. `doctor` explains a selected runtime that is not connected, and `probe <route>` repeats the delegation check. The probe time limit is 30 seconds (`SIDEKICK_LOCAL_PROBE_MS` changes it), and it covers the whole response, so a slow first model load can fail once and succeed on retry.

Pass `onlyRoute: "local"` to restrict a delegation to connected local routes. It never reaches a hosted provider, OpenRouter discovery or native fallback, fails over only among local routes, and returns `unavailable` when none works. `onlyRoute: "lmstudio"` (or another route ID) pins one runtime with no failover. Ordinary delegations may use a connected local route like any other and may fail over to hosted routes or native fallback. Saved selections, including the model and loopback origin, apply to every later session. Local routes use local compute and have no provider token charge. Vision is not claimed for LM Studio or llama.cpp.

## Grok Build account check

Run `node bin/free-sidekick.mjs account status grok`. It calls the installed CLI’s `grok usage --json` without sending a model prompt. On the Windows shell route, `interactive_usage_required` means you can view your plan and allowance with `/usage` inside Grok. Team-managed limits and unknown responses leave the free plan unverified. Grok delegation is pending.

## Separate Codex Free login

Run `node bin/free-sidekick.mjs account login codex` to open the official device sign-in for a dedicated worker profile. Choose the personal Free account you want to use. Side-Kicks gives the CLI a separate `CODEX_HOME` and file credential store, and excludes API keys from its environment. The parent keeps its own login.

Run `node bin/free-sidekick.mjs account status codex` to check the profile without sending a prompt. It reports `free_account_ready` when the local Codex account API identifies a Free ChatGPT account and explicitly permits ordinary included usage. The response shows reported usage windows with reset times in Unix seconds. A denied allowance returns `included_usage_unavailable`; a missing allowance returns `quota_unknown`. A reset timestamp alone cannot authorize a run. The status output omits email and credentials. Run `node bin/free-sidekick.mjs account probe codex` to check included usage and then test a read-only task with a fresh random reference. The isolated worker receives an in-memory input through the `read_input` tool. Its ephemeral thread has environment access disabled and requests the OpenAI provider. To opt in to delegation, set `SIDEKICK_CODEX_FREE_MODEL` to an exact model ID available to that Free account and restart the host. The `codex-free` route checks account type and included usage on every job. It requests that model with provider fallback disabled and verifies the model selected by the server before sending the task. The route has been exercised with a simulated account. Live Free-account inference still needs verification.

## Personal Free Antigravity worker

Use `node bin/free-sidekick.mjs account status antigravity` to check the official CLI's model list without running a prompt. A fresh install returns `login_required`. Open `agy` interactively and choose the intended personal account. The check returns `model_list_available` once the CLI can list models. Billing tier and remaining quota require separate verification. After confirming that the signed-in account is personal Free, run `node bin/free-sidekick.mjs account probe antigravity --personal-free` for a synthetic tool-use check. To verify and activate the default model in one step, run `node bin/free-sidekick.mjs account enable antigravity --personal-free --workspace /path/to/project`. A successful probe saves the preference for that workspace under your user profile. Restart the host. Use `account disable antigravity --workspace /path/to/project` to turn it off. The workspace choice takes precedence over the environment. Alternatively, for workspaces without a saved preference, set `SIDEKICK_ANTIGRAVITY_FREE=1` in the launch environment or Side-Kicks checkout .env and restart the host. Route ID `antigravity-flash` requests Gemini Flash through the CLI with AI-credit fallback disabled on each run. It stages the supplied text in a temporary workspace. Auth and quota belong to the signed-in CLI account. A quota error allows eligible free routes to take over. Restart the host after changing the route preference. [Google CLI setup](https://antigravity.google/docs/cli/tutorial) · [Plan details](https://antigravity.google/docs/plans)

### Verified local tool calls

On 29 November 2026, each runtime served the same Qwen2.5-1.5B-Instruct Q4_K_M weights on Windows. In a fresh test profile, `connect local --runtime <runtime> --model <id> --workspace <project> --host codex --fallback FreeOnly` registered the worker. A separate `probe <runtime> --workspace <project>` required the worker to read a fresh synthetic marker and return it exactly.

| Runtime | Model ID served | Tool | Requests | Worker tokens (in / out) | Worker elapsed |
|---|---|---|---:|---:|---:|
| Ollama 0.40.16 | `minions-local-qwen:latest` | `read_file` | 2 | 806 / 59 | 3.26 s |
| llama.cpp b12843 | `qwen-local` | `read_file` | 2 | 877 / 59 | 2.89 s |
| LM Studio llmster 0.1.2-1 | `qwen-local` | `read_file` | 2 | 881 / 63 | 6.22 s |

Each row is one successful pinned trial. Runtime backends, templates and cache state differed, so these times do not establish a speed ranking. The worker consumed laptop compute. The probe did not measure parent-token savings or electricity costs.

## Tools your agent gets

| Tool | What it does |
|---|---|
| `delegate` | Hands a read-only question to a free model. Inputs: `files`, `terminalOutput`, `images`, `publicDocs`. Pass `timeoutMs: 5000` to wait up to five seconds for the initial result. If the receipt says `running`, pass its ID to `wait_many`; the worker keeps its progress. Omit the timeout to wait for completion. Set `nativeFallback: false` to allow retries across eligible free workers and suppress a native handoff for this assignment, even in an `AllowNative` project. An effective `FreeOnly` policy still applies when this option is true or omitted. Options: `background`, `prefer` (route ID to try first), `onlyRoute` (only this route, no failover), `confidential`, `proposeEdit`. |
| `wait_many` | Collects background workers (blocks up to 50 s). `compact: false` returns the full receipt. After a model switch, compact results list up to three earlier attempts as `previousAttempts` (route, model, reason code). A compact running snapshot shows the `activeRoute`, the number of finished attempts as `attemptCount`, and the same summary of up to three finished attempts. |
| `follow_up` | Related question using the original inputs, previous answer and original routing restrictions. An unpinned assignment can switch providers. To change privacy or require a different route, start a new delegation. Like `delegate`, it returns compact receipts on the default surface, also when the same follow-up is repeated; pass `compact: false` for full attempts. |
| `review_answer` | Records whether a checked answer was right; routing learns from it. |

When receipt behavior differs between the CLI and an open chat, read `sidekick://session/runtime` in the chat. Compare its package version and SHA-256 hashes of `server.mjs` and `worker.mjs` with the installation you expect. The server records the exact file bytes at startup, so line-ending conversions also change the hashes. Run `doctor` to locate the registered launcher and reopen the host after updating the installation. Older servers may report an unknown resource.

Read the MCP resource `sidekick://session/capabilities` to compare enabled workers and their recent task history in the default setup. With the full tool surface, request `capabilities` with `{"view":"summary"}` to compare enabled models by task. A model’s `performance.image`, for example, shows recent attempts, completions, reviewed answers, accepted answers and mean latency for completed requests. Only observed task kinds appear. Completion records delivery. Acceptance records a reviewer’s verdict. Each task kind retains up to 20 recent attempts and separately summarizes the latest verdicts for up to 20 reviewed turns. For OpenRouter models outside the curated list, `discoveredModelHistory` lists up to 20 exact IDs ordered by their latest attempt or sourced capability note. Before the first attempt, a model can have `capabilityNotes` with a source and timestamp. Its `lastObservedAt` stays null until a worker attempts a task. Per-task results and answer reviews appear as evidence accumulates. The total counts distinct models in saved history. Use the ID as `onlyRoute` to have Minions recheck its free endpoint before another assignment. If Minions later adds the exact model to its curated OpenRouter routes, verified answer reviews carry over. Attempts, latency, quota observations and cooldowns stay with the route that recorded them.

`SIDEKICK_TOOLS=full` adds `capabilities`, `session_usage`, `cancel`, `list_workspace`, `discover_docs`, `discover_openrouter`, `remember_capability`, `spawn`, `wait`.

The skill (`skills/free-sidekick/`) tells the agent when to delegate (long logs, test output, big files, screenshots), when not to (short text, anything needing shell or edits), to send one combined task per file, and to verify cited lines instead of re-reading. `MODELS.md` lists every model's strengths and limits.

## CLI

| Command | What it does |
|---|---|
| `install [--workspace DIR] [--scope project\|user] [--host claude,codex] [--fallback FreeOnly]` | Registers the server, skill and instruction. Safe to re-run. |
| `doctor` | Checks Node, keys, providers, registrations. |
| `probe <route>` | Live tool-use check of one model. |
| `keys set <provider> [--account ID]` | Saves a key. |
| `reset <route>` | Clears a model's cooldown (e.g. after granting a provider consent). |
| `models --write` | Regenerates `MODELS.md`. |

## Usage dashboard

Run `free-sidekick usage` for the last seven days. The panel shows how many completed turns also had an unsuccessful attempt recorded in the selected period. Several failures in one completed turn count once. When a route fails or is cancelled, the panel shows its reported tokens in an unsuccessful-attempt subtotal. These tokens are already included in the overall worker total, even if a later route completed the turn. Each model row also identifies its unsuccessful attempts and their reported input and output tokens. The same breakdown applies to the combined “Other models” row. The panel shows unknown when no attempt reported a direction. In JSON, `attemptsWithInputTokens` and `attemptsWithOutputTokens` give the number of contributing attempts for each token subtotal. Use `--since session|today|7d|30d|all` to select a period and add `--json-period` for JSON covering just that period. Use `--json` for all five periods. In either host, ask “How much did Minions save this week?” The skill reads the same report from `sidekick://usage/summary`. A Codex user-scope installation copies the optional prompt to `$CODEX_HOME/prompts/sidekick-usage.md` (default `~/.codex/prompts`). Codex CLI 0.171.0-alpha.13.2 rejected both `/prompts:sidekick-usage` and `/sidekick-usage` with that prompt installed. Use the installed `$sidekick-usage` skill, or ask “Show my Minions usage for the last seven days.” Claude project installations include `/sidekick-usage`. Reading the report uses local records and makes zero provider calls.

If Codex lists the skill but cannot find the resource, check the startup message. “Untrusted project-local configuration is disabled” means Codex skipped the MCP server in the project config. The user controls folder trust. The CLI panel can also be read from the Minions checkout in a regular terminal with `node bin/free-sidekick.mjs usage --workspace "<project>" --since all`.

A completed compact receipt includes `servedAttemptUsage` when the serving attempt has token counters. Its `inputTokens` and `outputTokens` cover that attempt alone. A null counter is unknown, and `complete: false` marks partial accounting. Expand the receipt to inspect individual retries.

A turn can involve several attempts. OpenCode cost is a subtotal of reported amounts. The adjacent count shows how many attempts lacked cost data. For direct OpenRouter calls, the dashboard sums credits from responses that include a numeric cost and shows how many responses reported it. Missing costs remain unknown. If a response reports a positive cost, Minions withholds that answer and blocks the route until reset. Compact receipts retain the route, model and reported credits even when another route completes the turn. When the returned model differs from the requested model, the full attempt flags modelReceiptMismatch. Its reported credits still count toward the subtotal. Its tokens are excluded from the requested model’s total. Worker token totals include all reported attempts, including retries. The dashboard reports unknown outcomes when older records lack a final result. It reads the configured routing history, which can be shared across projects, and capture metadata in the selected workspace. Capture totals cover runs made with the metadata-enabled hook. Older captures have no recorded replacement size.

The capture figure measures the difference in UTF-8 payload bytes before and after replacement. Minions divides it by four to estimate equivalent parent input tokens. Set `MINIONS_PARENT_INPUT_USD_PER_MILLION` to your own input rate for a dollar equivalent. Measuring actual billing savings requires a comparable baseline.

The session view uses a host-provided session ID or an explicit `MINIONS_SESSION_ID` shared by the worker process and dashboard reader. Older unattributed observations appear in the time-based views. Claude hook captures carry the session ID from their hook event.

## Settings

| Variable | Effect |
|---|---|
| `SIDEKICK_CONFIDENTIAL=1` | Only providers that do not train on inputs. |
| `SIDEKICK_TOOLS=full` | All 13 tools. |
| `SIDEKICK_DELEGATE_BUDGET_MS` | Time limit per delegation across failovers (default 240 s). |
| `SIDEKICK_OVH_ANONYMOUS=1` | Opt in to keyless OVH routes. To test one worker, run `node bin/free-sidekick.mjs probe deepseek`. The probe itself uses quota. On 2026-11-28 DeepSeek issued a valid file read, then returned HTTP 429 before it could report the result. For a first hosted worker, use `connect openrouter` and approve access in the browser. |
| `SIDEKICK_OPENCODE_CLI=0` | Disable the OpenCode worker. |

## Reliability

Every request gets a JSON-RPC answer; stray output goes to stderr; crashes are caught; an unreadable history file only disables learning. Each delegation fails over across free models, waits once when all are briefly rate-limited, honors a provider's Retry-After in full (inferred and gateway cooldowns are re-checked within six hours; `free-sidekick reset <route>` clears any cooldown), and returns within its time budget. OpenCode workers run in a temporary folder holding only the authorized files, with shell, writes and outside reads denied. `resilience.test.mjs` injects each of these faults.

A date in a provider's Retry-After header uses GMT, including the older form without a printed time zone. Minions interprets two-digit years using the HTTP 50-year rule. An invalid calendar date falls back to the route's estimated recheck interval. [HTTP date formats](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.6.7)

## Adding a provider

Add an entry to `providers.json` (endpoint, key variable, data policy) and routes with a capability card to `routes.json`, then `node bin/free-sidekick.mjs models --write` and `probe <route>`.

### Generate Claude Code hook settings

Run `free-sidekick hooks claude combined` to print the capture and reminder settings for your installation. Use `capture` or `remind` for a single feature. From a checkout, run `node bin/free-sidekick.mjs hooks claude combined`. Merge the generated entry into `hooks.PostToolUse` in your Claude Code settings, replacing any earlier Minions entry and keeping entries for other tools. The command prints JSON and leaves your settings untouched. Generate a fresh fragment if you move Node or the Minions installation.

### Optional Claude Code reminder

To let Claude know when repeated shell or file reads are filling its context, add the following entry to the `hooks.PostToolUse` array in your Claude Code settings. Replace the example path with the absolute path to this checkout or the installed package. If other hooks already exist, keep their entries.

```json
{
  "matcher": "^(Bash|BashOutput|PowerShell|Read|Grep|Glob|NotebookRead|mcp__(plugin_[A-Za-z0-9_.-]+_)?free-sidekick__(delegate|spawn|wait|wait_many|follow_up))$",
  "hooks": [
    {"type": "command", "command": "node \"/absolute/path/to/free-sidekick/bin/delegation-reminder.mjs\""}
  ]
}
```

An advisory appears after five or more qualifying results totaling 40,000 bytes, or after 30 qualifying results of any size. Idle time and edits do not count. The hook then suppresses reminders for 20 qualifying results. A Minions delegation starts a fresh counting window. The hook keeps per-session counts and hashes of recent tool-call IDs under `~/.free-sidekick/reminders`. Set `FREE_SIDEKICK_REMINDER_STATE_DIR` to choose another directory. Removing the settings entry disables the hook. Sending a file to a worker remains a separate agent action under your sharing preferences.

### Optional Claude Code output capture

To keep large Bash or PowerShell output out of the parent model's context, add this command hook to the same `hooks.PostToolUse` array. Set the absolute script path for your checkout or installed package.

```json
{
  "matcher": "^(Bash|PowerShell)$",
  "hooks": [
    {"type": "command", "command": "node \"/absolute/path/to/free-sidekick/bin/capture-output.mjs\""}
  ]
}
```

To enable capture and reminders together, use a single entry with the full reminder matcher above and the command `node "/absolute/path/to/free-sidekick/bin/capture-output.mjs" --remind`. Remove any separate Minions capture and reminder entries. The combined command counts the receipt and retained stderr on a successful capture, or the original result when capture fails. Other qualifying tools and delegation resets use the same matcher.

When stdout and stderr together reach 16 KiB, the hook saves each nonempty text stream in `minions-captures/`. Claude receives a receipt with workspace-relative paths. Up to 4 KiB of stderr stays visible in full. For larger stderr, Claude gets the tail plus the first earlier line with a recognized severity marker that fits in 512 bytes, if present. The excerpt includes its original line number. The saved stream retains every line. A question such as “Which test failed first? Cite the line” can then go to a sidekick with the stdout or stderr path in `files`. Capture is local. Provider sharing is a separate decision.

With a known capture ID, read `sidekick://workspace/captures/id/<id>` or run `free-sidekick captures show <id> --workspace <project>` for its retained stream paths and byte counts. To recover a lost receipt, read the MCP resource `sidekick://workspace/captures` or run `free-sidekick captures list --workspace <project>`. Both list the newest 20 retained captures and group their available stdout and stderr paths by capture ID. When `truncated` is true, read the MCP page’s `next` URI, or pass the last listed ID to `captures list --before <id>`. The CLI accepts up to 100 captures per page with `--limit 100`. Pass a returned path in `delegate.files`, or search the file locally when you already know a marker. To pipe one original stream to another command, use `free-sidekick captures raw <id> stdout` or `free-sidekick captures raw <id> stderr`. Both write the selected stream to standard output, preserving line endings and any final newline.

Use the same workspace root for the hook and the Minions server. The hook takes `MINIONS_CAPTURE_ROOT`, then `CLAUDE_PROJECT_DIR`, then the hook event's working directory. When Claude supplies its own saved-output path, Minions preserves Claude’s native reference. The hook may have received only a preview. For an existing workspace log, give the worker the original workspace-relative path. For a new command whose entire output must reach a worker, redirect to a fresh workspace file on the first invocation. The original tool result passes through for small outputs, images, streams over the worker's 16 MiB per-file limit, or failed writes. Captures are unredacted, Git-ignored, and retained locally until you remove them. Keep needed captures through outstanding worker calls.

**Commands that may fail.** Claude Code can emit `PostToolUseFailure` for a nonzero Bash exit. In that case the capture hook produces no receipt. When the complete log matters, redirect stdout and stderr to fresh workspace files on the first run, for example `npm test > test-run.stdout 2> test-run.stderr`. Use filenames that are free to create and keep the command’s exit status. Claude may ask for permission to write the files. If a failure already happened, check the tool result and existing logs before deciding whether another run is safe. Pass the relevant log path to `delegate.files` when sharing is authorized.

## Provider connection attempts on slow networks

When Node tries multiple network addresses, the Minions MCP server gives each address at least five seconds by default. It preserves longer Node defaults. To choose a different interval, set `SIDEKICK_CONNECT_ATTEMPT_MS` in the server environment to a whole number of milliseconds from 10 through 2147483647 and restart the server. This setting controls address selection during connection setup. The worker request has its own timeout.

A failed fetch whose underlying errors are connection timeouts or unreachable networks is recorded as `transient_network`. The attempt remains visible in the receipt. Route performance history excludes it, and that failure alone leaves the route available for the next delegation.

For per-model quota leads use `free-sidekick providers sources refresh --source mnfst`; for reported provider status and model counts use `--source open-free-llm-api`. The mnfst listing includes `groupLimits` for descriptions with a published limit and no model ID. Check the source label and verify applicability with the provider before using a claim for capacity planning. Read each saved listing offline at `sidekick://providers/leads/mnfst` or `sidekick://providers/leads/open-free-llm-api`. If a refresh fails, check `lastFailure.observedAt` and the last successful `observedAt` before relying on its rows.

For example, ModelScope's catalog entry reports dynamic group quotas. Its onboarding guide describes daily account and model ceilings, while its Chinese platform announcement describes MagicPoints consumed per inference call. When investigating this lead, record the regional endpoint, serving provider, model, account balance and applicable limits. A request ceiling alone cannot establish how many zero-cost calls an account has left. As of December 2, 2026, Minions has no account-level verification for this lead. [ModelScope onboarding guide](https://www.modelscope.ai/posts/434362) · [ModelScope MagicPoints announcement](https://modelscope.cn/posts/435591)

Use `free-sidekick providers research` or `sidekick://providers/research` for a dated index of bundled provider findings. The index links to offline MCP dossiers at `sidekick://providers/research/{id}`. Open the same dossier from a terminal with `free-sidekick providers inspect ID --offline` to review eligibility and unresolved questions. To find providers outside the curated catalog, run `free-sidekick providers leads --uncatalogued` or read `sidekick://providers/leads/uncatalogued`. Follow a candidate’s comparison URI for its source claims. To compare one provider across saved sources, run `free-sidekick providers leads --provider groq` or read `sidekick://providers/leads/provider/groq`. Each source retains its own dates, model scope and quota claims. When distinct addresses appear, `apiBaseUrlVariants` groups them by URL and identifies each contributing source and its stale flag. Read the `listedProtocols` field for each source when present. These labels can include restrictions such as free access limited to a CLI or IDE. Check the interface and the exact model with the provider before selecting a base URL. A source can describe several interfaces with a single address. For instance, the OpenAI-compatible paths for Gemini and Workers AI differ from other paths in the catalogs. [Gemini compatibility documentation](https://ai.google.dev/gemini-api/docs/openai) and [Workers AI compatibility documentation](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/). The hub catalog also supplies `listedResponsesApi` and its notes in `sourceClaim`. Read these together when the host needs a specific Responses API feature. Even a positive listing can describe unsupported request fields. Use `listedLimitsUrl` to locate the quota page and `listedEvidenceUrls` to trace other claims. These links come from the community listing. Check the publisher, date and account tier when recording a finding. The hub catalog labels its onboarding link `listedSignupUrl`, while the status catalog labels its key-management link `listedKeyUrl`. Verify a community-listed address with the provider before using it.

For example, on 2026-12-02 the SiliconFlow China model cards listed free input and output for both GLM-4-9B-0414 and DeepSeek-R1-0528-Qwen3-8B. Only GLM listed tool calling. Its documented endpoint is `https://api.siliconflow.cn/v1` and its model ID is `THUDM/GLM-4-9B-0414`. A host evaluating this lead should confirm the user's intended regional service before requesting a key, then verify a synthetic tool call before recording a working route. The international pricing page describes a separate signup credit. [GLM model card](https://www.siliconflow.cn/models/THUDM%2FGLM-4-9B-0414) · [DeepSeek model card](https://www.siliconflow.cn/models/deepseek-ai%2FDeepSeek-R1-0528-Qwen3-8B) · [International pricing](https://www.siliconflow.com/pricing)

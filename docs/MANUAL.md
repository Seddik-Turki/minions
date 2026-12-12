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
| `MISTRAL_API_KEY` | Mistral | Codestral |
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

Check the tool result for a completed OpenCode attempt, a recorded read, and a matching `sourceLines` entry. In a headless Claude Code test on 2026-11-28 with built-in tools disabled, the parent made one delegation and returned the correct random value and `marker.log:2`. OpenCode reported zero worker cost. The parent used its usual Claude plan.

A Codex host check on 2026-11-28 used a fresh temporary project with the installed Codex registration. `codex exec --json` ran ephemeral with a read-only sandbox, and config overrides supplied only the generated project server command and arguments so no other MCP servers loaded. With `onlyRoute` set to `oc-deepseek`, the worker did not complete, and a retry returned `retry_after_reset` with a cooldown; the parent ran no shell read. In a separate run pinned to `oc-nemotron`, the transcript showed one completed `free-sidekick` delegate call, one worker read, a matching `sourceLines` entry and the exact marker in the host's answer, with no shell event. The tester chose each pin; this was not automatic failover, and the check did not compare billing.

A follow-up Codex check tested automatic failover within one call. The isolated profile enabled only a Groq route, which received a synthetic HTTP 429, and the keyless OpenCode routes. In each of two runs the host made one delegate call with `prefer: "groq"` and no `onlyRoute`, ran no shell command, kept the marker out of the call arguments, and returned the correct marker and line. Minions switched to the live OpenCode Nemotron route inside that call, and the full receipt recorded its read. The second run requested a compact result, which reported `attemptCount: 2` and `previousAttempts` showing `groq`, `openai/gpt-oss-120b` and `rate_limited`, served by OpenCode. Unlike the pinned runs above, the router chose the replacement without any change from the tester. The 429 was synthetic, and the upstream model and billing were not independently verified.

Run `node bin/free-sidekick.mjs discover openrouter` to list free models with tool-capable, zero-price endpoints. This command needs no key and uses no inference quota. Provider inspection uses the shared inventory; this discovery command checks OpenRouter’s current endpoints. An exact free ID can be used without a named Minions route. With a direct OpenRouter free key configured and permission for a synthetic probe, test a returned model ID with `node bin/free-sidekick.mjs probe <publisher/model:free>`.

Use `discover openrouter --vision` to list free tool-capable models that explicitly advertise image input. On the full MCP tool surface, agents can pass `{"vision":true}` to `discover_openrouter` for the same live filter. Add `promptTokens` and `completionTokens` together to get an endpoint budget report. For example, `{"vision":true,"promptTokens":32768,"completionTokens":4096}` checks an image request with room for a 4,096-token reply. Live discovery skips endpoint lookups for other models. To use newly advertised image support on a previously text-only route, pass the exact OpenRouter model ID as `onlyRoute` with your image. Minions rechecks the listing and endpoint before sending the attachment. The filter also works with `--offline` and selects image input for budget checks.

To check a chart request's capacity, run `node bin/free-sidekick.mjs discover openrouter --prompt-tokens 32768 --completion-tokens 4096 --input-modality image`. Both token counts are required for a budget report. Input modality defaults to text. `budget.fits` lists endpoints whose published limits cover the prompt, reply and combined context at both the model and endpoint level. `budget.fittingHosts` lists distinct named hosts with a documented fit. Two names mean a listed alternative survives either single host outage. `budget.possibleOnlyHosts` lists other named hosts with incomplete limits or modality evidence. `budget.unknown` lists possible endpoints and their missing fields. Each row includes `replyCeiling` for the supplied total prompt size. It takes the lowest of the published reply cap and the space left in each published context window. For batching, `promptCeiling` gives the total input budget with the requested reply reserved. Subtract instructions, tool schemas, and other fixed input before assigning document chunks. Each ceiling holds the opposite side at the requested size; increasing both to their ceilings can exceed the shared window. On an unknown row either ceiling is an upper bound only. A null ceiling means none of the relevant limits was published. Endpoints with a known shortfall are excluded from both lists. Read `lookupErrors` for incomplete endpoint lookups. These checks use catalog metadata only. Add `--offline` to run the same budget check against the catalog bundled with your installed version. The report includes its SHA-256 so two workers can confirm they used the same file. Live discovery checks for changes since packaging.

Hosted onboarding tries at most three free models within a shared 90-second discovery and probing window after authorization. Each tool-use probe allows two inference rounds. When OpenRouter reports the remaining daily requests, Minions reduces the attempt count accordingly. The last verified model and configured routes take priority. Use `connect openrouter --model <publisher/model:free>` to select another candidate. When `connect openrouter` or `connect opencode` succeeds after earlier candidates failed, the JSON result adds `previousAttempts`, listing each failed route or model ID with a short reason code such as `served_mismatch` or `timeout`, and never raw errors or provider responses.

Check the configured account's daily request count with `node bin/free-sidekick.mjs account status openrouter`. This reads provider metadata without running a model. A tool-using delegation can consume several requests.

To include newly listed models in ordinary delegations, set `SIDEKICK_OPENROUTER_DISCOVERY=1` alongside the direct OpenRouter free key and restart the host. Minions shares one catalog lookup across workers for five minutes. When OpenRouter lists only text inputs for a model, automatic discovery and exact free-model ID assignments exclude that model from image tasks, even if its configured route still lists vision. A named route also uses an unexpired automatic-discovery result when one is already cached. Configured routes stay available during a catalog outage. Confidential tasks skip discovery.

On Windows, check the installed CLI with `opencode run --help`. Minions uses `--standalone` to start a private worker with its own permission settings. The Windows npm package `opencode-ai@1.19.6` omits this option. If your build omits it, choose a compatible OpenCode build or use `connect openrouter` for browser sign-in.

OpenCode's built-in free models (DeepSeek V4.1 Flash, Nemotron 3.5) need no key when the OpenCode CLI is installed. To set up a project with only these routes, run `node bin/free-sidekick.mjs connect opencode --workspace /path/to/project`. It tries the OpenCode routes in catalog order, skips OpenRouter sign-in and Ollama discovery, and registers the project after the first route returns a verified receipt for the requested model. Add `--model <route-id>`, for example `--model oc-deepseek`, or the OpenCode model ID to test one route. If the CLI is missing or disabled (`SIDEKICK_OPENCODE_CLI=0`), or no route passes, the command stops without registering anything; it does not fall back to account sign-in. Later delegations still use any configured worker. Use plain `connect` for automatic selection, `connect openrouter` for browser sign-in, or `connect local` for Ollama.

On Windows, `node bin/free-sidekick.mjs keys set <provider>` stores a key encrypted for your user instead of `.env`.

### Keys from the Claude Code plugin dialog

When Minions is installed as a Claude Code plugin, enabling it can show a configuration dialog with optional fields for Groq, Gemini, OpenRouter, Cerebras and NVIDIA keys. Claude Code keeps these sensitive values in its own credential store, not in settings or project files, and passes them only to the Minions MCP server. Leave every field blank to use keyless routes or keys you already set.

A plugin key never replaces another key. The order is: the environment, Free Sidekick's `.env`, saved user settings, keys saved with `keys set` or `keys login`, then the plugin dialog. An option you never filled in reaches the server as an empty value and is ignored. The server removes the plugin variables at startup, so worker and tool processes never see them. Claude Code's documentation does not list sensitive options in `/config` or describe another way to change them. To replace a plugin key, change it in the plugin settings or save a new key with `keys set`, which takes precedence.

Verified with Claude Code 2.1.332 and `--plugin-dir`: with no options set, the server started and all five tools loaded. A configured option reached the server with its full length. Entering a value through the dialog itself, and storing it in the credential store, have not been tested end to end.

## Finding new free providers

Ask the host agent directly, for example: “Find a free vision worker outside my current providers. Check the provider’s own quota and overage terms, and ask me before connecting an account or sending a test file.” The parent uses its web search alongside the catalog. For a named provider, read `sidekick://providers/inspect/<id>` over MCP or run `free-sidekick providers inspect <id>` in a terminal. Both show what Minions already knows and which integration questions remain. For an unsupported ID, the dossier includes a `researchBrief` with search queries and the evidence to collect. Use it with the host search tool, record provider sources and observation dates, and flag unresolved questions before proposing a connection. A search can surface providers absent from the catalog.

For screenshot work, read `sidekick://providers/free/vision`. It lists exact model IDs advertising image input and tool calling at zero listed prices, grouped by provider. Within each provider, `namedVisionRouteMatches` counts models with a named Minions route marked for vision. Known subscription and local-runtime products are excluded. The response counts hosted candidates with unknown modalities separately. Verify account terms and actual image comprehension before delegating private screenshots.

Ask the host agent to find free workers. It can read `sidekick://providers/free` over MCP for candidate providers and their documentation links. The first read fetches the public catalog. Later reads reuse the user-wide snapshot for 24 hours. If a refresh fails, the resource reports the last observation time and marks the result stale.

In the MCP provider summary, `platform` gives the Minions integration ID and `namedRouteMatches` counts candidate models with a matching named route. Use these fields to choose which provider to inspect. A zero count can still include OpenRouter models selectable by exact free ID. Account access and quota require separate verification.

The CLI and MCP summaries include `byAccess` counts for catalog entries. `free_variant` identifies an explicit OpenRouter free variant. `paid_subscription` marks products with documented subscription requirements, and `local_runtime` identifies local inference. Listings without reviewed access terms are `unverified`. A free variant still needs a working account, quota, and tool-use probe.

Save a dated public observation with `free-sidekick providers note <id> --source <official-https-url> --checked-at YYYY-MM-DD --claim "finding"`. The provider dossier returns the ten newest local findings by check date and the total saved. These notes record what the researcher found and confer no permission to use an account.

Run `free-sidekick providers inspect zenmux --offline` to see dated provider sources for the GLM-4.6V Flash free listing, API access by account type and model fallback settings. The dossier identifies which facts still need verification before a worker can use that model.

Run `node bin/free-sidekick.mjs providers refresh` for a model-level comparison. It reports additions, removals, and changes to the documentation URL, advertised context limit, or input modalities of an existing listing. Read `sidekick://providers/changes` over MCP or run `node bin/free-sidekick.mjs providers changes` to inspect the last saved comparison offline. On first refresh, the resource labels the inventory as a baseline; its additions are the initial listings. Later refreshes record the observation time they were compared against. Reading the comparison preserves it for other agents and does not refresh the catalog. If a refresh fails or the catalog contains malformed records, `providers changes` still returns the last successfully saved comparison when one exists. Minions checks base prices and all advertised context tiers, including legacy long-context rates. A listing that acquires a nonzero price in any tier or loses tool support drops out of the candidate inventory. New direct providers still need a configured integration and verified access. OpenRouter can discover and route eligible free variants automatically when discovery is enabled. The agent checks official access terms and probes supported routes before recommending one. Each new host project can reuse the same provider settings, credentials and inventory.

Settings supplied by the launching process take precedence over the checkout configuration file (or `SIDEKICK_ENV_FILE`), followed by saved user settings. The Antigravity workspace enable/disable choice takes precedence for that workspace.

## Local workers: Ollama, LM Studio, llama.cpp and Docker Model Runner

Four named local routes share one harness: `ollama`, `lmstudio`, `llamacpp` and `docker-model-runner`. Each serves one selected model, sends no credential and talks only to a loopback origin. The default origins are `http://127.0.0.1:11434` (Ollama), `http://127.0.0.1:1234` (LM Studio local server) and `http://127.0.0.1:8080` (`llama-server`). Docker Model Runner defaults to `http://127.0.0.1:12434` and uses `/engines/v1`. Enable host TCP access and serve a tool-capable model first. Set `SIDEKICK_DMR_URL` to an alternate loopback origin and `SIDEKICK_DMR_MODEL` to select an installed model. [Docker API reference](https://docs.docker.com/ai/model-runner/api-reference/)

For LM Studio and llama.cpp, set `SIDEKICK_LMSTUDIO_URL` or `SIDEKICK_LLAMACPP_URL` to another `http://127.0.0.1:PORT` (or `localhost`, `[::1]`) origin. Any other host, scheme, path or credential is refused and nothing is requested.

Run `node bin/free-sidekick.mjs local list [--runtime ollama|lmstudio|llamacpp|docker-model-runner]` to see what the runtime reports, then `local use <model> [--runtime ...]` to save a selection. `local use` for Docker Model Runner, LM Studio and llama.cpp sends one synthetic function-calling request and saves the model only if it answers with the requested tool call; for Ollama it checks that the model has local weights and advertises tools. `local off [--runtime ...]` clears the saved model. You can also set `SIDEKICK_OLLAMA_MODEL`, `SIDEKICK_LMSTUDIO_MODEL` or `SIDEKICK_LLAMACPP_MODEL` in the checkout's `.env` or launch environment. LM Studio needs its local server running with the model available; `llama-server` needs a chat template that supports tools (`--jinja` in builds where it is not the default). Restart the MCP session after changing a selection.

At startup the route is registered once the runtime lists the selected model; no inference runs then, so MCP initialization is not delayed. `local use` and `connect local` run the tool-call probe before saving anything, and the OpenAI-compatible local routes also run it once before the first request that would send them task data. A model that fails it receives nothing and the route is withdrawn. `connect local --workspace DIR [--runtime R] [--model ID]` also runs a real delegation and registers the project only after a verified receipt. `--model` is exact: with `--runtime` it names that runtime's model, and without `--runtime` it is the original Ollama flag and never selects another runtime's model. Without `--model`, `connect local` checks the runtimes in order. `doctor` explains a selected runtime that is not connected, and `probe <route>` repeats the delegation check. The probe time limit is 30 seconds (`SIDEKICK_LOCAL_PROBE_MS` changes it), and it covers the whole response, so a slow first model load can fail once and succeed on retry.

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
| `delegate` | Hands a read-only question to a free model. Inputs: `files`, `terminalOutput`, `images`, `publicDocs`. Pass `timeoutMs: 5000` to wait up to five seconds for the initial result. If the receipt says `running`, pass its ID to `wait_many`; the worker keeps its progress. Omit the timeout to wait for completion. Set `deadlineMs: 30000` to cancel a turn after 30 seconds across all route attempts. While the turn is running, its receipt and the session usage report show `deadlineMs` and `remainingMs`. A zero countdown can appear during cleanup. A deadline receipt has `status: "cancelled"` and `reasonCode: "deadline_exceeded"`. Minions waits for local cleanup before returning it. Each follow-up inherits the duration and starts its own clock. A deadline cannot retract a request a provider has already received. Set `nativeFallback: false` to allow retries across eligible free workers and suppress a native handoff for this assignment, even in an `AllowNative` project. An effective `FreeOnly` policy still applies when this option is true or omitted. Options: `background`, `prefer` (route ID to try first), `onlyRoute` (only this route, no failover), `confidential`, `proposeEdit`. |
| `wait_many` | Collects background workers (blocks up to 50 s). `compact: false` returns the full receipt. After a model switch, compact results list up to three earlier attempts as `previousAttempts` (route, model, reason code). A compact running snapshot shows the `activeRoute`, the number of finished attempts as `attemptCount`, and the same summary of up to three finished attempts. |
| `follow_up` | Related question using the original inputs, previous answer and original routing restrictions. An unpinned assignment can switch providers. To change privacy or require a different route, start a new delegation. Like `delegate`, it returns compact receipts on the default surface, also when the same follow-up is repeated; pass `compact: false` for full attempts. |
| `verify_workspace` | Checks the host’s absolute project path against the server workspace and verifies a synthetic worker read. Pass `local: true` for any local runtime or `runtime` for a specific runtime ID. |
| `review_answer` | Records whether a checked answer was right; routing learns from it. |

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

Run `free-sidekick usage` for the last seven days. Use `--since session|today|7d|30d|all` to select a period or `--json` for the full report. In either host, ask “How much did Minions save this week?” The skill reads the same report from `sidekick://usage/summary`. A Codex user-scope installation copies the optional prompt to `$CODEX_HOME/prompts/sidekick-usage.md` (default `~/.codex/prompts`). Codex CLI 0.171.0-alpha.13.2 rejected both `/prompts:sidekick-usage` and `/sidekick-usage` with that prompt installed. Use the installed `$sidekick-usage` skill, or ask “Show my Minions usage for the last seven days.” Claude project installations include `/sidekick-usage`. Reading the report uses local records and makes zero provider calls.

If Codex lists the skill but cannot find the resource, check the startup message. “Untrusted project-local configuration is disabled” means Codex skipped the MCP server in the project config. The user controls folder trust. The CLI panel can also be read from the Minions checkout in a regular terminal with `node bin/free-sidekick.mjs usage --workspace "<project>" --since all`.

A turn can involve several attempts. OpenCode cost is a subtotal of reported amounts. The adjacent count shows how many attempts lacked cost data. Worker token totals include all reported attempts, including retries. The dashboard reports unknown outcomes when older records lack a final result. It reads the configured routing history, which can be shared across projects, and capture metadata in the selected workspace. Capture totals cover runs made with the metadata-enabled hook. Older captures have no recorded replacement size.

The capture figure measures the difference in UTF-8 payload bytes before and after replacement. Minions divides it by four to estimate equivalent parent input tokens. Set `MINIONS_PARENT_INPUT_USD_PER_MILLION` to your own input rate for a dollar equivalent. Measuring actual billing savings requires a comparable baseline.

The session view uses a host-provided session ID or an explicit `MINIONS_SESSION_ID` shared by the worker process and dashboard reader. Older unattributed observations appear in the time-based views. Claude hook captures carry the session ID from their hook event.

## Settings

| Variable | Effect |
|---|---|
| `SIDEKICK_CONFIDENTIAL=1` | Only providers that do not train on inputs. |
| `SIDEKICK_TOOLS=full` | Expose the extended tool set. |
| `SIDEKICK_DELEGATE_BUDGET_MS` | Time limit per delegation across failovers (default 240 s). |
| `SIDEKICK_OVH_ANONYMOUS=1` | Opt in to keyless OVH routes. To test one worker, run `node bin/free-sidekick.mjs probe deepseek`. The probe itself uses quota. On 2026-11-28 DeepSeek issued a valid file read, then returned HTTP 429 before it could report the result. For a first hosted worker, use `connect openrouter` and approve access in the browser. |
| `SIDEKICK_OPENCODE_CLI=0` | Disable the OpenCode worker. |

## Reliability

Every request gets a JSON-RPC answer; stray output goes to stderr; crashes are caught; an unreadable history file only disables learning. Each delegation fails over across free models, waits once when all are briefly rate-limited, honors a provider's Retry-After in full (inferred and gateway cooldowns are re-checked within six hours; `free-sidekick reset <route>` clears any cooldown), and returns within its time budget. OpenCode workers run in a temporary folder holding only the authorized files, with shell, writes and outside reads denied. `resilience.test.mjs` injects each of these faults.

## Adding a provider

Add an entry to `providers.json` (endpoint, key variable, data policy) and routes with a capability card to `routes.json`, then `node bin/free-sidekick.mjs models --write` and `probe <route>`.

### Generate Claude Code hook settings

Run `/sidekick-hooks` in Claude Code, or in a terminal run `free-sidekick hooks claude combined --preview` and then `--install`. Use `capture` or `remind` for a single feature. From a checkout, run `node bin/free-sidekick.mjs hooks claude combined --install`. Install edits `~/.claude/settings.json` (or `--settings FILE`) after saving `settings.json.minions-backup`. It replaces any earlier Minions hook entry, including one from a moved or updated install, and keeps hooks for other tools and all other settings. Capture, remind and combined replace each other, so the reminder never runs twice. `--uninstall` removes only Minions entries. A settings file that is not valid JSON, or whose `hooks` value is not an object, is never changed. Without a flag the command prints the JSON fragment and changes nothing. The same flags work for the `compact` and `explore` modes below. Start a new chat after installing, because Claude Code reads hooks at session start. Install again after moving Node or the Minions installation.

### Optional Claude Code status line

Run `/sidekick-statusline` in Claude Code, or `free-sidekick statusline preview` and then `free-sidekick statusline install` in a terminal. The status line shows Minions activity for the current chat only:

```text
Minions · this chat: 2 delegations · 15.9k worker tokens · 48 KB kept out · 1 setup check
```

- **Delegations** count tool-backed delegation turns started in this chat. Workspace challenges and `connect` probes appear separately as setup checks and are never counted as delegations.
- **Worker tokens** are the input plus output tokens the free workers reported. They are not Claude tokens.
- **Kept out** is capture payload replaced by receipts in this chat, when the output-capture hook is enabled.
- A new chat in the same project starts at `no delegations yet`. Without a session ID the line reads `chat not identified`.

Rendering reads the local receipt history and capture records. It makes no network or model calls and writes nothing. Install edits the `statusLine` key in `~/.claude/settings.json` (or `--settings FILE`) after saving `settings.json.minions-backup`. Other settings are kept. If you already have a status line, Minions saves it to `~/.free-sidekick/statusline-previous.json`, runs it with the same input, and prints its output unchanged above the Minions line. `free-sidekick statusline uninstall` restores it. A settings file that is not valid JSON is never changed. The command uses the absolute path of the current install, so run install again after moving or updating Minions.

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

To recover a lost receipt, read the MCP resource `sidekick://workspace/captures` or run `free-sidekick captures list --workspace <project>`. Both list the newest 20 retained captures and group their available stdout and stderr paths by capture ID. When `truncated` is true, use the last ID on the page with `sidekick://workspace/captures/before/<id>` or `captures list --before <id>` to continue. The CLI accepts up to 100 captures per page with `--limit 100`. Pass a returned path in `delegate.files`, or search the file locally when you already know a marker. To pipe one original stream to another command, use `free-sidekick captures raw <id> stdout` or `free-sidekick captures raw <id> stderr`. Both write the selected stream to standard output, preserving line endings and any final newline.

Use the same workspace root for the hook and the Minions server. The hook takes `MINIONS_CAPTURE_ROOT`, then `CLAUDE_PROJECT_DIR`, then the hook event's working directory. When Claude supplies its own saved-output path, Minions preserves Claude’s native reference. The hook may have received only a preview. For an existing workspace log, give the worker the original workspace-relative path. For a new command whose entire output must reach a worker, redirect to a fresh workspace file on the first invocation. The original tool result passes through for small outputs, images, streams over the worker's 16 MiB per-file limit, or failed writes. Captures are unredacted, Git-ignored, and retained locally until you remove them. Keep needed captures through outstanding worker calls.

**Commands that may fail.** Claude Code can emit `PostToolUseFailure` for a nonzero Bash exit. In that case the capture hook produces no receipt. Measured in Claude Code 2.1.332: for a failed command with 30 KB of output, Claude Code kept about 5 KB from each end, replaced the middle with `... [20011 characters truncated] ...`, and saved no copy. The hook event receives the same shortened text, so no hook can recover the middle. The failing test line was in the dropped part. In our trials Sonnet and Haiku usually reran the command with output redirected and found it; an advisory hook pointing at that rerun changed no outcome in three matched pairs, so Minions does not ship one. When the complete log matters, redirect stdout and stderr to fresh workspace files on the first run, for example `npm test > test-run.stdout 2> test-run.stderr`. Use filenames that are free to create and keep the command’s exit status. Claude may ask for permission to write the files. If a failure already happened, check the tool result and existing logs before deciding whether another run is safe. Pass the relevant log path to `delegate.files` when sharing is authorized.

### Optional Claude Code MCP output capture

Other MCP servers can return large text results, such as IDE diagnostics, page text or database rows. Claude Code already saves a result over its own MCP output limit to a file. A smaller result still enters context whole: in one run a 65 KB result was saved by Claude Code, while a 26 KB result went into context. Run `free-sidekick hooks claude mcp --preview --servers ide,chrome`, then the same with `--install` (or `/sidekick-hooks mcp`). Naming the servers is required, so results from connectors such as mail, documents or chat are never copied into the project unless you list them. The hook only runs for the servers you name.

When a text-only MCP result is at least 16 KiB, the hook saves it verbatim under `minions-captures/`. Claude then sees a short receipt with the server and tool name, the saved path, about 1 KiB of the head, the first `ERROR`/`error:` marked line, and about 2 KiB of the tail. `captures list` and `usage` include these captures. Results that contain images or other block types, carry annotations, come from Minions' own tools, come from a subagent, or exceed 16 MiB are left unchanged. Leave out servers whose exact output Claude needs on the next call, such as element references.

**Measured.** In Claude Code 2.1.332 on Sonnet 5.5, two chats called a synthetic diagnostics server that returned 26 KB (480 lines) and asked for its one TS2345 error. Both answered correctly. The hooked chat read the saved file with Grep once. It wrote 19,218 cache tokens against 27,319 and cost USD 0.098 against 0.125. That is one pair, not an average.

### Claude Code log-reader agent

The plugin ships an agent, `free-sidekick:log-reader`, for questions about long logs, test or CI output, large text files and screenshots. It runs on Haiku with read-only tools. It tries one exact Grep when the question names a searchable term. Otherwise it hands whole-file reading to a free worker through `delegate`, verifies each cited line with a small Read, and replies with `path:line` citations and the delegation ID. If the worker fails, it says so and falls back to targeted Grep and Read. Claude can choose it from its description, or you can ask for it by name. Agents load at session start, so restart Claude Code after installing or updating the plugin.

**Measured.** Claude Code 2.1.332, Sonnet 5.5 parent chat, a 190 KB synthetic incident log, question: which change caused the checkout errors, and what was the chain of effects. Three runs per arm, all correct:

| | log-reader (Haiku) | Explore (Sonnet, default) |
|---|---|---|
| Total chat cost, USD | 0.142, 0.137, 0.128 | 0.316, 0.204, 0.342 |
| Subagent input tokens, including cache | 111k, 46k, 108k | 448k, 237k, 593k |

Each log-reader run delegated once. Two delegations were answered by the keyless OpenCode Nemotron route (90k and 55k worker input tokens); the first hit a Groq rate limit, and the agent finished with Grep and Read. Much of the difference comes from Haiku against Sonnet, not only from delegation. Two of the Explore runs had a `SubagentStart` hint that did not change their behaviour (see the Explore hint section).

### Optional Claude Code background wake-up

A background delegation (`delegate` with `background: true`) lets Claude keep working, but if Claude ends its turn, nothing tells it when the worker is done. Run `free-sidekick hooks claude rewake --preview`, then `--install` (or `/sidekick-hooks rewake`). The installed `PostToolUse` hook runs with Claude Code's `asyncRewake` option and a 600-second timeout. It waits in the background for that delegation's final receipt in the local history. When the receipt arrives, it exits with code 2, which wakes Claude, even in an idle session, with one line: the delegation ID, whether it completed, failed or was cancelled, the serving model, and the `wait_many` call that collects it. The note never contains the worker's answer. A failed attempt that falls back to another route does not count as finished. The hook gives up silently after 540 seconds. Claude Code ends async hooks when a `claude -p` run finishes, so the wake-up applies to sessions that stay open.

**Measured.** Claude Code 2.1.332, Haiku 5.5, a session kept open with streaming input. Claude started a background delegation on a 190 KB synthetic log and ended its turn. With the hook, it woke without any new message after the keyless OpenCode worker finished, called `wait_many`, checked the cited line with Read and answered correctly (line 1180). In the control session without the hook, the delegation also finished within the 150-second window, but Claude was never woken.

### Optional Claude Code compaction ledger

Compaction summaries can drop delegation IDs, so Claude can no longer ask a `follow_up` or reopen a capture. Run `free-sidekick hooks claude compact --preview`, then `--install` (or `/sidekick-hooks compact`).

- **Before compaction** the hook rebuilds this chat's Minions references from the local transcript and asks the summary to keep them verbatim. It includes delegation IDs with turn numbers, the serving model, cited `file:line` locations, the first 160 characters of each answer and `minions-captures/...` file names.
- **After compaction** (`SessionStart` with source `compact`) it adds the same list back as context. Other session starts add nothing.
- If the transcript is not on disk yet, the hook uses this chat's receipts instead. Those give IDs, turns and models but no citations. A forked chat has no receipts of its own before its first delegation, so it gets nothing.

The hook reads only local files. It makes no network or model calls, writes nothing, and keeps its output under Claude Code's 10,000-character context cap, newest entries first. Any error produces no output, so compaction is never blocked.

**Measured.** We ran two matched Claude Code 2.1.332 chats on Sonnet 5.5. Each made one delegation and then read 69 KB of synthetic files. Each chat then ran `/compact` and was asked, with no tools, for the exact delegation ID, turn and cited line. With the hook, the answer matched the receipt exactly (`498ff63d-…`, turn 1, `build.log:3`). Without it, Claude replied that the ID and turn were unknown and gave only `build.log:3`. This is one pair. It shows the mechanism works, not an average recall rate.

### Optional Claude Code Explore hint

Claude Code's Explore subagent is read-only and billed as Claude usage. Run `free-sidekick hooks claude explore --preview`, then `--install` (or `/sidekick-hooks explore`). When Claude starts an Explore subagent, the hook adds one advisory sentence. It says a free Minions worker can read long logs, test output, large files, screenshots or public docs and return cited lines. It also says to keep the subagent for broad code search or judgment across many files.

The hint is advisory only. It returns no permission decision and never changes the subagent's input, so the subagent always runs as planned. It appears on the first Explore start in a chat and then on every fifth. Other subagent types get nothing. The hook keeps one counter per chat, under a hashed name, in the reminder state directory (`FREE_SIDEKICK_REMINDER_STATE_DIR` or `~/.free-sidekick/reminders`). It stores no prompts and makes no network calls.

**Measured.** In Claude Code 2.1.332 on Sonnet 5.5, two chats each started one Explore subagent on a 3,000-line synthetic log. Asked to quote any hint it had seen, the hooked chat quoted the hint verbatim and the other reported none. In a second pair, each chat then had to find an error in another 3,000-line log by the cheapest available means. Both chats used Grep with the search term `ERROR` instead of a worker or subagent, which is the right choice when a direct search works. These two pairs show the hint is delivered. They do not measure how often it moves work to a free worker.

**A hint inside the subagent was tested and not shipped.** A `SubagentStart` hook can add context to the Explore subagent itself, and Explore can see the Minions tools (deferred, loaded through ToolSearch). In three Sonnet 5.5 runs on a 190 KB incident log, two of them with a hint telling Explore to delegate whole-file reading, Explore never loaded or called `delegate`; it used Grep and partial Reads, and every run found the right cause. Its own input tokens ranged from about 237k to 593k across those runs, so one pair on a task like this cannot show a saving either way.

### Optional Claude Code subagent baseline

Minions should claim savings only against a measured baseline. Run `free-sidekick hooks claude baseline --preview`, then `--install` (or `/sidekick-hooks baseline`). When any built-in subagent finishes, the `SubagentStop` hook reads that subagent's own transcript and appends one line to `native-subagents.ndjson` beside the Minions receipts. The line holds the agent type, model, model calls, token counts (input, cache writes, cache reads, output), tool-call counts by tool name and duration. It stores no prompts, answers, file names or tool inputs, and the agent ID is hashed. Routing never reads this file.

`free-sidekick usage` and `/sidekick-usage` then add a line such as `Native subagents (Claude usage, for comparison): 1 runs · 3 model calls · 73742 input tokens (61300 cache reads) / 387 output · Explore 1`. Those numbers are Claude usage, not Minions usage. Cache reads are usually billed at a lower rate than other input. A subagent run and a delegation are only comparable when they did the same task.

**Measured.** In Claude Code 2.1.332 on Sonnet 5.5, an Explore subagent asked for the first error in a 3,000-line synthetic log made 3 model calls: 6 uncached input tokens, 12,436 cache-write tokens, 61,300 cache-read tokens and 387 output tokens, using one Glob and one Grep. The recorder reproduced those figures from the hook event.

## Checking free endpoint fallback coverage

The daily discovery workflow summary lists added and removed models under each candidate provider, including changes at providers already in the catalog. Those listings still require access verification. For OpenRouter models present in both snapshots, the summary also shows changes in advertised input modalities. A null list means the catalog omitted this information. Use a live probe to verify the model on your task.

The [daily provider catalog](https://github.com/Seddik-Turki/minions/blob/master/docs/free-provider-catalog.json) shows which OpenRouter models depend on a single named upstream. Under `openRouterProviderCoverage.singleProviderOutages`, find the upstream you want to exclude. Each row lists the models that would lose their last named provider and counts those with a named alternative or an unaffected provider. Models with no named upstream appear separately. The calculation uses the provider names exactly as listed and assumes all other listed endpoints remain available. Actual service availability and account quotas can vary.

### Shortlisting a worker for an image task

For example, to find models advertising image input and at least 262,144 tokens of total context, run this from the repository root against the saved daily catalog:

```sh
node -p "require('./docs/free-provider-catalog.json').openRouterFreeEndpoints.filter(m => m.inputModalities.includes('image') && m.contextLength >= 262144).map(m => m.model).join('\n')"
```

An empty modality list or a null context length means the catalog did not supply usable evidence for that filter. These fields describe the model. Check the selected endpoint with a representative image and tool call before relying on it. Prompt, image and output tokens share the context budget.

For a long reply, also inspect the individual rows in `endpointLimits`. Each row gives the context, prompt and completion limits published for one free tool-capable endpoint. Compare your prompt and reply budgets with their respective caps and their sum with that row’s context length. A null value means the limit is unknown. Two providers serving the same model can have different reply caps.

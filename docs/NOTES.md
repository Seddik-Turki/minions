# Free Sidekick

**Free workers for Claude Code and Codex.** Workers read logs, source files and screenshots and return cited findings. Each provider sets its own usage limits. The parent uses its own tokens to delegate and verify the answer.

Claude Code and Codex can hand a screenshot, build log or large source file to an independent worker while the parent stays focused on the main task. Ask an ordinary question such as “What failed first in build.log?” The installed project instructions and skill teach both hosts when to delegate.

## How much parent usage did it save?

For two small files already available to the caller, a Codex parent given numbered source directly produced the correct edit in 13,026 tokens. Free Sidekick produced the same edit in 111,078 host tokens plus 20,112 worker tokens across two delegations. The run that spawned a native child used 200,820 host tokens. Each was a single run on the same fixture. [Codex comparison](../BENCHMARK.md#codex-edit-comparison)

On a two-file retry bug, one Free Sidekick run used 48,424 host tokens, compared with 71,985 for two direct parent reads and 97,488 for a native subagent. The free worker used another 2,776 tokens. Both Sidekick and direct reading produced a fix that preserved the conversion helper. Direct reading finished in 16.7 seconds and Sidekick in 23.4 seconds. On an 11-line build log, direct reading used fewer tokens and scored higher. These were single runs per arm. [Retry answers and receipts](../retry-delay-pilot.json) · [Build-log comparison](../BENCHMARK.md#direct-parent-read-versus-free-delegation)

On one four-line JavaScript task, Claude Code used **67.1% fewer host tokens through its first final answer** with Free Sidekick. Both answers identified the unit, multiplier and source line. The native run took 23.7 seconds and the Sidekick run took 15.8 seconds. The gateway served NVIDIA Nemotron as the parent for both runs. Both used free inference, so the measured dollar savings were zero. This single pair leaves performance on larger edits and subscription-limit savings open. [Pilot measurements](../BENCHMARK.md) · [Request ledger and answers](../pilot.json)

## Quick start

Requires Node.js 22+ and one free provider key (NVIDIA Build or Groq take a minute to create). No PowerShell 7 and no gateway.

```sh
git clone <this repository> free-sidekick
cd free-sidekick
node bin/free-sidekick.mjs doctor
```

**Claude Code, every project (plugin):**

```text
/plugin marketplace add <owner>/<repo>
/plugin install free-sidekick@free-sidekick
```

For local development, start Claude Code with `claude --plugin-dir <path-to-checkout>`.

**Codex, or Claude Code for one project only:**

```sh
node bin/free-sidekick.mjs install --workspace /path/to/project          # .mcp.json, .codex/config.toml, skills, CLAUDE.md, AGENTS.md
node bin/free-sidekick.mjs install --scope user --host codex             # ~/.codex/config.toml for every Codex project
```

Both hosts launch the same server with `node <checkout>/bin/free-sidekick.mjs serve`. Rerunning `install` replaces its managed blocks, including registrations from the older PowerShell installer, and keeps your other MCP servers and instructions. Add `--fallback FreeOnly` so the project never hands work to a paid native subagent. Open the project in a fresh session and approve the server when the host asks.

### Free models and keys

| Route | Model | Needs |
|---|---|---|
| `deepseek`, `qwen`, `ovh-gptoss` | DeepSeek V4.1 Flash, Qwen 3.6 27B (vision), GPT-OSS 120B on OVHcloud | No key, opt in with `SIDEKICK_OVH_ANONYMOUS=1`. On 21 November 2026 OVH returned `x-ratelimit-limit-year: 1` per model for anonymous calls, so treat these as a bonus, not a default. A running FreeLLMAPI gateway can also serve them. |
| `nemotron`, `laguna` | Nemotron 3 Ultra 550B, Poolside Laguna XS 2.1 on NVIDIA Build | Free NVIDIA Build key |
| `groq`, `groq-vision` | GPT-OSS 120B, Qwen 3.8 27B (vision) on Groq | Free-plan Groq key |
| `flint`, `cohere` | OpenRouter `:free` models | Free OpenRouter key (50 requests/day shared) |
| `gemini-flash`, `gemini-lite` | Gemini 3.8 Flash (vision), Gemini 3.5 Flash-Lite | Free Google AI Studio key. Free tier trains on inputs. |
| `glm-flash`, `glm-vision` | GLM-4.7 Flash, GLM-4.6V Flash (vision) on Z.ai | Free Z.ai key ($0 models) |
| `cf-gptoss` | GPT-OSS 120B on Cloudflare Workers AI | Free Cloudflare token + `--account <id>` (10K Neurons/day) |

Add keys once per machine; every project reuses them:

```sh
node bin/free-sidekick.mjs keys set nvidia
node bin/free-sidekick.mjs keys set groq
```

On Windows the key is encrypted for your Windows user (DPAPI) under `%LOCALAPPDATA%\FreeSidekick\keys`. On macOS and Linux it is stored in `~/.config/free-sidekick/keys.json` readable only by you. Environment variables `SIDEKICK_NVIDIA_FREE_KEY`, `SIDEKICK_GROQ_FREE_KEY` and `SIDEKICK_OPENROUTER_FREE_KEY` take precedence. Use a free-tier account with billing disabled; the provider account controls charges.  [NVIDIA development endpoint](https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b) · [Groq free-plan rate limits](https://console.groq.com/docs/rate-limits)

The parent sees which free models are enabled, with their speed and strengths, in the `delegate` tool description, so it can pick a model the way it would pick a native subagent type. The skill ships [MODELS.md](../skills/free-sidekick/MODELS.md), generated from [routes.json](../routes.json) and [providers.json](../providers.json) with `node bin/free-sidekick.mjs models --write`. Adding a free provider is a data change in those two files.

For private code pass `confidential: true` (or set `SIDEKICK_CONFIDENTIAL=1` for the host); only providers documented not to train on free-tier inputs are used.

### Failure handling

A sidekick failure must never break the host session. Every request gets a JSON-RPC answer with its own id; stray output goes to stderr; unexpected errors are logged and the server keeps running; an unreadable history file only disables learning. Each delegation fails over across free models, waits once when all of them are briefly rate-limited, honors a provider's Retry-After in full while other routes serve (inferred and gateway cooldowns are re-checked within six hours; older records keep their stored time, shown as `retry-after-truncated` when saved as capped and `retry-after-legacy` when unmarked, since the original header is unknown; `free-sidekick reset <route>` clears any cooldown), and returns within `SIDEKICK_DELEGATE_BUDGET_MS` (default 240 s, under Codex's 360 s tool timeout). [resilience.test.mjs](../resilience.test.mjs) injects each of these faults.

### Check a model

`node bin/free-sidekick.mjs probe nemotron` sends a synthetic terminal capture with a fresh verification code to that route only. Exit code zero means the worker used `read_file` and returned the code. The JSON receipt identifies the provider, model and attempts. Omit the route to let the router choose. This uses provider quota.

Route quality history is stored in `~/.free-sidekick/observations.ndjson` and shared by all projects, unless the project already has `.sidekick/observations.ndjson`. The `capabilities` summary shows the verdict on each model's latest result.

With an OpenRouter key, Sidekick sends one pinned `:free` model per request to OpenRouter. Probe it with `free-sidekick probe flint`. Availability depends on serving endpoints for that exact model. Without a direct key, the same route IDs can use their existing verified FreeLLMAPI profiles. OVH routes can also run keyless without the gateway (opt-in, see above). For an optional local gateway, use `FREELLMAPI_URL`, `FREELLMAPI_ADMIN_TOKEN` and `FREELLMAPI_API_KEY`. The adapter verifies single-model profile membership and served-route headers. [OpenRouter free variants](https://openrouter.ai/docs/guides/routing/model-variants/free)

## What to delegate

To discover additional OpenRouter candidates, ask the parent to call `discover_openrouter`, or run `node scripts/Discover-OpenRouter.mjs`. It checks public model and endpoint metadata for explicit free variants with tool support and zero listed prices. A matching `route` is a Sidekick route ID. A null route identifies a candidate for integration. The report includes a timestamp, source URLs and individual lookup failures. Testing live tool execution requires a separate probe.

To test a discovered model before registering it, run `node bin/free-sidekick.mjs probe publisher/model:free` with your direct OpenRouter key. Use the exact model ID from discovery. The probe checks its current endpoint listing, sends a synthetic terminal marker, and verifies the served model, successful read and returned marker. The candidate exists only for that probe process. The receipt records the result in workspace history.

The parent can also pass a discovered model's full ID as `onlyRoute` to `delegate` or `spawn`. This runs the assignment with the normal worker tools using the direct OpenRouter key. Each assignment rechecks the free endpoint listing, including on follow-up. Catalog-only models are eligible for this explicit selection and stay outside automatic routing.

For a one-line fix, pass the workspace-relative source paths in `files` and set `proposeEdit: true`. The worker inspects the source and returns `proposedEdit` with the file, one-based line number, original text and replacement. The harness checks the original text against the supplied snapshot. The parent verifies that the current line still matches, reviews the change and tests it before accepting it. Compact results include the proposal.

Use `follow_up` on the completed turn to ask why the change works. The worker receives the previous proposal's original and replacement lines alongside the question and reopens the authorized files. To request a revised edit, set `proposeEdit: true` on that follow-up.

When model continuity matters, pass `reuseModel: true` on the follow-up. Sidekick first tries the eligible provider and model that actually answered the preceding turn, including after failover. The original exact-route restriction, capability filters and cooldowns still apply. Without this flag, the follow-up uses the usual route ranking and original preferences.

When the target is known, set `editFile` to its exact path in `files`. For example, a worker can inspect both `quota.cjs` and `text.cjs` while proposing a replacement only in `quota.cjs`. The same restriction applies to revised proposals on that delegation.

After checking a proposal, use `review_answer` on its turn. The router uses edit completions and verdicts when choosing a model for the next edit. A follow-up that explains source code contributes to the model's source-reading history. The full `capabilities` report exposes both under `performance.edit` and `performance.source`.

In Claude Code, you can request the worker explicitly with `/free-sidekick Delegate this question to a free worker: Which missing asset blocked packaging in asset-build.log? Cite the line.` This invocation produced a completed worker receipt in the demo. Claude also answered the same log question using its own Glob and Read tools in a plain-language run. Check the tool trace for a completed delegation before attributing an answer or savings to a free worker.

| Input | Worker behavior |
|---|---|
| Terminal output | Supply a saved log in `files`, or a short capture in `terminalOutput`. Inline captures and files ending in `.log`, `.out`, `.stderr`, or `.stdout` preserve carriage-return progress updates as separate numbered records. Search results quote the match and report its one-based record and column after terminal formatting is stripped. |
| Large source file | The worker surveys line counts, distributed samples and landmarks, then searches or reads specific numbered ranges. Each file can be up to 16 MiB with a 32 MiB combined limit. |
| Screenshot | Supply up to three local PNG or JPEG paths, each up to 3 MiB. The router selects a vision-capable model and sends the original image bytes. |
| Independent text question | Supply a self-contained task. The worker returns its answer directly. |

Use `delegate` for one blocking assignment. Give an initial assignment a unique `requestKey` when the host may retry it. Replaying the same arguments with that key returns the original turn or joins it in progress. The key is valid while its handle is retained in the same MCP process. Use a fresh key to rerun after files change. For parallel work, `spawn` returns a worker ID immediately, `wait` returns status or the final result, and `cancel` stops the worker. After either a blocking or background assignment completes, use `follow_up` with its `delegationId`, `afterTurn` and a new `task`. Wait on the same ID. Each turn keeps the original inputs and cost policy, reads current file contents, and receives the original question and most recent exchange (up to 6,000 characters of the prior answer). Repeating the same follow-up after a lost response reuses that turn. Handles last for the current MCP session and completed jobs are retained for 15 minutes. Start independent work together and keep dependent steps in the same assignment. The implementation reuses the hosts’ project instruction, skill and MCP interfaces. The isolated-task pattern is also used by [Pi Subagent](https://github.com/badlogic/pi-subagent).

## Routing and results

After restarting a host, ask for the `capabilities` summary to read `lastObservedQuota` for each enabled route with saved quota headers. Report the timestamp with each count. Daily requests and per-minute tokens are separate limits. The summary reads workspace history without contacting the provider.

For a cross-file diagnosis, inspect `attempts[].targetedFiles` in the full receipt. It lists distinct supplied inputs explicitly named by successful worker tool calls, in first-use order. An overview can target a file without reading every line. An unscoped search contributes no filename. The local routing-history file stores tool names and omits these paths.

Log receipts can include `sourceLines` alongside the worker answer. Use these snapshot excerpts to verify quotations and timestamps. Cite the supplied path and line, such as `build.log:7`, when comparing files. For a single log or terminal capture, “line 7” also works. Both receipt formats include up to six distinct cited records in answer order. Each excerpt starts at the beginning of the record and flags truncation after 300 characters.

For routine answers, pass `compact: true` to `delegate`, `wait` or `wait_many`. A successful receipt includes the answer, served model and number of attempts. To inspect the evidence later, pass the original `delegationId` and `turn` to `wait` with `compact: false`. This retrieves the full receipt without another provider call, even while a follow-up is running. Each handle retains its current turn and eight previous results. A keyed assignment also retains its first turn for replay. Omitting `turn` selects the latest turn. Failures retain their diagnostics in both formats.

For local code, use `list_workspace` with a directory and optional filename substring, for example `{"directory":"demo","query":"retry"}`. This lists one level locally. Select the relevant paths for the worker’s `files` argument. When the listing is truncated, narrow the query.

When you know the repository but need a document path, call `discover_docs` with e.g. `{"repository":"https://github.com/nodejs/node","query":"doc api stream","limit":3}`. It searches filenames and directories using public GitHub metadata, without a provider key or model call. Set `revision` to a tag, branch or commit for version-specific questions. Omitting it searches the default branch. Pass the returned commit URLs in `publicDocs`. When GitHub truncates the repository listing, `truncated` is true and the match count covers only the returned paths. Supply a known repository-relative `directory` such as `docs/src` to search that pinned subtree. Check `truncated` again on the scoped result.

For questions about a specific passage, include a GitHub line anchor such as `#L121-L122` in the file URL in `publicDocs`. The harness downloads the document under the normal size limit, then exposes only the selected lines to the worker. Reads, searches and overview samples retain the original line numbers.

Use `onlyRoute` for a model-specific assignment or live check. Its value is a route ID from `capabilities`, such as `groq` or `nemotron`. If the route fails, the parent receives its attempts and any known retry time. Use `prefer` when substitutions are acceptable.

For an independent second opinion, start a new delegation with the original evidence and a fresh request key. Pass the first answer's `served.model` in `excludeModels` and set `nativeFallback: false` for a free-only retry. The router applies exact model-ID exclusions throughout failover.

The NVIDIA development key also enables `laguna` for text and coding tasks. Poolside Laguna XS 2.1 read both retry fixtures, identified the incorrect timer conversion and proposed a caller-side fix in 2.35 seconds on one live assignment. Use `free-sidekick probe laguna` for a fresh tool-use check. [NVIDIA model card](https://build.nvidia.com/poolside/laguna-xs-2.1/modelcard)

In the compact capabilities report, each route has a current scheduling status and a separate `lastResult` from workspace history. A route can become eligible again while its last result still shows a rate limit or service failure. Completed results include the number of successful tool calls and the parent’s verdict when it reviewed that turn. A null result means there is no recorded outcome for that route.

For a missing model (HTTP 404), the first retry delay is two minutes. Consecutive misses within a day double the delay up to one hour. The delay applies only to that route and survives worker restarts. A successful attempt resets the sequence.

On HTTP 429 or 503, a route-specific `Retry-After` header supplies the next retry time. The worker accepts seconds or an HTTP date. If the header is missing or unusable, the worker rechecks a rate limit after 60 seconds or a service outage after 30 seconds. A gateway-wide rate-limit response still gets its own 60-second recheck.

The OpenRouter routes include the explicit free model IDs for Cohere North Mini Code and Recursive Flint. In the November 20, 2026 check, OpenRouter listed no serving endpoints for Cohere. Flint successfully read a supplied terminal capture and returned its marker through the pinned `flint` route. [OpenRouter Flint endpoints](https://openrouter.ai/api/v1/models/recursive/flint-v1.0:free/endpoints)

Poll a running job with `wait` and `timeoutMs: 0` to see its active provider and model. Parallel workers in the same host session favor less busy eligible routes. An explicit `prefer` still puts that model first when available. A provider cooldown survives completion of other in-flight requests. When every eligible route is cooling down, the result includes `retryAt` in UTC so the parent can schedule a retry.

For a blocking `delegate` request, MCP clients that supply `_meta.progressToken` receive a progress notification when each route starts. Its message names the provider and model being tried. The final receipt identifies which model returned the answer. Visibility in the chat depends on how the host displays MCP progress.

To watch both hosts from a separate terminal, run `./scripts/Watch-Workers.ps1 -Workspace .` for the workspace they share. Each line identifies the worker, turn, provider and model. A failed attempt includes its reason, and a completed attempt shows reported input and output tokens. Use `-Tail 20` to include recent history, `-Once` for a snapshot, or Ctrl+C to stop following. The watcher reads the local observations file and uses no inference quota.

To check several workers together, call `session_usage`. Its `activeWorkers` list gives each worker's name, delegation ID, turn and current route. The route is null while the worker is preparing or between attempts. Groq quota observations update as response headers arrive, so the parent can inspect them while a follow-up provider request is still running.

After spawning parallel workers, pass their IDs together in `wait_many.delegationIds`. The call returns when any worker finishes or the timeout expires. The `workers` array preserves the supplied order. Consume completed answers and pass only the still-running IDs on the next wait. Polling and waiting consume no worker tokens.

When a model returns HTTP 429, the worker tries another eligible provider for that assignment. If the alternatives also fail, it can still try a different model at the original provider because models can have separate quotas. The receipt preserves the order of attempts.

For a documentation question, pass up to three GitHub repository or file URLs in `publicDocs` and ask the worker to cite the URL and line. A repository URL resolves to its default README and the worker cites the resolved file URL. For file URLs it fetches the supplied public Markdown, MDX, reStructuredText, AsciiDoc, CITATION.cff, CITATION.bib or plain-text files once per turn and exposes them through the same search and read tools as local files. The limit is 512 KiB per document. Use a commit permalink when follow-ups need identical source text.

For direct Groq calls, `session_usage.rateLimits` reports the last observed daily request and per-minute token counters by model, including observations on HTTP 429. Each window includes a UTC `resetAt` when Groq supplies a recognized reset duration. The worker calculates it relative to `observedAt`. Reading the saved counters makes no provider request. Other clients in the same organization and rolling resets can change the balance afterward. [Groq rate-limit headers](https://console.groq.com/docs/rate-limits#rate-limit-headers)

Ask your parent agent for “sidekick usage this session” to call `session_usage`. It reports provider-reported input and output tokens by model and in total for this MCP process. Verified model responses count as they arrive, including failed answers and partial work before cancellation. Replayed results add zero usage. `incompleteResponses` counts responses missing either token field, so those totals are lower bounds. `inputReportedResponses` and `outputReportedResponses` give separate coverage counts for each model and the session total. When responses exist, a zero subtotal with zero reporting responses means the amount is unknown. Restarting the MCP server resets these counters. Provider balances, parent usage and estimated savings require separate measurements.

The worker filters routes by modality and capabilities, then ranks them using task fit and recent completion history. `prefer` optionally names the first eligible model. The default fit favors GPT-OSS on Groq for terminal output, DeepSeek or Nemotron for source inspection, and Qwen for images. Effective availability depends on the configured routes. The catalog exposes source URLs, recorded limitations, tools actually used, and per-task completion counts and latency. A parent that independently checks an answer can call `review_answer` with its delegation ID, turn and an `accepted` or `incorrect` verdict. Routing considers the latest 20 distinct reviewed turns per model and task type, giving small samples less weight. Unreviewed answers only contribute to execution statistics. Corrections replace the earlier verdict for scoring. The review record contains identifiers and the verdict; prompts and answers stay out of capability memory. [Groq vision documentation](https://console.groq.com/docs/vision) · [OVH Qwen documentation](https://www.ovhcloud.com/en-gb/public-cloud/ai-endpoints/catalog/qwen-3-6-27b/)

The parent receives the served provider and model, answer, and ordered attempts under the same delegation ID. A timeout, quota error, unavailable model or invalid completion advances to an eligible alternative. Explicit cooldowns suppress immediate retry. Exhaustion returns `native_fallback` to the host, which may launch its own child if authorized. Set `nativeFallback: false` for one assignment. To enforce free workers across a workspace, run the installer with `-FallbackPolicy FreeOnly`. On exhaustion, both hosts receive `unavailable` even if a parent requests native fallback. This also applies when retrieving a previous handoff. Use `-FallbackPolicy AllowNative` to permit handoffs again. Reinstalling without that option preserves the preference. This setting governs Sidekick handoffs; the parent retains its own billing and native tools. A missing image returns `needs_input`. Native children and the parent use the host's normal plan or billing settings.

Only hand off files authorized for the selected providers. Source, screenshots and logs are kept out of the persisted capability history. Arbitrary shell execution, file modification and web browsing remain native-host tasks. Workers can run a fixed Node syntax check on authorized JavaScript.

## Verification

MCP clients with resource discovery can list and read `sidekick://session/usage` for the same figures returned by `session_usage`. The installed delegation guide is available at `skill://free-sidekick/SKILL.md`. Both reads run locally.

**Codex with a FreeLLMAPI parent.** In the tested Codex CLI build, the Responses request groups `delegate` and `session_usage` inside an MCP tool namespace. The tested FreeLLMAPI Responses-to-chat adapter forwards only top-level function definitions. This drops the worker tools before they reach the parent model. Codex can still read the usage resource through its built-in MCP resource functions. Changing the MCP tool naming mode preserves the namespace. For this combination, a successful documentation handoff needs a gateway that forwards namespaced tools and maps returned calls back to their namespace. Check for a completed `delegate` event before attributing a result to a worker.

The [gateway compatibility patch](../patches/freellmapi-codex-namespaces.patch) targets FreeLLMAPI revision `9d2b4b4`. It gives each namespaced function a stable provider-facing alias, restores its original namespace on returned calls and recognizes the same alias on the next turn. From the gateway checkout, run `git apply --check <path-to-patch>` before applying it. The gateway must be rebuilt and restarted for the change to take effect. The included HTTP regression exercises streaming, ordinary JSON responses, a tool result replay and a top-level function with the same name.

A fresh read-only Codex CLI session was tested against an isolated patched gateway with NVIDIA Nemotron as the parent. With unrelated apps and plugins disabled and only `delegate` preapproved for that process, the parent chose a worker for a plain documentation question. The completed receipt identified the NVIDIA worker and its `overview`, `search_text` and `read_file` calls. The parent returned the correct [Node.js v22.14.0 source lines](https://github.com/nodejs/node/blob/v22.14.0/doc/api/path.md#L121-L122). The worker used an empty local workspace with free-only fallback. Tool selection with the full connector catalog can differ.

After deploying the patch to the regular local gateway, a second fresh Codex session used the same process-scoped settings for a different question about `path.sep`. The prompt supplied a document URL and requested two exact lines. Codex chose `delegate`. Its completed receipt identified `nvidia/nemotron-3-ultra-550b-a55b` and the worker calls `search_text` and `read_file`. The parent cited lines 598 and 599, both independently checked against the [pinned source](https://github.com/nodejs/node/blob/v22.14.0/doc/api/path.md#L598-L599).

```powershell
npm test
```

The included tests cover free-route verification, capability filtering, model switching, key isolation, multimodal request construction, large files and worker cancellation. The earlier [pilot report](../BENCHMARK.md) is a separate milestone.

### How well can an agent find an earlier study from a question?

Run `node bench/survey-topic-discovery.mjs` from a checkout. The six fixed questions came from one Gemini 3.5 Flash Lite worker given six short descriptions, with no topic titles or search results (two requests, 619 input and 132 output tokens). Each question has one designated topic. The replay scores exact topic identity among the first five results and prints the first suggestion even on misses.

On the 309-topic catalog at 3083058, suggestions placed the trace-span and CSV studies first, the wheel-license study second and the bundled-dependency study third. The ranked SQL cursor and repeated local appointment topics fell outside the first five. The appointment query did surface a broader guide to recurring jobs at clock changes. Opening that guide now lists a direct link to the local-slot study. The exact-topic score still counts this as a miss. The existing all-words search, using each complete question verbatim, found none of the six targets in its first five. This describes six generated questions. An agent that rewrites them into search keywords may get different results. The replay uses the local catalog without provider calls.

### Checking model ID capitalization

At mnfst catalog revision 96fcf4a2, 18 of 72 distinct nonempty model IDs contained uppercase ASCII letters. Across the 42 first-parent revisions of data.json leading to that snapshot, the source used both `gemma-4-31B-it` and `gemma-4-31b-it`. This establishes a spelling difference in the catalog; it does not establish that both strings are callable or interchangeable. The exact-model lookup exposes spelling suggestions per saved source. Verify quota and model capabilities against the exact ID and provider.

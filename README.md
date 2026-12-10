<p align="center"><img src="assets/mission-crew.jpg" width="460" alt="The Side-Kicks crew salutes, delivers a mission ticket, and hauls a long printout."></p>

# Minions

Minions teaches Claude Code and Codex to hand off focused tasks to free workers. For a failed build, a worker can read the log and return the missing filename, the failed stage and the lines that support both findings. Your main agent keeps the raw log out of its conversation, checks the evidence and makes the change.

[Set up Minions in your project](#ask-your-coding-agent)

![Claude Code host tokens, native child versus Minions. Build log: 169,836 versus 48,091, both scored 3/3. Timer diagnosis, first substantive result: 97,488 versus 48,424. Of those two proposals, only the Minions proposal preserved the helper.](assets/mission-results.svg)

The chart shows host input and output. For the build log, adding the 2,027 worker tokens brings the Minions total to 50,118. For the timer diagnosis, the worker used 2,776 additional tokens. [Build-log receipt](build-log-pilot.json) · [Timer receipt](retry-delay-pilot.json)

**Would delegating this build log save tokens?** We tried the same 11-line log in two separate Claude Code comparisons. Each table row shows one saved run per approach through the same free gateway. Totals include reported worker tokens and retries.

| How the parent handled the log | Baseline tokens | Minions tokens | What the answers found |
|---|---:|---:|---|
| Native subagent read it, then the parent read it twice | 169,836 | 50,118 (70.5% fewer) | Both found the missing `pause.svg`, failed `asset-manifest` stage and skipped `package-web` step. |
| Parent read it directly | 48,067 | 49,280 (2.5% more) | The second Minions answer omitted the stage exit and misquoted line 10. |

In the native-subagent comparison, the Minions total includes 48,091 host tokens and 2,027 worker tokens. The 72% reduction applies to host tokens. Billing and plan credits were unmeasured. [Original log](demo/asset-build.log#L7-L10) · [Pilot receipt](build-log-pilot.json) · [Direct-read comparison](BENCHMARK.md#direct-parent-read-versus-free-delegation)

**How often did delegation help?** A separate study ran 54 Claude Code sessions on three request-trace fixtures. Direct inspection, letting the host choose its tools, and explicit delegation each passed strict answer and citation grading in 17 of 18 sessions. Among the 16 matched pairs where direct inspection and delegation both passed, delegation used fewer combined tokens in 6, used 14.2% more across the pairs in total, and took longer in all 16. [Study and paired totals](#what-the-benchmarks-show)

Replay both comparisons offline from the checkout with Node.js 22 or newer. Neither command needs a provider key.

```sh
node bin/free-sidekick.mjs demo --build-log-pilot
node bin/free-sidekick.mjs demo --trace-study
```

If you would use this on your next failed build, star Minions to find it again. To try it on your own log, follow the setup below.

[Set up this checkout in Codex or Claude Code](#ask-your-coding-agent) · [Quickstart](#quickstart) · [Supported models](skills/free-sidekick/MODELS.md) · [Long-session evidence](#what-the-benchmarks-show) · [Manual](docs/MANUAL.md)

## <img src="assets/mission-icon.jpg" width="38" alt=""> Send the crew

> The build failed after the timer change. Send one sidekick to find the first error in the build log and another to trace the timer units. While they work, check the caller. Bring back the lines that explain the failure.

The orchestrator gives each worker a bounded task and the files it needs. It can start several with `delegate({ background: true, ... })` and collect the first finished results with `wait_many`. Each server supports **eight active workers at a time**. As workers finish, the parent can send more missions, subject to provider quotas.

How much reaches the parent depends on what it would have read itself. In the 54-session Claude Code study, 16 explicit-delegation and direct-inspection pairs both passed strict grading. Seven pairs also had complete tool traffic on both sides. Delegation returned fewer tool-result bytes to the parent in five of those seven. Four of the five also used fewer combined host and worker tokens. Against the host choosing its own tools, delegation returned more bytes and used more combined tokens in all seven complete, passing pairs. Nine passing pairs per comparison lacked complete tool traffic. These byte counts measure text returned by tools, one part of the parent conversation. [Session receipt](bench/receipts/matched-direct-vs-minions-2026-11-29.json)


### How does Minions choose a worker for my task?

For an unpinned task, Minions checks which connected models have the required capabilities, such as image input. It ranks eligible workers using task fit, recent completions, reviewed answers for that kind of task, and current load. A model with good terminal-log reviews can earn preference on later log tasks. Its performance on code edits is tracked separately.

**When a new free model appears on OpenRouter**, run `node bin/free-sidekick.mjs discover openrouter` to see the published candidates. Add `--model publisher/model:free` for one exact ID. Use `--by-provider` (or `byProvider: true` on the `discover_openrouter` MCP tool) to see which models share a named upstream and which list no provider name. The report flags partially named models when some eligible endpoints omit the upstream name. Endpoint names alone do not establish independent quotas. The `exactLookup.status` field reports whether the catalog listed it, whether published prices and tool support qualified an endpoint, or whether endpoint metadata could not be retrieved. This lookup needs no key. With a connected OpenRouter free key, run `node bin/free-sidekick.mjs probe <exact-model-id>` using a listed ID ending in `:free`. The probe spends provider requests on a synthetic terminal task and records whether the worker retrieved the verification code. For real tasks, the host can check a result and record its verdict with `review_answer`. These reviews give the router evidence about answer quality beyond a successful API response.

Run `node bin/free-sidekick.mjs probe --unreviewed-openrouter --preview` to see the next eligible OpenRouter model outside the curated routes with no accepted or incorrect terminal-task review in your selected history. The preview reads public metadata and local history without an inference call. Remove `--preview` to run one synthetic tool-use check pinned to that model with your connected key. Repeating the command prioritizes untried models over inconclusive attempts. This check tests whether the model retrieves a verification code from a terminal capture.

To find the next missing capability check across eligible new models, run `node bin/free-sidekick.mjs probe --unreviewed-openrouter --check auto --fixture-seed 7 --preview`. The preview names the model and the next check. Remove `--preview` to run that one check. Repeat to cover log triage, distributed search coverage and audit sampling. Both a correct answer and an incorrect answer count as evidence for that specific check. A transport failure leaves the check open. When every candidate has a verdict for each check, the command reports `no_unreviewed_model`. The host controls when to probe and how many checks to run. Use the same seed across models for comparable inputs.

For periodic checks, run `free-sidekick probe-watch --cycles 3 --interval-seconds 3600 --requests-per-cycle 4` from your project. It runs immediately, then waits an hour after each completed cycle. For a fixed 30-day interval, use `--interval-seconds 2592000` and keep the watch process running. Each cycle refreshes OpenRouter discovery and attempts at most one pending synthetic check against your saved history. This example allows at most 12 worker chat requests in total. Catalog lookups are separate. If a provider announces a model update under an existing ID, pass `--since` with its UTC timestamp. Each cycle counts reviews from probes run at or after that instant. Add `--model publisher/model:free` to restrict the watch to one exact OpenRouter ID. The report includes its catalog status, even when the model is absent or has no eligible endpoint. An MCP host can preview the same model with `sidekick://providers/openrouter/probe-plan/0?model=publisher%2Fmodel%3Afree`. Use `--fixture-seed N` to compare the same synthetic input across models (default 0). To spend the budget on one capability, pass `--check log`, `--check coverage` or `--check sample`. The default checks whichever capability is next. Use zero requests per cycle for discovery only. The watch runs in the foreground, continues after a completed check earns an incorrect grade, and exits after the requested cycles. A catalog or execution failure stops the watch. A log check needs a chat request to call the tool and another to answer. With a one-request budget, a check interrupted after the tool call reports `request_budget_reached` in both `reasonCode` and `attemptReason`, remains pending, and stops the watch with exit code 1. Restart with at least two requests per cycle to retry it. Add `--jsonl` to emit one compact JSON report per reported cycle, suitable for appending to a log. A reported catalog error appears on its own line before the command exits with an error.

For the same log-triage comparison across models, use `--unreviewed-openrouter --check log --fixture-seed 7 --plan`, then replace `--plan` with `--max-checks 2`. The seed gives each model the same input. MCP hosts can preview the same log plan at `sidekick://providers/openrouter/probe-plan/7?check=log` before spending quota. Use `coverage` or `sample` for those tasks.

Add `--max-checks 2` to run up to two pending checks in plan order. Each check can make several provider requests. Add `--max-requests N` to cap the entire batch at N worker chat requests. Catalog reads are separate. Zero runs discovery only. If the cap interrupts a tool-backed check, that check stays pending for the next run. Its requests and reported tokens stay in usage history. Routing excludes the interrupted check from the model's completion rate. The report includes `requestsUsed` when a request budget is set. The JSON report includes each attempted model, check and receipt or error. An incorrect answer records a verdict and the batch continues. An unavailable route or execution error stops the batch. Every batch records its requested check, fixture seed, review cutoff and check limit under `selection`, including when there is no pending work. A null cutoff uses all available review dates. The report counts checks that received a verdict and checks still pending from its original plan. An interrupted check stays pending. Run the command again to plan from the updated history. A partially completed check starts its tool exchange from the beginning. In the three-model offline test, a three-request cap finished one two-request check and interrupted the second. The next run needed four requests to finish the two pending models (seven overall, versus six uninterrupted). Add `--summary` to keep only routing, verdict, usage and retry details per attempt at a check. For an unavailable model, `attemptReason` gives the last recorded failure cause, such as `credentials_rejected`, when one is available. Each summary also reports HTTP attempts made by the worker, including rejected calls. Catalog lookups are separate. A missing attempt counter yields null. The worker token total is null when any attempt lacks complete usage. Use the default output when you need to inspect answers and fixture text.

To budget a qualification run, replace `--preview` with `--plan` in the auto-check command. It lists each eligible model with missing checks and counts the checks remaining for your chosen seed and review date. For example, one model missing all three checks and another missing only search coverage need four checks. Each check may make multiple API requests. Claude Code and Codex can read the same plan through MCP at `sidekick://providers/openrouter/probe-plan/7`. Use the base resource `sidekick://providers/openrouter/probe-plan` to count evidence from any seed. After a model update, append `?since=2026-12-01T00:00:00Z` to either resource, substituting the update time. This matches the CLI's inclusive `--since` cutoff and excludes undated reviews. The plan reads metadata and local history without running inference. If an endpoint lookup fails, `partial_inventory` means the count covers only models whose eligibility was confirmed.

For a log-triage check, run `node bin/free-sidekick.mjs probe --unreviewed-openrouter --check log --fixture-seed 7`. The worker reads a synthetic log with two failed jobs and one successful retry. It passes by returning exactly the ID of the job that never recovered. The receipt includes the log and verdict. Reuse the seed with an exact model ID to compare workers on identical input. For each model, repeated verdicts on the same check and seed contribute one result to the router’s twenty-review quality score. A new seed or a different check contributes separate evidence. An earlier verification-code review does not skip this check.

Replay two saved log-triage trials per model offline with `node bench/replay-log-probes.mjs --summary`. Groq GPT-OSS-120B and NVIDIA Nemotron both found the unresolved job on seeds 0 and 7, with the correct job first in one log and second in the other. Across those two tasks each worker made four requests. Groq recorded 2,938 input and output tokens combined and NVIDIA recorded 4,387. These trials measure one small task on two logs.

Use `--check coverage --fixture-seed 7` with the same probe command to test a distributed search. One request returned zero matches from both partitions. Another returned zero from the east partition while the west was unavailable. In the [two saved answers](bench/receipts/matched-coverage-probe-seed-7.json), both workers named the complete request. NVIDIA returned its bare ID. Groq wrapped it in quotation marks and failed the exact-answer check. The probe reports which supplied IDs the answer mentions alongside the strict verdict.

Use `--check sample --fixture-seed 7` to test a worker on a distributed audit sample. Three shards return ranked candidates. The worker must identify which shard needs a follow-up before the coordinator can certify the global first four. For a related terminal task, `preferProbe: "sample_cutoff"` ranks workers using reviews from this check. Groq GPT-OSS-120B returned the exact shard ID on seeds 0 and 5, with the correct reply last and first respectively. Each trial made two requests. [Inspect both captures, answers and usage](bench/receipts/sample-cutoff-groq.json). [Full-data sampling study](BENCHMARK.md#which-worker-should-get-the-first-serial-retry)

Inspect the saved results with `node bin/free-sidekick.mjs capabilities summary` or the MCP resource `sidekick://session/capabilities`. Under each model, `performance.terminal.probeChecks` gives accepted and reviewed counts separately for log triage and search coverage within the router's twenty-review window. A missing check means the window has no recorded result for it. Ordinary terminal reviews still contribute to the overall quality score. On a terminal delegation, pass `preferProbe: "unrecovered_job"` for log triage or `preferProbe: "search_coverage"` for checking distributed search results. This uses the matching check for the answer-quality part of ranking. Workers with no matching review get neutral weight. Task fit, completion history, active work, and explicit route preferences still apply. Omit the field for the usual overall score.

When a provider announces an update under the same model ID, add `--since YYYY-MM-DDTHH:mm:ssZ` to `probe --unreviewed-openrouter` with the actual update time. A matching review dated at or after that instant counts toward the requested check. Older and undated reviews leave the candidate eligible for a fresh probe. To use the same review window when delegating, pass the task's `preferProbe` together with `preferProbeSince`, for example `{"preferProbe":"sample_cutoff","preferProbeSince":"2026-12-01T00:00:00Z"}`. This applies the cutoff to every candidate's check-specific quality score for this assignment and its follow-ups. Candidates without fresh reviews receive neutral quality weight. Completion history, task fit and availability still influence selection.

To include newly listed OpenRouter models in ordinary delegations, set `SIDEKICK_OPENROUTER_DISCOVERY=1` alongside the free key and restart the host. Eligible requests refresh the catalog on demand.

### Find and monitor external provider leads

Add `--all-prices-zero` to `discover leads` or `discover watch-leads` to require numeric zero for every published charge, including context tiers and cache fees. The default shortlist checks base input and output prices. For an unsuccessful strict provider lookup, compare `toolCallingWithZeroTokenPrices` with `toolCallingWithAllPricesZero`. A difference means some base-zero listings have an additional charge or price data the strict check cannot verify. With `--model-key`, `lookup.modelCounts` gives these counts for that key. Both modes require a separate check of account terms.

Use `free-sidekick discover leads --exclude-deprecated --model-key glm-5.3` to look for the same case-sensitive catalog key across candidate providers. In the December 9, 2026 snapshot, five provider catalogs listed this key. The usual zero-price and tool-support checks still apply. The filter also works with `discover watch-leads` and when comparing saved snapshots. Each filtered report includes `modelKey`, including empty results and summary updates. When a named provider returns `no-eligible-listings`, `lookup.counts` describes the provider's whole catalog and `lookup.modelCounts` describes the requested key. With `--provider`, `--model-key` and `--token-budget` together, `lookup.modelLimits` shows the exact listing’s input, output and context limits even when it misses the cutoff. A null field means the catalog lacks a usable limit. An absent listing has no `modelLimits` field. Snapshot comparisons add `previousModelLimits` when the listing appears, disappears or its limits change, even if the shortlist stays the same. A null previous value means the listing was absent. A model count of zero under `listed` means the key is absent. A count of one under `toolCallingWithoutPublishedPrice` means the model advertises tools and lacks at least one token price. Matching listings are candidates for a tool probe and a check of the provider's terms.

Ask your agent to find candidate providers, or run the commands below. These commands read the Models.dev catalog without using inference quota. A lead must list tool support and zero input and output token prices, and its provider ID must be absent by exact name from the Minions registry. Confirm account eligibility, other charges, and quota limits with the provider before connecting a route. [Provider research and integration](skills/free-sidekick/REFERENCE.md#provider-research-and-integration)

**Scan once.** Save the raw catalog to a new file and see how many candidates qualify.

```sh
free-sidekick discover leads --exclude-deprecated --summary --save-catalog first.json
```

**Inspect a shortlist.** Use the saved snapshot to review specific providers without fetching it again.

```sh
free-sidekick discover leads --exclude-deprecated --provider zai-coding-plan --show-api-host first.json
```

To watch for newly listed models at providers already in the Minions registry, add `--include-integrated` to `discover leads` or `discover watch-leads`. Discovery recognizes both registry IDs and their declared catalog aliases, such as `gemini` and `google`. With this flag, `integratedProvider` identifies registry providers in the results. A newly listed model still needs its own route and tool-use check before delegation. Repeat `--provider ID` to look up several IDs together. For screenshot work, add `--input-modality image` to either a scan or a watch. The filter requires the catalog to explicitly list that input type. When a provider lookup returns no eligible listings, its counts show how many tool-calling listings advertise every requested input and how many lack an input list. These two counts include listings at every price. With both `--provider` and `--model-key`, an input-filtered lookup includes the selected listing’s advertised input types in `modelInputs`. Comparing two snapshots also shows `previousModelInputs` when those types change. Other supported filters are text, audio, video and pdf. Repeat the flag for mixed inputs. For example, `--input-modality pdf --input-modality audio` requires the same model listing to advertise both. For long inputs, add `--token-budget 64000,65536` to require explicit input and output limits of at least 64,000 and 65,536 tokens plus a context window of at least 129,536. Each budgeted scan or watch report includes the requested input, output and combined context in `tokenBudget`. Its `capacityCounts` groups otherwise matching listings by whether all three limits fit, any published limit is too small, or capacity is unknown. On the December 9 snapshot with 10,051 listings (SHA-256 `c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e`), `--exclude-deprecated --token-budget 32768,4096` yielded 17 fits, 11 too small and 269 unknown. Only the 17 fits appeared in the leads. All 269 unknown listings lacked an input limit alone. If a listing lacks an input limit and its published output limit is too small, it counts as too small. The report's `unknownLimitCounts` counts each missing limit among unknown listings. For listings ruled out by capacity, `shortLimitCounts` counts each published limit below the requested input, output or combined context. In `fallbackCoverage`, `modelKeysWithMultipleProviders` counts exact, case-sensitive keys that have another eligible provider ID. `minModelKeysAfterOneProviderLoss` gives the smallest number of distinct eligible keys left if any one provider ID drops out. These counts describe the current catalog selection. Separate IDs can share infrastructure. Add `--show-api-host` to a budgeted scan to get `hostnameOutageBounds`. Its lower and upper bounds count distinct keys surviving the worst single-hostname loss. The lower bound allows every unlisted endpoint to share the failed hostname. The upper bound allows each to use a separate host. Verify the intended task with a sample before choosing a route. Each gets a status indicating whether it is absent, already integrated, or listed with or without eligible models. A shared API hostname can cover multiple plans. The deprecation filter omits only listings explicitly marked deprecated.

For gateways that offer account credits, check the exact model against the provider's free-tier list. For example, `free-sidekick discover leads --exclude-deprecated --provider vercel` returned seven tool-capable model keys with zero catalog prices on December 9, 2026. Vercel limits free-credit use to a subset of its models, applies per-model rate limits and ends the monthly free credit when a team buys credits. Those seven listings establish neither a working delegation nor a monthly token allowance. [Vercel AI Gateway pricing](https://vercel.com/docs/ai-gateway/pricing) · [Vercel free-tier models](https://vercel.com/ai-gateway/models?freeTier=true)

A provider can advertise a free plan while the shared catalog lacks a qualifying model. On December 9, 2026, a scan of 329 providers and 10,055 model listings found 30 AnyAPI entries. The catalog published no prices for any of the 30 entries. Of those, 28 advertised tool support. The lookup returned `no-eligible-listings` and `toolCallingWithoutPublishedPrice: 28`. This count includes tool-capable listings missing either input or output pricing, before optional filters. When both fields are present, `toolCallingWithUnreadablePrice` counts listings where either price fails the finite, nonnegative number check. A quoted price such as `"0"` falls into this category. When the catalog supplies a web address for the provider's documentation, the lookup includes it in `lookup.documentation` so the host can check the terms. AnyAPI's own model page lists `qwen/qwen3.8-27b:free` at zero anyTokens for input and output and describes function calling. An anonymous GET to its model inventory returned HTTP 401 on December 9. An authenticated tool call on this exact route is still unverified. [AnyAPI model details](https://anyapi.ai/ai-models/qwen-qwen3-8-27b-free) Treat a directory entry as a research lead and verify the exact model, price and tool call before enabling it. Add `--show-api-host` to a provider lookup to see the published API hostname even when the eligible list is empty. Regional endpoints can share one documentation page. Combine `--provider ID` with `--model-key KEY` to see the catalog's base input and output prices in `modelBasePrices`. A null side has no usable nonnegative numeric price. Snapshot comparisons include `previousModelBasePrices` when those values change. Keep the catalog provider ID with any cached price, since separate plans can publish different prices at the same API URL for the same model. With `--since-catalog`, a provider present in both snapshots also gets `previousApiHostname` when its hostname changes. A null hostname means the snapshot lacks a usable HTTP or HTTPS endpoint. [Community directory](https://github.com/12britz/awesome-free-models) · [AnyAPI pricing](https://anyapi.ai/pricing)

BazaarLink illustrates another check for directory leads. Its documentation says `auto:free` can switch to paid routing when the free allowance runs out on a funded account. For a zero-cost integration, send `X-Free-Fallback: false` on every inference request, including follow-ups and retries. The documented behavior at the free limit is HTTP 429. Daily allowance units also depend on prompt length, so the directory's requests-per-day figure cannot establish a monthly token allowance. Reviewed December 9, 2026 from provider documentation only. [BazaarLink free-model and routing rules](https://bazaarlink.ai/docs)

**Check what changed.** Compare a later live scan with the saved catalog. To compare two saved catalogs offline, supply the current file as the last argument.

```sh
free-sidekick discover leads --exclude-deprecated --since-catalog first.json --save-catalog second.json
```

**Watch during a work session.** This example runs immediately, then twice more at one-hour intervals after each completed scan.

```sh
free-sidekick discover watch-leads --cycles 3 --interval-seconds 3600 --exclude-deprecated --show-model-updates
```

Keep the process running to receive one JSON line per cycle. The first line lists candidates and their catalog update dates. Later lines report additions, removals, and date changes for continuing provider/model pairs. A changed date is a reason to recheck capability. A failed catalog read stops the watch with a nonzero exit. Add `--summary` for counts when you do not need the model IDs.

## Quickstart

You'll need Node.js 22+ and access to a free inference route. Hosted workers use the provider's free allowance. Local workers use your hardware. Your main Claude Code or Codex session uses its usual plan.

### Ask your coding agent

Open your project in Codex or Claude Code. Paste the Minions repository URL you received and the message below together. Keep any branch or commit in the URL. If you already have the checkout, you can supply its absolute path instead.

> Use Minions in this project. Follow the README at the revision I supplied. Set up free workers only and show me one verified tool-backed delegation.

If GitHub returns 404 while signed out, use a checkout you already have or sign in with a GitHub account that has repository access. A new reader needs access before this quickstart can work.

**Instructions for the host agent**

1. **Locate the requested revision.** Record the absolute path to the user’s project and check for Node.js 22+. Start with the supplied Minions checkout. Otherwise look nearby for `bin/free-sidekick.mjs` and confirm the Git origin points to `github.com/Seddik-Turki/minions` over HTTPS or SSH. For a branch link, match the full branch name with `git branch --show-current`. For a commit link, match the SHA with `git rev-parse HEAD`. If no checkout matches, clone the requested revision into a stable directory outside the user’s project. Both hosts use that path to launch Minions. [Project install](#project-install-for-codex-or-claude-code)
2. **Connect a free worker.** From the Minions checkout, run `node bin/free-sidekick.mjs connect --workspace "<project>" --host codex --fallback FreeOnly`. Substitute the project’s absolute path. Use `--host claude` for Claude Code. If the user specified a provider or local runtime, use its connection mode from the start.
3. **Check the receipt.** Look for `verified: true`, the serving provider and model, and the current host in `registeredHosts`. If the probe fails, use the reported reason and `node bin/free-sidekick.mjs doctor --workspace "<project>"` to choose the next step.
4. **Verify from the host.** If registration succeeded but the delegation tool is missing, report the successful probe and ask the user to reopen the project. Once the tool appears, delegate a short synthetic log from that project. Check the returned citation against its source line before reporting setup complete.

For a repeatable first delegation, set `compact: false` to see tool use and pass the three lines below as `terminalOutput`. Ask the worker to read the capture, name the failed stage, quote the failure line and cite its line number. To verify the workspace path too, save the lines in a new temporary file in the project and pass only its relative path in `files`. Ask for the filename and line number. Keep the expected result in the host. Check that the receipt records a `read_file` call and the answer quotes `bundle failed exit 17` on line 3 of the supplied terminal capture or project file.

```text
cache retry started
cache retry succeeded
bundle failed exit 17
```

<details>
<summary>GitHub returns 404 or asks for credentials</summary>

Report the inaccessible URL and ask for an accessible checkout or repository access. Git alone is sufficient. For HTTPS, inspect the effective credential helpers with `git config --show-scope --get-all credential.helper`. A configured helper can still require private browser sign-in. With multiple GitHub accounts, a known username in `https://USERNAME@github.com/Seddik-Turki/minions.git` can select the intended account. Keep tokens out of URLs and chat.

</details>

<details>
<summary>The worker needs an account, key or browser consent</summary>

Reuse a working free route when available. If a new account is needed, explain the free option. For OpenRouter, once the user chooses it, rerun the connection command with `connect openrouter`. Keep the process running while the user opens its printed link on the same computer and approves access, then collect the result from that process. For a manually issued key, show the official signup page and use the private terminal prompt from `keys set <provider>`. Resume the probe after setup.

</details>

<details>
<summary>The host cannot see the registered worker</summary>

Run the lookup from the user’s project. In Claude Code, `claude mcp get free-sidekick` shows the configured command and any pending approval. Let the user review the entry in `.mcp.json` and decide whether to allow it.

In Codex, if `codex mcp get free-sidekick` finds no server, check the `[mcp_servers.free-sidekick]` entry in `.codex/config.toml`. “Untrusted project-local configuration is disabled” means Codex skipped the project configuration. On a fresh Windows profile, the lookup can also say only `No MCP server named 'free-sidekick' found` even when the project entry exists. Let the user decide whether to trust the folder, then repeat the lookup and check the workspace in the server arguments.

Two Windows controls illustrate what lookup verifies. With Codex CLI 0.173.0-alpha.4.1 the project entry appeared only after the test project was trusted. With 0.174.0-alpha.17 an inert entry appeared when trusted and disappeared with trust unset or disabled. The trusted lookup even displayed a nonexistent executable. Use the synthetic delegation in step 4 to verify execution.

</details>

### Terminal setup

Run these commands in a terminal opened in a Minions checkout (clone it as shown in [Project install](#project-install-for-codex-or-claude-code)). Pass your project folder in quotes, for example `"/home/you/projects/my app"` or `"C:\Users\you\projects\my app"`.

- `node bin/free-sidekick.mjs connect --workspace "/path/to/your/project"` tests an available worker and registers it with both hosts.
- For a first hosted worker, `node bin/free-sidekick.mjs connect openrouter --workspace "/path/to/your/project"` prints a browser authorization link and waits for approval. Minions handles the key exchange and verifies a free model can use a tool.
- With an OpenCode CLI that lists `--standalone` in `opencode run --help`, `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` tests only its built-in free routes and needs no key. Minions saves the verified executable path so a separately launched host can find it. Later delegations can still use other configured workers.
- For Ollama, LM Studio or llama.cpp, `node bin/free-sidekick.mjs connect local --workspace "/path/to/your/project"`. To select LM Studio explicitly, add `--runtime lmstudio`. To select a particular loaded model, also pass `--model` followed by its exact runtime ID. Connecting a local runtime makes it eligible for ordinary delegation alongside your hosted workers. To run the worker on this machine, tell your agent to delegate with `onlyRoute: "local"`. This setting controls where Minions sends the worker request. Claude Code or Codex still uses its configured host model and receives the worker reply. If every local worker is unavailable, the request returns `unavailable`. If the runtime no longer lists your saved model, load a tool-capable replacement and reconnect. For LM Studio, run `node bin/free-sidekick.mjs connect local --runtime lmstudio` from the checkout. Minions reuses the saved endpoint and verifies the replacement before saving it. On Windows, Qwen2.5-1.5B-Instruct read a file and returned its contents in a separate trial on each of the three runtimes. [Local tool-call results](docs/MANUAL.md#verified-local-tool-calls)

Use `--workspace` to register a project. For user-wide Codex registration, use `--scope user --host codex`. With neither `--workspace` nor `--scope`, `connect` only tests a worker. `install` (below) registers the project without testing a worker. Registration records the Node executable and the checkout location so desktop hosts can launch Minions with a different PATH. Rerun `install` if either path moves. When you re-register, leave out `--fallback` to keep the project's saved fallback choice; passing it replaces that choice. Saved credentials and model settings are reused across projects.

After the first verified delegation, check provider coverage on this machine and tell the user which additional providers they can connect. Offer private setup for the providers they choose.

### Report a problem from your agent

Ask “investigate what went wrong with Minions and draft a GitHub issue for my review.” The agent can collect local evidence with `free-sidekick feedback evidence <delegation-id>`, reproduce the problem with synthetic input, and propose a fix or a next diagnostic step. Review the destination, title and full body before approving publication. The agent can return a link to an existing issue if the problem is already tracked.

### More free workers on this laptop

The first successful delegation proves one route works. Ask your agent “show my provider coverage and help me add more free workers.” Run `free-sidekick providers coverage` locally after setup. It lists integrated direct providers, keyless OpenCode routes, missing credentials and private setup commands. The `access` field identifies trial and legacy keys separately, and `termsSource` links to provider terms when recorded. For credential setup, hosts can run the returned `localInvocation.command` with its `args` array from any directory. Replace an `<id>` argument with the account ID when requested and use an interactive terminal for private key entry. Keys saved on another laptop stay there. Groq and Cloudflare have independent accounts and quotas. Cerebras trial access can expire. A key alone cannot establish remaining allowance.

For each provider the user chooses, check current free terms and overage controls, guide private sign-in or key entry, and run a synthetic `probe <route-id>`. Report which model answered. The parent can delegate to eligible workers across providers. Its own Codex or Claude Code balance stays separate. Quotas measured in requests, credits and Cloudflare Neurons have no common monthly token total. Model discovery queries supported catalogs such as OpenRouter. Connecting a previously unsupported provider requires an integration and a verified route. For a new or changed provider, follow the [integration workflow](skills/free-sidekick/REFERENCE.md#provider-research-and-integration).

Free capacity depends on the provider account you connect. Examples checked December 8, 2026:

| Provider | Published limit | What it means for a handoff |
|---|---|---|
| [Groq](https://console.groq.com/docs/rate-limits) | GPT-OSS-120B lists 200,000 tokens and 1,000 requests per day, with per-minute limits too. | Across 30 days the daily token ceiling alone gives at most 6 million rate-limited tokens on this model. Other traffic in the organization uses the same allowance. |
| [OpenRouter](https://openrouter.ai/docs/api/reference/limits) | An account with no credit purchases normally gets 50 free-model requests per day. | Selecting another free model still draws on the account's daily request allowance. |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) | 10,000 Neurons per day across the account. | At 1,000 input and 250 output tokens per task, the listed rates imply about 684 GLM-4.7-Flash tasks or 204 GPT-OSS-120B tasks per day if the whole allowance goes to one model. These are estimates for that workload. |

Use the provider dashboard to check your remaining allowance before a large batch.

### Claude Code plugin

Run these commands inside Claude Code:

```text
/plugin marketplace add Seddik-Turki/minions
/plugin install free-sidekick@free-sidekick
```

If Claude Code cannot authenticate to GitHub, open it in a clean local Minions checkout and use `/plugin marketplace add .` for the first command. Then run the same plugin install command.

For a separate provider-key file, set `SIDEKICK_ENV_FILE` to its absolute path in the environment that launches Claude Code. The manual lists the supported key names and the keyless OpenCode option. [Provider setup](docs/MANUAL.md#keys)

### Project install for Codex or Claude Code

```sh
git clone --branch codex/launch-build-log-replay --single-branch https://github.com/Seddik-Turki/minions.git
cd minions
node bin/free-sidekick.mjs install --workspace "/path/to/your/project" --fallback FreeOnly
```

For a GitHub link ending in a full commit SHA, use `git clone --no-checkout https://github.com/Seddik-Turki/minions.git minions` in place of the branch clone. Run `git -C minions checkout --detach FULL_COMMIT_SHA`, substituting the SHA from the link. Confirm `git -C minions rev-parse HEAD` prints that SHA before running the install command from the checkout. Keep the checkout in its final location because both hosts launch the server from that path.

On Windows, pass the folder the same way, for example `--workspace "C:\Users\you\projects\my app"`. `install` only registers the project; it does not test a worker. With `FreeOnly`, Minions reports when its workers are unavailable. Choose a worker from the checkout before starting the host.

| Worker | How to connect |
| --- | --- |
| OpenCode | With an OpenCode CLI that lists `--standalone` in `opencode run --help`, run `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` to test its built-in free routes in order and register the project, without collecting a key. |
| OpenRouter | Run `node bin/free-sidekick.mjs keys login openrouter` and approve the browser request. Check the remaining daily requests with `node bin/free-sidekick.mjs account status openrouter`. |
| Ollama, LM Studio, llama.cpp | Run `node bin/free-sidekick.mjs local list --runtime <ollama\|lmstudio\|llamacpp>`, then `local use <model> --runtime <runtime>` with a model that supports tools. |
| Antigravity Personal Free | Sign in to the Antigravity CLI with your personal Free account, then run `node bin/free-sidekick.mjs account enable antigravity --personal-free --workspace "/path/to/your/project"`. |

For Groq, ask your coding agent to run `node bin/free-sidekick.mjs keys set groq` in an interactive terminal from the checkout. The command prints Groq's official key page. Enter the key at the private terminal prompt, then have the agent run `node bin/free-sidekick.mjs probe groq` and check the serving model and `verified: true`. If the project still needs registration, continue with the project setup above. [Provider setup and discovery](docs/MANUAL.md#keys)

## Check your Minions usage

Use `/sidekick-usage` in Claude Code or `$sidekick-usage` in Codex. From a Minions checkout, run `node bin/free-sidekick.mjs usage --since 7d --workspace "<project>"`. Reading the dashboard makes no model call.

To measure delegation on your own task, run the same prompt with the same host and model in two fresh sessions. Save the baseline transcript first and the Minions transcript second (Claude Code stream-json or Codex exec JSONL). From the checkout, compare them offline:

```sh
node bin/free-sidekick.mjs usage compare baseline.jsonl minions.jsonl --worker-history observations.ndjson
```

The command reads transcripts and worker history locally as UTF-8 or BOM-marked UTF-16 (little- or big-endian). If you already saved a paired summary, pass its JSON file as the single input. Run `node bin/free-sidekick.mjs usage history-path --workspace "<project>"` in the same environment as the Minions session to print the resolved history path. For raw transcripts, replace `observations.ndjson` in the example with the history file used by the Minions session. If that session set `SIDEKICK_MEMORY`, use its path. Otherwise look for `.sidekick/observations.ndjson` in the project where the task ran. The fallback is `.free-sidekick/observations.ndjson` in your home directory. A positive `baselineMinusMinionsCacheInclusivePercent` means delegation used fewer combined host and worker tokens. A negative value means it used more. A null percentage means usage was incomplete or the baseline was zero. A comparison rejects conflicting initial prompt digests. If either summary lacks the digest, the default output reports `initialUserTextMatch: null`. Add `--require-prompt-match` to require evidence that both initial user texts match before printing token differences. Check both answers against the same task requirements before interpreting the difference.

`baselineMinusMinionsHostCacheInclusiveTokens` gives the host-only difference when host counts are complete, even if worker usage is unknown. `baselineMinusMinionsHostCacheInclusivePercent` expresses it as a percentage of baseline host tokens. For a worked comparison, take the third late-evidence repeat in the Claude Code trace study. Direct inspection used 147,206 host tokens. Delegation used 140,772 host tokens, saving 6,434 at the host, but its worker consumed 6,986. The combined run used 147,758 tokens, or 552 more than direct inspection. Both answers passed strict grading. These totals include host cache usage. [Saved trace runs](bench/receipts/matched-direct-vs-minions-2026-11-29.json)

The panel shows completed delegations, retry attempts, reported worker tokens, OpenCode cost coverage, and bytes removed by output capture. The panel estimates how many tokens of captured text stayed out of the parent conversation. To measure a net token change, use `usage compare` with a comparable baseline run and include worker usage. To see measured comparisons with direct reads and searches, see the [benchmarks](BENCHMARK.md). To find a study in an installed copy, run `free-sidekick research search rounded ranking`. For headings, byte counts and digest-pinned read links, add `--view brief` (MCP `view=brief`). This omits the local path and fields already available through the link. For a smaller search response, set `--limit 1` through `--limit 20` (MCP query parameter `limit`). Continue with the returned cursor when you need more matches. The JSON gives the local benchmark path, total matching headings, and inclusive `line` and `endLine` for up to 20 results. Each match reports the UTF-8 byte length of its Markdown text in `bytes`, including its original line endings. Run `free-sidekick research read N` with the returned `line` to print just that section as Markdown. When passing the line to a worker on another checkout, also pass `--expected-sha256 HEX` with the match's `sha256`. The CLI checks the exact Markdown bytes before printing. Each range runs through the line before the next heading of any level, or to the end of the file. When the response includes `nextAfterLine`, pass that value as `--after-line N` with the same query to read the next page. Hosts connected through MCP can read `sidekick://research/search?q=rounded%20ranking` and append `&afterLine=N` to continue. Read a match’s `uri` through MCP or pass it directly to `free-sidekick research read "<section URI>"` to open the verified section and its replay code. The link includes the section digest so a worker opening it on another checkout gets an error if the text has changed. If the heading moved, use `free-sidekick research locate HEX` or the MCP resource `sidekick://research/locate/HEX` with the saved digest to find current links for every byte-identical section. An empty array means this checkout has no exact match.

To find sections that fit before opening them, use `research search worker --max-bytes 4096` or append `&maxBytes=4096` to the MCP search URI. The count and pagination include only matching sections within that body size. For a worker with a 4 KiB Markdown reply budget, pass `--max-bytes 4096` to `research read` to enforce it. Oversized reads exit with the required byte count on stderr and empty stdout. For MCP, append `&maxBytes=4096` to the digest-bearing link in a search result. The resource returns an error with the required size if the body exceeds the limit. In the 642,497-byte benchmark at `b9fc8c88`, 237 of 247 sections fit that budget. The median section was 2,605 bytes and the largest was 6,475 bytes. These sizes cover the section body alone. Allow additional space for search results and protocol framing. With js-tiktoken 1.0.21 and o200k_base, the 237 admitted sections ranged from 5 to 1,019 tokens (median 618), counting each complete Markdown body separately. Two sections above the byte cap also fit in 1,024 tokens. These observations apply to this benchmark revision and encoding.

## What the benchmarks show

The choice of baseline matters. Each of these early Claude Code comparisons used one run per approach.

| Task and comparison | Host tokens | Outcome |
| --- | --- | --- |
| Build log, native subagent / Minions | 169,836 / 48,091 | Both scored 3/3. |
| Timer bug, native subagent / Minions | 97,488 / 48,424 | Only the Minions fix preserved the helper. Its workers used another 2,776 tokens. |
| Timer bug, direct read / Minions | 71,985 / 48,424 | Both fixes preserved the helper. Minions used 33% fewer host tokens. |
| Build log, direct read / Minions in a separate comparison | 48,067 / 48,182 | The direct read scored 3/3 and Minions scored 2/3. |

Run `node demo/replay-retry-delay.mjs` from the checkout to check the saved timer proposals offline. The replay reports host and worker tokens through the first substantive answer in each run and lists the later native acknowledgement separately. It applies each one-line proposal to temporary copies of the fixtures, records the delay passed to the scheduler, and tests the conversion helper separately.

Later Claude Opus 5.5 comparisons on a 480-line log, a 5,000-line log and a three-file trace scored equally. Delegation used 135%, 34% and 1% more host tokens respectively. [Measurements](BENCHMARK.md) · [Build-log receipts](build-log-pilot.json) · [Retry receipts](retry-delay-pilot.json)

Across all 54 sessions, direct inspection, letting the host choose tools, and explicit delegation each passed strict answer and citation grading in 17 of 18 runs. Lenient grading accepted one additional direct answer. Across all three log fixtures, explicit delegation and direct inspection both passed strict grading in 16 matched pairs. Delegation used fewer combined host and worker tokens in 6 pairs and took longer in all 16. Summed across those pairs, delegation used 2,245,562 tokens versus 1,965,965 for direct inspection (14.2% more, including host cache reads and writes). Replay both the direct-inspection and host-chosen baselines offline with `node bin/free-sidekick.mjs demo --trace-study`. Add `--json` for the exact paired totals. [Inspect the 54-session receipt](bench/receipts/matched-direct-vs-minions-2026-11-29.json).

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
| Keep completed verdicts and retry missing IDs after a worker reply is cut short | [Worker recovery guide](skills/free-sidekick/WORKER-RECOVERY.md#carrying-release-findings-forward) |
| Inspect the implementation | [MCP server](server.mjs) · [Worker tools and routing](worker.mjs) |

From a source checkout, run `npm test` for the Node.js suite and `python -B -m unittest discover -s bench` for the Python benchmark tools. The Python tests build small fixtures locally and can run without downloading the research archives.

## License

All rights reserved. A license has yet to be selected.

## License

Minions is available under the [MIT License](LICENSE). Third-party code, datasets and fixtures retain their respective licenses.

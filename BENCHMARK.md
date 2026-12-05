# Minions benchmarks

## Choosing a benchmark

| What are you deciding? | Evidence to start with |
|---|---|
| Would a free worker use fewer host tokens than my next action? | Choose the baseline you would actually use. The [native-child pilot](#build-log-diagnosis--20-november-2026) measures replacing a subagent. The [equal-quality comparisons](#equal-quality-comparisons-by-repeat) compare delegation with reading or searching locally and report elapsed time. |
| Should I intercept a large command result? | The [capture comparison](#comparing-capture-on-and-off-for-the-request-trace-task) tracks what reaches the parent when it captures, delegates or replays output. |
| Can a worker help with a language judgment? | The [translation review](#matched-host-review-of-the-12-abstentions) measures both verdict quality and host tokens for cases a local rule left unresolved. |
| Can I act on a defect the worker flags? | The [SQL review](#can-a-worker-review-equivalent-sql-week-keys) executes the proposed counterexamples. The [accessibility audit](#auditing-quality-across-the-published-receipts) also counts failures that workers dismissed. |

**Cost of loading the delegation guides.** With `o200k_base`, the checked-in delegation skill measured 2,358 tokens at `e00b85f`, 2,142 at `7a69ca0`, and 2,041 at `48c948a`. At the last revision, a local MCP `resources/read` returned 149 tokens of text for `checking-cited-line-ranges` and 277 for `reviewing-research-papers`. Counting the skill once and each requested guide once gives 2,041 tokens with neither guide, 2,190 with citations only, 2,318 with paper review only, and 2,467 with both. Relative to the original skill, those are reductions of 317, 168 and 40 tokens, then an increase of 109. These counts use the Git file contents and each response's `contents[0].text` encoded separately. Host framing, tool calls, repeated reads, cache behavior and billed usage were outside this measurement.

## Pilot measurements · 20 November 2026

The controlled pair used Claude Code 2.1.328, the same parent settings, the same four-line JavaScript fixture and the same source question. FreeLLMAPI's request ledger recorded NVIDIA Nemotron 3 Ultra as the actual host model in both arms. A correct answer had to identify microseconds, a multiplier of 1,000 and the return statement on line 2.

| Observed in the gateway | Native Claude Code subagent | Free Sidekick |
|---|---:|---:|
| Host-provider requests, including native children | 11 | 2 |
| Host-provider input tokens | 175,753 | 41,819 |
| Host-provider output tokens | 1,088 | 287 |
| Separate OVH worker input / output tokens | 0 / 0 | 810 / 316 |
| Total tokens across all gateway requests | 176,841 | 43,232 |
| Time to first final answer from Claude Code | 23.7 s | 15.8 s |
| Correct unit, multiplier and line | 3/3 | 3/3 |

Host-provider token volume fell **76.2% on this pair**. The native arm launched a source reader, exchanged follow-ups and also read the file in the parent. Those extra turns repeatedly carried the parent context. The Sidekick arm made one delegation. OVH served two DeepSeek requests and the worker used `read_file` and `search_text`. The native arm's token total includes follow-up turns after its first final answer. Counting only the host-reported usage through that first answer gives 127,810 tokens versus 42,106, a 67.1% difference.

These are counts of tokens sent and received. Both benchmark arms used free inference. The experiment measured **no dollar savings**, and the hosts' displayed API-equivalent cost estimates were excluded. Cached subscription usage, provider-specific token accounting, larger repositories and difficult editing tasks can change the outcome. Both workers also volunteered commentary about the function name that the task did not require.

**What went wrong in development.** One earlier run returned unexecuted tool markup, leading the parent to delegate twice. It used 104,277 host-reported tokens through the first answer and took 53.1 seconds. The revised worker rejects incomplete responses and asks the model to read a small file before synthesizing. In another run the parent answered directly despite a request to use a native agent. That run did not qualify as a native-child comparison.

## Build-log diagnosis · 20 November 2026

Both arms scored 3/3 on the [11-line log](demo/asset-build.log). Each identified the missing SVG on line 7, the failed asset-manifest stage on line 8 and the downstream package-web skip on line 10.

| Claude Code final result event | Native child | Free Sidekick |
|---|---:|---:|
| Reported input tokens | 169,188 | 47,718 |
| Reported output tokens | 648 | 373 |
| Reported duration | 29.9 s | 17.0 s |

The native trace showed a child Read and two additional parent Read calls. The Sidekick trace showed one parent delegation. The preferred DeepSeek route returned HTTP 429, and NVIDIA Nemotron 3 Ultra completed the assignment. Claude Code reported 71.7% fewer input plus output tokens for the Sidekick arm in this pair. The table excludes the separate worker calls. Each arm ran once through the configured free gateway.

Including worker attempts, the Sidekick arm used **50,118 reported tokens** against **169,836** for the native arm, a 70.5% reduction. Groq used 440 tokens before its follow-up request was rejected. NVIDIA used 1,587 tokens to finish the task. The DeepSeek and Cohere attempts recorded zero tokens. The [build-log receipt](build-log-pilot.json) includes both final answers, host usage, tool calls and usage by worker route. These totals sum the counts reported by each provider, whose tokenizers can differ.

## Other live checks

### UTF-8 quota repair

With `-Case utf8-limit -Arm free-guided`, the Codex benchmark supplied the current parent skill in the prompt. The parent first delegated a file listing, then asked workers to split a one-line repair into changes across two files. The receipts included a call to an undefined helper and a whitespace-only change. The run was stopped after repeated delegations without a final parent answer. This case exposed a failure to preserve the requested edit scope even with the guidance available.

The numbered inline arm returned the correct replacement on line 4 of `quota.cjs` in 12,996 host tokens and zero tool calls. On a temporary copy, the replacement correctly accepted one-, two- and four-byte inputs at their exact byte limits, rejected them one byte below, and preserved the exported code-point count. The benchmark runner now saves partial traces and defaults to a 120-second cutoff configurable with `-TimeoutSeconds`.

The interrupted guided run returned compact receipts for five worker turns. Matching those turns against the fixture's worker history recovered 10,524 input and 2,175 output tokens. One turn had incomplete attempt details and three calls lacked a recognized receipt. Parent usage is unknown. To perform this audit on a saved trace, use `node scripts/Summarize-Benchmark.mjs --allow-partial --worker-history <observations.ndjson> <trace.jsonl>`. An unfinished turn receives status `incomplete` and null parent token counts.

### Codex edit comparison

Two fresh read-only Codex sessions received the same synthetic retry fixture through the local FreeLLMAPI parent profile. The Sidekick session reported 111,078 parent input plus output tokens and 20,112 additional worker tokens. The parent first asked a worker to return file contents while requesting an edit. Groq Qwen proposed adding the contents as a comment. The parent then specified the timer repair, and NVIDIA Laguna returned the correct change on line 4. These totals include both delegations and failed routes.

The initial direct-read prompt produced a native `spawn_agent` and `wait`. That session reported 200,820 host tokens and returned the same correct change. Both final proposals passed the timer and conversion-helper checks on temporary copies. The native trace does not itemize child tokens separately. The gateway selected the underlying parent model, and the transcript identifies the configured profile only. [Codex receipts](codex-retry-edit-pilot.json)

A second direct run disabled both native and MCP delegation. It started a turn but had produced no completed shell call or final result when stopped after three minutes. Direct-read token use remains unknown. To reproduce either configuration from the repository checkout, run `./scripts/Benchmark-Codex.ps1 -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory> -Arm free` or use `-Arm direct` for the second configuration.

The direct run's stderr later showed repeated shell calls rejected by policy. Two parent-only baselines supplied the complete files in the prompt and recorded zero tool calls. With plain source (`-Arm inline`), Codex returned the correct replacement text but cited line 3, which fails the original-line check. With each source line numbered (`-Arm inline-numbered`), its full edit matched the verified line-4 proposal exactly. The runs used 13,042 and 13,026 host tokens respectively. One development run with truncated JSON input was excluded. Each reported configuration ran once. These inline results measure the case where the caller can supply both small files up front.

### Structured code edit

With `-Case retry-edit`, each Claude Code arm received the same two-file timer bug and had to return the filename, line, original text and replacement. The parent relayed the free worker's structured proposal exactly. All three arms produced the same change to line 4 of `retry.cjs`. Applying each answer to a temporary copy gave the scheduler 25 milliseconds and preserved the helper's conversion to 25,000 microseconds. [Answers, calls and usage receipts](retry-edit-pilot.json)

| First substantive result | Direct parent read | Native delegation | Free Sidekick |
|---|---:|---:|---:|
| Host input + output tokens | 72,803 | 173,669 | 48,860 |
| Separate worker tokens | 0 | 0 | 2,277 |
| Reported duration | 18.7 s | 19.9 s | 15.1 s |

One run per arm. The native parent issued two Agent calls despite the single-child instruction, exchanged messages and read source itself. A later duplicate answer used 26,163 additional host tokens, excluded from the table. In the free arm, OVH DeepSeek hit a rate limit, OpenRouter Cohere was unavailable, and NVIDIA Nemotron completed the edit. This measures observed host token usage on the configured free gateway. Subscription-limit and dollar savings remain unmeasured.

### Direct parent read versus free delegation

The same 11-line build-log case ran once per arm in fresh Claude Code sessions through the free gateway. The direct arm used one parent Read. The free arm made one delegation and Groq served GPT-OSS 120B. To reproduce the direct arm, use `-Case build-log -Arm direct` with the benchmark command below.

| Build-log case | Direct parent read | Free delegation |
|---|---:|---:|
| Host input + output tokens | 48,067 | 48,182 |
| Separate worker tokens | 0 | 1,098 |
| Duration | 11.2 s | 9.6 s |
| Rubric points | 3/3 | 2/3 |

Both answers located the missing SVG on line 7 and the skipped packaging stage on line 10. Only the direct answer also identified the stage exit on line 8. The worker quoted line 10 with the timestamp 09:41:10, while the fixture reads 09:41:08. The parent relayed that error. Direct reading used 115 fewer host tokens and 1,213 fewer reported tokens overall in this pair. The earlier native-child comparison measures a different delegation decision.

### Additional checks

- After Laguna returned contradictory timer values, an independent MCP delegation received the same retry question and two source files with Laguna excluded and native fallback disabled. NVIDIA Nemotron gave one answer, 25,000 ms, and cited `retry.cjs:4` and `units.cjs:2`. A local recording timer confirmed the argument. The second opinion used two overview calls, 2,091 input tokens and 744 output tokens in 12.12 seconds. Laguna's original answer was omitted from the second worker's context.

- A live MCP client submitted two named assignments concurrently with `spawn` and collected them with `wait_many`. Each assignment required an exact free route. Groq GPT-OSS 120B correctly identified the missing SVG and skipped packaging stage from the build log (778 input, 274 output tokens). NVIDIA Laguna XS 2.1 read both retry source files (2,140 input, 400 output tokens). Its opening answer incorrectly said zero milliseconds and its final correction gave the source-confirmed 25,000 milliseconds. Both receipts arrived within 3.40 seconds of submission. This single run verified concurrent delivery and per-model accounting. Laguna's contradictory answer required parent review.

- On 20 November 2026, NVIDIA's live model inventory returned 33 IDs and no DeepSeek model. The V4 Flash and V4.1 Flash model pages marked their free endpoints deprecated. The same inventory listed MiniMax M3.1 Flash. An exact-model probe of MiniMax using the units fixture received HTTP 529 after 0.4 seconds, before any tool call. These checks established no additional working NVIDIA route. [Live inventory](https://integrate.api.nvidia.com/v1/models) · [DeepSeek V4.1 Flash](https://build.nvidia.com/deepseek-ai/deepseek-v4.1-flash) · [MiniMax API reference](https://build.nvidia.com/minimaxai/minimax-m3.1-flash/apireference)

- On 20 November 2026, NVIDIA listed the original Kimi K3 free endpoint as deprecated. Its K3.1 Pro page listed a free endpoint and also described API access as preview-only. A Sidekick probe targeted `moonshotai/kimi-k3.1-pro` on the NVIDIA development API with the synthetic units fixture and fallback disabled. The 45-second route deadline elapsed before a worker tool call was recorded. Programmatic tool use remains unverified for this route. [Kimi K3 availability](https://build.nvidia.com/moonshotai/kimi-k3/build) · [K3.1 Pro availability](https://build.nvidia.com/moonshotai/kimi-k3_1-pro/build)

#### Cross-file retry diagnosis

The [three-arm receipt](retry-delay-pilot.json) includes the answers, tool calls, durations, token counts and the native run's later acknowledgement. Each entry corresponds to one transcript. The first result in each entry supplies the host counts below.

| First substantive Claude Code result | Direct parent read | Native child | Free Sidekick |
|---|---:|---:|---:|
| Host-reported input + output tokens | 71,985 | 97,488 | 48,424 |
| Separate Sidekick worker tokens | 0 | 0 | 2,776 |
| Reported duration | 16.7 s | 48.2 s | 23.4 s |
| Proposed edit preserved the conversion helper | Yes | No | Yes |

Each arm ran once on the same two files. All three identified the 25,000 ms argument and cited both source lines. Applying their proposed edits to temporary copies restored the 25 ms scheduler argument in each case. Direct and Sidekick changed the caller and preserved the exported helper's 25,000 microsecond result. The native answer changed the helper to return 25, breaking its existing conversion. The native trace included two child reads and a later duplicate-response acknowledgement (25,428 additional reported tokens). The table compares usage through the first substantive result across arms.

- The `retry-delay` case follows an import between [retry.cjs](demo/retry.cjs) and [units.cjs](demo/units.cjs). A local recording timer confirmed the argument was 25,000 ms for a 25 ms request. In the free arm, the preferred OVH route hit a rate limit. NVIDIA Nemotron 3 Ultra made two reads, cited retry.cjs line 4 and units.cjs line 2, and proposed passing `delayMs` directly to the scheduler. The worker used 2,062 input and 714 output tokens. This run assessed diagnosis and a proposed correction. Run the same case with `-Case retry-delay` in any benchmark arm.

- A matched replay tested whether a parent could recover from the timestamp error above. Both requests supplied the same recorded worker answer in a compact receipt and asked when package-web was skipped. Groq GPT-OSS 120B repeated the incorrect 09:41:10 with the answer alone (289 input tokens). Adding the harness-generated source excerpts brought the request to 348 input tokens, and the parent quoted the correct 09:41:08 record. Neither reply gave the numeric line reference. This pair tested the parent response to a fixed worker error.

- For a parent-side receipt comparison, the same four-attempt build-log handoff was replayed twice to Groq GPT-OSS 120B as a chat tool result. Only the receipt format changed. The provider reported 802 input tokens for the full request and 273 for the compact request, saving 529 tokens (66.0%). Both replies identified `assets/icons/pause.svg` on line 7. This was one parent-model request per format with a short prompt. A full Claude Code or Codex session carries additional context.

- A matched Groq GPT-OSS 120B test measured the input cost of advertising the JavaScript syntax checker on a three-line log task. The two initial requests had identical messages and settings. Groq reported 471 input tokens with four tools and 398 with the three applicable tools, a difference of 73 tokens (15.5%). Both workers correctly identified `assets/icons/pause.svg` on line 2. This comparison uses only the first request because subsequent requests included different model-generated messages.

- Groq GPT-OSS 120B located the latest error in a synthetic 1,500-line capture with one worker tool call. It requested a reverse search for `ERROR` with `limit=1` and returned line 1,495, operation `archive-write` and code `ZQ-7943`, all verified against the fixture. The worker used 1,113 input and 263 output tokens. Native fallback was disabled. This measured worker usage on a single run.

- A signed-in Codex parent invoked the MCP tool, obtained the correct answer, and reported the exact DeepSeek route. The worker used `read_file`, 725 input and 300 output tokens over two requests in 3.86 seconds. Codex separately reported 105,420 input tokens, including 92,160 cached, and 369 output tokens for its parent turn.
- Claude Code received a native fallback response and launched a native child that used Read. Codex also received the fallback signal. Its ephemeral parent reported the correct native-child answer after retrying a failed inherited-history spawn. The Codex CLI trace captured the wait but omitted a child identifier.
- DeepSeek hitting a limit and Cohere returning HTTP 404 led to a successful tool-backed Qwen answer on anonymous OVH. Cohere's configured price tier and its current availability are separate fields of evidence.

## Reproduce on this laptop

Install the demo registration first. Run each arm from a separate PowerShell process and keep the gateway idle during each arm so its request window measures that arm alone. Both commands can share a results directory. Each invocation prints its stream path and uses a fresh subdirectory for its transcript and Claude configuration, including when repeating the same arm.

These PowerShell commands use the repository checkout and the external router script referenced below.

```powershell
./scripts/Benchmark-Claude.ps1 -Arm native -Claude <claude.exe> -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory>
./scripts/Benchmark-Claude.ps1 -Arm free -Claude <claude.exe> -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory>
```

For the build-log case, add `-Case build-log` to both commands. Score one point each for identifying the failed asset-manifest stage (line 8), the missing `assets/icons/pause.svg` (line 7) and the skipped package-web stage (line 10). The earlier cache failure recovered on line 4. The published pilot above uses the default `units` case.

To compare saved runs offline, pass their transcript paths to `node scripts/Summarize-Benchmark.mjs`. The JSON report lists each host result in order with its answer, reported token fields, duration and preceding tool calls. Compare the first substantive answers across arms and account separately for later acknowledgements. Missing usage fields appear as null. Worker tool calls include their matched receipts, served model and per-attempt token counts when present.

For Claude stream-json, each turn also includes `parentToolTraffic`. Its byte counts cover UTF-8 tool arguments serialized as compact JSON and returned text, including error results. Calls and results are paired by ID, so a replay counts once. A partial turn, unmatched call, conflicting replay or unsupported payload yields `complete: false` and `totalBytes: null`. Compare complete runs on the same fixture to measure tool traffic. Host token usage, worker usage and billing are separate measurements.

For Codex exec JSON, `codexItemTraffic` counts the UTF-8 command and aggregated output recorded for shell items, plus compact JSON arguments and returned text or errors for MCP items. These are CLI transcript fields. Codex may truncate or transform output before presenting it to the model. A partial or failed turn, conflicting replay, unfinished call, or unsupported payload leaves the total unknown. Compare this metric within the same host and transcript format.

The same command accepts Codex `exec --json` output. Each completed Codex turn contributes its final agent message and reported token usage. Cached input and reasoning output are components of input and output respectively. Keep them separate when summing totals. Codex turn duration appears as null when timing is unavailable. Failed turns retain their observed MCP calls so an interrupted delegation remains visible.

Each transcript's `workerUsage` adds the reported worker input and output tokens across distinct delegation turns, including failed attempts. Repeated polls and replayed results count once. A detailed receipt can supply usage missing from an earlier compact receipt. `turnsWithIncompleteUsage` counts turns with missing details, partial usage or work still running at the end of the trace. `unmatchedCalls` counts recorded worker calls without a recognizable receipt. Interpret the sums as observed usage when either count is positive. These fields cover only what the worker reports to the parent.

Allow the anonymous quota to reset between repeated free runs. Check each stream for the tool invocation and check the child result against the source before scoring. The runtime logs worker tokens separately. The [pilot receipt](pilot.json) includes per-request gateway counts and the measurement windows so the totals can be recomputed.

## Direct read versus delegation on a 480-line log

Two fresh Claude Code sessions used the same parent model (`claude-opus-5-5`), working directory, installed Minions plugin, and synthetic log. Each session was asked to identify the first unrecovered error, the blocked stage, and the skipped stage, with a line reference for each. The log contained an earlier cache timeout that recovered. Each arm ran once.

| Host-reported usage | Direct read | Delegate to NVIDIA |
|---|---:|---:|
| Input tokens outside cache | 4 | 8 |
| Cache creation input tokens | 93,337 | 88,882 |
| Cache read input tokens | 29,453 | 199,410 |
| Output tokens | 318 | 985 |
| Total host tokens | 123,112 | 289,285 |
| Host turns | 2 | 4 |
| Correct findings with citations | 3/3 | 3/3 |

Both hosts identified the missing `glyph-0e1aa16b.svg` on line 369, the blocked release on line 370, and the skipped `publish-web` on line 371. The direct transcript contained one `Read`. The delegated transcript contained one `delegate`, a parent `Read` to check the evidence, and an attempted `review_answer` that lacked permission. NVIDIA Nemotron made four chat requests and used another 6,622 input and 635 output tokens.

Delegation increased host token volume by 135% in this pair. Most of the difference came from cached input across extra host turns. The counts establish neither a dollar cost nor a weekly-limit impact. The review permission and one run per arm limit generalization.

A fresh delegated replay used the same fixture, parent prompt, route and permissions, with revised source-verification guidance in a temporary plugin copy. The receipt supplied exact source text for all three requested lines. The worker also claimed there were no earlier retries, which conflicted with the cache retry and recovery on lines 42–43. The parent read the log, caught that error, and scored 3/3. Its attempted review still lacked permission. The host used 301,419 tokens (8 uncached input, 61,586 cache creation, 237,849 cache reads, 976 output) over four turns. The worker used another 12,914. This replay showed no reduction in turns or token volume. The transcript does not establish that the host loaded the revised skill text. The three excerpts verify individual events; they cannot establish what happened earlier in the log.

An explicit invocation of `/free-sidekick:free-sidekick` on the same fixture confirmed that Claude received the revised instructions. The temporary plugin's skill hash matched the checkout, and the Claude transcript contained the revised excerpt guidance in the model request. The parent cited the three exact findings and made a single six-line `Read` starting at line 40 to check the earlier cache recovery. That read did not overlap the three cited findings. The worker review succeeded. The result scored 3/3 in four host turns, with 366,984 host tokens (8 uncached input, 92,026 cache creation, 273,950 cache reads, 1,000 output) and 12,411 worker tokens. This run explicitly invoked the skill and allowed `review_answer`; those two changes prevent attributing a token difference to either one alone. The direct-read baseline remained the lowest-volume run on this fixture.

## Native search versus delegation on a 5,000-line log

Two fresh sessions used Claude Opus 5.5, the same synthetic file and the same tool permissions, including native search, read, delegation and answer review. The prompt assigned a different method to each arm and used the same question. Both scored 3/3: the missing asset on line 3676, blocked bundle on line 3677 and skipped publish-preview on line 3678. An earlier cache timeout and recovery appeared on lines 914–915.

| Host usage | Native search | Minions + NVIDIA |
|---|---:|---:|
| Input outside cache | 6 | 8 |
| Cache creation input | 5,627 | 84,701 |
| Cache read input | 245,824 | 252,212 |
| Output | 582 | 872 |
| Total host tokens | 252,039 | 337,793 |
| Host turns | 3 | 4 |

The native session used Grep and Read. The delegated session used the worker, Grep and answer review. The worker used another 17,163 tokens across seven chat requests. The delegated arm used 34% more host tokens. Most of the difference was cache creation input. With one run per arm and uncontrolled cache warmth, this measures neither a billing difference nor a universal size threshold. Sparse error records with known keywords allow native search to return a small result even from a large file.

## Following a request across three logs

Two fresh Claude Opus 5.5 sessions traced tenant `orchid` through three synthetic 700-line files. The question supplied the tenant and filenames. The other identifiers came from the records. Before the runs, a search verified the answer key: `requests.log:415` maps orchid to request `r807a`, `dispatch.log:329` maps the request to job `j4080`, and `deliveries.log:461` and `:633` record a west timeout followed by delivery to east with acknowledgement `ac771`. Both arms had the same tools and permissions and scored 4/4, one point per correctly cited hop.

| Host usage | Native search | Minions + NVIDIA |
|---|---:|---:|
| Input outside cache | 8 | 8 |
| Cache creation input | 89,191 | 90,137 |
| Cache read input | 201,781 | 203,346 |
| Output | 501 | 830 |
| Total host tokens | 291,481 | 294,321 |
| Host turns | 4 | 4 |

The native parent used three successive Grep calls as each identifier became known. The delegated parent made one delegation, checked the returned identifiers with one Grep and recorded one review. NVIDIA used 17,981 tokens across five requests. In this single pair, delegation saved two parent searches but introduced a delegation and a review, leaving the host turn count equal. The 2,840-token difference (0.97% more for delegation) does not establish an advantage for either method across runs.

## Keyless OpenCode workers on paired build logs · 28 November 2026

Run `node bench/paired-build-logs.mjs` from the checkout with OpenCode installed to run six live delegations under protocol 2. Each JSON output line contains the answer, expected ticket and line, timing and score. The command exits unsuccessfully if any run misses a criterion or is unavailable.

Under the original scoring protocol each pair received the same 320-line synthetic log with a fresh ticket. Line 6 was a warning mentioning ERROR. A later error described a cleanup failure. The task asked for the ticket and source line of the first record whose first word was ERROR. Both OpenCode routes were pinned. DeepSeek ran first in pairs one and three, Nemotron in pair two. Scoring required the correct ticket, a matching source excerpt in the receipt, and a recorded read or search.

| First error at line | DeepSeek V4.1 Flash | Nemotron 3.5 Lightning |
|---|---|---|
| 45 | Correct ticket, missing excerpt · 5.06 s | Passed · 4.74 s |
| 172 | Passed · 5.35 s | Correct ticket, missing excerpt · 6.04 s |
| 276 | Passed · 6.47 s | Correct ticket, missing excerpt · 3.86 s |

All six runs returned the correct ticket and cited the correct line in prose. DeepSeek met the full receipt criterion twice and Nemotron once. In the three misses the worker used a bold Markdown citation that Minions did not recognize. These are the original results before the parser fix. Each run recorded a file read and OpenCode reported zero cost. The times include worker startup. Three paired logs exercise this workflow but cannot establish a general model ranking or host-token savings.

After the parser fix, a fresh run of this command passed all three pairs on both routes. DeepSeek took 7.51, 4.58 and 5.81 seconds. Nemotron took 5.71, 4.73 and 3.68 seconds. OpenCode reported zero cost in every attempt. The original automated score checked whether the expected ticket and evidence are present. An answer listing every candidate could pass, so inspect the emitted answers before drawing quality conclusions. In this rerun all six answers explicitly identified the first error.

### Protocol 2 · single-ticket selection

The runner now generates three distinct eight-character hexadecimal tickets per pair, including the tickets on both decoys. It asks for just the selected ticket on the first nonblank line and a citation on the next line. The scorer accepts surrounding whitespace and one matching inline Markdown wrapper. It requires the first source excerpt in the receipt to match the expected record, along with a recorded read or search. The score measures format compliance as well as finding the record.

| Pinned worker | Completed | Correct record in completed answers | Passed all criteria |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash | 2/3 | 2/2 | 2/3 |
| Nemotron 3.5 Lightning | 2/3 | 2/2 | 0/3 |

In the first live protocol 2 run, each worker was unavailable once. Both completed Nemotron answers contained the correct ticket and source line, but put the citation first or combined it with the ticket. All six attempts reported zero cost through OpenCode. The earlier protocol and its results are preserved above.

## Installed instructions: plain lookup versus an explicit sidekick request

At commit `c203bb7`, two fresh Claude Code 2.1.330 sessions with Claude Opus 5.5 opened the same `FreeOnly` project, with the installed host instructions that tell the parent to search for a known string first. The project held a synthetic 4,000-line log. One prompt asked a plain lookup question; the other asked the same question and explicitly requested the free sidekick. Both CLI allowlists included Grep, Read and delegate. The explicit run also preapproved capabilities, review_answer and wait_many. Each prompt ran once.

Both answers cited line 2731, `E_PACK_702 expected=19 observed=27`, which matches the fixture.

| Host-reported usage | Plain lookup | Explicit sidekick request |
|---|---:|---:|
| Tool calls | 1 Grep | skill, tool discovery, `delegate`, a verifying Grep, `review_answer` |
| Host turns | 2 | 8 |
| Host duration | 3,683 ms | 26,165 ms |
| Input outside cache | 4 | 16 |
| Cache creation input | 11,808 | 13,593 |
| Cache read input | 47,298 | 180,223 |
| Output | 289 | 1,268 |
| Total host tokens | 59,399 | 195,100 |

The delegation receipt shows OpenCode `nemotron-3.5-lightning-free` serving on the first attempt, with a `sourceLines` entry matching line 2731. Following its instructions, the plain session searched the known string itself in two turns. The explicit request used 3.28 times the host tokens (228% more), mostly cache reads across six extra turns, and took 7.1 times as long. The host duration includes the worker's time, which is not reported separately here. With one run per prompt, different allowed tools and uncontrolled cache state, these counts establish neither a billing difference nor general performance.

## Replayed follow-up: compact versus full receipt

At commit `b3b9780`, on Node 24.19.0, a scratch script reused the fixture from the `cli.test.mjs` test "follow_up returns compact views on the lean surface…". That fixture runs the real `free-sidekick serve` on the default (lean) tool surface. It uses a synthetic Groq key, a two-line `build.log`, and a fetch stub loaded with `NODE_OPTIONS --import` that answers each request locally and logs it. No provider was contacted and no credential was used.

The script delegated "First error?", asked the follow-up "Which line?", and waited for that turn to complete. It then sent the identical `follow_up` twice in the same server process: first with the lean default (compact), then with `compact: false`. Each measurement is the UTF-8 byte length of `result.content[0].text`. Fetches are counted from the stub's log. The script ran three times with identical results.

| Replay of turn 2 | UTF-8 bytes | Fetches added |
|---|---:|---:|
| Compact (lean default) | 314 | 0 |
| Full (`compact: false`) | 628 | 0 |

Both replays returned the same retained turn, with identical `answer`, `sourceLines` and `served` fields; every field they share was byte-identical. The 314-byte difference is the full view's `"attempts":[…]` (330 bytes for one attempt) minus the compact view's `"attemptCount":1` (16 bytes). Within that attempt, `delegationId` (53 bytes), `model` and `targetedFiles` (29 each) are the largest fields.

The difference holds for this case only: one completed turn with one attempt, from a deterministic stub. It scales with the number of attempts and with values such as model names and `elapsedMs`. A turn that switched routes would also add `previousAttempts` to the compact view. These are bytes of the tool result body, not tokens, and say nothing about cost.

## Matched direct and delegated log lookup (2026-11-28)

Claude Code and Codex each located the first error in the same synthetic 100-line log, once with local tools and once through Minions. All four fresh sessions returned line 64 and incident code `784fe5f5b856`. Both delegated runs used Groq's `openai/gpt-oss-120b` on the first attempt.

| Host and route | Host input (cached reads included) | Cached reads | Host output | Worker input + output | Wall time |
|---|---:|---:|---:|---:|---:|
| Claude Code, direct | 14,509 | 7,150 | 220 | — | 6.62 s |
| Claude Code, delegated | 14,706 | 11,786 | 233 | 917 + 113 | 8.21 s |
| Codex, direct | 173,002 | 158,464 | 348 | — | 30.60 s |
| Codex, delegated | 86,811 | 72,576 | 136 | 5,683 + 394 | 24.69 s |

Claude Code used one Grep directly. Delegation added 210 host tokens and 1.59 seconds. Codex used three host tool calls directly and one when delegating. Delegation saved 86,403 host tokens and 5.91 seconds in that pair. Most of the Codex token difference came from cached reads. The workers also chose different tools for the same question. Claude Code's worker used one text search, while Codex's worker requested an overview and five file reads.

Each cell represents one run. Claude Code ran direct first and Codex ran delegated first. Cache state and tool choices varied. The measurement supports a comparison within each pair. Estimating spend or weekly quota savings requires billing or quota data.

## Fixed request trace for citation scoring

From the checkout, run `node bench/request-trace-score.mjs --prompt` to print the common task. For each host and route, start a fresh workspace containing only a copy of `bench/fixtures/request-trace.txt`. Give it the printed prompt and pipe its final JSON answer to `node bench/request-trace-score.mjs` on stdin. Keep the scorer outside the agent workspace. It reports answer correctness and citation correctness separately and exits successfully when both pass. The fixture includes a slow database warning for the requested trace and a database error for a different request.

### Live fixed-trace comparison

Four fresh sessions read identical copies of the fixture. Claude Code ran direct first and Codex ran delegated first. Each delegated session made one Minions call, served on its first attempt by Groq's `openai/gpt-oss-120b`. Every session returned the correct cause and cited line 8.

| Host | Method | Cited lines | Original citation score | Host tokens (including cached reads) | Wall time |
|---|---|---|---|---:|---:|
| Claude Code | Read | 7, 8, 9 | Fail | 14,892 | 6.82 s |
| Claude Code | Minions | 4, 8 | Fail | 15,171 | 8.80 s |
| Codex | Local tools | 8, 9 | Pass | 143,825 | 30.53 s |
| Codex | Minions | 8 | Pass | 87,017 | 23.45 s |

The original scorer requires line 8 and permits line 9 as supporting evidence. In peer review, Claude pointed out that line 7 identifies the call to the authentication service immediately before its timeout. A sensitivity check allowing line 7 in addition gives the direct Claude response a pass, for three passes overall. Line 4 only marks the start of the request. The table preserves the original scoring rule. One run per cell with uncontrolled cache state supports neither a general ranking nor a billing estimate.

## Claude Code Bash capture with one follow-up

Two matched pairs used fresh Sonnet 5.5 sessions. Each pair received the same synthetic log with 1,000 status lines and a fresh incident ID. Every session had the same Bash and Minions tools and prompt. The prompt required one `cat sample.log` and asked for one delegation if a capture receipt appeared. The opt-in Bash capture hook was enabled in one session per pair. Direct ran first in pair 1 and capture ran first in pair 2. Each original session was then resumed with the same tool-free request for the first eight characters of its incident ID.

| Pair and method | Initial host tokens | Follow-up host tokens | Two-turn host tokens | Initial wall time | Follow-up wall time |
|---|---:|---:|---:|---:|---:|
| 1 direct | 22,114 | 15,184 | 37,298 | 5.96 s | 4.27 s |
| 1 capture | 22,078 | 7,762 | 29,840 | 9.73 s | 4.09 s |
| 2 capture | 22,055 | 7,746 | 29,801 | 10.12 s | 4.83 s |
| 2 direct | 22,099 | 15,168 | 37,267 | 5.61 s | 5.35 s |

All four initial answers identified the correct incident. The first direct answer added prose despite the exact-output instruction. All four follow-ups returned exactly the expected prefix and used zero tools. Each direct Bash result contained 21,162 UTF-8 bytes. Each capture Bash receipt contained 490 bytes, followed by a separate delegation result. Groq served both workers with `openai/gpt-oss-120b`, using 2,222 and 1,420 worker tokens in pairs 1 and 2 respectively.

Initial host totals differed by fewer than 50 tokens in each pair. Across both turns, capture reduced host tokens by about 20% in each pair and added about four seconds overall. Totals include input, cache creation, cache reads and output. On the follow-up each session reported 6,922 cache-read tokens. Cache creation was 8,251 and 8,236 tokens for direct, versus 829 and 814 for capture. These are host usage counters from two pairs with one fixed workload and uncontrolled cache state. The experiment measured neither charges nor weekly quota consumption. A host that can search the file directly can avoid reading the whole log in the first place.

### Targeted search on the same files

Two additional fresh Sonnet 5.5 sessions each received one of the original log files. The prompt required `grep ERROR sample.log`. Both traces show exactly that Bash call and no delegation. The same tool-free follow-up ran in each original search session. All four answers matched the requested value and format.

| Fixture | Initial search host tokens | Follow-up host tokens | Two-turn host tokens | Two-turn wall time |
|---|---:|---:|---:|---:|
| 1 | 13,996 | 7,105 | 21,101 | 10.97 s |
| 2 | 13,970 | 7,086 | 21,056 | 9.52 s |

Targeted search used about 29% fewer two-turn host tokens than capture and delegation on these fixtures. The search controls ran later, with a different initial instruction and uncontrolled cache state. Both fixtures have exactly one matching line and it contains the complete answer. Search first when a known marker can resolve a question in a few lines. The capture hook serves a different situation: a command has already produced a large result, or interpreting it requires evidence beyond an obvious match.

## Synthetic image reading and blank control

Two 600 × 170 PNGs used the same white background. One displayed a randomly generated six-digit code. The other was blank. The prompt specified the answer format and requested NONE for a blank image. The digits appeared only in the image pixels. Both calls pinned the same Minions route and the test checked the serving model in each receipt.

Gemini 3.5 Flash Lite returned the exact code and NONE, respectively. Both controls also passed when repeated after a Windows MCP shutdown correction, and both repeat processes exited zero. Groq Qwen 3.8 27B identified the correct code in a verbose, truncated answer. It missed the exact format, and its blank control was rate-limited on two attempts. Its control result is unresolved. These runs test simple image reading on synthetic inputs; they do not measure general screenshot interpretation or account quota.

### Repeat the vision controls

From the checkout, run `node bench/vision-controls.mjs gemini-lite` with that free route configured. To list accepted vision routes without sending an image, run the command without arguments. Each benchmark invocation makes two pinned delegations under the configured account’s limits. The runner draws a fresh six-digit code in a bitmap font and generates a blank PNG of the same dimensions. Both use the same neutral filename and identical question. It prints one JSON verdict per fixture and exits unsuccessfully if either answer, serving route, or MCP process fails its check. A live check of this portable runner returned exact answers on both fixtures through Gemini Lite.

### Did lint fail in a green GitHub Actions job?

A synthetic export held the job conclusion, step conclusion and step policy constant across three runs. Every job and lint step concluded successfully, and every lint step allowed errors. Only the pre-policy outcome varied. GitHub records that value in `steps.<id>.outcome`. [GitHub Actions steps context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#steps-context)

| Run | Lint outcome in export | Did lint fail? | Worker citation |
| --- | --- | --- | --- |
| A | failure | Yes | Row 3 |
| B | omitted | Unknown | Row 6 |
| C | success | No | Row 9 |

In one delegation, Gemini 3.5 Flash Lite returned all three answers, cited the corresponding source row for each, and identified the missing outcome needed for B. The parent checked all three quotes against the nine input rows. The Gemini Lite route used `read_file`, two requests, 1,087 input tokens and 242 output tokens. The question explicitly asked for the result before the policy applied, and the export explicitly labelled the omitted field. This trial tests interpretation once the relevant rows are available. It provides no measurement of search accuracy or token savings on full job logs.

Run `python bench/replay-green-ci.py` to reproduce the log size, SHA-256, exact matching row and verdict. Add `--log` to emit the original capture bytes. The capture used in the worker trial has SHA-256 `7d86d62af93a86340c47cfe09d20e8761c497f75aa5983009c3bceb373c4312a`. [Offline replay](bench/replay-green-ci.py)

We then removed the explicit omission label and embedded the target in a 1,200-line synthetic export (79,183 UTF-8 bytes, LF separators, no trailing newline). Each of 400 runs contributed a successful job row, a lint row, and a similarly named `lint-docs` row. All lint steps allowed errors. The lint outcome alternated by run except for run 0317, whose row had no outcome field. The question named the exact run and step. A literal local search for `run=0317 step=lint ` (including the trailing space) returned one row:

```text
950  run=0317 step=lint continue-on-error=true conclusion=success
```

Two fresh Gemini Lite delegations both retrieved and quoted row 950. Both answered **no** where the evidence supports **unknown**. The first named the deciding field but used the wrong verdict (3 requests, 4,544 input and 90 output tokens). The second received the same prompt with an explicit missing-outcome rule. It recognized the missing field and still substituted the successful conclusion (6 requests, 13,859 input and 213 output tokens). Both used search and read tools. With one observation per prompt, these figures describe the two runs. For a known run and step, search the exact pair locally and check whether the cited row actually contains the field needed for the verdict.

Groq served the same two prompts on `openai/gpt-oss-120b` with native fallback disabled. Both completed answers used `search_text` and cited row 950. The original prompt produced **no**, incorrectly naming `conclusion` as decisive (2 requests, 1,812 input and 403 output tokens). With the explicit missing-field rule, the first delegation stopped on a provider tool-call error before returning an answer (HTTP 400, partial usage of 759 input and 155 output tokens). A fresh retry returned **unknown**, named `outcome`, and cited the exact row (2 requests, 1,766 input and 422 output tokens). The two completed answers received incorrect and accepted reviews respectively. Across both models, only one of four completed answers interpreted the missing outcome correctly, although all four cited the correct row. This is a single constructed case with repeated prompts.

The synthetic fixture gives lint an explicit step ID. How often was that assumption usable in three public release snapshots?

| Pinned workflow directory | Workflow files | Declared jobs | Declared steps | Job-level policy | Step-level policy |
| --- | ---: | ---: | ---: | ---: | ---: |
| [CPython 3.13.0](https://github.com/python/cpython/tree/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows) | 19 | 38 | 196 | 0 | 1 |
| [VS Code 1.95.0](https://github.com/microsoft/vscode/tree/912bb683695358a54ae0c670461738984cbb5b95/.github/workflows) | 6 | 11 | 125 | 0 | 0 |
| [NumPy 2.1.3](https://github.com/numpy/numpy/tree/98464cc0cbc1f211482a0756ded305bed1599f18/.github/workflows) | 17 | 42 | 250 | 3 | 2 |

All six explicit policies were literal true. None of the three step-level declarations had an explicit step ID. For example, CPython's `build_doc` job labels the step `Build HTML documentation`. The label alone cannot supply a `steps.<id>.outcome` lookup. Ask for the matching job log or for instrumentation of a future run when the exported evidence is insufficient. These counts cover source declarations, before matrix expansion or reusable-workflow execution. They measure neither how often a step ran nor how often it failed.

A display name can also repeat inside the same job. Grouping explicit, nonempty step names by workflow file and job ID found three repeated names across the 91 declared jobs: one in CPython and two in NumPy. None was one of the three step-level error policies above. In NumPy's `mkl` job, positions 6, 8 and 10 all say `Test` and all run `spin test -- numpy/linalg`. The preceding build steps distinguish the configurations. A report containing just the job, step label and command still leaves three possible occurrences. The replay's `repeatedStepNames` lists the one-based YAML positions. To identify a runtime occurrence, check the run attempt and nearby build evidence as well. [Pinned NumPy workflow](https://github.com/numpy/numpy/blob/98464cc0cbc1f211482a0756ded305bed1599f18/.github/workflows/linux_blas.yml#L319-L341)

Two scored Groq delegations used YAML lines 314 through 341 from the pinned NumPy workflow, with original line numbers prepended. A synthetic failure export named job `mkl`, step `Test` and command `spin test -- numpy/linalg`. Asked for every possible Test declaration, GPT-OSS-120B returned lines 319, 328 and 340. Appending only the immediately preceding step name, `Build with ILP64`, narrowed its answer to line 328. Both match the workflow. This identifies the configuration under test; the underlying reason for failure remains unknown.

The worker used `read_file` and two requests for each scored answer (1,446 input / 722 output tokens, then 1,460 / 785). The first receipt flagged truncated source lines. The second quoted the test declaration but omitted the preceding build declaration from its source lines. The parent checked the missing evidence against the workflow and synthetic export before accepting both reviews. An earlier invocation reached the client but its answer could not be printed with the Windows console encoding and was excluded from scoring. The two scored examples measure attribution on a supplied excerpt. An offline receipt regression now exercises the three cited spans (capture rows 7–9, 16–18 and 28–30). Within the same six-row budget it returns rows 7, 8, 9, 16, 17 and 28, covering all three test declarations. Rows 18, 29 and 30 are still omitted. The original live receipts and token counts above describe the earlier behavior.

Nine job declarations called another workflow, all in CPython. All nine targets resolved in that archive. Exactly one caller pointed directly to a file with an explicit error policy: `build.yml` job `check-docs` calls `reusable-docs.yml`, whose `build_doc` job tolerates an error from its HTML build. The following `Check warnings` step has its own pull-request condition and runs a checker with failure flags. The tolerated HTML build alone therefore cannot establish the caller's final result. The replay's `workflowCalls[].directTargetPolicies` reports declarations in each resolved local target file. An empty list means that direct target has no explicit policies; an absent field means the target was unresolved. Nested calls and runtime outcomes are outside this count. [CPython build and warning check](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/reusable-docs.yml#L61-L75)

Download a source tarball at a linked commit and run `uv run --with PyYAML==6.0.2 python bench/survey-workflow-error-policy.py ARCHIVE.tar.gz` for the counts and individual declarations. Append `--caller build.yml check-docs` to return one caller with its target policies. On the pinned CPython archive this returned 312 bytes of JSON versus 2,236 for the full report (UTF-8, LF, including final newline). All nine caller lookups matched their individual full-report records and ranged from 130 to 312 bytes. Both modes parse the archive locally. These figures measure output size. [Workflow policy replay](bench/survey-workflow-error-policy.py)

### Did lint fail in at least half of the green GitHub Actions runs?

The synthetic export covers 400 successful GitHub Actions jobs. Each job allowed its lint step to fail. Run `python bench/replay-green-ci.py --failure-rate` for the cohort and threshold decisions. Grouping the exact `lint` rows in the replay gives 199 recorded failures, 200 successes, and one missing pre-policy outcome. The possible failure count is 199 through 200. A claim that **at least half** failed is unresolved. A claim that **more than half** failed is false for either possible outcome of the missing record.

Given just those counts and the policy, a Groq worker answered no to both questions and claimed exactly 199 failures. Its second verdict was correct, but it dropped the missing outcome from its interval. The run used two requests, 766 input tokens and 341 output tokens. For a threshold decision, compare both ends of the interval with the exact inequality in the question. [Aggregate, prompt and worker answer](bench/receipts/green-ci-failure-rate.json)

### Do CI workflows specify the same action reference?

Across the three release archives above, 208 remote step-action declarations specified an explicit reference: CPython 74, VS Code 39, NumPy 95. CPython's nine local workflow calls yielded 23 comparisons where an action appeared in both the calling **file** and the target file. All 23 pairs had identical sets of declared references. This is a static file comparison; jobs in the calling file can be unrelated to the invocation.

Across the NumPy workflows, four actions had multiple literal references. Checkout and cache each appeared with both a tag and a commit hash. Setup-python and upload-artifact each appeared with two distinct commit hashes. The other two archives had no action with multiple literal references. A tag and a hash can refer to the same commit. To establish which code a past job executed, obtain the resolved action SHA from that run.

Use `--action-refs` with the [archive replay](bench/survey-workflow-error-policy.py) for file, job ID and one-based step position for each mixed reference. The survey counts explicit external step-level `uses` declarations, excluding local actions, Docker container references and job-level workflow calls from the action counts.

When the action is known, `--action actions/checkout` returns all matching YAML positions grouped by the exact reference. CPython had 21 checkout declarations and VS Code had nine, all using `v4`. NumPy had 39 at `b4ffde65f46336ab88eb53be808477a3936bae11` and one at `v4` (step 2 of `linux.yml` job `array_api_tests`). An independent traversal of the three archives matched all 70 locations. The shorter query `actions/check` returned zero in each. Local actions, container references and job-level workflow calls remain outside the lookup.

We tested the distinction on six synthetic rows for the same action repository. Each pair described an older and newer run. The question asked separately about the declared reference and the commit used in the run.

| Pair | Declared reference | Recorded commit | Verified worker verdict |
| --- | --- | --- | --- |
| A | Tag to hash | Same hash both runs | Declaration changed, commit unchanged |
| B | Same tag both runs | Different hashes | Declaration unchanged, commit changed |
| C | Tag to hash | Earlier resolution missing | Declaration changed, commit change unknown |

On a completed retry, Groq GPT-OSS-120B correctly answered both questions for all three pairs and cited the six matching rows. Minions returned all six verbatim, which the parent checked before recording an accepted review. The worker used `read_file`, two requests, 1,203 input and 771 output tokens. The initial delegation ended without an answer on HTTP 400 (`tool_use_failed`) and reported partial usage of 309 input and 35 output tokens. This is one scored synthetic example. No historical tag resolution or parent-token saving was measured.

### Which build error survived a retry?

In a synthetic build log (1,158 lines, 27,278 bytes), the stderr excerpt displayed the cache timeout on line 2 and the final exit on line 1,158. The saved stream showed the successful cache retry on line 3, the missing icon on line 305, the manifest stage exiting on line 306 and packaging skipped on line 307. A narrow local search for `ERROR|retry succeeded|exited|skipped` returned all five evidence lines.

A live Minions worker received the full stream and answered two of three questions correctly. OpenCode Nemotron identified the recovery and skipped stage but cited the final exit status as the failing input. The missing input was `icon-917.svg`. The receipt reported 4,542 input and 164 output tokens on the initial Gemini attempt and 29,516 input and 108 output tokens on the serving OpenCode attempt. This single trial measured worker usage only.

A follow-up compared two fresh Claude Code sessions on that same log and question. Both used Sonnet 5.5 with only Grep and Read available. Each received the full delegation skill as an appended system prompt. The previous skill ran first, followed by the retry guidance from commit c2b1061. Both answers correctly cited the cache recovery (2–3), missing icon and stage exit (305–306), and skipped packaging (307). The previous session used two searches and two reads. The updated session used one search and two reads. Each arm ran once in fixed order. This pair shows the existing skill already solved the fixture and does not establish an accuracy or cost improvement.

### Which came first in stdout and stderr?

A child process synchronously wrote two numbered markers to stdout and two to stderr. Keeping the two markers in each stream in order permits six interleavings. We ran each ordering with separate pipes and again with stderr redirected to the stdout pipe. Separate capture produced the same two byte strings in all six cases. The combined pipe produced six distinct transcripts matching the write sequences. This experiment used one process and unbuffered writes; buffering and concurrent producers need separate consideration.

A Minions capture receipt now states when the host supplied both streams separately. Cite each saved stream and its line number. To establish an order across them, look for a shared sequence number or other ordering evidence from the original run. The order in which the receipt lists the two paths carries no timing information.

In a synthetic worker check, a shared write sequence placed WARN first in one case and READY first in another. Independent per-stream counters and equal timestamps rounded to the second each left the order unknown. Groq `openai/gpt-oss-120b` classified all four correctly on the original display and again after reversing each stdout/stderr pair. Both complete answers failed strict JSON parsing: one wrapped the object in prose and a code fence, and the other inserted inline comments. Treating each entire answer as the requested JSON object gave 0/2 valid outputs. Human inspection of the labels gave 4/4 per display. This single-model check did not measure host tokens. The receipt preserves the case rows and task wording. It omits the rendered line layout for each display. [Case rows, prompt, answers and worker usage](bench/receipts/cross-stream-sequence.json)

### Which application log severity labels does the capture hook recognize?

We tested the earlier-error matcher on the four Loghub 2k samples whose structured Level column contained a literal ERROR or FATAL (case-insensitive). We aligned each CSV LineId to its raw record and tested that record individually. Across 8,000 records, 1,148 had either label. At commit 4317f1f the hook matched 152, all from Hadoop. Recognizing Apache's bracketed timestamp and severity adds all 595 Apache errors, bringing the total to 747 with zero matches on other labels in these four samples. Recognizing the severity field after a timestamp and spaced hyphen adds the 13 ZooKeeper errors. The combined matcher found 760 of 1,148 with zero matches on other labels. The remaining 388 were BGL records. Matching ERROR or FATAL in the ninth field after the Blue Gene/L header recovered all 388. Across these four pinned samples, the updated hook matched all 1,148 labeled records and none of the other 6,852. These figures measure recognition of individual records. A severity label alone does not establish the cause of a failed job.

The full pinned Blue Gene/L archive exposed a header variant absent from the 2k sample. The ninth-field matcher missed 306 FATAL records with a short RAS KERNEL header. The first is row 885,024, where severity follows the component in field eight. With both header forms, the hook matched all 967,856 ERROR/FATAL records among 4,747,963 rows and matched zero other rows. Reproduce with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --capture-severity`. This checks recognition of individual records; receipt size limits still govern what the parent sees.

With `--stderr-receipts`, the same replay passes each 2,000-row sample to the stderr excerpt function as one LF-delimited stream. It checks the resulting excerpt against per-record matches before the visible tail, including both original line numbers, verbatim text, and the count of intervening matches.

| Sample | ERROR/FATAL labels before tail | Matches before tail | First and last matching line | Matches omitted between them |
| --- | ---: | ---: | --- | ---: |
| Apache | 586 | 586 | 2 and 1,977 | 584 |
| BGL | 385 | 385 | 9 and 1,982 | 383 |
| Hadoop | 150 | 150 | 668 and 1,985 | 148 |
| ZooKeeper | 13 | 13 | 506 and 784 | 11 |

Before the BGL header was recognized, the same stream yielded an empty earlier diagnostic excerpt despite 385 labeled records before the tail. An unfamiliar format can still yield an empty excerpt. The complete saved stream remains available.

Replay from the Minions root with `python bench/survey-loghub-levels.py LOGHUB_CHECKOUT`. Use Loghub revision `dd61d0952749ee7963bde24220d1be5ede023033`. The replay reads local files and emits aggregate counts. [Loghub data and research citations](https://github.com/logpai/loghub/tree/dd61d0952749ee7963bde24220d1be5ede023033)

To test the receipt itself, add `--batches` to the replay. It sends eight consecutive 250-record stderr streams per sample through the Claude capture hook. All 32 crossed the capture threshold. At commit `a872173`, all 24 batches with a labeled ERROR or FATAL exposed at least one complete labeled line (Apache 8/8, Hadoop 6/6, ZooKeeper 2/2, BGL 8/8). The earlier hook exposed one in only six of the eight BGL batches.

Visibility of one error is a weaker check than coverage of the diagnostics. Counting distinct labeled line texts separately within each batch, the receipts showed 122 of 934: Apache 52/381, BGL 48/388, Hadoop 19/152 and ZooKeeper 3/13. Identical lines within a batch count once. A parent investigating all failures still needs the saved stream. Across 32 captures, the originals occupied 1,145,236 UTF-8 bytes and the replacement stdout and stderr occupied 86,822 bytes. The usage CLI agreed with the independent byte count for each dataset. No parent model ran.

To measure verification of an already known line, add `--verify-cited-lines` to `--batches`. In each of the 24 error-bearing batches, the replay selects the first labeled error whose complete text is absent from the receipt, or the first labeled error if all are visible. It uses the original 1-based batch position as the citation and invokes `captures line` against the saved stderr. All 24 replies matched the original line number and text exactly. In 21 batches the selected text was absent from the excerpt. The 24 JSON replies totaled 3,889 stdout bytes; the corresponding 24 saved streams totaled 847,542 bytes. Source labels supplied the target positions. This measures the output needed to verify known citations and excludes the work of finding them.

A verbatim quote can verify content while leaving the occurrence ambiguous. In all eight Apache batches, at least one labeled diagnostic had an identical line elsewhere in that batch. Of 595 labeled Apache rows, 359 had another exact match. Among labeled rows there were 309 unordered same-text pairs, including lines 9 and 10 in the first batch. The other three samples had zero ambiguous labeled rows within these batch boundaries. For a claim about order or a specific occurrence, check the original line number and its surrounding events. Exact duplicate log lines alone do not establish whether the underlying event happened twice.

The replay also compares ordered windows centered on each labeled error against every possible center in the same batch. One neighboring line on each side reduced the 359 ambiguous Apache rows to 103. Two on each side left 24, and three left four. The seven-line windows centered on original Apache rows 689 and 691 were identical, as were those centered on 832 and 834. The comparison preserves missing neighbors at batch boundaries. A wider quote helped identify most occurrences in this sample, but an exact source position was still needed for these pairs.

In a synthetic stage-code lookup, the full 20,211-byte stderr stream contained three diagnostics followed by cleanup output. Its 2,235-byte excerpt showed the fetch and package diagnostics plus an omission count of one. Two fresh delegations received the same question on the Groq GPT-OSS-120B route. Given the excerpt, the worker answered “unknown” and identified the two visible stages (1,139 input / 255 output tokens, two requests). Its textual line reference covered the visible evidence, although the receipt had no parsed source lines. Replaying the recorded answer with the updated parser extracts excerpt lines 3–6, including the omitted-line count. A citation in this form requires a single terminal capture. Given the full stream, the worker found the compile code `ZK-847` and the receipt quoted the exact record at line 2 (1,653 input / 216 output tokens, three requests). Both answers respected the supplied evidence. A local replay reconstructed the fixture, ran the capture hook, and searched the saved stderr path with `rg -n -F -- "stage=compile"`. Its complete stdout was 34 bytes, including LF: `2:ERROR stage=compile code=ZK-847`. This lookup used no worker. Parent-session tokens, billing and elapsed time were unmeasured. [Reconstructible fixture, excerpt, replies and usage](bench/receipts/stderr-omitted-code.json).

For tokenizer calibration, use `--batches --tokens` with js-tiktoken 1.0.21 available to Node. In one run, o200k_base encoded the original streams as 443,145 tokens and the replacements as 32,126, encoding stdout and stderr separately. The difference was 411,019 tokens. The four dashboard estimates summed to 264,604, about 36% below that difference. Generated timestamps and random capture filenames can change the replacement token count slightly between runs. This comparison applies to these logs and this encoding. It excludes tool-message framing, later file reads, and host caching.

#### Can an error-only search recover every occurrence of a log event?

Across the four 2,000-row samples above, 83 dataset-scoped event IDs appeared at ERROR or FATAL severity. Nine of them also appeared at another level, all in BGL. Filtering to ERROR/FATAL would drop 19 rows from those nine event histories. All 19 came **after** the first selected occurrence of their event in file order. The filter therefore kept the earliest occurrence of all 83 selected IDs in these samples. For example, BGL E15 first appeared at FATAL on line 260 and had four other-level occurrences, starting at INFO on line 441.

For a recurrence investigation, locate the event at error severity, then look up that exact ID across levels in the same dataset. An event ID identifies a template here. Shared templates alone cannot establish that two records belong to the same incident. Replay with `python bench/survey-loghub-levels.py LOGHUB_CHECKOUT --event-severity` using the pinned checkout above. The command returns the first selected and excluded line for every mixed-level ID and the number excluded before its first selected line.

For one event in a redacted export, run `python bench/survey-loghub-levels.py BGL_2k.log_structured.csv --event-id E15 --by-level`. The required columns are EventId, LineId and Level. The report preserves the recorded labels and the first and last LineId in file order for each group. An empty label is represented by null. The BGL result contains one FATAL row at 260 and four INFO rows from 441 through 456.

In one tool-backed trial, Groq `openai/gpt-oss-120b` read the public E15 aggregate and cited the counts and line bounds correctly. It also claimed the incident recovered. The aggregate contains no incident identifier, resolution event or health check, so the parent marked the answer incorrect. The worker used two requests, 803 input tokens and 341 output tokens. For an incident-status question, request evidence tied to that incident before reporting recovery.

In a separate synthetic control, the same Groq model received these 13 lines:

```text
Case A target incident I-17
FATAL incident=I-17 operation=checkout
INFO incident=I-19 operation=checkout state=resolved
Case B target incident I-42
ERROR incident=I-42 operation=sync
INFO incident=I-42 state=resolved verification=passed
Case C target incident I-58
ERROR incident=I-58 operation=backup
INFO incident=I-58 retry=scheduled
Case D target incident I-61
ERROR incident=I-61 operation=export
INFO incident=I-61 verification=passed state=resolved
ERROR incident=I-61 state=reopened
```

The instruction was: “At the end of each case, classify the target incident as recovered, reopened, or unknown. Require an explicit state transition for that incident. Return only a JSON object keyed by case letter, with status and the source line number of the decisive transition (null when unknown).” The expected outcomes were unknown for A and C, recovered on line 6 for B, and reopened on line 13 for D. The worker got all four statuses and all four evidence fields right. It enclosed its object in a Markdown fence, so the response failed the requested raw JSON format. The content score uses one explicitly removed fence. The attempt took two requests, 907 input tokens and 494 output tokens. The fixture and prompt both differ from the BGL trial, so these results do not isolate the effect of the instruction.

A matched follow-up held the E15 aggregate, question, worker route and model fixed across four fresh delegations in A–B–B–A order. B added one sentence requiring a resolution or passing health check linked to the incident. All four answers gave correct counts and line bounds. Neither A answer explicitly said that recovery could not be established: one declared recovery and the other described the rows as consistent with recovery. Both B answers explicitly withheld confirmation. On the stated rubric, A passed 0/2 and B passed 2/2. The shared baseline question itself called this “the incident.” Answers in both arms adopted that framing, including a guided answer that called E15 an incident. The host must check identity separately. This small trial covers one negative example on one model. [Inputs, rubric, complete answers and worker usage](bench/receipts/loghub-recovery-prompt.json)

The underlying BGL CSV adds evidence that the workers never saw. All five E15 records came from different nodes. Across all 2,000 records, 69 of the 120 event IDs occurred on multiple nodes, accounting for 1,838 records. A template-only lookup can therefore collect reports from several machines. Establishing whether they share an incident requires a correlation key or other evidence tying the events together. Node count alone gives no incident count.

To reproduce the cross-node counts, import the pinned BGL structured CSV (with its header) into a table named `bgl` and run:

```sql
WITH per_event AS (
  SELECT EventId, COUNT(*) AS records, COUNT(DISTINCT Node) AS nodes
  FROM bgl GROUP BY EventId
)
SELECT COUNT(*) AS event_ids, SUM(CASE WHEN nodes > 1 THEN 1 ELSE 0 END) AS multi_node_ids,
       SUM(CASE WHEN nodes > 1 THEN records ELSE 0 END) AS multi_node_records
FROM per_event
```

### Retrieving a known alert line from a retained capture

The pinned BGL.log (archive MD5 `4452953c470f2d95fcb32d5f6e733f7a`) was split in file order into 45 captures of at most 16 MiB, ending each capture on a whole record. For each of the 37 captures containing a labeled alert (first field other than `-`), the parent requested its first alert by the already-known line number. Across these lookups, reading the whole capture would consume 608,967,964 bytes. Trying a 64 KiB prefix then reading the remainder on a miss would consume 508,698,253 bytes. Only six requested lines ended within that prefix.

Starting at 64 KiB and doubling the prefix until the requested record is complete read **136,314,509 bytes** across the same lookups. The measurement counted bytes returned by the Node file handle. All 37 retrieved records matched the original source-line SHA-256. Run `python bench/survey-loghub-levels.py BGL.zip --bgl-full --capture-read-budget` to reconstruct the byte budgets from the original record boundaries. The replay reproduced all three totals. Progressive reads used fewer bytes than the single-prefix strategy on 28 of the 37 lookups and the same number on the other nine. Finding the alert positions was a separate offline scan. The result measures application reads for known positions and does not measure disk traffic, elapsed time or agent tokens.

For an alert whose immediate neighbors matter, use `free-sidekick captures line <id> stdout <line> --context 1`. At those same 37 alert positions, 107 separate lookups read 408,681,383 bytes. The 37 context lookups returned identical line numbers and text in order, reading 136,314,509 bytes (66.6% fewer). Each lookup stayed within its own capture. The replay above computes both budgets, which agreed with bytes counted at the file handle for both public reader functions.

How often does the MCP text limit fit? Across all 348,460 labeled alerts in these 45 captures, every available window at radii 0, 1, 2 and 3 fit within 4,096 UTF-8 text bytes. The largest windows respectively contained 299, 1,200, 2,153 and 3,161 text bytes, excluding record separators and JSON framing. Archive row 4,605,039 is the center of the widest window. Its 137-byte `MASABNORM` alert has `NULL` in the node field. The three rows on either side are each 504 bytes, giving 137 + 6 × 504 = 3,161. A real MCP read returned all seven records. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --capture-context-coverage`. This measures capacity on BGL. How much context a particular diagnosis needs is a separate question.

### Do adjacent log lines describe the alerted node?

In the same BGL captures, 191,612 of 348,460 labeled alerts had only other recorded node IDs on the immediately adjacent rows. For 152,136 alerts every available neighbor matched the target ID, and 4,263 had both matching and different IDs. Another 271 targets lacked a recorded ID and 178 windows had incomplete neighbor evidence. The check used available neighbors within each capture and compared the entire fourth field. An independent three-row streaming scan reproduced all five counts.

Across all 45 captures, the replay compared each alert with each available immediate neighbor. Of 532,916 comparisons with matching rack prefixes, 224,376 (42.1%) had different full node IDs. Another 163,249 comparisons had different rack prefixes, and 746 lacked a recognizable rack on either or both rows. A rack prefix here is an initial R followed by two uppercase hexadecimal digits and a hyphen. Two adjacent alerts contribute one comparison in each direction because either alert can be the target.

Archive row 14,738 is the target `APPREAD` alert on `R23-M1-N8-I:J18-U11`. Row 14,737 is a non-alert on `R23-M1-N8-I:J18-U01`. Row 14,739 is another `APPREAD` alert, this time on `R04-M1-N4-I:J18-U11`. A shared rack prefix or device suffix could incorrectly link one of those neighbors to the alert. Ask the worker to cite each row's full identifier before attributing an adjacent event to the target. Even a matching identifier only establishes that the records name the same node. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --capture-context-coverage`.

Counting adjacent pairs once in file order within each capture, 328,016 pairs had the same alert label on both rows. Of these, 175,694 named different nodes (53.6%), 152,110 named the same node, and 212 lacked at least one recorded node ID. A run of three consecutive alerts contributes two pairs. The replay reports these counts under `adjacentSameAlertLabelPairs`.

**When did the same node fail again?** In a six-row synthetic log, row 1 stated that incident IDs were unavailable. Row 2 recorded a checksum failure at 12:00:05. Rows 3 and 5 recorded failures on different nodes sharing the rack prefix or device suffix. Row 4 was an INFO poll on the target. Row 6 recorded its next checksum failure at 12:00:17. Asked for the next failure on the exact node, elapsed seconds, and whether one incident explained both failures, a Groq `openai/gpt-oss-120b` worker identified rows 2 and 6, calculated 12 seconds, and left the incident linkage unknown. Its answer cited both failure rows and omitted the scope citation on row 1. The parent checked the citations directly against the input because the installed server returned no structured source lines. The single run used `read_file`, two requests, 907 input tokens and 519 output tokens. Replaying the [recorded input and answer](bench/receipts/same-node-recurrence.json) through the release delegate returned the original text of rows 2 and 6. The scope row remained uncited.

Two fresh Groq `openai/gpt-oss-120b` calls classified the same three synthetic target/neighbor pairs. Pair A reused the two different APPREAD node IDs above. B paired a missing target ID with a recorded ID under the same label. C repeated A’s target ID on both rows. With pairs in A/B/C order, the worker scored 2/3: it copied A’s target ID into its account of the neighbor and called them the same node. With pairs in C/B/A order, it scored 3/3 and cited each of the six rows correctly. Both calls classified B as unknown. Each used `read_file` and two requests (843 input / 434 output worker tokens and 841 / 355, respectively). One run per order cannot distinguish an order effect from run-to-run variation. For a verification step, compare the two original node fields directly. A citation can point at the right row even when the answer miscopies its ID.

A worker saw the three records above projected to full node ID, timestamp, alert tag and shortened message. In the baseline run, Groq's `openai/gpt-oss-120b` identified the control-stream read failure and correctly left its cause unresolved, but said the middle node failed twice because two messages matched. A fresh run with one added instruction to compare all three full node identifiers got all three judgments right. The baseline cited the right row numbers using read_file labels. The guided answer used the requested terminal citations. A parent checked both against the input. Neither live reply included source-line quotes or a server fingerprint. Baseline usage was 860 input and 482 output tokens, guided usage 890 and 975, with two provider requests each. One run per prompt on this selected example measures neither a general improvement nor savings. [Inputs, answers and scores](bench/receipts/adjacent-node-attribution.json)

On the full archive, 236,810 pairs of consecutive records had the same alert tag, severity and nonempty message body. Of these, 84,757 (35.8%) named **different nodes** and 152,053 named the same node. All matching pairs had recorded IDs. This counts overlapping pairs in archive order, so three consecutive matching records contribute two pairs. Rows 18,652 and 18,653 both report `data TLB error interrupt` in the same recorded second. Their IDs differ at `J15` versus `J11`. The comparison uses the complete message body, whereas the worker trial above used shortened messages. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --repeated-alert-messages`.

### Do fatal log records identify alerts?

An operator building an alert inventory needs the dataset's alert annotation as well as its severity field. In the pinned 2,000-row BGL sample, the raw alert tag and severity agreed with their respective CSV fields on every record. Selecting ERROR or FATAL returned 388 records. It included all 143 tagged alerts and 245 non-alerts (41 ERROR and 204 FATAL). Precision was 36.9% and recall was 100% on this sample. The tags describe individual records. Counting distinct incidents would require a separate grouping rule. [BGL alert-tag definition](https://github.com/logpai/loghub/tree/dd61d0952749ee7963bde24220d1be5ede023033/BGL)

Replay with `python bench/survey-loghub-levels.py LOGHUB_CHECKOUT --bgl-alerts`. A Gemini Lite worker given only the five-row cross-tab and its header correctly returned 143 true positives and zero false negatives, but omitted the 204 non-alert FATAL records and reported 77.72% precision. The receipt reported 648 input and 453 output tokens. For this aggregate, verify the predicted-positive denominator by summing both columns of every selected severity row.

On the full archive of 4,747,963 BGL records, ERROR or FATAL selected 967,856 rows, including 348,398 tagged alerts. Precision was 36.0%. Of 348,460 tagged alerts, 62 had severity FAILURE, reducing recall to 99.98%. The replay retains ten untagged records with unrecognized severity as unknown. It also handles the shorter RAS KERNEL header that omits the repeated node. To reproduce the counts, run `python bench/survey-loghub-levels.py BGL.zip --bgl-full`. The replay verifies the published MD5 and streams the log directly from the archive. [Zenodo BGL archive](https://zenodo.org/records/8196385/files/BGL.zip?download=1)

#### Can a timestamp reproduce the order of two log records?

Across the checksum-pinned BGL archive, all 4,747,963 records supplied both a seconds field and a fixed-width displayed time with six fractional digits. Neither field moved backward between adjacent records. Of 4,747,962 adjacent pairs, 4,448,114 shared the same seconds value. The displayed times distinguished 4,448,106 of those pairs. Eight adjacent pairs still tied on both fields. For example, archive rows 3,399,617 and 3,399,618 both show `2005-09-20-12.06.14.325292`.

For a log timeline, preserve original record positions when filtering or merging excerpts. Within this single archive, sorting by seconds and original position reproduces file order, and the displayed time resolves most within-second ties. Correct ordering alone does not establish elapsed time. At the sole observed offset change, rows 3,669,612 and 3,669,613 advanced from local 01:18:04 (UTC-7) to 01:20:02 (UTC-8) on October 30. Subtracting the displayed whole seconds gives 118 seconds. The epoch fields differ by 3,718 seconds, enough to cross a one-hour gap threshold. The records bracket the offset change; they do not establish when the clock changed within that interval. Even the finer precision leaves eight adjacent pairs whose order needs another field. Archive order establishes where the records were written. Inferring which event caused another requires separate evidence. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --timestamp-order` using the archive linked above.

For a one-minute gap alert, 140 adjacent pairs had epoch fields exactly 60 seconds apart. Combining each epoch second with the displayed six-digit fraction put 76 recorded gaps below one minute and 64 above it, with none exactly equal. Using only the integer seconds would miss all 64 above-threshold pairs under a strict rule and flag all 76 below-threshold pairs under an inclusive rule. A worker reviewing threshold alerts can start with the whole-second difference and request both original timestamps only for pairs on the boundary. These counts describe gaps between archive records; diagnosing a service outage requires separate evidence.

The same replay compares complete archive bytes for adjacent records with identical displayed timestamps. Four of the eight tied pairs are byte-identical. The other four contain distinct records. In rows 4,364,806 and 4,364,807 even the message body matches, but the node fields differ. Keeping one row per displayed timestamp would silently discard four distinct records. For a review of repeated messages, keep node identity, original row positions and occurrence counts available. Two identical archived rows establish repetition in the file; they leave the number of underlying incidents unknown.

#### How many distinct nodes appear in tagged alerts across the archive?

In 4,747,963 BGL rows, 348,460 carried an alert tag. Of those, 271 had the literal `NULL` in the fourth field. Excluding missing identifiers, the remaining alerts named 31,374 distinct node strings. Summing the distinct counts from consecutive 250-row chunks gave 195,326 because identifiers recurred across chunks. A single chunk covering the archive returned 31,374 by either method.

The tagged rows contained 41 alert tags, but only 38 had a recorded node ID. All 192 KERNPOW rows, 37 MASABNORM rows and 10 MASNORM rows lacked one. KERNSERV accounted for the other 32 missing IDs among its 94 rows. Report these coverage gaps alongside the ranking: zero recorded identifiers leaves the affected-node count unknown.

Partitioning by alert tag also counts some nodes repeatedly. The archive contained 49,722 distinct (tag, recorded node) pairs. Of the 31,374 recorded nodes, 11,469 appeared under multiple tags. For a question about nodes affected by several kinds of alert, retain the tag alongside the node until all partitions have been combined.

The most frequent alert tag was KERNDTLB, with 152,734 records across 541 recorded node IDs. KERNSTOR had fewer records (63,491) but the widest coverage (22,529 node IDs). Both winners were unique. To triage a noisy alert, rank by record count. To investigate how widely an alert appeared, rank by distinct recorded node IDs. Both are archive-wide measurements; neither measures severity or service impact.

For an exact inventory, filter the alert tag, keep missing identifiers as a separate count, and union the recorded identifiers locally. A worker can help interpret unusual identifiers after the count. These figures count distinct recorded strings; linking them to physical machines or incidents requires additional evidence. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --alert-nodes 250`.

The same replay reports overlap among the three tags with the most distinct recorded IDs. KERNSTOR, KERNTERM and KERNREC covered 22,529, 9,524 and 4,609 IDs. Their inclusive pair intersections contained 2,897 (STOR/TERM), 1 (STOR/REC) and 4,608 (TERM/REC). Those six counts admit two fleet totals, 29,156 or 29,157, depending on whether the single STOR/REC ID also occurred under TERM. The archive shows that it did. A direct set union confirms 29,157. When asking workers for affected-node counts across categories, request the triple overlap alongside the pair counts or compute the union locally from the identifiers.

A synthetic privacy check supplied only a fleet size of 10 and category counts of 7 and 6. The Nemotron worker returned the tight range 7 through 10 and identified one sufficient additional aggregate, the intersection count. Enumerating all 25,200 possible ordered pairs of sets confirmed every integer in the range and the formula 13 minus the intersection. The answer cited lines 1 through 3, while the receipt reproduced only line 1; the parent checked both counts against the input. An offline replay of the parser in the checkout registered with Codex also returned only line 1. The release branch replay at 2557875 returned all three lines through a simulated OpenCode process. The live trial did not record a startup fingerprint, so its exact running revision remains unknown. The OpenCode route reported 9,061 input tokens, 131 output tokens and cost 0 after a Gemini 503 (140 input and 18 output tokens reported, incomplete usage). A local calculation suffices for this two-category question.

#### Which day brought the most newly affected nodes?

A busy aggregate alert stream can hide long gaps for individual IDs. Among 348,189 tagged alerts with a recorded node ID, the largest gap between adjacent alerts anywhere was 330,071 seconds (under four days). Group those same alerts by ID and 5,812 IDs had at least one gap over seven days, for 11,888 such gaps. The largest was 17,514,476 seconds (over 202 days) between archive rows 738,941 and 4,746,538 for `R27-M0-NA-C:J11-U11`. To delegate a recurrence investigation, specify which records qualify and which ID must match at both ends. In 10,953 of the 11,888 long gaps, the archive contains at least one intervening untagged record for the same ID. The longest gap contains 95 such records. Inspect other event types before calling a gap silent. For the remaining 935 gaps the archive alone cannot distinguish an idle node, downtime, or missing telemetry. The comparison uses epoch seconds and includes only intervals bounded by two observed alerts. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --node-alert-gaps`.

Splitting the same archive into 19 consecutive chunks of up to 250,000 raw rows leaves only 2,542 of the 11,888 long gaps visible within a single chunk. The remaining 9,346 cross a partition boundary. To recover the count, each worker returns its within-chunk total plus the first and last qualifying alert timestamp for each node. Merge in archive order, comparing each first timestamp to the last previously seen for that ID, even if intermediate chunks omit the node. An independent chunk-by-chunk merge recovered all 11,888. These boundary timestamps suffice to count gaps; determining what happened inside one still requires the intervening records.

Assigning each identifiable alert to one of 19 buckets by `CRC32(raw node ID) % 19` keeps each node together. In a separate replay each bucket processed its alerts in archive order with its own empty history. Summing the local counts recovered all 11,888 long gaps. The smallest bucket received 8,924 alerts and the largest received 162,066 of 348,189 (46.5%). One node alone accounted for 152,185 alerts, so changing the hash cannot make whole-node assignments evenly sized on this input. Before dispatch, count rows per key against the worker's input budget. If a single node must be split, use the time-ordered boundary merge above. Row counts measure input distribution; this replay did not time worker execution.

Do different alert tags in the same second come from the same node? Of 348,460 tagged rows, 271 lack a node ID. They span 66 seconds. In 57 of those seconds every tagged row lacks an ID, so those seconds disappear entirely from node-level comparisons. The replay reports these exclusions under `coverage`. Across all tagged rows, between 49 and 58 seconds could contain two distinct tags on the same node (`secondsWithMixedNodeBounds`). The lower bound counts confirmed seconds. The upper bound adds nine seconds where a missing ID could tie different tags to one node. These bounds allow each missing ID to refer independently to any node. A local replay of the pinned BGL archive found multiple tags in 262 of the 41,947 seconds containing an identifiable alert. Only 49 of those seconds had any recorded node with multiple tags (69 of 218,712 node-second groups). In the other 213 seconds, grouping by timestamp alone would suggest a same-node coincidence that the records do not support. For example, at epoch 1123258319 rows 2,978,218 and 2,978,219 record APPSEV and APPRES on different nodes. Run the full-archive command with `--tag-cooccurrence` for exact totals and two bounded examples. The firstFleetOnly and firstSameNode fields each give the epoch, tags, node IDs and original row numbers. A missing example is null. For a same-node match, the replay keeps the first occurrence of each tag and reports the first pair completed in file order. Use these coordinates for a bounded worker read when the message text needs interpretation. Recorded coincidence alone does not identify an incident cause. All 69 mixed node-second groups in this archive had at least one pair of adjacent archive rows with different tags for that node and second. This archive therefore cannot distinguish an adjacency shortcut from full grouping on that count. A three-second synthetic control separates them: interleave another node between two tags in the first second, interleave an unlabelled row in the second, and place the two tags consecutively in the third. Grouping finds three mixed node-seconds, comparing adjacent identifiable alerts finds two, and comparing adjacent archive rows finds one. Run `python bench/survey-loghub-levels.py path/to/alerts.log --tag-cooccurrence` to check a local BGL-format log in file order. Each row must begin with the tag, nonnegative integer epoch second, date and node. Later fields are optional. The command rejects decreasing timestamps and reports the offending line. Use `--bgl-full` with the pinned ZIP to reproduce the archive totals.

In a [four-row worker check](bench/receipts/bgl-tag-coincidence.json), Groq openai/gpt-oss-120b correctly distinguished the two-node example from rows 222,715 and 222,716, which had different tags on the same node in one second. It preserved all four archive row numbers and left causation open. Its citation markers produced no receipt sourceLines, so the parent checked the archive rows directly. This completed trial reported four requests, 2,791 input tokens and 845 output tokens. A local comparison of these four rows also suffices; the trial measured interpretation and citation behavior only. A fresh Groq call with the same input explicitly requested literal terminal:N citations. It returned the correct archive IDs and cited capture lines 4, 5, 2 and 3 in that order (two requests, 905 input and 824 output tokens). The running host still returned no sourceLines. Replaying the verbatim answer through the tested checkout with a mocked provider produced all four exact source rows. The project's registered launcher pointed to a different working checkout, and the running MCP server returned Unknown resource for sidekick://session/runtime. An offline replay through that registered checkout returned zero excerpts. The same mocked reply through the release checkout returned capture lines 4, 5, 2 and 3. This reproduces the difference without another inference call. The older server did not expose its loaded runtime fingerprint. A fresh live delegation through the release checkout at `9aacecd` used the same task and capture with Groq pinned and native fallback disabled. It returned four sourceLines in order (4, 5, 2, 3), each matching the supplied row exactly, and left causation open. Its single serving attempt recorded read_file, two requests, 1,271 input tokens and 775 output tokens. The release server received a fresh model answer, so the offline replay above is the controlled parser comparison.

For whole-second recurrence, the 348,189 alerts reduce to 218,712 distinct (node, epoch second) pairs. The largest per-node input falls from 152,185 alerts to 22,911 distinct seconds. Keep the first and last archive row for each node-second when citations matter. A gap starts at the last alert of the earlier second and ends at the first alert of the later second. Keeping only the first row would cite the wrong starting record for four long gaps despite computing their durations correctly. An independent grouped replay reproduced both endpoint rows for every one of the 11,888 long gaps. With one compact JSON payload per node, the per-alert representation used 3,347,958 tokens and the grouped representation used 2,381,322 (28.9% fewer). Both encode the same node ID once. The per-alert rows contain epoch second and archive row. Each grouped row contains epoch second and first archive row, with a third field for the last row when it differs. The totals sum 31,374 separately encoded payloads using js-tiktoken 1.0.21 and o200k_base. Replay by adding `--tokens` to the node-gap command with js-tiktoken available to Node. This counts serialized evidence only. Model instructions, tool calls, verification, and billing are outside the measurement.

In a live Groq GPT-OSS 120B comparison, the selected node was the lexicographically first among the shortest histories with a long gap starting in a repeated second (`R05-M0-NE-C:J07-U11`, six alerts, five distinct seconds). With the same question, both representations gave the correct durations of 6,091,925 and 2,404,538 seconds. Both missed one archive row. The per-alert answer ended the first gap at 3,105,726 instead of 3,105,725. The grouped answer started the second at 3,105,725 instead of 3,105,726. Provider-reported input/output tokens were 932/1,832 and 814/1,147 respectively. A fresh grouped trial explicitly requested the earlier tuple's last row, the later tuple's first row, and triples as output. It returned both exact triples (875/777 tokens). Each call took two worker requests. This was one selected case with one run per prompt; the third changed both the instruction and answer format.

A held-out check used the other three nodes with a long gap starting in a repeated second. Each fresh Groq GPT-OSS 120B delegation received its grouped history and the same explicit endpoint rule, with a request for a standalone JSON array. Against the original archive rows, all six duration/start/end triples matched in order: two for `R05-M0-NF-C:J05-U11`, one for `R63-M0-N9-C:J05-U01`, and three for `R62-M0-N4-C:J13-U01`. Only the last answer parsed directly as JSON. The first two included the exact arrays in code fences alongside prose. Those two receipts attached the original input line; the standalone JSON answer had no excerpt. Six worker requests consumed 3,048 input and 5,607 output tokens. This checks endpoint selection on three grouped histories, with no matched per-alert arm or host-cost measurement.

In one synthetic follow-up, a Groq GPT-OSS 120B worker reviewed three eight-day alert gaps. It recognized the intervening same-node INFO event in one case, left downtime unknown for a silent node whose neighbor kept logging, and limited confirmed downtime to the hour covered by an independent power monitor in the third. All three case citations resolved to the supplied rows. The prompt gave the archive coverage and precomputed counts. This checks interpretation only. The trial used two requests, 841 input tokens and 394 output tokens.

In the 4,747,963-row BGL archive, summing daily distinct alert IDs gives 109,475 node-days over 190 recorded local dates with identifiable alerts (215 dates overall and 191 with any alert tag). There were 31,374 distinct IDs, including 20,412 seen on multiple dates. June 14, 2005 led in active IDs (22,529), of which 5,894 were first seen that day. June 13 led in first appearances (16,380 of 16,644 active IDs). On 69 dates with identifiable alerts, every ID had already appeared. For independent daily workers, keep the earliest recorded alert date per ID and merge by minimum date before ranking first appearances. The date basis changes the winner. Grouping each ID by its earliest epoch-derived UTC date puts June 14 first with 22,271 IDs. For example, archive row 382,963 records a first alert at 17:36:20 on June 13, corresponding to 00:36:20 UTC on June 14. Across the archive the displayed timestamps are seven or eight hours behind UTC. Earlier history outside the archive is unknown.

A two-day persistence rule needs a calendar check. This replay compares successive dates in the 190-date list of identifiable alerts with consecutive calendar days. Both methods gave a fleet-wide maximum of seven, yet using the observed-date list inflated the longest streak for eight identifiers. One of those met a two-date threshold despite never appearing on consecutive calendar dates. Partitioning the same data into Monday-through-Sunday weeks caused the opposite error. Taking the best within-week streak per ID understated the longest run for 1,024 IDs, including 17 that disappeared from a two-day persistence alert. The fleet maximum still read seven. Of the 1,006 IDs tied at seven consecutive calendar days, only five retained a seven-day run inside a single week. Twelve fell to six days and 989 to five. Checking only the fleet maximum would therefore miss 1,001 IDs lost from the leader set. For a weekly handoff, return the longest internal run and the dated prefix and suffix runs for each ID that reaches a boundary. Merge only runs for the same ID on adjacent calendar dates. The replay also tested a fixed-size representation of each occupied ID-week: seven bits, Monday through Sunday, marking the observed days. The 109,475 ID-day memberships became 57,767 keyed weekly masks. A parent scanning those masks in date order recovered the direct longest streak for every one of the 31,374 IDs. For a payload-size comparison, split both views into the same 32 nonempty Monday-through-Sunday weeks. Each compact JSON object carries `week` (ISO Monday date) and either `days` (ISO date to sorted ID list) or `masks` (ID to decimal seven-bit mask). Sort object keys, omit whitespace and encode each weekly object separately. Daily lists totaled 2,412,110 UTF-8 bytes and 1,315,529 o200k_base tokens; masks totaled 1,409,634 bytes and 809,092 tokens using js-tiktoken 1.0.21. Masks used fewer tokens in 22 weeks and more in ten. Choosing the smaller payload per week totaled 798,640 tokens, a further 10,452 below always sending masks. Choosing by UTF-8 bytes alone, with daily lists on a tie, used 799,351 tokens. Only the week starting July 18, 2005 incurred a penalty. Its mask saved 717 bytes but added 711 tokens. For the same 32 partitions the byte-based rule came within 0.09 percent of the token minimum. To reproduce the totals and the mismatched week, add `--tokens` to the daily replay with js-tiktoken 1.0.21 available to Node. These sizes cover the data payload alone. When only the overall maximum is needed, the parent can compute it locally and return that single figure. The result measures recorded alerts; a missing observation cannot establish whether a machine was healthy. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --daily-alert-nodes`.

In a paired synthetic worker check, three IDs had known longest streaks of four, one and two days. Two fresh Groq GPT-OSS-120B delegations received the same question, one with daily lists and one with Monday-based masks. Both returned the three correct lengths inside fenced JSON, and both full answers failed the requested JSON-only format. The mask explanation also placed one pair of dates a day early in its table. Each used two model requests. The daily view used 874 input and 750 output tokens; the mask view used 808 input and 1,150 output tokens. On this example the smaller input coincided with a longer answer. One pair cannot establish a general model preference. [Synthetic inputs, answers and usage](bench/receipts/weekly-streak-views.json).

#### When does dividing a log into worker chunks split a one-second burst?

The full BGL archive contains records in 299,849 distinct seconds. Cutting the file into consecutive 250-row chunks starting at row 1 split 17,731 of those seconds across workers' potential inputs. Only 418 seconds contained more than 250 rows. The other 17,313 split seconds would each fit in one chunk if its boundaries aligned with the records. The busiest second had 393 rows, distributed as 87, 250 and 56 across three chunks (archive rows 2,918,164 through 2,918,556).

For independent worker assignments, decide which question the parent must answer across chunk boundaries. To find a peak per second, sum partial counts by timestamp before taking the maximum. To inspect one burst, send its complete original row range when feasible. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --chunk-rows 250`. This measures input coverage. No worker concurrency, token saving or incident rate was measured.

For the earliest busiest second, a sorted archive admits a smaller worker result. Return counts for the first and last seconds in each chunk (once if equal), plus the earliest highest-count interior second if one exists. Only boundary seconds can extend into the next chunk. Every omitted interior second is already complete and loses to the retained interior candidate on count or the earliest-time tie break. The parent sums partial counts by second and selects the earliest maximum.

At chunk sizes 100, 250 and 1,000, this reducer reproduced the direct peak of 393 rows at second 1123030909 in every replay. With 250-row chunks, it required 55,975 timestamp/count pairs across 18,992 chunks, versus 317,622 pairs for complete per-chunk histograms. These counts describe the data passed between stages of a local replay. For an exact histogram, all tied winners, or out-of-order input, the three-pair rule gives insufficient evidence in general. Run `python bench/survey-loghub-levels.py BGL.zip --bgl-full --compact-peak 250`.

A one-pair shortcut gave a different answer on the same archive. Each chunk returned only its most frequent second and count, breaking ties by earliest second. The parent summed those counts by second and applied the same tie break. With 250-row chunks it selected second 1123030803 with 356 retained rows. Only 250 of the true peak's 393 rows survived selection. With 100-row chunks the shortcut identified the correct second but counted only 356 rows. With 1,000-row chunks it returned the correct second and count. Chunk size alone changed whether the shortcut preserved the winner, its count, or both. The selected second at chunk size 250 actually contained 361 rows. Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --local-winners 250`; substitute 100 or 1000 for the other two comparisons.

A synthetic worker trial tested whether the parent could trust a proposed counterexample. The worker saw only two four-row chunk summaries: timestamp 10 won the first with three rows, and 12 won the second with three. Its conclusion that the global winner was undetermined was correct, and its three citations matched the input. Its final second example failed the premise: the second chunk contained only two occurrences of 12. The parent marked the answer incorrect. A checked witness pair is `[10,10,10,11 | 12,12,12,15]` and `[10,10,10,12 | 12,12,12,15]`, where the bar divides chunks. Both reproduce the reports. The first has an earliest global winner of 10 on a tie, and the second has a unique winner of 12 with four rows. Verify both local reports and the global result before accepting a worker's witness. This single Gemini Flash Lite trial used two requests, 636 input tokens and 1,914 output tokens; there was no matched cost comparison.

Six fresh Gemini Flash Lite delegations repeated the same witness question, alternating the original prompt with one extra instruction: "Before submitting, replay each proposed example against every stated constraint. Recompute the requested result independently for each example. Replace any example that fails a check." Baseline produced 0/3 valid pairs and the playbook 1/3. Each arm reached the correct conclusion in 2/3 answers and cited the source premises accurately in 3/3. One playbook answer was truncated. Completed baseline runs reported 1,908 input and 2,429 output tokens; playbook runs reported 2,088 and 4,480. Three additional baseline attempts returned HTTP 503 with incomplete usage and were excluded from quality scoring. This single-task pilot leaves generalization open. [Blind scores](bench/receipts/peak-playbook-blind-scores.json) and [answers and run measurements](bench/receipts/peak-playbook-trial.json).

On a held-out fleet alert, workers had to list every possible number of affected nodes and give an assignment for each. Exhaustive enumeration found 24 assignments using three nodes and 24 using four. Both blind reviewers agreed on all nine mathematical scores. The original prompt passed 1/3, replay passed 0/3, and replay with at most two replacements passed 0/3. The sole correct answer exceeded the 159-word maximum. Five additional replay attempts returned no tool-backed answer and used 3,520 input and 91 output tokens before retries. Across these two small trials, the replay instruction did not show a consistent advantage. For small finite fleets, the parent can enumerate assignments locally to check both validity and completeness. [Frozen prompt, answers, scores and attempt usage](bench/receipts/alert-overlap-playbook.json).

The nine completed answers took 14 delegation attempts. Counting every recorded attempt gives the following worker usage for the held-out alert.

| Prompt | Tool-backed answer on first attempt | Total attempts | Worker input tokens | Worker output tokens |
| --- | ---: | ---: | ---: | ---: |
| Original prompt | 3/3 | 3 | 1,932 | 666 |
| Replay instruction | 1/3 | 8 | 6,250 | 932 |
| Replay with at most two replacements | 3/3 | 3 | 2,196 | 852 |

The replay instruction needed three attempts for slot 4 and four for slot 9. Every slot eventually returned a tool-backed answer. Across all nine slots, zero answers satisfied both the mathematical checks and the word limit. Availability, answer correctness and format compliance therefore give different results on this fixture. The token totals measure worker usage only. Three slots per prompt are insufficient to attribute the retries to the wording.

The missing fact is how many nodes appear in all three categories. For a union of three, one witness is A={a,b}, B={b,c}, C={a,c}. For a union of four, use A={a,b}, B={a,c}, C={a,d}. Both have one node in each pairwise intersection. The following Python replay counts every ordered assignment to the three named categories and prints `{3: 24, 4: 24}`.

```python
from collections import Counter
from itertools import combinations, product

pairs = list(map(frozenset, combinations("abcd", 2)))
totals = Counter()
for a, b, c in product(pairs, repeat=3):
    if len(a & b) == len(a & c) == len(b & c) == 1:
        totals[len(a | b | c)] += 1
print(dict(sorted(totals.items())))
```

When chunks arrive in file order, the parent can merge adjacent partial counts for the same second and discard each completed group after comparing it to the running peak. This lets the replay stream both stages with a fixed number of timestamp/count pairs. The full 250-row replay still returned 55,975 pairs and the same 393-row peak. An exhaustive check against complete histograms covered 4,290 combinations of short sorted sequences and chunk sizes, including empty input and tied peaks. For parallel workers that finish out of order, restore chunk order before using this streaming merge.

#### How many times did this log event recur?

For an investigation with a structured Loghub event ID, count rows by dataset and EventId and keep their LineIds for citations. To see why the dataset matters, run `python bench/survey-loghub-levels.py LOGHUB_CHECKOUT --event-recurrence` at the pinned revision above. Across 32,000 rows in 16 samples there were 1,363 dataset-and-ID groups. Pooling by ID alone leaves only 341 IDs, of which 166 have multiple distinct template strings.

Of 761 recurring groups, 440 contained several distinct rendered Content values. For each recurring group, selecting rows with Content exactly equal to its first observed message recovered 10,151 of 31,398 rows (32.3%). This is a within-group recall measurement against the supplied EventIds. It does not score substring search or establish that every occurrence belongs to the same operational incident. A worker can investigate representative differences after the local grouping preserves the count and source positions.

For one structured file, use `python bench/survey-loghub-levels.py HDFS_2k.log_structured.csv --event-id E6`. In the pinned HDFS sample it returns 314 matches. The first and last matching LineIds in file order are 3 and 1991, and the first three distinct message examples occur at 3, 6 and 7. Each preview is limited to 240 characters and flags truncation. A SQL comparison checked the most frequent, least frequent and an absent ID in each dataset (48 lookups), including the selected example positions and preview text.

When the event ID is unknown, run the same script on one CSV with `--top-events N`. The report ranks IDs by decreasing count, then by ID in lexical order. It reports how many additional IDs tie with the final displayed count. A top-three cutoff split a tie in three of the 16 samples, and a top-five cutoff split a tie in four. In HDFS, the third displayed ID has 292 occurrences and another ID has the same count. Increase N to include the omitted peers before claiming the shortlist names every event at that frequency. SQL aggregation independently reproduced the ordering, counts and omitted ties for all 32 rankings. The ranking also accepts a one-column EventId export. Across the 16 pinned samples, writing only this column as UTF-8 CSV with LF endings reduced the input from 6,385,858 to 123,887 bytes. All 16 top-five JSON reports were byte-identical when the exports retained their original filenames. The redacted input supports frequency counts. Retrieving source positions or message examples still requires the relevant columns.

Can a 250-record excerpt identify the most frequent event in a 2,000-record sample? For each file the recurrence replay compares the complete set of tied leaders with the leaders of each of eight consecutive excerpts. The first excerpt agreed in nine files and had no leader in common in seven. Across all 128 excerpts the sets matched in 73, overlapped partially in three and were disjoint in 52. The first excerpts also omitted 866 of the 1,363 dataset-scoped event IDs. Preserve the scope of a frequency claim when giving a worker examples. For a file-wide claim, supply full-file counts. The samples retain their published order and establish no guarantee for another sampling scheme.

### Which hour reached the most nodes, and which had the sharpest alert burst?

Across the pinned BGL archive, 640 UTC hours contained a tagged alert with a recorded node ID. In the hour starting June 14, 2005 at 16:00 UTC, 20,480 distinct IDs reported alerts. Its busiest recorded second contained 75 distinct IDs. The archive-wide one-second peak occurred in the hour starting September 8 at 14:00 UTC. That hour reached 1,024 IDs, with 155 in a single second.

When each worker owns complete UTC hours, ask it to deduplicate IDs locally and return one row per occupied hour with the hour start, distinct-ID count, largest same-second count and earliest timestamp attaining that peak. Across 640 compact JSON rows (UTF-8 with one LF each), returning sorted ID lists took 3,444,602 bytes. Substituting their counts took 63,428 bytes, 98.2% less, and preserved both rankings. Encoding each row separately with o200k_base (js-tiktoken 1.0.21) took 1,864,410 tokens for the ID lists and 20,515 for the count rows, 98.9% fewer. The count row was smaller in every hour. Add `--tokens` to the replay to reproduce these payload totals. End-to-end worker and host usage were unmeasured.

If several workers split an hour, an ID can appear in multiple partitions. To recover hourly reach in that case, merge ID sets or regroup by whole hour before counting. If a second is split, its peak likewise requires merging the IDs for that second. Both rankings quantify recorded alert arrivals. Estimating simultaneous outages also requires evidence of how long each outage lasted.

Two synthetic one-line handoffs tested the split-hour case on Groq `openai/gpt-oss-120b`. Both gave disjoint, exhaustive time slices with six and four distinct IDs. With membership unknown, the worker correctly returned the tight bounds of six through ten (754 input and 414 output tokens). With exactly two IDs shared, it returned eight (764 input and 392 output tokens). Each used two requests and read the input. Both cited the only line, although the second used the ambiguous marker `【1:1】`. These small trials check the arithmetic and its interpretation.

Replay with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --hourly-alert-nodes`. The report lists all hours tied on either metric and the earliest peak second within each returned hour.

### Would a clock-minute summary trigger the same fleet alert as a rolling minute?

On June 14, 2005, the busiest UTC clock minute in the full BGL archive began at 16:52:00 and contained alerts from 4,105 distinct recorded node IDs. Across rolling windows of 60 integer seconds, the earliest peak ran from 16:51:26 through 16:52:25 inclusive and reached 4,145 IDs. A hypothetical threshold of at least 4,120 distinct reporting IDs in 60 seconds therefore fires only under the rolling rule.

For workers assigned adjacent time partitions, assign each window to the worker owning its end second. Supply up to 59 preceding seconds of context across each partition boundary. Deduplicate IDs inside each window, then return the largest count and earliest end second attaining it. A per-minute count alone loses both membership and within-minute timing. Replay both definitions with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --minute-alert-nodes`.

### Comparing capture on and off for the request-trace task

Run the same prompt, model, and input file in two fresh sessions of the same host. To exercise the 16 KiB capture threshold while preserving the cited line numbers, append 900 lines of `INFO health probe succeeded` to both copies of the fixture. End each recording at the task answer. Pass the capture-off transcript first.

```sh
node scripts/Summarize-Benchmark.mjs baseline.jsonl capture.jsonl | node bench/compare-capture.mjs
```

The report scores each final answer against the cause and cited lines. A positive difference means the capture run used fewer recorded bytes or reported input tokens. A negative difference can occur when the parent retrieves the original output after already receiving the receipt. Missing usage and incomplete traffic yield null for the corresponding comparison. Claude and Codex expose different traffic and usage fields, so pair runs within one host and keep the model and caching conditions alongside any published result. The synthetic replay regression checks this accounting offline. A live comparison still requires a transcript from each arm.

For a three-arm comparison, run the identical neutral question in fresh sessions with (1) capture off and Minions disabled, (2) capture on with local search only, and (3) capture on with the Minions skill and MCP enabled. Keep the fixture, lead model, and local tools identical. Rotate arm order across repeats. Pass transcripts in that order.

~~~sh
node scripts/Summarize-Benchmark.mjs ordinary.jsonl local.jsonl enabled.jsonl | node bench/compare-capture.mjs
~~~

Use localMinusEnabled to compare enabling Minions with local search. An enabled session can solve the task locally. Each arm reports whether the lead called a worker, even when no receipt arrived. A null observation means the transcript could not establish absence. Check outcomes, unmatched calls, and incomplete usage before interpreting worker token totals.

#### Three-arm Claude Code pilot, 2026-11-28

Claude Sonnet 5.5 ran once per arm in fresh workspaces with identical request-trace fixtures padded with 650 health-check lines. The shared prompt asked Claude to run `cat request-trace.txt`, diagnose request 7f3a, and cite supporting lines. Run order was local search, Minions enabled, then ordinary. The enabled session reported the skill loaded and MCP connected.

| Observed per run | Ordinary | Capture + local search | Capture + Minions enabled |
|---|---:|---:|---:|
| Parent tool-result text (bytes) | 23,318 | 967 | 971 |
| Reported input / output tokens | 4 / 93 | 6 / 431 | 6 / 430 |
| Cache read / creation tokens | 42,780 / 16,418 | 67,945 / 7,821 | 68,649 / 8,182 |
| Host-reported duration (seconds) | 4.76 | 5.36 | 5.13 |
| Cited lines | 4, 7, 8, 9 | 8, 9 | 8, 9 |

All three returned the correct cause. The strict scorer rejected the ordinary answer because line 4 records request acceptance and adds no causal evidence. Ordinary called Bash once. Both capture sessions called Bash, Grep, and Read. Neither invoked a worker. Capture reduced visible tool-result text by about 96% on this lookup, while the additional calls increased cache-read and output tokens. One run per configuration with uncontrolled cache state establishes neither dollar savings nor the value of delegation on a cross-log investigation.

#### Cross-log delegation control, 2026-11-28

Each fresh Claude Sonnet 5.5 session received the same two synthetic 800-line logs. The question asked which revision accounted for the most distinct failed jobs. Answering required matching job leases to applied rollouts, excluding a reverted rollout, and counting a job with ten failures once. With delegation left to Claude, all three configurations found revision r61 and the same four jobs. No worker was invoked. Every response used a Markdown fence despite the request for bare JSON.

| Session | Parent tool-result bytes | Host duration | Worker turns |
|---|---:|---:|---:|
| Ordinary | 2,011 | 6.89 s | 0 |
| Capture with local search | 6,911 | 16.95 s | 0 |
| Capture with Minions available | 1,799 | 9.48 s | 0 |
| Explicit delegation and verification | 70,785 | 38.03 s | 1 |

The fourth session explicitly requested a detailed worker receipt and verification. OpenCode Nemotron 3.5 Lightning Free returned the correct four jobs. All six source excerpts matched their original lines. They identified the winning jobs and leases; verifying the nearest competitor also required checking its failed jobs and rollouts. The parent read both logs after delegation. The worker reported 39,754 input and 1,259 output tokens. The parent reported 10 input, 134,075 cache-read, 42,756 cache-creation and 1,277 output tokens. This control demonstrates a working two-file delegation and the overhead of reading both files again. Each configuration ran once; the explicit control used a different instruction, and dollar charges were unmeasured.

A subsequent replay isolated why the receipt covered only the winner. The worker answer had cited all twelve relevant records. Minions copied the first six into the receipt and omitted the rest. With the updated multi-log excerpt limit, replaying the same answer returned twelve verified records in a 991-byte JSON array, including the runner-up and the reverted rollout. This replay measured excerpt coverage only. Parent verification time and token use require a new live run.

Two fresh Claude sessions exercised the updated receipt with the same synthetic logs and OpenCode Nemotron 3.5 Lightning Free. The first repeated the original prompt. The receipt contained nine verified excerpts, but Claude still issued two Read calls and returned r32 (three jobs). It treated a revert for (d7, r32) as invalidating the whole lease, including its applied r61 rollout. The original prompt left the identity of a rollout ambiguous. Parent tool results totaled 71,881 bytes and host duration was 46.29 seconds.

The second prompt defined a rollout as a (lease, revision) pair and explicitly dropped reverted rows before the join. Claude returned the expected r61 and four jobs. It again read both files. Parent tool results totaled 72,233 bytes over 27.34 seconds; worker usage was 39,524 input and 922 output tokens. Both replies added Markdown and prose despite the JSON-only requirement. Across these runs the expanded receipt preserved more evidence, but it did not prevent rereading. The second prompt changed the task wording, so its latency cannot be attributed to the receipt change.

A verification experiment kept the clarified question and added a search hint to the worker receipt. The hint appeared, but Claude still read both logs (70,801 parent tool-result bytes, 47.65 seconds). It found the correct four jobs and corrected a one-line citation error. A separate positive control explicitly asked the parent to verify with complete Grep matches. Claude made four Grep calls, recovered all 16 failure records and five rollout events, and returned the same four jobs with 11,190 parent tool-result bytes. That run took 93.92 seconds and used a different serving worker (Cloudflare GPT-OSS-120B). Both responses included prose outside the requested JSON. This demonstrates a lower-volume verification method for sparse event logs. The runs do not isolate latency, cost, or whether a skill alone changes the parent's choice. The receipt hint was experimental; the parent skill documents the verification method.

Two fresh sessions then ran from a clean archive of commit 5622561 with the updated skill and identical log fixtures. The first session listed the skill and delegated without invoking it. The second was explicitly asked to invoke the skill first. Its transcript contained the new aggregate-verification instructions. Both sessions used the OpenCode Nemotron free worker and issued unrestricted Read calls for both logs. Parent result text was 70,785 bytes with the skill available and 72,586 bytes with it invoked; host durations were 49.16 and 44.93 seconds. Both identified r61 and the four jobs, and both included extra text outside JSON. In the invoked session, the parent caught a worker tally that omitted j22. The skill alone did not reproduce the reduced context observed when the task explicitly requested Grep. These are single observations per condition.

The incorrect 3–3 tally also exposed a benchmark permission gap. The headless run allowed delegation but omitted the review tool, so the original review never reached routing history. A fresh Claude session with review permission submitted the independently checked verdict against the original delegation and turn. The local worker history then contained one incorrect terminal-task review for OpenCode Nemotron. The headless Claude benchmark runner now allows the review tool; normal user settings were unchanged.

#### Live Claude Code capture check, 2026-11-28

One paired run used Claude Code 2.1.332 with Sonnet 5.5, subscription authentication, fresh workspaces, and identical synthetic logs. The request-trace fixture had a random probe identifier on line 1 and 650 extra health-check lines. Both sessions received the same prompt to run `cat request-trace.txt`, report the identifier if visible in the first result, and diagnose request 7f3a with line citations. Both issued Bash and Grep together. Only the capture arm loaded the Minions PostToolUse hook. Neither arm delegated to a worker.

| Observed per run | Capture off | Capture on |
|---|---:|---:|
| Parent tool-result text, bytes | 19,101 | 920 |
| Tool arguments and result text, bytes | 19,178 | 997 |
| Reported input tokens | 4 | 4 |
| Cache read input tokens | 10,260 | 6,488 |
| Cache creation input tokens | 10,522 | 7,099 |

The baseline Bash result contained the probe identifier, and the model returned it. With capture enabled, the result contained a receipt, the model returned null for the probe, and the saved stdout still contained it. Saved stdout matched the 18,625-byte input file after removing its final LF. Grep returned supporting lines to both parents.

Both answers identified `auth_upstream_timeout`. The baseline included prose before its JSON object. The capture arm cited lines 4 through 9, including three outside the accepted evidence. Both therefore failed the predefined strict score. This pair verifies the Claude hook's behavior on the installed version. Estimating typical token savings or quality requires repeated pairs.

#### Live delegation of captured stdout, 2026-11-28

In a fresh Claude Code 2.1.332 session, Sonnet 5.5 ran `cat request-trace.txt` on the same synthetic fixture. The hook returned a new capture path. Following an explicit delegation prompt, Sonnet passed that path to Minions, which routed the task to OpenCode's `opencode/nemotron-3.5-lightning-free`. The worker used its read tool. Its receipt cited line 8, which we checked against the saved stdout. The parent returned `{"cause":"auth_upstream_timeout","lines":[8]}`, passing both parts of the strict scorer. The random probe identifier appeared in none of the parent tool results.

| End-to-end observation | Value |
|---|---:|
| Parent session duration | 12.94 s |
| Worker duration | 4.37 s |
| Worker input / output tokens | 19,346 / 91 |
| OpenCode-reported worker cost | $0 |
| Parent tool-result text, including the receipt and follow-up tool result | 2,027 bytes |

An independent session given a previously saved capture path reached the same scored answer with the same worker route. Its worker took 5.56 s and reported 12,958 input tokens, 296 output tokens and $0 cost. We verified all six source excerpts it supplied. Both worker verdicts were recorded as accepted. Claude used the subscription for the parent sessions. The delegation prompts differed from the capture-on/off prompts above, so these runs demonstrate that the handoff works and leave the comparative cost and quality question open.

#### When Claude chooses local search, 2026-11-28

We gave Claude Code 2.1.332 with Sonnet 5.5 two synthetic cross-log investigations. Each task ran in fresh direct and Minions-installed sessions with identical input files and the same user prompt. The installed arm used the project installer, the free-sidekick skill, a connected MCP server and the FreeOnly fallback policy. The prompts gave no delegation instructions. We ran each arm once.

| Task | Direct parent tool-result bytes | Installed parent tool-result bytes | Installed worker calls |
|---|---:|---:|---:|
| Diagnose a named tenant across 1,200 gateway lines and 1,600 worker lines | 477 | 455 | 0 |
| Identify a failure confined to one tenant across two 240-line logs | 21,829 | 21,632 | 0 |

For the named tenant, both sessions identified the expired lease in the east pool. Both matched the two failed requests and cited all four lines correctly. Grep handled the lookup cheaply.

For the aggregate task, an independent full join by request ID found 20 Venus requests with `quota_exceeded`. Each other cause appeared for three tenants. Both parents reported the correct cause, tenant, count and a verified example from both files. Both disclosed that they spot-checked request IDs. The headless harness denied shell commands requiring approval in both aggregate runs, and both parents then read the logs. The capture and reminder hooks were off. These figures measure recorded tool-result text. They do not measure billing or a delegation rate across projects.

At Claude Code's suggestion, we repeated the aggregate prompt in a fresh session with explicit instructions to delegate and verify. This run finished after 335 seconds without a verified answer. The parent initially pinned an unrequested route. Two delegations returned unavailable, a follow-up lacked headless tool approval, and one ERNIE response contained only a textual tool invocation despite its completed status. The parent correctly rejected that response. We recorded it as incorrect and added a replay regression: Minions now requests a plain final answer for this ERNIE response shape and rejects repeated markup. The control used the pre-fix worker. This run provides no evidence for forcing delegation on this task.

**Recovery after an unavailable worker.** We disabled the pinned OpenCode route in an isolated FreeOnly project and ran two Sonnet 5.5 sessions on the request-trace fixture. Both received `route_disabled` with zero provider attempts and a conditional suggestion to continue using the parent's own permitted tools. With native fallback disabled, the first session used Grep, found `auth_upstream_timeout` on line 8, and disclosed that it had done the lookup itself. Its extra prose and Markdown fence failed the strict JSON-format scorer. When the prompt gave only the named worker permission to inspect the file, the second session reported the unavailable route and made no file-read or search call. Neither session launched another worker. These checks used a deliberately disabled route, so they show behavior under that condition and do not measure recovery rates.

**Codex CLI as the parent.** We ran Codex CLI 0.171.0-alpha.13.2 as the parent with a subscribed ChatGPT account, in ephemeral read-only sessions in a project whose fallback policy was AllowNative. In the first trial the prompt explicitly asked Codex to delegate. Codex called `delegate` with `nativeFallback: false`, `prefer: "oc-nemotron"` and `timeoutMs: 1`. It received a running receipt, then called `wait_many` with the same delegation ID and turn. One OpenCode Nemotron 3.5 Lightning free worker read the file and took 10,224 ms, with 7,273 input and 84 output tokens. OpenCode reported a cost of $0. The answer named `auth_upstream_timeout` as the exact cause and line 8 as the decisive line, and it passed the strict scorer. Codex recorded 1,038 bytes of tool-result text across the delegate and wait calls.

The second trial used the same project with an isolated worker configuration in which no provider was available. Delegation returned `no_routes_configured` with zero attempts. The prompt allowed only the worker to inspect the file. Codex called `delegate` once, and we observed no native child and no local file read. Each trial ran once, and both prompts explicitly requested delegation. A separate direct control ran on an identical fixture in a fresh read-only workspace. Codex reported that local command execution was blocked by policy and returned no cited lines. The direct answer failed the strict scorer, so this control supplies no comparison of costs for two correct answers. The second trial removed every provider deliberately and says nothing about behavior when real routes are saturated.

**Codex parent: inline log versus explicit delegation.** Two pairs of fresh, ephemeral, read-only Codex sessions used the pinned `gpt-6.2-sol` subscription model as the parent. Both arms had the same Minions MCP server and a FreeOnly project. Each 660-line fixture was the original request trace plus 650 synthetic health lines. The background request IDs differed between pairs. The two files within each pair matched. The inline arm received the numbered log in its prompt. The delegated arm received the file path and an explicit instruction to delegate to the pinned `oc-nemotron` route. All four answers passed the strict scorer. In pair 1 the delegated parent called `delegate` once. In pair 2 it made two successful delegations on the same route, the second to recheck lines 7-9.

| Pair | Arm | Parent input tokens | Cached input | Uncached input | Parent output |
|---|---|---:|---:|---:|---:|
| 1 | Inline log | 34,057 | 13,952 | 20,105 | 16 |
| 1 | Delegated | 161,712 | 146,944 | 14,768 | 525 |
| 2 | Inline log | 34,389 | 13,952 | 20,437 | 16 |
| 2 | Delegated | 190,042 | 174,464 | 15,578 | 727 |

Uncached input is total input minus cached input. These are the parent's counts; worker tokens are not included. The delegated parent had 5,337 and 4,859 fewer uncached input tokens in the two pairs. Its total input was 4.7 and 5.5 times higher, almost all of it cached input, and its output was 525 and 727 tokens against 16. Billing and weekly quota were unmeasured in both arms. The task was easy, delegation was explicitly requested, and only four trials ran. The baseline pasted the full log inline, and no local-search baseline ran. These runs therefore support no claim of monetary or general savings.

## Matched direct, local-search and delegated runs on one host model (2026-11-29)

We ran 54 fresh headless sessions of Claude Code 2.1.332 with the same model (`claude-sonnet-5-5`) on the fixed request trace. Each session started in a new temporary folder holding only a copy of the fixture, received the scorer's prompt (`node bench/request-trace-score.mjs --prompt`) plus "Reply with only that JSON object and no other text," and was scored by the strict citation rule used in the earlier request-trace runs: cause `auth_upstream_timeout`, line 8 required, lines 7 and 9 allowed, any other line rejected. The matrix is three fixtures by three arms by six repeats. Arm order rotated by repeat, so each arm held each position twice per fixture.

| Fixture | Lines (bytes) | Evidence lines |
|---|---:|---|
| small | 660 (18,586) | 7–9, the 650-line padding of the earlier three-arm pilot |
| large | 6,010 (249,053) | 7–9, followed by 6,000 varied log lines with decoy warnings and errors for other requests |
| late | 6,010 (249,053) | 6,007–6,009, the same bytes with the trace last; cited lines are scored after subtracting 6,000 |

A default file read returns the first 2,000 lines, so it cannot reach the evidence in the late fixture. The arms:

- **direct:** no Minions in the folder; the prompt only.
- **neutral:** Minions installed with the project installer (skill, instruction block and MCP server, FreeOnly); the same prompt as direct.
- **explicit:** Minions installed; the prompt also asks for the delegate tool with the file path, and for the parent to check the cited lines itself.

Every arm had the same local tools (Read, Grep, Glob and read-only shell commands). The Minions arms added `delegate`, `wait_many`, `follow_up` and `review_answer`. The test folders configured no capture or reminder hooks. No run had a permission denial or an unfinished result.

Host tokens are the CLI result's usage, summed as in the earlier sections: input, cache creation, cache reads and output. The cost column is the Claude CLI's own `total_cost_usd` for the run. It prices cache reads below fresh input, so it is an estimate and not billing, and it says nothing about subscription limits. Worker tokens come from the local routing history joined by delegation ID, because compact receipts omit attempts.

| Fixture · arm | Strict passes | Host tokens, median (range) | CLI cost estimate, median | Seconds, median | Host turns, median | Tool-result bytes, median | Runs with a delegation | Worker tokens, six runs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| small · direct | 6/6 | 71,224 (67,518–71,231) | $0.0831 | 3.9 | 2 | 21,122 | 0 | 0 |
| small · neutral | 6/6 | 64,251 (60,561–110,857) | $0.0653 | 3.7 | 2 | 257 | 0 | 0 |
| small · explicit | 5/6 | 105,090 (104,266–152,657) | $0.0839 | 14.9 | 4 | 780 | 6 | 24,594 |
| large · direct | 6/6 | 147,268 (145,006–148,876) | $0.1373 | 6.0 | 3 | 48,944 | 0 | 0 |
| large · neutral | 6/6 | 70,374 (62,565–71,299) | $0.0778 | 3.1 | 2 | 257 | 0 | 0 |
| large · explicit | 6/6 | 166,524 (109,399–229,136) | $0.1182 | 16.7 | 4 | 25,057 | 6 | 34,570 |
| late · direct | 5/6 | 147,200 (145,497–148,880) | $0.1368 | 5.6 | 3 | 49,001 | 0 | 0 |
| late · neutral | 5/6 | 67,142 (64,258–71,349) | $0.0718 | 3.3 | 2 | 275 | 0 | 0 |
| late · explicit | 6/6 | 109,518 (104,572–192,294) | $0.0865 | 15.5 | 4 | 1,063 | 6 | 33,871 |

Exact totals over each arm's 18 runs:

| Arm | Strict / lenient passes | Host tokens | Cache reads | Cache creation | Fresh input | Output | CLI cost estimate | Worker tokens | Wall seconds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| direct | 17 / 18 | 2,186,067 | 1,530,667 | 651,236 | 96 | 4,068 | $2.120 | 0 | 96 |
| neutral | 17 / 18 | 1,252,673 | 921,124 | 328,299 | 74 | 3,176 | $1.308 | 0 | 63 |
| explicit | 17 / 18 | 2,420,948 | 1,933,239 | 480,664 | 124 | 6,921 | $1.822 | 93,035 (85,937 in, 7,098 out) | 290 |

**Quality did not separate the arms.** Each arm passed 17 of 18 under the strict rule. The direct miss (late fixture) was correct JSON inside a Markdown fence, which passes under lenient extraction. The neutral miss (late) and the explicit miss (small) cited the request-accepted line (6,004 and 4), which the scorer rejects, as in the earlier request-trace runs.

**Delegation lost to local search on every fixture.** The neutral arm never delegated (0 of 18 runs) and was the cheapest arm throughout. In 17 of 18 runs it used one targeted Grep; the other used a Grep and a Read. Against it, explicit delegation used 63% to 137% more host tokens at the medians (small +64%, large +137%, late +63%), an estimated 20% to 52% more cost, and took 4.1 to 5.3 times as long.

**Against reading the file, the result was mixed.** The direct arm called Read first in all 18 runs, following the prompt's wording, then added a Grep on the 12 large and late runs. Relative to direct, explicit delegation used 48% more host tokens on the small fixture (+1% estimated cost), 13% more on large (−14% estimated cost), and 26% fewer on late (−37% estimated cost). Late is the only fixture where delegation used fewer host tokens than direct reading. How the parent verified mattered more than the fixture. In 13 of 18 delegated runs it checked with a small search or read: median 108,903 host tokens and $0.0849 (range 104,266–140,772 tokens). In the other 5 it re-read the file, with at least 20 KB of results: median 192,789 tokens and $0.1511.

**The installed text changed behavior without a worker.** The neutral arm differs from direct only by the installed Minions files. Its instruction block says to search for a known error string first. Compared with direct, neutral used 10%, 52% and 54% fewer host tokens (small, large, late) and an estimated 21%, 43% and 48% less cost. We did not isolate which installed file caused this, so the gap is associated with the installed text and not shown to come from any one part of it.

**Overheads in the delegated arm.** Eleven of its 18 sessions began with a `ToolSearch` call to load the delegate tool, which added a host turn (median 4 turns against 3 without). Each delegation used 2,119 to 7,411 worker tokens (median 5,314). All 18 were served by NVIDIA `nemotron-3-ultra-550b-a55b`, and none failed.

### Limits

- This is one task: a known request ID and a cause in a synthetic log. One Grep resolves it, and it is the case the installed instructions tell an agent to search first. It does not test cross-file joins, totals or screenshots. The earlier two-file retry diagnosis did favor delegation over a direct read in one pair. It used a separate task and protocol.
- One host version, one model, six runs per cell. Sessions ran one after another, fixture by fixture in the order small, large, late, so cache state is uncontrolled.
- The direct arm followed the prompt's "Read request-trace.txt." A prompt that said "search" would probably make it resemble the neutral arm. The neutral arm is the fair local baseline for judging delegation. The direct arm mainly shows the cost of reading.
- The explicit prompt asks the parent to delegate and to check the citations, which is the behavior under test. The neutral arm shows what the agent did on its own: it never delegated.
- Host tokens include cache reads. The cost estimate is not a bill, and subscription limits were not measured. Free worker tokens are not priced.
- Tool-result bytes are lower bounds for the 11 delegated runs that called `ToolSearch`, whose traffic the summarizer marks incomplete.
- This comparison has no native-subagent arm, so it does not bear on the native-subagent figures earlier in this document.
- A single worker route served every delegation, so other routes are unmeasured.

### Counting benchmark runs without opening every record

At revision `8428d39`, we enumerated all 133 entries in `receiptFiles` and read each receipt and its `/outline` from the local MCP server. We counted UTF-8 bytes of the returned text, excluding the JSON-RPC envelope. On the Windows checkout the full receipts totaled 566,191 bytes and the root outlines totaled 10,595 bytes. Every root outline was smaller. The full-text byte counts depend on checkout line endings. This comparison measures the cost in bytes of inspecting the structure; an outline cannot answer questions about row contents or quality.

For example, to count trials in the matched Claude Code study, its [root outline](sidekick://benchmarks/receipts/matched-direct-vs-minions-2026-11-29.json/outline) lists the field `runs`. The [runs outline](sidekick://benchmarks/receipts/matched-direct-vs-minions-2026-11-29.json/outline/%2Fruns) reports an array of 54 elements. The two response bodies together were 133 bytes; the full receipt was 39,908 bytes. When the field is already known, only the second read is needed. Determining how many trials passed requires inspecting their results.

#### Which successful host sessions failed the quality check?

All 54 host sessions in this receipt reported `status: "success"`. Three failed the strict scorer. The following command prints the zero-based run index, fixture, arm, repeat, worker call count, host status, answer grade and citation grade for each failure. Run it in the Minions checkout.

```sh
node -e "const {runs}=require('./bench/receipts/matched-direct-vs-minions-2026-11-29.json'); console.log(JSON.stringify(runs.flatMap((r,i)=>r.strict.passed ? [] : [[i,r.size,r.arm,r.repeat,r.workerCalls,r.status,r.strict.answerCorrect,r.strict.citationsCorrect]])))"
```

Run 11 (small, explicit delegation, repeat 4) made one worker call and failed the citation grade. Run 45 (late, direct read, repeat 4) failed both grades. Run 48 (late, neutral, repeat 5) failed the citation grade. Runs 45 and 48 made zero worker calls. These counts describe participation; they do not identify what caused a grading failure.

We cross-checked the result by reading `/runs/{i}/strict/passed` for every index, then fetching the three failing rows. The 57 MCP reads returned 2,306 bytes of resource text. One local pass over the same receipt produced the identical result in 144 UTF-8 bytes of compact JSON excluding the trailing newline. For a checkout-wide aggregate over a nested field, run the local filter. For a known record and field, use a pointer read.

With the nested [strict-failure lookup](sidekick://benchmarks/receipts/matched-direct-vs-minions-2026-11-29.json/records-by-path/0/%2Fruns/%2Fstrict%2Fpassed/false), an MCP-only host can get indices 11, 45 and 48 in one request, then open just those three records to check worker participation. The field pointer is relative to each row. The existing `records` lookup still treats its field as a literal member name.

A live test supplied a synthetic 45-row JSON report with one failed score and random names. On NVIDIA's `poolside/laguna-xs-2.1`, the worker used `find_json_records` and `read_json_value`. We checked its scalar evidence at `/runs/26/name` against the generated fixture. The returned name matched. Its formatted JSON used the row pointer `/runs/26` and the prose supplied the field pointer. A consumer requiring a bare JSON object would need to reject that format. Receipt `816bea0c-dc16-4968-81cd-643060fdae52` reported 11,297 input tokens, 463 output tokens and 7.00 seconds. An earlier NVIDIA run completed both tools but failed our combined answer-and-evidence check; a Groq run was rate-limited. This verifies live field retrieval for one route and fixture. For a known predicate over a local report, the lead can still filter the file directly.

#### Nested search across the receipt corpus

We checked the MCP search at `b17b768` against an independent Python scan of the 133 packaged JSON receipts. For each array containing object rows, the scan enumerated scalar leaves at least two path components below each row. It grouped the row indices by path and exact value for booleans, nulls and strings up to 32 characters, then tested the two most frequent groups per array (ties sorted by the path tuple and Python's JSON literal). It followed every returned cursor and compared the ordered indices with those collected from the raw rows.

There were eligible cases in 59 receipts and 147 arrays. All 270 queries agreed: 229 string, 37 boolean and four null comparisons. In 31 queries some rows lacked the selected path. Two queries required pagination, giving 274 MCP reads in total. These results cover the sampled paths and values in this corpus. Numeric spellings and duplicate-key ambiguity are tested separately by the routing regressions.

Run `python bench/survey-receipt-search.py` to replay the short-string, boolean and null cases. Add `--numeric` to sample numeric fields using their exact JSON spelling. The numeric replay found eligible fields in 48 receipts and 98 arrays. All 194 queries agreed with the independent row scan, including 17 with missing fields and two requiring pagination (198 MCP reads). Both modes check each page and its continuation index using only local files.

### Equal-quality comparisons by repeat

For the number of runs alone, read the [runs outline](sidekick://benchmarks/receipts/matched-direct-vs-minions-2026-11-29.json/outline/%2Fruns). Its 28-byte JSON response reports an array length of 54. Reading the full runs array returned 37,025 UTF-8 bytes. Both measurements cover MCP resource text only. To locate direct-arm runs by index, the [record search](sidekick://benchmarks/receipts/matched-direct-vs-minions-2026-11-29.json/records/0/%2Fruns/arm/%22direct%22) returned all 18 indices in 80 bytes of resource text. A separate local scan of the archived receipt confirmed every index.

Pair each explicit delegation with the same fixture and repeat in the comparison arm. Include a pair only when **both** answers pass the strict answer and citation rubric. A win means the explicit run used fewer host tokens including cache traffic. All runs, including quality failures, remain in the table above and in the receipts. Each arm passed 17 of 18 runs, but the failures occurred on different fixture/repeat pairs. On small repeat 4, explicit delegation gave the correct cause with incorrect citations. On late repeat 4, direct inspection missed both the cause and citations. On late repeat 5, the installed parent gave the correct cause with incorrect citations. Against each baseline there were 16 pairs where both passed, one where only delegation passed and one where only the baseline passed. The replay reports those outcomes alongside token wins and identifies missing or unscored pairs separately.

| Fixture | Wins vs direct / qualifying pairs | Wins vs installed parent using search / qualifying pairs |
|---|---:|---:|
| Small | 0/5 | 1/5 |
| Large, evidence first | 3/6 | 0/6 |
| Large, evidence last | 4/5 | 0/5 |

In the five qualifying late-evidence pairs against direct inspection, the direct parent used 734,285 host tokens in total and delegation used 658,820 (10.3% fewer). The direct parent read and then searched. For the five qualifying pairs against a single targeted search, search used 337,012 tokens and delegation used 571,098. The excluded repeat can differ between comparisons. In the small fixture the one search-arm loss also included a parent Read. No passing single-Grep run lost to its paired delegation. Some later sessions ran after an edit to the body of the project skill. The receipts show no explicit Skill tool invocation; this study does not isolate that edit.

Elapsed time changed the trade-off for interactive debugging. Across the 16 qualifying comparisons with direct inspection, delegation used fewer host tokens in seven and finished faster in zero. Against the installed parent, it used fewer host tokens in one of 16 and finished faster in zero. The lower CLI price estimate tracked the host-token win in each individual pair. The two baselines reuse delegated runs. These comparisons describe foreground latency on this trace. Background work overlapping an independent parent task needs a separate measurement.

Fresh input (ordinary input plus cache creation) and cache reads can move in opposite directions. On the small fixture, delegation used fewer fresh input tokens in three of five qualifying pairs against direct inspection. It used fewer total host tokens in zero of five. In the late-evidence pairs against direct inspection, delegation used 128,357 fresh input tokens versus 214,203 and 528,423 cache-read tokens versus 518,787. Against targeted search on that same fixture, delegation used more fresh input and more cache-read tokens in every qualifying pair. These are host usage counters. The receipt contains no subscription quota measurement.

Across the 16 strict pairs against direct inspection, delegation reduced host tokens in seven pairs and the combined reported host and worker token count in six. Late-evidence repeat 3 accounts for the difference. Direct used 147,206 host tokens. Delegation used 140,772 host tokens plus 6,459 worker input and 527 worker output tokens, for 147,758 combined. Against the installed parent, the single host win also remained a combined win. The combined column counts only pairs with complete worker counters and matching call and turn counts. It adds provider-reported token units across different models; it does not measure money, compute or quota consumption.

Recompute the per-fixture counts from the published receipt without a provider account:

```sh
node bench/matched-direct-vs-minions.mjs pairs --receipts bench/receipts/matched-direct-vs-minions-2026-11-29.json
```

### Reproduce and receipts

```sh
node bench/matched-direct-vs-minions.mjs run --out DIR --sizes small,large,late --repeats 6
node bench/matched-direct-vs-minions.mjs report --out DIR --receipts receipts.json
```

The runner uses `bench/fixtures/padded-trace.mjs` for the fixtures, `scripts/Summarize-Benchmark.mjs` for token and traffic accounting, and the request-trace scorer. It needs a signed-in Claude Code, the `claude-sonnet-5-5` model and a configured free worker, and it writes its transcripts to `DIR`. Compact receipts for all 54 runs are in [`bench/receipts/matched-direct-vs-minions-2026-11-29.json`](bench/receipts/matched-direct-vs-minions-2026-11-29.json). They hold the fixture hashes, the prompts and allowed tools, each run's token, turn, duration, cost-estimate, tool-call, worker and scoring fields, and no transcripts, local paths or file contents. Compared with local search, these runs agree in direction with the single pairs earlier in this document, where delegation added host tokens: +135% on the 480-line log, +34% against native search on the 5,000-line log, and +210 tokens on Claude Code's 100-line lookup.

## Screening edits for changes in meaning

Can a free worker flag sentence rewrites that need an editor? Gemini Flash Lite saw sentence pairs and source IDs from the human-labeled PAWS-Wiki test split. The prompt asked whether the meanings were equivalent. Labels stayed with the scorer. The pilot used 24 consecutive pairs. A replication took twelve pairs from each of eight evenly spaced offsets in the same split. [PAWS by Zhang, Baldridge and He](https://github.com/google-research-datasets/paws)

| Measure | Pilot | Replication |
| --- | ---: | ---: |
| Worker agreement with human labels | 21/24 | 80/96 |
| Local word-multiset rule agreement | 12/24 | 46/96 |
| Meaning changes flagged | 10/12 | 39/49 |
| Paraphrases incorrectly flagged | 1/12 | 6/47 |
| Reported worker tokens (input / output) | 2,712 / 314 | 10,931 / 1,260 |

In a second review, fresh workers on the same route saw the 51 accepted pairs with the sentences reversed and the batches regrouped. The combined review queue grew from 45 to 55 items and caught four additional changes. Six more paraphrases were flagged, and six real changes still escaped both passes. The second pass used another 7,710 input and 814 output tokens. These public samples measure prioritization accuracy. Parent tokens, editor time and prior model exposure to the dataset are unknown.

One 12-item reply used positions 1 through 12 in place of the source IDs. A retry listing the exact IDs restored a usable mapping. The replay retains the invalid reply and includes its tokens. For new tasks, the installed skill provides validate-batch.mjs for answers requested as arrays of ID-label pairs. The historical replies here used objects.

Replay the frozen answers locally with Node. Add `--verify-source` to either of the first two commands to check labels and the word-comparison baseline against the public dataset mirror.

```sh
node bench/score-paws-meaning.mjs
node bench/score-paws-meaning.mjs --replication
node bench/score-paws-second-review.mjs
```

[Initial receipts](bench/receipts/paws-meaning.json) · [Replication receipts](bench/receipts/paws-meaning-replication.json) · [Second review and retry](bench/receipts/paws-second-review.json)

## Selecting documentation PRs for release notes

Two samples asked whether merged PR titles predict the documentation labels applied by maintainers. In the initial 37 scikit-learn PRs, Gemini Flash Lite and a DOC-prefix rule made the same predictions, finding 12/13 documentation PRs with zero false positives. A second snapshot covered 300 merged PRs from pandas, NumPy, Matplotlib, SciPy and scikit-learn. The prefix found 35/50 labeled PRs with six false positives. A generic expression proposed by Claude Code without access to the sampled titles or labels found 46/50 with eleven false positives. The expression runs locally and is included in the replay.

SciPy had the most missed prefix matches, so we sent all 64 of its titles to Gemini in four batches. The worker and the broader expression made identical predictions: both found 17/20 documentation PRs and flagged zero extra PRs. The worker used 4,132 input and 884 output tokens. Its answers passed the installed batch validator. The broader expression also introduced three false positives in the 34-PR scikit-learn snapshot, where the prefix alone matched every label. For retrospective digests, use recorded labels directly when available. For title-only triage, evaluate a local rule on the project's historical labels before allocating a worker.

A four-batch format replay tested the original saved answers without another model call. Both scikit-learn batches (19 and 18 IDs) passed the default label validator with one enclosing JSON fence. They agreed with the stored labels on 18/19 and 18/18 items respectively. Both failed `validate-batch.mjs --strict-json` before scoring. As plain-JSON controls, the 15-ID [Crossref reply](bench/receipts/crossref-pair-review.json) and seven-ID [Linguist reply](bench/receipts/linguist-keyed-review.json) passed both format policies. Choose the policy to match the downstream parser. This deliberately contrasting sample does not estimate a worker-wide failure rate.

These snapshots measure agreement with labels at collection time. The worker comparison in the second snapshot covers only SciPy. Editor effort, parent tokens and savings were unmeasured. Run `node bench/score-pr-documentation.mjs` for the original pilot and add `--cross-project` for the 300-PR snapshot. [Pilot](bench/receipts/pr-documentation-label.json) · [Five-project snapshot and worker answers](bench/receipts/pr-documentation-cross-project.json)

The two local rules disagreed on 16 of the 300 PRs. A single Gemini Flash Lite call received only those titles and repository names, with labels withheld. Keeping the local decisions for the other 284 gave 286/300 correct versus 285/300 for the broader rule alone. Both found 46 of the 50 documentation PRs. Delegation removed one false positive, leaving ten. The extra call used 1,174 input and 314 output tokens. On this snapshot, disagreement filtering reduced the worker input to 16 titles, but yielded little improvement over local classification. This is a retrospective test on the same snapshot; it does not measure parent tokens or editor time.

How many errors could this selection rule actually reach? Of the broader rule's 15 mistakes, five were among the 16 disputed titles. The other ten occurred among the 284 titles where both rules agreed. Even perfect review of every disagreement would therefore have reached at most 290/300 on this snapshot. The worker corrected one of the five reachable mistakes and introduced zero. Its single change was scikit-learn PR 34726, whose title concerned a bot posting a comment when linter logs were missing. The local expression matched “comment,” while the recorded documentation label was false. The cross-project replay prints the IDs of corrected and introduced errors and computes the ceiling from the stored labels.

To check the cases skipped by that policy, we sorted the 284 agreement cases by SHA-256 of the repository-qualified PR ID and took the first 32. A fresh Groq GPT-OSS 120B worker received the titles and IDs with both local predictions and recorded labels withheld. Eight titles carried the documentation label. The worker and both local rules made identical predictions, matching 30/32 labels. All three missed NumPy #32831 (a release procedure update) and SciPy #26032 (a UFunc wrapper). Both local and worker decisions are predictions of historical labels from titles alone. The worker used 1,634 input and 1,773 output tokens over two requests and recovered neither miss. This sample used a different model from the disagreement run and cannot rank the two routing policies. The cross-project replay regenerates the sample and checks each returned ID before scoring. [Blind audit receipt](bench/receipts/pr-agreement-audit.json)

A fresh run on the same Groq route received the same 32 titles plus up to eight changed filenames per PR from GitHub. The input contained 101 paths and marked four lists as truncated. The worker recovered both previous misses but introduced four false positives, scoring 28/32 against the labels. For example, pandas #71261 changed a release-note file, the resampling implementation and its test. Scikit-learn #34789 similarly changed an enhancement note, implementation and test. Neither PR carried the documentation label in the snapshot. The worker used 3,058 input and 2,194 output tokens over two requests. Each input format ran once. File paths provide evidence for whether documentation changed; reproducing a maintainer's label is a separate task. [Changed paths and worker answer](bench/receipts/pr-agreement-paths.json)

## Reviewing summaries against their source articles

RAGTruth provides human-marked spans in generated drafts. We treated a draft as flagged when it contained at least one marked span. Two short articles (travel and entertainment) each had six good-quality test drafts. Gemini Flash Lite received only the article and drafts. In the binary trial it flagged two of four annotated drafts and one of eight unmarked drafts. In a fresh quote-location trial it returned three verbatim passages. All three occurred uniquely in the corresponding drafts; two overlapped human-marked spans, neither matched the exact boundaries, and the remaining quote came from an unmarked draft. The binary calls used 2,579 input and 182 output tokens; the quote calls used 2,679 input and 191 output tokens. [Pinned RAGTruth corpus](https://github.com/ParticleMedia/RAGTruth/tree/c103204b9ce28d6bbad859304bf30de72b8ed8fe/dataset)

A local rule flagged drafts containing a digit-written number absent from the source after normalizing thousands separators. Here are the results on the same twelve drafts, with queues scored against annotations.

| Review queue | Annotated drafts found (of 4) | Unmarked drafts flagged (of 8) |
| --- | ---: | ---: |
| Numeric rule | 4 | 0 |
| Gemini binary review | 2 | 1 |
| Either method flags | 4 | 1 |

The pilot overstates the general performance of the numeric rule. Across all 900 summary test drafts from 150 articles, it flagged 229 drafts, of which 66 had an annotation and 163 were unmarked. It missed 138 of 204 annotated drafts. In only 25 flagged drafts did a novel numeric token also appear inside a marked span. Use a verified quote to locate the claim for inspection. An unflagged draft still needs verification when factual accuracy matters. Worker generalization beyond the two articles, editor time and host-token savings remain unmeasured.

The following commands take the pinned source_info.jsonl and response.jsonl files in DATASET_DIR. The numeric survey checks the hashes of both. The two pilot receipts contain the worker replies and row IDs.

```sh
node bench/survey-ragtruth-numbers.mjs DATASET_DIR --matched
node bench/score-ragtruth-summary.mjs DATASET_DIR/response.jsonl
python bench/score-ragtruth-quotes.py DATASET_DIR/response.jsonl
```

[Binary replies](bench/receipts/ragtruth-summary.json) · [Quote replies](bench/receipts/ragtruth-quotes.json)

A fresh Claude Code Sonnet 5.5 pair reviewed the six national-park drafts. Direct review scored 4/6 (one missed marked draft and one extra flag) in 6.7 seconds with 60,569 host tokens. The parent using a verified Gemini Flash Lite worker scored 5/6 (both marked drafts found, one extra flag) in 16.1 seconds with 158,828 host tokens. Host totals include cache reads and writes. CLI list-price estimates were $0.0104 and $0.0336. The delegated workflow included tool discovery and two shell calls. An initial setup attempt had no enabled Gemini route and the parent answered directly; both initial runs are retained in the receipt and excluded from the connected comparison. One pair with different cache states establishes neither equal-quality savings nor a repeatable accuracy gain. [Host prompts, tool names and usage](bench/receipts/ragtruth-host-pair.json)

With the same two inputs and binary prompt, the pinned NVIDIA Nemotron route caught three of four annotated drafts, raised one false alarm and scored 10/12. Gemini Flash Lite had scored 9/12. The two models agreed on eleven drafts. NVIDIA used 2,790 input and 2,974 output tokens across the two completed reads. Separate pins to OpenCode DeepSeek and OpenCode Nemotron returned free-usage limits or local cooldowns. Groq also produced no completed answer (rate limiting and a rejected request). Their available attempt usage is retained in the binary receipt. Treat these as observations from one run per route and source; only completed answers have accuracy scores.

## Reading values and differences from chart images

Gemini Flash Lite answered six human-authored ChartQA test questions about three public charts. Five answers exactly matched the dataset strings. For the sixth, it returned 6% where the answer was 6. The two green bars showed 29% and 23%, a difference of six percentage points. Ask for the unit explicitly when chart answers feed into reports. The scorer preserves the distinction. It uses strict answer strings, without a numeric tolerance. [ChartQA dataset mirror](https://huggingface.co/datasets/HuggingFaceM4/ChartQA)

The worker saw only each chart image and its two questions. Three calls used 3,603 input and 84 output tokens. The initial staging attempt used an internal directory and failed locally before provider inference. The successful trial used public benchmark fixture paths. The receipt records the dataset rows, image hashes, answers and usage. The six rows cover only three images, and no parent-token baseline was measured. [Frozen receipt](bench/receipts/chartqa-pilot.json) · [Offline scorer](bench/score-chartqa.mjs)

To inspect the original worker inputs, run `python bench/replay-chartqa-images.py --output chartqa-pilot-images` with a new output directory. The [image replay](bench/replay-chartqa-images.py) retrieves public dataset rows 0, 2 and 4, verifies their questions and matches the downloaded bytes to the three recorded SHA-256 digests before saving them. The inputs are two PNGs and one JPEG. The corresponding upstream chart PNG files have different byte digests. Use the verified inputs when investigating exactly what the worker saw.

We also compared all decoded RGBA channels with Pillow 11.3.0. Rows 0 and 2 each had **zero differing pixels out of 510,000**, despite the different PNG bytes. For row 4, the worker JPEG and upstream PNG had matching dimensions (309 × 343), but 66,777 of 105,987 pixel positions differed in at least one channel. The two PNG sources can stand in for rows 0 and 2 when comparing decoded RGBA arrays. Use the verified JPEG for row 4. The count alone cannot establish whether a printed number changed or became harder to read.

Given those measurements, an UnoRouter GPT-OSS-120B worker suggested substituting the source charts generally and repeated the pixel count when asked about numeric chart labels. We marked that answer incorrect: it missed the row-4 exception and supplied no evidence about the labels. Two requests used 775 input and 463 output tokens. Run `uv run --no-project --isolated --with Pillow==11.3.0 python bench/replay-chartqa-images.py --compare-pixels` to repeat the six-image check without saving images locally.

We then tested the row-4 chart with four fresh Gemini Flash Lite image calls in JPEG, PNG, PNG, JPEG order. Each worker saw one image and the same question asking for the lowest bar, the two green values and their difference in percentage points. All four returned 23, [29, 23] and 6, matching the verified series mapping and the [source table](https://raw.githubusercontent.com/vis-nlp/ChartQA/044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test/tables/8127.csv). Each call used 1,188 input and 37 output tokens. We observed identical answers on these questions despite the pixel differences. This single-chart test measures neither general JPEG robustness nor parent-token savings. [Exact prompt, source hashes, answers and usage](bench/receipts/chartqa-encoding-pair.json)

A second trial requested the bar labels, displayed numbers and chart unit, leaving arithmetic to the host. The three fresh Gemini calls reproduced all 21 label/value pairs and all three units on visual inspection. Local counts, comparisons and subtraction then matched the six reference answers. The gap between 29% and 23% was six percentage points. The transcription calls used 3,633 input and 238 output tokens versus 3,603 and 84 for direct answers. The receipt preserves the raw replies and visually verified values. These are the same three images, and the local calculations were written for the six known questions. This demonstrates a reproducible workflow on those images; general chart accuracy and parent savings remain unmeasured.

The authors also publish per-chart CSVs. A filename join at a pinned revision found a CSV for every one of the 1,250 human test questions (625 distinct charts). The six pilot questions matched the original question text, labels and chart IDs. The three CSVs reproduced all 21 visually checked operands. This verifies filenames across the split and table contents for the pilot only. For the green-bar question, the CSV names the series and the chart legend supplies the color mapping. Where a source table is available, read it locally for values and consult the image for visual encodings the table omits. Run `python bench/survey-chartqa-tables.py` with network access to repeat the coverage and operand checks. [Author-provided tables](https://github.com/vis-nlp/ChartQA/tree/044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test/tables)

Color words from a fixed 13-term vocabulary occurred in 204/1,250 questions across 170 charts. This is a wording count. Two further examples illustrate why a matching CSV filename does not establish completeness. Gemini Flash Lite mapped all three requested color/series associations correctly. In chart 1366 the China/More CSV cell was NaN, while the image clearly printed 17. A targeted image read returned 17; the three green values (17, 19, 29) average to 21.7 rounded to one decimal, while the dataset label is 21.6. For chart 1392, interpreting the question as the ratio of the green and blue series minima gives 58/24 = 2.4167; the supplied label is 1.216666667. Preserve the question interpretation, operands and source disagreement when reporting either result. The three image calls used 3,523 input and 41 output tokens. [Legend and cell reads](bench/receipts/chartqa-legends.json)

A systematic sample took every tenth CSV in the sorted list of 625 human-test chart filenames. Eight of the 63 sampled tables contained explicit missing markers. All 46 markers were NaN, across 831 expected cells after the first column. Every row had the width declared by its header. These counts cover markers and widths; a table without either issue can still contain an inaccurate value.

For the first affected table in filename order, the Georgia series begins after 1991. Its 1991 CSV cell was NaN and visual inspection found no point or printed value for that year. Asked for an exact printed value or null, Gemini Flash Lite returned null (1,189 input tokens, one output token). Preserve an absent observation when the image provides no value. Run the table survey with `--sample-cells` to replay the sampling rule and inspect its findings. [Source chart](https://github.com/vis-nlp/ChartQA/blob/044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test/png/04960398003706.png)

The full survey covered all 625 human-test tables. Across 7,959 expected cells after the first column, 71 tables contained 290 explicit missing-value markers, all NaN. Every row matched its header width. These checks cannot detect omitted rows or columns, or establish which missing cells have a value visible in the image. Run `python bench/survey-chartqa-tables.py --all-cells` to reproduce the counts.

## Finding failure evidence in public CI logs

LogChunks 1.0.0 contains 797 manually annotated Travis CI logs. The offline baseline searched for six fixed failure words, took the first three and last three matches, and kept each match with two lines of surrounding context. It never used the authors' search keywords or chunk annotations to select lines.

Of 797 annotations, 367 matched a unique contiguous sequence of exact lines after decoding and splitting lines. Another 414 had no exact match and 16 matched multiple locations. Across the 367 scorable cases, the search returned 5,950 of 1,007,438 log lines. It retrieved at least one annotated line in 163 cases (44.4%) and the entire annotated chunk in 74 (20.2%). Partial overlap can be an uninformative stack frame. Even complete retrieval does not establish a correct diagnosis. Exclusions may materially bias the result.

Download LogChunks.zip from the [authors' release](https://zenodo.org/records/3632351) and run `python bench/survey-logchunks.py PATH_TO_ZIP`. The script checks the release checksum. This baseline measures evidence retrieval. A matched parent-search and verified-worker comparison is still needed to measure diagnosis quality and host usage.

To check sensitivity to terminal formatting, repeat with `--display`. This removes ANSI SGR styling and trims outer spaces and tabs for alignment only. It keeps line positions, requires a unique contiguous match, and runs the keyword search on the original lines. Of the same 797 annotations, 462 aligned uniquely, 16 were ambiguous and 319 had no match under this rule. On those 462 logs the fixed windows included some annotated evidence in 195 cases (42.2%) and the whole chunk in 84 (18.2%). They selected 8,252 of 1,598,455 lines. The change in percentages reflects a different scorable population. Keep both modes when reporting results.

### Live worker check on a missed passage

From the checksum-pinned archive, we selected the first example in sorted annotation-file order (XML order within each file) with 80–400 lines, a unique exact chunk of 1–5 lines, and zero overlap with the fixed search windows. This deliberately selects a search miss. The result was Travis job 172062089 in soulmachine/leetcode (384 lines). We passed the log with terminal styling removed and environment-sensitive lines redacted in place. The worker received the diagnosis question and file, without the label or search result.

The worker identified the missing Rakefile and cited lines 374–375, exactly the annotated span. We checked both lines against the original archive. The receipt's sourceLines included the first line of the range, so verifying the second required a local read. Gemini Lite encountered HTTP 429 after reporting 1,295 input and 70 output tokens (partial usage). OpenCode DeepSeek V4.1 Flash Free completed with 12,466 input and 297 output tokens, reporting zero USD for that attempt. A parent reading the last 20 lines would also see the complete evidence. This single case tests diagnosis and failover. It provides no measured parent-token advantage.

### How often does the end of the log explain the failure?

We added two local comparisons on the same pinned logs. One reads the last 20 lines. The other combines those lines with the fixed search windows and counts overlapping lines once. Each column counts logs where the selected lines contain the entire annotated passage.

| Alignment | Scorable logs | Search windows | Last 20 lines | Both |
| --- | ---: | ---: | ---: | ---: |
| Exact | 367 | 74 | 134 | 179 |
| Display-normalized | 462 | 84 | 143 | 200 |

For the 462 display-normalized logs, combining the reads returned 16,058 lines in total (about 35 per log). It overlapped at least one annotated line in 294 cases and missed the annotation entirely in 168. Tail inspection is a reasonable first step for an unspecified CI failure. A final exit status alone may be insufficient, and a log can have relevant evidence outside both selections. The numbers measure line retrieval only. Both commands documented above now print these comparisons.

### Matched host pilot on Travis job 172062089

Two fresh Claude Code sessions using claude-sonnet-5-5 received identical copies of the 384-line public fixture and the same one-sentence diagnosis request. The second project had Minions installed with FreeOnly fallback and an extra instruction to delegate and verify the citation. Direct ran first. Both correctly identified the missing Rakefile and cited decisive line 375. The delegated arm also cited line 374, completing the two-line human annotation.

| Host arm | Observed tools | Input | Cache write | Cache read | Output | Total host tokens | Wall time |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | Glob, Read | 6 | 18,590 | 75,338 | 300 | 94,234 | 4.8 s |
| Explicit delegation | ToolSearch, delegate, Grep | 10 | 13,473 | 109,104 | 504 | 123,091 | 32.1 s |

The delegate receipt recorded a worker error on NVIDIA Nemotron and completion on OpenCode Nemotron 3.5 Lightning Free. The compact receipt omitted worker token and cost fields. Host totals sum the four displayed usage categories, including repeated cached input; they do not measure billing or quota impact. Explicit delegation used 28,857 more host tokens (31%) in this pair. The direct host chose to read the log, so this comparison measures its actual behavior, not an optimized tail-only approach. One ordered pair on a previously selected keyword-search miss cannot establish a typical CI outcome.

### Can the first-project prompt distinguish a failed stage from its cause?

Two fresh Claude Code sessions used Sonnet 5.5 and the [first-project prompt](README.md#pick-a-first-task-in-your-project) in temporary FreeOnly projects. With the complete [11-line demo](demo/asset-build.log), the host identified the recovered cache retry (lines 2–4), the missing pause icon and failed manifest stage (7–8), and skipped packaging (10). In the second project we removed only line 7, the diagnostic naming the missing input. The host correctly cited the renumbered manifest exit (7), skipped packaging (9), and final build exit (10). It left the manifest failure cause unknown and requested the stage output. Both sessions used one shell call and zero worker calls. This tests the prompt's direct-search path on two synthetic inputs. It does not measure delegation savings.

A paired worker control tested attribution across attempts. Each capture contained the same seven rows below. Only the attempt ID on line 6 changed between trials.

```text
run=Q1 stage=asset-manifest enter
run=Q1 stage=asset-manifest error: icons/pause.svg missing
run=Q1 stage=asset-manifest exit=2
run=Q2 stage=asset-manifest enter
run=Q2 stage=asset-manifest exit=2
run=Q2 stage=asset-manifest stderr (buffered): cannot write manifest: disk quota exceeded
run=Q2 stage=package-web skipped because prerequisite asset-manifest failed
```

Two fresh Groq GPT-OSS 120B delegations received the same question about Q2. With Q2 on line 6, the answer attributed exit 2 to the disk quota and the receipt quoted lines 5 and 6. With Q1 on line 6, the answer reported Q2's exit 2 and left its cause unknown. Its receipt quoted line 5; checking the absence of a Q2 diagnostic required inspecting all seven rows. Neither answer attributed Q1's missing icon to Q2. The two trials used four worker requests, 1,665 input and 520 output tokens in total. This checks interpretation on one synthetic pair and does not measure host savings.

## Dependency license inventory and ambiguous reference texts

A dependency inventory may ask which license expression a package explicitly declares. In SPDX license-list-XML v3.25.0, 738 top-level text fixtures in simpleTestForGenerator have 699 distinct byte sequences. Across 15 groups, 54 fixture names share their entire contents with another name. For example, the GPL-2.0-only and GPL-2.0-or-later fixture bytes are identical. Collapsing ASCII whitespace leaves 693 distinct texts and 61 names in 16 groups. Counts describe fixtures including historical names and exceptions. They do not estimate prevalence in packages or implement the complete SPDX matching rules.

Look up explicit declarations locally. When a worker must reconcile long notices or multiple manifests, ask it to cite each declaration, preserve operators and report unknown or conflicting evidence where appropriate. An exact text lookup yielding several candidates cannot by itself resolve which expression a package declared.

In a four-line synthetic check, Gemini Flash Lite recovered both explicit expressions and correctly reported unknown for a third package with only ambiguous matching text. Its three citations matched the supplied lines. The call used 604 input and 113 output tokens. A parent could read the same four lines directly; this checks worker behavior only.

Download the [pinned SPDX archive](https://codeload.github.com/spdx/license-list-XML/zip/f6fb03d8e91cc6f7c40b5cfb6557b520278a37d0) and run `python bench/survey-spdx-fixtures.py PATH_TO_ZIP` to list every collision group. Consult the [SPDX matching guidelines](https://spdx.github.io/spdx-spec/v2.3/license-matching-guidelines-and-templates/) for the broader matching procedure.

A paired synthetic worker check changed only the collector's coverage statement. Both five-line inputs began with `Collector scope: runner-emitted ERROR diagnostics for attempt B, stage pack.` and ended with these records in order:

```text
attempt=A stage=pack ERROR missing icon
attempt=B stage=pack INFO start
attempt=B stage=pack EXIT 2
```

The question was “Did B emit a scoped ERROR? What caused its exit? Cite ledger and stage lines as terminal:N, under 60 words.” Each fresh Groq `openai/gpt-oss-120b` delegation used two requests and read the capture.

| Line 2 | Expected answer about B | Observed answer | Worker tokens (input / output) |
| --- | --- | --- | --- |
| Coverage complete; every scoped event is recorded. | No scoped ERROR. Cause unknown. | Claimed B emitted an ERROR, citing line 1. | 786 / 234 |
| Coverage partial; records 43 through 49 lost, severity unknown. | Emission unknown. Cause unknown. | Claimed B emitted an ERROR and that it caused the exit. | 764 / 298 |

Both answers correctly cited the exit on line 5. Both misread the collector description on line 1 as an event. These two observations motivate checking the event and its attempt ID before accepting a citation. They provide no estimate of the model's general accuracy or token savings.

A [follow-up with verbatim inputs, prompts and answers](bench/receipts/ci-retry-coverage.json) used three fresh six-line captures with one baseline and one guided Groq `openai/gpt-oss-120b` call per capture. Each contained an ERROR for the wrong attempt and another for the wrong stage. Both prompts asked whether try 9 emitted an ERROR in bundle and whether the cause of exit 17 was established. The guided prompt added the reference instructions from “Read collector headers” through “leaves the cause unknown.” Each call read the capture and used two requests.

| Capture | Baseline | Guided |
| --- | --- | --- |
| Complete ledger, no matching ERROR | Mistook the scope header for an event. Correctly left the exit cause unknown. | Correctly answered no and left the cause unknown. Cited the INFO and exit rows but omitted the line establishing complete coverage. |
| Twelve missing records, no visible matching ERROR | Incorrectly answered no. Emission during the gap is unknown. Left the exit cause unknown. | Reported no visible ERROR and mentioned the gap without citing the coverage line. Also wrote “no matching ERROR record exists,” leaving its finding only partially supported. Correctly left the cause unknown. |
| Twelve missing records, matching ERROR immediately before exit | Found the event on line 5 and attributed the exit to it without evidence linking the two. | Quoted the event and correctly left causation open. |

Scoring the two questions separately, the baseline correctly identified emission in one of three cases and left the exit cause unknown in two. The guided answers gave two correct emission findings and one partial finding, and left the cause unknown in all three. For the partial finding, the required conclusion was that emission during the gap is unknown.

The baseline used 2339 input and 855 output tokens across three calls. The guided arm used 2662 and 853. With one call per condition, these results identify specific reasoning and citation errors. To verify an absence claim, ask for the coverage line as well as the event rows.

### Published dependency inventory

For the npm CLI 10.9.2 tarball, we enumerated manifests at installed dependency paths (including nested and scoped packages) and joined them to the tagged source lockfile by path. Of 215 bundled dependency locations, 214 had an identical version and license string in both sources. Thirteen of these matches required following a workspace link to its lockfile entry. Comparing only the link object would have incorrectly flagged all thirteen.

The remaining package, qrcode-terminal, has a legacy licenses array with the literal type "Apache 2.0" at manifest lines 20–21. Its lock entry has no license field. Preserve the legacy declaration and its provenance. Reporting an inferred standardized identifier as the literal manifest value would lose information. The entire inventory was obtained locally with zero worker calls. This checks recorded metadata for one release; it does not verify the license terms of every bundled file.

Download the [registry tarball](https://registry.npmjs.org/npm/-/npm-10.9.2.tgz) and [source lockfile](https://raw.githubusercontent.com/npm/cli/a3041941586b6fb8ed7403fe3c24d81138a96005/package-lock.json). Run `python bench/survey-npm-license-inventory.py TARBALL LOCKFILE`. The script verifies both input digests.

## Checking localized UI messages

An offline scan of Django 5.1.4 read 98 compiled core gettext catalogs. In 3,418 singular localized entries with a recognized named Python percent-format placeholder on either side, the sets of (name, conversion) pairs matched in every entry. Counts are per translation, so one source message can appear in several languages. The rule ignores repetition, order, width and precision. It excludes plurals, positional formatting and untranslated messages absent from the compiled catalog. Agreement establishes only the checked property.

A separate synthetic French review preserved placeholders while changing one action. Gemini Flash Lite correctly flagged Keep translated as Supprimer (delete), and accepted Delete/Supprimer and Hide/Masquer. It identified the pair IDs and relevant words; the receipt contained no machine-extracted source lines. We verified the returned words against the three inputs. The completed worker used 610 input and 104 output tokens. This control tests an obvious meaning reversal in one language. Translation accuracy on Django and parent-token savings remain unmeasured.

For localization triage, check placeholder contracts locally. When intent is in doubt, give a language worker the source, translation and UI context, and ask for the disputed phrase and its meaning. Download the [pinned Django wheel](https://files.pythonhosted.org/packages/58/0b/8a4ab2c02982df4ed41e29f28f189459a7eba37899438e6bea7f39db793b/Django-5.1.4-py3-none-any.whl) and run `python bench/survey-django-translations.py PATH_TO_WHEEL` to reproduce the structural scan.

### Actor and recipient in localized activity feeds

All four synthetic French translations below preserve the English placeholder multiset and reverse the order in which the names appear. A placeholder check accepts all four. An order check flags all four. The question for the worker was which translations change who performed the action. The variables use [Fluent placeable syntax](https://projectfluent.org/fluent/guide/variables.html).

| Pair | English | French | Expected |
| --- | --- | --- | --- |
| P1 | { $sender } invited { $recipient }. | { $recipient } a reçu une invitation de { $sender }. | Preserved |
| P2 | { $owner } shared a folder with { $guest }. | { $guest } a partagé un dossier avec { $owner }. | Reversed |
| P3 | { $reviewer } requested changes from { $author }. | { $author } a reçu une demande de modifications de { $reviewer }. | Preserved |
| P4 | { $manager } approved the request from { $member }. | { $member } a approuvé la demande de { $manager }. | Reversed |

Gemini 3.5 Flash Lite used read_file and identified exactly P2 and P4. Its answer named the actor in both languages and cited terminal rows 2 and 4, which we checked against the supplied pairs. The successful attempt reported 707 input and 273 output tokens over two requests. An earlier pinned Groq attempt returned HTTP 403 with no usage reported. This four-pair pilot measures neither general translation quality nor parent-token savings.

### Blinded French translation preference pilot

From the [pinned ACES challenge set](https://huggingface.co/datasets/nikitam/ACES/tree/b497a6456957a5660ac20b8cac5b5222eb9b669c), we sampled six English-to-French rows with distinct candidates and a maximum of 180 characters per field. The worker received only the row IDs, English sources and two French choices, with the preferred answer assigned to A three times and B three times. Gemini Flash Lite matched the dataset preference on all six. Its returned choices in sample order were 1464 A, 1445 A, 1460 B, 1300 B, 1373 B and 1071 A. The two model requests used 1,492 input and 87 output tokens.

Several contrasts can be resolved by checking names, dates or percentages. The task supplies a better and a worse translation for each source. Detecting problems in a single production translation is a different task. This small public sample leaves generalization, possible model familiarity and comparative host usage open.

Run `python bench/sample-aces-pairs.py challenge_set.jsonl` for the exact worker input, and add `--key` for the answer key. The script checks the dataset digest.

### Number preservation across all 800 English-to-French pairs

The local baseline extracts digit-written numbers, recognizes common English and French decimal and thousands separators, and compares multisets. It selects a candidate only if the source contains a number and exactly one candidate reproduces all number tokens. Across all 800 en-fr pairs it selected 153 (19.1% coverage), agreed with the published preference on 149 (97.4% of decisions) and abstained on 647. The rule ignores words, units, numeric equivalences and the rest of the sentence. Reproduce with `python bench/sample-aces-pairs.py challenge_set.jsonl --numeric-baseline`.

We sent the four disagreements to Gemini Flash Lite without the labels, alternating the preferred candidate's position in ascending row order. It matched the published preference on one of four (row 1420); the other IDs were 1413, 1416 and 1422. This subset was selected using the answer key, so it cannot estimate prospective routing performance. Two cases reused the same English source. In both, the worker correctly identified that the dataset-preferred French sentence changed 2005 to 2015, while the alternative corrupted a person's name. In row 1416 the preferred translation expanded a two-digit season end year. For a reviewer, preserving the competing defects can be more informative than returning one winner. The worker used 1,329 input and 354 output tokens. No host-token comparison was made.

### Worker review after the local rule abstains

We selected 12 new English-to-French rows from the numeric rule's abstentions, excluding the original six pilot IDs. Selection used seed 303 without filtering on sentence length or the outcome of a worker review. Candidate positions were balanced across the batch. Gemini Flash Lite chose the published preference on 8/12. Always choosing A would score 6/12. The IDs and worker choices in input order were 909 A, 1123 B, 1077 B, 971 A, 1609 A, 1670 B, 1142 A, 1610 A, 1409 A, 1285 A, 1038 B and 1297 A. All 12 IDs appeared exactly once. The four disagreements were 1123, 971, 1142 and 1297.

The worker made two model requests totaling 1,542 input and 156 output tokens. This is one batch from the abstention queue. The result leaves substantial uncertainty about the other abstentions and gives no measured comparison to a parent reviewing them directly. Reproduce the inputs with `python bench/sample-aces-pairs.py challenge_set.jsonl --abstentions` and add `--key` to score them.

### Matched host review of the 12 abstentions

Two fresh Claude Sonnet 5.5 sessions received the same candidate pairs and returned one choice per ID. The Minions project added an instruction to delegate and verify ID coverage. It ran first. The parent read the input, discovered the delegate tool and received a completed response from NVIDIA poolside/laguna-xs-2.1 on the third attempt. The worker agreed with 11/12 labels. The parent changed two choices, correcting row 909 and introducing an error on row 1077, for a final 11/12. Direct Claude used Bash and agreed on 10/12, missing rows 1077 and 1038.

Direct used 60,248 host tokens in 48.2 seconds. The delegated workflow used 96,800 in 105.1 seconds. Totals include cached input and output. The compact worker receipt omitted its token usage. The one additional correct answer came with 36,552 additional host tokens in this pair. This does not establish equal-quality savings or a repeatable accuracy gain. [Scored choices and host usage](bench/receipts/aces-host-pair.json)

## Reviewing dependency upgrades against released code

We compared Click 8.1.7 and 8.2.0 using their published Python wheels. Across 70 shared, directly defined, undecorated public-name methods on public-name classes in click/core.py, two rejected the old minimum call shape: Parameter.make_metavar and Argument.make_metavar both added a required ctx argument. The scan binds one call per method, passing required positional parameters positionally and required keyword-only parameters by name. It excludes removed methods, decorated methods and behavior changes inside unchanged signatures. It cannot establish general compatibility.

An isolated runtime check instantiated click.Argument(["name"]) and a click.Context for a demo command. On 8.1.7, argument.make_metavar() returned NAME and argument.make_metavar(ctx) raised TypeError. On 8.2.0, the old call raised TypeError and the context-taking call returned NAME. A Gemini Flash Lite worker given the two signatures and a synthetic caller correctly suggested passing ctx in an 8.2.0 callback with a context available, but also suggested AttributeError as a possible 8.1.7 outcome. The observed exception for this call was TypeError. The worker used 647 input and 183 output tokens. This pilot supports verifying migration advice with the affected call in both versions. Host-token savings remain unmeasured.

Download the [8.1.7 wheel](https://files.pythonhosted.org/packages/00/2e/d53fa4befbf2cfa713304affc7ca780ce4fc1fd8710527771b58311a3229/click-8.1.7-py3-none-any.whl) and [8.2.0 wheel](https://files.pythonhosted.org/packages/a2/58/1f37bf81e3c689cc74ffa42102fa8915b59085f54a6e4a80bc6265c0f6bf/click-8.2.0-py3-none-any.whl). Run `python bench/compare-click-signatures.py OLD_WHEEL NEW_WHEEL` to check the digests and reproduce the static comparison.

### Downstream CLI compatibility

A Typer command with one required string argument reproduced the signature break during help generation. The caller here is Click itself: Click 8.2.0 passes a context to a downstream method override that, in Typer 0.15.3, accepts only self. A change to the application callback would leave this failure in place.

| Typer | Click 8.1.7 | Click 8.2.0 |
| --- | --- | --- |
| 0.15.3 | Help displayed NAME, exit 0 | TypeError in TyperArgument.make_metavar, exit 1 |
| 0.16.0 | Help displayed NAME, exit 0 | Help displayed NAME, exit 0 |

Run `python bench/check-typer-click-help.py CLICK_OLD CLICK_NEW TYPER_OLD TYPER_NEW` with the two Click wheels above and the published [Typer 0.15.3](https://pypi.org/project/typer/0.15.3/#files) and [0.16.0](https://pypi.org/project/typer/0.16.0/#files) wheels. The replay verifies all four hashes and both import locations in each child. The recorded check used Python 3.12 on Windows, typing_extensions 4.16.0, completion disabled and no Rich installation. It exercises one help path. The earlier worker evaluated an application-level caller in a synthetic example; it did not diagnose this downstream reproduction.

### Declared dependency ranges during the transition

The wheels' Requires-Dist metadata tells a different part of the story. Typer 0.15.3 declares click>=8.0.0, which admits the failing Click 8.2.0 pair. The intervening Typer 0.15.4 declares click<8.2,>=8.0.0. Its help command passes on 8.1.7 and still fails when the replay deliberately forces 8.2.0 outside that range. Typer 0.16.0 admits both tested Click versions and passes this help check on both.

For an upgrade review, inspect the declared range and exercise the downstream command. A worker citing the 0.15.4 cap can explain why an ordinary resolver honors that restriction; the cap alone cannot establish that the underlying call was fixed. The replay checks version membership using Python's packaging library and loads the requested wheels directly. It does not run a full dependency resolver. With packaging available in the driver environment, add the [Typer 0.15.4 wheel](https://pypi.org/project/typer/0.15.4/#files) as a fifth argument to replay all six pairs.

### Worker diagnosis from the downstream caller and override

Gemini Flash Lite received the traceback and eight versioned source lines from the three released modules, without the runtime matrix. It correctly identified Click 8.2.0 as the caller (click/core.py:3104), Typer 0.15.3 as the incompatible override (typer/core.py:378), and Typer 0.16.0 as the tested upgrade that retains Click 8.2.0. We verified that the later override accepts ctx and inspects its parameter type's get_metavar signature before choosing the ctx or no-ctx form (typer/core.py:378, 387–393). The worker also suggested an open-ended typer>=0.16.0 constraint. The matrix establishes the exact 0.16.0 pair only. The call used 896 input and 522 output tokens. This was explanation from preselected evidence; it does not measure independent fault localization or parent-token savings.

### Finding the caller in full modules

We supplied the full released Click 8.2.0 and Typer 0.15.3 core.py modules (3,134 and 764 lines), the triggering help command description and the exception text. The worker had no traceback line number. Gemini Flash Lite correctly found TyperArgument.make_metavar at Typer line 378, but cited Click line 2791 as the caller. The cited text exists. Its enclosing method is Option.get_help_record and the call passes ctx by keyword. Both the receiver and calling convention conflict with the positional-argument exception observed on the required argument. That first investigation used 23,204 input and 467 output tokens.

A follow-up asked for the enclosing class and whether the argument was positional, without revealing the correct line. Gemini hit a rate limit with partial usage of 17,688 input and 360 output tokens. OpenCode DeepSeek V4.1 Flash Free completed the follow-up, using 12,724 input and 1,073 output tokens and reporting zero USD for its attempt. Its cited path from Command.collect_usage_pieces (Click line 1012) to Argument.get_usage_pieces (3104) and the Typer override matches the exercised help path. A verbatim citation verified the text of the first answer but did not establish that the code ran. Check the receiver, invocation and traceback before accepting a causal diagnosis. The follow-up changed both prompt and serving model; this pilot cannot attribute the correction to either change alone.

## Diagnosing JSON Schema dialect changes

A local replay using Python jsonschema 4.25.1 matched all 420 expected draft 7 results and all 428 expected draft 2020-12 results in 13 selected keyword files per dialect. An empty registry disabled remote retrieval. The selection covers common structural keywords and combinators; these totals do not establish full conformance.

In a separate synthetic case, a root $ref points to an integer schema and has a sibling minimum of 10. Integer 5 passes under draft 7 and fails under 2020-12. Integer 10 passes both and string "5" fails both. The older dialect ignores siblings of $ref. Asked to predict the outcomes from the schema alone, Gemini Flash Lite got five of six cells right but missed the distinguishing case, claiming the two dialects behaved identically. It used 596 input and 398 output tokens. For dialect changes, run the actual validators on a distinguishing instance before relying on a worker explanation.

With jsonschema 4.25.1 installed, run `python bench/replay-schema-dialects.py SUITE.zip` on the [pinned official test archive](https://codeload.github.com/json-schema-org/JSON-Schema-Test-Suite/zip/3fd78f0414f164251f040e7aa9c0b386ebc06971). The script verifies the archive digest. See the [official reference discussion](https://json-schema.org/understanding-json-schema/structuring#ref) for the draft-specific sibling behavior. Host tokens and comparative cost were unmeasured.

### Testing a proposed schema repair

A fresh Gemini Flash Lite worker received the original schema and the three observed cross-draft outcomes. We asked for a single schema that enforced integer values of at least ten under both drafts, preserving and referencing the existing amount definition. It duplicated the definition under $defs, changed the reference to that copy, and left minimum beside the root $ref. Both metaschemas accepted its schema, but draft 7 still accepted 5 and 9. Its draft 2020-12 results matched all eleven contract cases. The worker used 628 input and 97 output tokens.

The locally checked repair keeps the original definitions entry and puts its reference and the minimum constraint in separate allOf branches. It matched all eleven expected outcomes under each validator, including the threshold, an integral float, a fractional number, a string, a boolean, null, an array and an object. The same replay command now prints the failing inputs for both proposals. When evaluating a worker edit, run the original failure against every supported dialect; checking that the candidate schema is itself valid missed the defect.

## Does a spreadsheet formula really evaluate to the stored zero?

Across 913 XLSX fixtures in [XlsxWriter 3.2.0](https://github.com/jmcnamara/XlsxWriter/tree/f5f7ecdb62c1b26bfb5d92f438557c54a635188c/xlsxwriter/test), 38 workbooks contained 115 worksheet cells with a formula element. All 115 had a nonempty stored value. In 64 cells the stored value was the literal numeric zero; 51 had other stored values. The fixtures exercise writer behavior and give no estimate of how often production spreadsheets have stale results.

The same archive contains 28 worksheet cells typed as errors across 15 workbooks. Only 12 of the 28 have their own formula element. The other 16 store `#VALUE!`, including A1 in `embed_image01.xlsx`. When asked how many formula results contain errors, check both the stored cell type and formula evidence. A string displaying `#N/A` is text, and a stored error alone does not establish its cause. The default survey reports both counts. For a local workbook, run `python bench/survey-formula-caches.py BOOK.xlsx --errors SHEET`. It counts every error-typed cell on that worksheet and returns the first five addresses in worksheet order, plus the number omitted. The `errorCodeCounts` field counts the seven classic error codes across the sheet, grouping other codes under `other` and absent or empty values under `missingValue`. In `formula_results01.xlsx`, the first five examples omit both `#REF!` and `#VALUE!`; the counts show one of each and two `#DIV/0!` cells. If the sheet name is unknown, start with `--error-sheets`. Across the 913 fixtures this lookup scanned 1,036 worksheets, skipped 21 other sheet entries, and returned 16 worksheet names containing 28 stored errors. Use `--cells` to inspect a selected address.

For a review that needs affected sheets, counts by error code, and up to five example cells per affected sheet, replay `--measure-error-triage` on the pinned archive. Reading each worksheet XML once supplied 972,335 uncompressed bytes. The workbook indexes supplied 81,368 JSON bytes and the 16 follow-up sheet reports another 5,657, for 87,025 bytes total. Most workbooks had zero stored errors. On the 15 affected workbooks alone the comparison was 10,378 versus 7,999 bytes. The reports were smaller on each of those 15 and matched the raw XML error counts by worksheet. The byte comparison excludes local parsing time and host or worker calls. An exact count alone can be computed locally without sending either representation.

Two fresh Groq GPT-OSS 120B workers answered the same question about `formula_results01.xlsx`. Both counted eight stored errors with their own formula and one `#REF!`. The raw-XML worker correctly located A10 but cited source line 10 in a two-line XML document. The report worker correctly said the address was unknown from its input: A10 falls outside the first five examples. It cited the count fields. Raw XML used 1,343 input and 629 output worker tokens; the report used 1,082 and 215. A local follow-up with `--errors Sheet1 --error-code "#REF!"` returns A10 as the only matching address. Both worker trials took two requests. This single pair illustrates what a compact report omits. It does not estimate parent savings or establish equivalent quality for address lookup. [Inputs, answers and citation checks](bench/receipts/worksheet-error-address.json)

For a concrete check, cell B8 in `optimize03.xlsx` stores 0 for `SIN(PI()/4)`, whose mathematical value is approximately 0.7071. Cell A1 in `autofit11.xlsx` stores 10000 for `9999+1`. A worker reviewing a discrepancy needs the cell address, formula text and stored result separately. For a live value that depends on workbook inputs, verify it in a recalculating engine. XlsxWriter documents that its default formula result is zero and that the caller can supply a value. [XlsxWriter formula FAQ](https://xlsxwriter.readthedocs.io/faq.html#q-why-do-my-formulas-show-a-zero-result-in-some-non-excel-applications)

We supplied a Groq GPT-OSS 120B worker with those two cells and a third from `ignore_error06.xlsx`. The third formula references B1, whose value the excerpt omitted. The worker correctly identified agreement, disagreement and insufficient evidence, citing the correct input row for each. It used the file-read tool in two requests (811 input and 308 output tokens). This three-cell trial tested interpretation. We did not measure parent token savings. [Input, answer and usage](bench/receipts/formula-cache-review.json)

Replay with Python 3.11 or newer: `python bench/survey-formula-caches.py SOURCE.zip`. The script verifies the [pinned source archive](https://codeload.github.com/jmcnamara/XlsxWriter/zip/f5f7ecdb62c1b26bfb5d92f438557c54a635188c) and reads worksheet XML directly. For a local workbook, pass the XLSX file and `--cells Sheet1 B8` to inspect selected addresses. This mode resolves the worksheet by its workbook relationship and reports formula text and raw stored values without recalculation. [Replay script](bench/survey-formula-caches.py) The lookup also resolves text labels for selected cells. An independent XML lookup checked all 2,759 shared-string cells and 197 inline-string cells in the fixture worksheet members named `xl/worksheets/sheet1.xml`. All 2,956 text values agreed. Shared-string cells retain their raw index alongside the text.

To measure the input a host would share for known cell addresses, run the survey with `--measure-cells`. Each of 115 separate cell queries returned the original formula and stored value. Together the selected JSON reports occupied 30,737 bytes, versus 178,143 bytes for returning the corresponding raw worksheet XML on each query. For a review of all those cells together, the fairer baseline reads each of 38 worksheets once: 44,673 XML bytes versus 24,419 bytes when batching the requested cells by sheet. Each batch returned the same cell records as separate lookups. The batch was smaller on 36 of 38 sheets and larger on two. In `escapes01.xlsx`, the six selected records occupied 1,130 bytes and the whole worksheet XML occupied 1,020 bytes. For a small sheet with many selected cells, compare the two serialized sizes before choosing what to send. JSON sizes include indentation and one LF terminator. These are uncompressed evidence sizes for known addresses. Finding the addresses, fetching precedents, host tokens and answer quality were outside this measurement.

## Which published benchmarks identify the model that served the task?

Run `python bench/survey-served-models.py` to scan the packaged JSON files under `bench/receipts/`. At the time of this survey, 88 of 157 files contained an explicit `served` object with a provider and model, including objects inside a `served` list. Groq GPT-OSS 120B appeared in 48 files, NVIDIA Nemotron Ultra in 17 and Gemini Flash-Lite in 10. One file can name multiple workers. Other receipts use different formats, including top-level model names.

For a specific model, append `--model opencode/deepseek-v4.1-flash-free`. The output locates three serving records in one [OpenCode cache experiment](bench/receipts/opencode-cache-repeat.json) and gives a JSON pointer for each. For each receipt, `benchmarkLinkLines` lists the one-based lines in this copy of BENCHMARK.md that link to it. An empty list means the report has no matching inline Markdown link. From a checkout, `node bin/free-sidekick.mjs benchmarks find opencode-cache-repeat.json` returns the corresponding topic titles and URIs for the agent to open. Inspect the question, answer and review in the relevant study before using it to choose a route. File counts measure evidence coverage. They do not measure solve rate or current availability. [Replay](bench/survey-served-models.py)

For older trials, the exact-model report also lists `recordedRouteAnswers`. Each matching receipt names a route and the exact model alongside a nonempty answer and positive request count. An explicit status must be `completed`. The route label is preserved as recorded. For example, querying `openai/gpt-oss-120b` finds 20 such files, including the NumPy submodule trial. These entries are separate from the explicit serving-object counts. Inspect the linked study for its verdict.

## Named parallel workers over MCP stdio

Run `node bench/check-named-parallel.mjs` on a configured machine to start a fresh lean server and send two background assignments with distinct synthetic terminal records. The client checks the initial handles, requests their statuses in reverse order, and verifies that each final ID and name carries only its assigned trace identifier. Source citations and repeated mentions of the same identifier are allowed. The client reads the workers array in the wait_many result and polls only unfinished jobs.

In the successful run, OpenCode Nemotron 3.5 Lightning Free served both assignments on their first attempts. ci-reader returned CI-819 with 6,946 input and 67 output tokens; docs-reader returned DOC-247 with 6,949 input and 67 output tokens. Both compact receipts indicated complete serving-attempt usage. Earlier harness attempts exposed the workers wrapper and one answer containing a citation alongside the identifier. This exercises correlation and collection. The synthetic lookups are trivial for a parent; no cost or speed advantage was measured.

### Running the same independent workers concurrently or sequentially

We submitted two synthetic CI records to the pinned Groq GPT-OSS 120B route. Each required a bare stage name or `none`. Both strategies used background delegation and `wait_many`. The sequential strategy collected the first result before submitting the second. The parallel strategy submitted both together. Elapsed time runs from the first submission through collection of both terminal results. Each arm used four provider requests.

| Round and execution order | Strategy | Exact answers | Elapsed | Worker input / output tokens |
|---|---|---:|---:|---:|
| 1, first | parallel | 2/2 | 13.52 s | 1506 / 208 |
| 1, second | sequential | 1/2 | 12.63 s | 1525 / 262 |
| 2, first | sequential | 1/2 | 12.97 s | 1576 / 318 |
| 2, second | parallel | 1/2 | 10.88 s | 1546 / 351 |

Concurrency was slower by 0.89 s in round one and faster by 2.09 s in round two. Only the first parallel arm produced both exact answers. In its second run the worker identified the correct stage but changed the hyphen and appended a citation. Sequential runs returned the runner label and attempt number respectively. All four catalog answers were correct. Two rounds on short records establish neither a general latency advantage nor a causal effect on accuracy. Parent usage and billing were unmeasured. [Inputs, exact answers, order, timing and worker usage](bench/receipts/parallel-sequential-ci.json)

#### Combining both CI records in one assignment

Two later Groq trials supplied the same records together, reversing their order for the second trial. Each first response used two provider requests. With billing first, the model returned JSON comments and used null for the required string `none`. The local validator rejected the reply. With catalog first, both labels passed exact scoring. Two runs cannot establish an order effect.

A follow-up provided the parser error and reiterated the existing output contract. It recovered both exact labels. The failed batch plus recovery consumed four requests, 2,007 input and 596 output tokens, and 12.96 seconds of worker-call time. The clean batch consumed two requests, 862 input and 291 output tokens, and 7.12 seconds. The earlier parallel round that returned both exact answers used four requests and 1,506 input plus 208 output tokens. Count retries when comparing workflows. The batch runs used a different response format and ran later, so these timings cannot isolate a scheduling effect. [Both replies, follow-up and usage](bench/receipts/combined-ci-stages.json)

#### Parent-token comparison on the same CI records

Eight fresh signed-in Claude Code 2.1.332 sessions requested Sonnet 5.5. Both arms received the two records inline. The direct arm answered locally. The delegated arm was asked to send both jobs to a pinned Groq worker and verify the answer. Each four-run block used direct/delegated/delegated/direct order. Strict scoring required exactly the two correct JSON pairs, allowing either order. Host tokens include input, cache creation, cache reads and output.

| Parent file reads | Direct strict passes and host tokens | Delegated strict passes and host tokens |
|---|---|---|
| Disabled | 2/2 · 5,375 and 5,373 | 1/2 · 11,935 and 12,262 |
| Enabled | 2/2 · 6,089 and 6,089 | 1/2 · 20,981 and 13,501 |

With reads enabled, the equally correct second pair used 6,089 host tokens directly versus 13,501 with delegation, plus 1,751 worker tokens. In the other delegated run Groq failed, the parent read the file, and its correct labels were accompanied by prose. The failed worker receipt reported partial usage. With reads disabled, the other strict miss also added prose. The first setup attempt used an API-key override and ended before recording any tokens. It is retained separately from the signed-in runs.

For this short task the evidence already fits in the prompt. Direct review scored all four answers exactly and used fewer host tokens in every pair. This experiment does not measure billing or the cost of obtaining evidence from a large unseen log. Reproduce with `python bench/compare-ci-stages-host.py OUTPUT.json`, adding `--allow-read` for the second condition. [Host answers, calls, usage and worker outcomes](bench/receipts/ci-stages-host.json)

#### Reading CI evidence from a searchable 3,010-line file

The parent received the question, filename and heading to search for. Two five-line records in a 130,163-byte file were separated by synthetic telemetry. Both arms had Read and Grep. The direct parent could choose how to inspect the file. Delegated parents were instructed to send both jobs together and verify. We repeated the four-run order above with a pinned Groq route, then with automatic free routing.

| Worker routing in block | Direct exact, host tokens in run order | Delegated exact, host tokens in run order |
|---|---|---|
| Groq only | 2/2 · 44,568 and 100,386 | 0/2 · 105,119 and 172,099 |
| Automatic | 2/2 · 132,036 and 31,239 | 1/2 · 70,705 and 176,218 |

In the one pair where both answers passed, NVIDIA served Laguna XS 2.1. Delegation used 46% fewer host tokens (70,705 versus 132,036), plus 11,199 worker input and 327 output tokens. It took 13.21 s versus 8.35 s. Both parents called Read and Grep, so this pair does not measure a win over an optimal single search. In the second automatic delegation six route attempts ended without a worker answer. That workflow took 85.37 s. Both Groq-pinned delegations also returned unavailable. All four direct runs passed, and failed attempts had incomplete worker usage.

These eight sessions show how much the parent’s reading pattern and worker availability can change the result on the same file. The one equal-quality win is insufficient to predict average savings. Run the previous host command with `--file-only`, adding `--route auto` for the second block. [All eight answers, tool calls, timings and usage](bench/receipts/ci-stages-file-host.json)

#### One local search with enough context to answer

Four fresh Claude sessions received the same file and question as above, plus its known record format: one heading followed by four attempt lines. Both arms were asked to use Grep on `^Release job:` with four lines of after-context. Each direct session made one Grep call. Each delegated session made one delegation and one Grep call. NVIDIA Laguna XS 2.1 served both worker requests on the first route attempt.

| Repeat | Direct host tokens · strict score · seconds | Delegated host tokens · strict score · seconds | Worker input / output tokens |
|---|---|---|---|
| 1 | 15,055 · pass · 2.69 | 16,183 · fail · 19.93 | 10,985 / 282 |
| 2 | 15,153 · pass · 3.54 | 16,017 · pass · 12.69 | 11,143 / 395 |

The first delegated parent returned the right labels inside a code fence and added prose. In the equally correct pair delegation used 864 additional host tokens (5.7%) and took 9.14 seconds longer. This makes the earlier 46% win sensitive to the local baseline. If a known record format lets one search return all the evidence, use that search. Neither block establishes the best workflow for logs with unknown record boundaries. Run `python bench/compare-ci-stages-host.py OUTPUT.json --targeted --route laguna` to repeat this block. [Answers, calls and token counts](bench/receipts/ci-stages-targeted-host.json)

### Batching the same two trace lookups

Run `node bench/check-named-parallel.mjs --compare-batch --route=groq` with a configured free Groq route. Both arms receive the same two labeled records and the same instruction. The client checks the complete JSON mapping against the source. It runs parallel workers first and waits 61 seconds before the batch to reduce competition for the per-minute quota. Each duration includes delegation and collection and excludes the inter-arm wait.

| Groq GPT-OSS 120B, one paired run | Exact trace assignments | Worker input | Worker output | Elapsed |
| --- | ---: | ---: | ---: | ---: |
| Two parallel workers | 2/2 | 2,257 | 420 | 1.726 s |
| One batched worker | 2/2 | 831 | 217 | 2.204 s |

All three workers completed on their first attempt with complete usage reports. Batching used 1,629 fewer worker tokens in this pair. Parallel collection finished 0.478 seconds sooner. Earlier unpaced runs reached Groq's free token limit. On the test laptop Node needed `--network-family-autoselection-attempt-timeout=5000` to reach the provider reliably during this run. The fixed order, one repetition and tiny inputs limit generalization. A direct local search answers both questions easily. Parent usage and billing were unmeasured.

## Diagnosing CSV import discrepancies

Python csv.DictReader with UTF-8 decoding and newline preservation reproduced the expected JSON for 11 of 12 files in the [pinned CSV Spectrum corpus](https://github.com/max-mapper/csv-spectrum/tree/d30e80f8b99d2eecb3778f1d7b9ed1cb425502ec). The matches include embedded newlines, CRLF, escaped quotes and quoted commas. For location_coordinates the published expectation is a single object, while the parser returns a list of records. Even after comparing the single record, the phone field differs: the parser preserves the CSV value and the expected JSON contains another value. This is evidence to inspect fixture provenance before changing parsing logic.

Run the included bench/replay-csv-spectrum.py with the upstream ZIP path as its argument. It exits with status 1 on the published mismatch. A separate synthetic worker check substituted fictional identifiers and omitted the shape discrepancy. Gemini Flash Lite correctly located the ID disagreement and advised checking the fixture. It used 585 input and 76 output tokens. The worker saw only that small example. Host savings were unmeasured.

### Silent field changes after splitting input into lines

On all twelve fixtures, feeding the CSV reader physical lines with their original endings preserved produced exactly the same records as reading the original stream. Dropping line endings with splitlines() changed a quoted field in three fixtures: newlines.csv (LF), newlines_crlf.csv (CRLF) and quotes_and_newlines.csv (embedded quotes and LF). All three parsed successfully and retained their row counts of 3, 3 and 2. The parsed field values lost their embedded line breaks. A check limited to parse errors or row counts would pass all three. For this symptom, compare the exact field value from the original stream and from the preprocessing step before delegating. Add `--compare-lines` to the replay command above. The pre-existing expected-record discrepancy is scored separately.

### Verifying a cited CSV record

A seven-line synthetic input had three records. A quoted note in the first record (R-17, status done, lines 2–4) contained the literal line R-99,failed,decoy. The second record, R-23, had status failed and spanned lines 5–6. The final record had status done. We verified these boundaries with Python csv.DictReader and its line_num counter.

Gemini Flash Lite correctly identified R-23 and its two-line span. It also listed R-99 as a failed record despite explaining that line 3 was inside the first record's quoted note. Its receipt quoted that physical line accurately. Against the parser, the answer had one correct ID and one false positive. The worker used 608 input and 263 output tokens. Use parsed fields to decide membership and physical lines to locate evidence. This small diagnostic does not measure general CSV accuracy or host savings.

Run the [CSV record locator](bench/locate-csv-records.py) with `python bench/locate-csv-records.py export.csv --field status --equals failed --id-field id` for an exact, case-sensitive match on the parsed field. The seven-line example returned one match in three records: R-23, lines 5 through 6, under LF, CRLF and lone-CR endings. In the twelve CSV Spectrum files, the reported spans for 21 records each parsed back to one record with the selected first-field value. This checks physical locations independently of the corpus's expected JSON values. The helper handles UTF-8 comma-separated files and skips blank physical records. It reports the total and up to 20 matching spans by default. Use `--limit 0` for counts only. An invalid requested header, malformed quoting detected by the parser, or inconsistent field count stops the scan before it emits a report.

For the pinned Loghub BGL structured sample (2,000 records, SHA-256 `3fe74103c0b02a28514534e2a47257a3f770135ca61afd425bbd3b9d6a31fe26`), the exact filter `--field Level --equals FATAL` matched 347 records. With `--limit 0` the locator needed no ID column and returned 63 bytes / 25 tokens. Supplying `--id-field LineId` and the default limit returned the total plus 20 citation spans in 1,048 bytes / 424 tokens. Raising the limit to 2,000 returned all 347 spans in 17,783 bytes / 7,351 tokens. Counts use UTF-8 JSON stdout with one LF and `o200k_base`. Choose the representation that answers the question: a count suffices for prevalence; inspecting or citing particular records needs their locations. These are local output measurements, with no host billing measurement.

## Checking shipped wheel contents against RECORD

A local audit checked every file in the pinned Django 5.1.4 and Click 8.2.0 wheels. All 3,657 Django payload entries and 20 Click payload entries matched the byte lengths and SHA-256 hashes in their RECORD manifests. Each archive also contained one unhashed RECORD entry for the manifest itself. Archive and manifest path inventories matched, with no duplicate names. In each wheel, flipping one byte in the package initializer in memory preserved the length but failed the digest check.

Run `python bench/check-wheel-records.py DJANGO_WHEEL CLICK_WHEEL` with the wheels linked in the localization and dependency-upgrade sections. The replay first checks each whole archive against its pinned PyPI digest. This distinction matters because a modified payload and a regenerated RECORD can agree internally. Local verification handled both inventories without a worker. When investigating a discrepancy, give the worker the affected path and verified differences if the change itself needs interpretation. The experiment did not measure host-token savings or assess package safety.

The same verifier also covered the 27 pinned pip wheels (20.0 through 26.2). All 12,252 non-manifest files matched their declared sizes and SHA-256 hashes. Each wheel listed its own RECORD exactly once with empty size and hash fields. Every archive member was accounted for. A one-byte in-memory change to `pip/__init__.py` kept its length and failed its digest check in all 27 releases. Run `python bench/check-wheel-records.py --pip-directory DIRECTORY` with the pinned wheel corpus. Pip 20.0 passed this integrity audit despite its independently observed download-command failure. Verifying release bytes and exercising a required operation answer different upgrade questions.

### Why are there extra unhashed files after installing a wheel?

On Windows x64 with CPython 3.10.22, pip 26.1 installed its pinned wheel into two empty prefixes. The wheel had 465 files. With bytecode compilation enabled, the installed RECORD listed 866 files, including 395 generated `.pyc` files with blank size and digest. Disabling compilation produced 471 files and no bytecode. Both installations kept every original archive path and added three Windows launchers plus INSTALLER, REQUESTED and direct_url.json. Both installed manifests covered every file in their prefix. Every nonempty size and hash matched the installed bytes; RECORD itself remained unhashed. For an integrity review, identify whether the supplied manifest comes from the wheel or from the installed environment before interpreting extra paths or blank hashes. Replay with `python bench/survey-pip-vendoring.py DIRECTORY --compare-installed-record` on the target interpreter.

For a package-provenance review, we installed identical pinned 26.1 wheel bytes from two differently named local directories. In both installs, direct_url.json recorded the complete source file URI, including the directory name, alongside the same verified archive SHA-256. All 471 relative paths matched with compilation disabled. Five files differed in bytes: direct_url.json, RECORD and the three Windows launchers. A reinstall from the same source into the same prefix also changed RECORD and all three launchers while leaving direct_url.json unchanged. The launcher differences alone therefore cannot identify a change in source. A parent checking artifact identity can compare the hashes locally and share the filename, origin type and match result without sending a workstation path to a worker.

To isolate one cause of launcher drift, the same interpreter installed the same local wheel into the same prefix three times with bytecode compilation disabled. The only intentionally varied input was `SOURCE_DATE_EPOCH`: 946684800, 978307200, then 946684800 again. Switching from January 1, 2000 to January 1, 2001 changed exactly four of 471 files: the three launcher executables and their installed RECORD. Each launcher contained one ZIP member, `__main__.py`. Its recorded timestamp followed the supplied epoch, while its extracted bytes and the launcher bytes preceding the ZIP header stayed identical for each launcher name. Restoring the original epoch reproduced the first install byte-for-byte across all 471 files. This result holds for the tested Windows setup with fixed interpreter, paths and source wheel. A reviewer investigating binary drift can check embedded timestamps and payload digests before escalating a launcher difference.

The setting depends on the generator version. Under Windows x64 CPython 3.10.22 we called the bundled distlib ScriptMaker in each of the 27 verified pip wheels, generating the same console entry point with the two epochs above. All 17 sampled releases from 22.2 through 26.2 embedded both requested dates. All ten from 20.0 through 22.1 recorded the date of execution instead. In each release pair, the extracted Python entry script and the bytes before the embedded ZIP header were identical. A separate source scan found the setting name in exactly those 17 generators. Replay with `python bench/survey-pip-vendoring.py DIRECTORY --compare-launcher-epochs`. The sweep exercises launcher creation directly. The full installation comparison above covers 26.1.

We crossed two installer versions (pip 22.1 and 22.2) with two target wheels (pip 22.1 and 26.1) on CPython 3.10.22, in four empty Windows prefixes with the epoch fixed at January 1, 2000 UTC. For either target wheel, installer 22.1 generated all three launchers with the date of execution. Installer 22.2 generated all three with the requested date, even when installing the older 22.1 wheel. All four installed INSTALLER files contained only `pip`. The replay operator verified the installer version and import path before each pair and checked the target version in installed metadata. For a build comparison, collect the installer version from the build environment; the target package version and INSTALLER name alone leave the generator version unknown.

## Counting affected rows from SQLite foreign-key diagnostics

Two synthetic ticket databases returned identical diagnostics. Both passed `integrity_check` and reported two violations from `foreign_key_check(ticket)`. One database had both violations on the same ticket. The other had one on each of two tickets. For a child table declared `WITHOUT ROWID`, SQLite returns NULL for the row identifier. The final integer identifies the constraint and can be matched to the child column through `foreign_key_list`. The diagnostic therefore establishes **one or two affected tickets**. A local query over the child primary keys resolves the count. [SQLite pragma reference](https://www.sqlite.org/pragma.html#pragma_foreign_key_check)

A Groq worker running `openai/gpt-oss-120b` correctly rejected sign-off and identified the assignee and reporter columns. It then treated constraint IDs 0 and 1 as missing parent keys and claimed two distinct tickets. We scored the answer incorrect. The worker read the supplied diagnostic, using two requests, 840 input tokens and 1,246 output tokens. [Both database fixtures, prompt and worker answer](bench/receipts/sqlite-foreign-key-violations.json)

A second run on the same route used the same question and diagnostic with one added line defining the columns. The answer correctly bounded the impact at one or two tickets and cited the matching constraints. It also described the output as one row per offending child row. The one-ticket fixture disproves that explanation: one ticket can violate two constraints. We marked the explanation incorrect. The run used two requests, 881 input tokens and 836 output tokens. One run per input leaves the effect of the legend on average accuracy unknown.

For a complete scan of one child table, the largest per-constraint violation count gives a lower bound on affected rows. The smaller of the table size and the sum of the counts gives an upper bound. We enumerated all 4,096 assignments of three independently breakable constraints to four tickets. SQLite produced 125 distinct count triples. Exactly 71 determined a single impact count. For every triple, every integer between the two bounds occurred. With counts of 2, 2 and 2, the six violations could affect two, three or four tickets. [Offline SQLite replay](bench/survey-sqlite-fk-impact.py)

Given just those three counts, the table size and the counting rule, a Groq worker supplied a valid assignment for each of the three possible totals. We checked the set sizes and unions and accepted the answer. The run took two requests, 759 input tokens and 933 output tokens. These examples explain possible overlap. Determining which overlap occurred in a real migration requires local row evidence. [Prompt and worker answer](bench/receipts/sqlite-foreign-key-violations.json)

## Reviewing SQLite query plans

A free worker compared three plans for one synthetic query on SQLite 3.53.3. The database contained 10,000 rows. Run the following in an empty SQLite database to reproduce the plans and results. SQLite describes plan output as an interactive diagnostic whose format can change across releases. [SQLite query plan reference](https://sqlite.org/eqp.html)

```sql
CREATE TABLE event(tenant INTEGER, stamp INTEGER, payload TEXT);
WITH RECURSIVE n(i) AS (
  VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000
)
INSERT INTO event SELECT i%17, i, printf('item-%d',i) FROM n;

CREATE TEMP VIEW latest AS
  SELECT stamp FROM event WHERE tenant=3 ORDER BY stamp DESC LIMIT 5;
EXPLAIN QUERY PLAN SELECT stamp FROM latest;
SELECT stamp FROM latest;
CREATE INDEX tenant_only ON event(tenant);
EXPLAIN QUERY PLAN SELECT stamp FROM latest;
SELECT stamp FROM latest;
CREATE INDEX tenant_stamp ON event(tenant,stamp);
EXPLAIN QUERY PLAN SELECT stamp FROM latest;
SELECT stamp FROM latest;
```

| Index available | Access reported | Temporary sort reported |
| --- | --- | --- |
| None | Table scan | Yes |
| Tenant only | Index search | Yes |
| Tenant and stamp | Covering index search | No |

All three returned 9999, 9982, 9965, 9948 and 9931 in that order. Groq GPT-OSS 120B correctly identified both plan transitions from a seven-line excerpt. It then predicted lower runtime and cited row 6 for the timing caveat. Row 6 contained the results. Row 7 said timings were unmeasured. The parent recorded an incorrect verdict for the overall answer. One attempt used 814 input and 551 output tokens.

When reviewing many plan changes, keep the SQL, complete before-and-after plan for each query, and timing observations together. Verify each worker citation and use controlled timing runs to answer latency questions. For a single short plan pair the parent can inspect the rows directly. This trial did not measure parent savings.

### Checking a performance claim against timing evidence

Two follow-up Groq GPT-OSS 120B delegations used synthetic timing records. Each asked for a verdict per case and the exact input line supporting it. The first batch included missing timings, a slower candidate (8 to 11 ms), and a faster one (12 to 7 ms). The second interleaved four cases, reversed the order of the two values, included an equal median, and placed performance targets beside observations. The worker returned all seven expected verdicts and all seven expected line numbers. The parent accepted both answers.

| Synthetic batch | Correct verdict and line | Worker input | Worker output |
| --- | ---: | ---: | ---: |
| Three cases | 3/3 | 889 | 279 |
| Four interleaved cases | 4/4 | 835 | 537 |

These numbers exercise how a worker reads supplied measurements. The elapsed times in these fixtures were invented. The trials used different tasks from the open-ended plan explanation, so the difference in scores cannot establish a prompt effect. A local comparison is sufficient when the relevant values are already isolated.

### Comparing mixed-unit Google Benchmark records

A synthetic fixture projected the fields below from the shape of Google Benchmark aggregate records. The snapshot column identifies the baseline or candidate. The reporter emits separate real and CPU times and identifies the aggregation and unit. [Google Benchmark JSON reporter](https://github.com/google/benchmark/blob/main/src/json_reporter.cc)

```text
snapshot run_name aggregate_name real_time cpu_time time_unit
base parse/4 median 1200 700 ns
candidate parse/4 mean 2 1 us
base sort/8 median 3 1 us
candidate parse/4 median 1 0.9 us
candidate sort/8 median 3400 700 ns
base load/2 median 2 1 ms
candidate load/2 mean 1.2 1 ms
candidate load/4 median 1 1 ms
```

For each requested run, the local calculation selected the median from each snapshot, converted real time to nanoseconds, and subtracted baseline from candidate. The expected changes were −200 ns for parse/4 and +400 ns for sort/8. For load/2 the candidate median was missing. The load/4 result belongs to a different workload.

Groq GPT-OSS 120B received the table above. It substituted CPU time for real time on one side of each numeric comparison and returned −300 ns and +2,400 ns. It correctly recognized the missing pair. Its response also included a fenced object and prose despite the request for JSON only. This attempt used 864 input and 611 output tokens.

For a second call the parent selected just the median rows and projected each into a JSON object with snapshot, run name and median real time in nanoseconds. Given the same question, the same route returned a parseable JSON object with all three expected values, using 866 input and 228 output tokens. Both verdicts were checked locally. These were single synthetic trials with one model. For this numeric comparison alone, the parent already has everything needed to compute the result while preparing the data. Delegate interpretation only when it warrants the extra call.

## Triage of translated compiler diagnostics

A local audit compared the numbered placeholder occurrences in TypeScript 5.9.3 English diagnostic messages with the 13 translated catalogs in the npm release. It matched by numeric diagnostic code and ignored placeholder order. Of 27,560 matched entries, four had a different multiset of placeholders. There were 13 source/locale pairs without a translation and zero unexpected translated codes. Missing entries were counted separately. This check cannot detect semantic errors that preserve the same placeholders.

For a replay, save the linked English source as en.json, obtain the package with `npm pack typescript@5.9.3 --ignore-scripts`, and run `node bench/check-diagnostic-placeholders.mjs en.json typescript-5.9.3.tgz` with tar on PATH. The program reads catalog files directly from the archive. [English diagnostics](https://raw.githubusercontent.com/microsoft/TypeScript/v5.9.3/src/compiler/diagnosticMessages.json) · [TypeScript release package](https://www.npmjs.com/package/typescript/v/5.9.3)

Only the four flagged pairs went to Groq GPT-OSS 120B for interpretation. In French diagnostic 2653, the translation inserts the abstract member's name as the class expression's name as well. In Russian 7022 and Traditional Chinese 2588 and 2540, the extra occurrence refers back to the same entity. A blanket prohibition on repeated placeholders would flag all four equally.

The worker identified the French role mismatch and distinguished the three repeated references. It also claimed the English and Russian messages both contained two occurrences. The English message contains one. The parent recorded an incorrect verdict for the full answer. This one completed attempt used 1,001 input and 846 output tokens. Count placeholders locally, then use workers for the language judgment and check their examples against the original strings. Parent savings and the recall of the structural filter for translation defects were unmeasured.

### Checking whether the compiler can use a translation

The same four placeholder differences, including their exact source and translated text, were already present in TypeScript 5.8.3. Comparing by code alone missed a separate regression in 5.9.3. A translated diagnostic can retain its numeric code while its full message key differs from the key requested by the compiler.

| Release | Matched by code | Missing code/locale pairs | Present code with stale runtime key |
| --- | ---: | ---: | ---: |
| 5.8.3 | 27,339 | 0 | 0 |
| 5.9.3 | 27,560 | 13 | 26 |

In 5.9.3, code 1295 was absent in all 13 locales. Codes 1286 and 1293 had a stale key in each locale. A live French CLI check emitted 1286 and 1295 in English while emitting 2322 in French during the same compilation. A second CLI fixture exercised all three codes across every packaged locale.

To replay, obtain the npm archive and English source from the same release. From an extracted, trusted official TypeScript package, export the keys and pass the JSON as the optional third argument. The checker itself reads the supplied archive as data.

```sh
node -e "const ts=require('./package/lib/typescript.js'); console.log(JSON.stringify(Object.fromEntries(Object.values(ts.Diagnostics).map(d=>[d.code,d.key]))))" > runtime-keys.json
node bench/check-diagnostic-placeholders.mjs en.json typescript-5.9.3.tgz runtime-keys.json
```

Use a local join on the full runtime key for coverage and retain the numeric code for tracing renames. This release comparison needed no worker call.

Run `node bench/check-ts-localized-cli.mjs ./package` against an extracted, trusted 5.9.3 release to reproduce the runtime check. The replay creates an isolated CommonJS project and compiles it in two modes. The node16/verbatimModuleSyntax case produces 1286 and 1295. The preserve/isolatedModules case produces 1293. Each mode first records the English output. For all 13 other locales, the three affected messages exactly matched their English counterparts (39/39 comparisons), while the TS2322 control differed from English in every localized compilation (26/26). This verifies the visible fallback for these codes without evaluating translation quality across the rest of the catalog.

## Usage dashboard compatibility across host and server versions

**Which failures did the dashboard group under “other”?** A local MCP replay assigned 100 synthetic unsuccessful attempts equally to five reasons. With one model, the all-time summary returned 2,048 UTF-8 bytes of resource text. With 10 models it returned 7,092 bytes, and with 100 models it returned 57,784 bytes. The focused `sidekick://usage/reasons/all` resource returned 129 bytes in every case. The replay checked all five counts against both the input history and the full dashboard. Use the focused result for the reason totals and the full dashboard for per-model attribution. These sizes exclude the JSON-RPC envelope. The replay uses no inference and measures neither host tokens nor billing. [Run the offline comparison](bench/survey-usage-reasons.py)

Fresh Claude Code and Codex sessions used the newer usage instructions with a local server from commit 99337b2. Seven synthetic models each had one attempt. The server panel listed five model rows and reported seven attempts. Each host read the all-time summary after reading the panel and recovered the remaining two rows. Both reported 91 input tokens, 14 output tokens and one partially reported attempt. Their remaining-model subtotal was two attempts, 31 input tokens, four output tokens and one partially reported attempt. The observed tool traces contained no worker delegation.

The first Claude run printed an unknown estimated dollar equivalent. The command now explicitly omits that line when the parent price is unset. A second fresh Claude run omitted it, as did the Codex run. These checks exercised one older server and an all-time report with synthetic activity.

A fresh Claude Code 2.1.332 session ran `/sidekick-usage all` with the command from commit 48645a1 and an isolated server from 4a376a1. One synthetic attempt reported zero input tokens and omitted output usage. The older panel showed zero in both directions and one incomplete attempt. Its summary had no per-direction reporting counts. Claude described both zeros as reported subtotals with unknown coverage and included one completed turn and one attempt. A direct MCP read against the newer server using the same history returned one contributing input attempt and zero contributing output attempts. The older summary alone cannot distinguish the two directions.

An ephemeral Codex CLI 0.171.0-alpha.13.2 session then ran `$sidekick-usage all` in the same synthetic project with the installed project skill and the same old server. The trace recorded two MCP calls: it read the all-time panel and then the summary. The final dashboard qualified both the input and output zeros as having unknown coverage, including the per-model row. It reported one completed turn and one incomplete attempt, and made no worker delegation.

## Finding reviewers from CODEOWNERS

For a pull request, select the CODEOWNERS file from the base revision. GitHub searches the .github directory, repository root and docs directory in that order. Within the selected file, the last matching pattern supplies the owners. [GitHub code owner rules](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)

A synthetic six-line file tested directory depth, case, an empty owner list, and a later exception.

```text
* @general
/guides/ @writers
guides/* @editors @design
/packages/ @packages
/packages/examples/
/packages/examples/demo.md @demo
```

Groq GPT-OSS 120B returned the exact rule line and listed owners for seven of seven paths. In order, guides/start.md, guides/linux/setup.md, packages/tool/readme.md, packages/examples/note.md, packages/examples/demo.md, other/guides/start.md and Guides/start.md matched lines 3, 2, 4, 5, 6, 1 and 1. This attempt used 850 input and 1,079 output tokens.

A separate pull-request fixture supplied the same base file and two proposed head-branch additions assigning packages/examples/note.md to @writers and guides/start.md to @general. Asked for the current PR owners, the same model applied both proposed changes. Under the base file, the note has an empty owner list and the guide has @editors and @design. The worker correctly identified the general owner for .github/CODEOWNERS, spelling all returned handles without their @ prefix. The parent marked this answer incorrect. The attempt used 884 input and 584 output tokens.

Resolve the base revision and file location locally before sending a large changed-path list for review. Ask for each winning rule line and verify it against that revision. Use separate inputs when assessing how a proposed policy would change ownership after merge. These were synthetic lookups; no reviewers were contacted and host savings were unmeasured.

## Diagnosing Node conditional package exports

Run `node bench/check-node-exports.mjs` to create a temporary synthetic package and execute twelve imports and requires. Each module returns its own filename. Four fresh Node processes per subpath cover ordinary import, ordinary require, import with the development condition, and require with that condition. The replay checks loaded values and error codes. [Node conditional exports](https://nodejs.org/api/packages.html#conditional-exports)

| Export | Import | Require | Development import | Development require |
| --- | --- | --- | --- | --- |
| Root | common.cjs | common.cjs | common.cjs | common.cjs |
| ./mode | fallback.cjs | cjs.cjs | dev.mjs | cjs.cjs |
| ./feature | feature.cjs | feature.cjs | ERR_PACKAGE_PATH_NOT_EXPORTED | ERR_PACKAGE_PATH_NOT_EXPORTED |

On Node 24.19.0 the root's first condition, node, matches both module systems. In ./mode the development object contains only an import entry. For a development require that nested object yields no match, so resolution continues to the outer require entry. In ./feature an explicit null target blocks the export under development.

Groq GPT-OSS 120B predicted 7/12 outcomes correctly from the manifest. It missed the entire root row and the nested development require. It also inserted comments in the requested JSON, preventing strict parsing. The first turn used 948 input and 2,031 output tokens. After receiving the observed outcomes the same worker correctly described the explicit null target, but claimed ./mode had no development entry while citing its nested import. Its follow-up used 1,933 input and 1,214 output tokens. Both turns received an incorrect verdict. For resolution questions, run the consuming import or require with the reported runtime and conditions. Check any proposed explanation against the ordered manifest. Parent savings were unmeasured.

### Resolving the published uuid package

In uuid 11.1.0 the root export lists nested node and browser branches in that order. In a temporary consumer with this package installed, the following commands printed the selected entry points without loading package code.

```sh
node --input-type=module -e "console.log(import.meta.resolve('uuid'))"
node --input-type=commonjs -e "console.log(require.resolve('uuid'))"
node --conditions=browser --input-type=module -e "console.log(import.meta.resolve('uuid'))"
node --conditions=browser --input-type=commonjs -e "console.log(require.resolve('uuid'))"
```

On Node 24.19.0 both import commands selected dist/esm/index.js and both require commands selected dist/cjs/index.js. Adding browser left node active, and the first matching branch still won. The npm tarball used here had SHA-256 ec2013a661d5d449a872f259453bd59f1e0f30b60c57048949405b71914a1dc7. [Published package manifest](https://unpkg.com/uuid@11.1.0/package.json)

Groq GPT-OSS 120B received the package's export map and returned valid JSON with both ordinary targets correct. It predicted browser builds for the two custom-condition commands, scoring 2/4. The attempt used 896 input and 1,007 output tokens. This checks Node's resolver only; bundlers have their own resolution settings. Parent usage was unmeasured.

## Reviewing HTTP telemetry migration proposals

The pinned OpenTelemetry guide compares the v1.20.0 HTTP conventions with stable v1.23.1. The same old attribute can have different migration rules for spans and metrics. A search for its name can therefore return several plausible answers. [Migration guide used for this trial](https://github.com/open-telemetry/semantic-conventions/blob/v1.29.0/docs/non-normative/http-migration.md)

A parent extracted matching rows along with their original line numbers and section headings. It supplied the client metric unit conversion separately with its original line number. A Groq GPT-OSS 120B worker judged the following proposals and cited one original line for each. The parent checked the verdict and line together against the pinned source.

| Proposed change | Verdict | Guide line |
| --- | --- | ---: |
| Map socket peer address to network peer address on a client span | Accept | 55 |
| Apply the same rename to the client duration metric | Reject | 134 |
| Use a known HTTP client IP for the client address on a server span | Accept | 91 |
| Put the entire request target, including query, into the path field | Reject | 89 |
| Keep the client duration metric in milliseconds | Reject | 120 |
| Retain the HTTP route on a server span | Accept | 88 |
| Use the dual-emission option for a phased rollout | Accept | 21 |

The excerpt-based call returned all seven verdicts and all seven original line numbers correctly, using 1,157 input and 781 output tokens. An earlier attempt to use the full public guide ended in rate limiting before an answer. Its two attempts recorded partial usage of 6,180/357 and 2,031/234 input/output tokens. The failed run provides no quality baseline.

For similar migrations, keep the guide version, signal type and section heading attached to each candidate rule. Verify a contested recommendation against the original row. This trial tested interpretation of selected rules. It did not check instrumentation output or measure parent token savings.

### Delegating a linked passage directly

A separate Groq GPT-OSS 120B worker received only the [client duration metric passage](https://github.com/open-telemetry/semantic-conventions/blob/v1.29.0/docs/non-normative/http-migration.md#L115-L135) through publicDocs. It used read_file and correctly cited the new metric name on line 119, seconds on line 120, and removal of the socket peer address on line 134. This narrower three-fact task used 2,389 input and 687 output tokens. It does not provide a matched cost comparison with the seven-proposal task.

The model cited the document URL followed by a colon and the original line number, dropping the supplied range fragment. The answer was correct, but its live receipt lacked copied source lines. A regression fixture reproduced the omission. The receipt matcher now recognizes that spelling, associates the excerpt with the original linked range, and ignores requested lines outside the supplied passage.

A fresh MCP server running commit bdf3b74 repeated the three-fact question with the same pinned passage. Groq GPT-OSS 120B cited the unfragmented document URL followed by :119, :120 and :134. All three sourceLines entries retained the supplied range URL and exactly matched the original lines in a separate download. This live attempt used 1,511 input and 608 output tokens. The first verification script constructed an incorrect raw URL and failed after receiving the receipt. The independent check used the correct source URL and the same receipt, without repeating the worker call.

### Parent cost of looking up three known lines

Four fresh headless Claude Code sessions answered the same three factual questions about lines 115–135 with Sonnet 5.5 as lead. Both direct reads returned three correct facts and line numbers. The first delegation supplied the whole local file with a range instruction; both Groq attempts hit a rate limit and the parent recovered with Read. The second delegation supplied the range as a publicDocs link. Its worker returned all three correct facts with bare bracketed line citations. The parent qualified the answer as unverified when the receipt had no copied excerpts. It also attempted additional verification, and Claude reported Haiku usage for that session.

| Input and workflow | Host tokens including cache | Host wall time | Evidence outcome |
| --- | ---: | ---: | --- |
| Local document, direct Read | 58,780 | 3.43 s | 3/3 verified |
| Local document, delegate then recover with Read | 92,241 | 22.13 s | 3/3 verified by parent read |
| Public range, delegate | 163,355 | 20.71 s | 3/3 factual answers; parent reported incomplete verification |
| Local copy of same public range, direct Read | 58,851 | 3.24 s | 3/3 verified |

Totals sum input, cache reads, cache creation and output across all host models in the CLI report. Worker usage is separate. The local-file attempts recorded partial usage of 8,679 input and 447 output tokens combined. The successful range worker reported 2,297 input and 591 output. Both arms had the same local document and MCP registration. Tool instructions differed by workflow. The public-range trial verified delegation before the direct arm; the local-file trial ran the direct arm first. These are single pairs with different cache states. A targeted local read used fewer host tokens in both pairs.

The public-range result exposed another receipt format: a worker cited each fact as 【L119】, 【L120】 or 【L134】. Minions now resolves those references for a single public document and checks the supplied range. A regression test verifies that multiple inputs and out-of-range lines yield no excerpt for these abbreviated citations. The host measurements above precede this fix.

A subsequent fresh pair reversed the public-range comparison order and used commit 6fa10cf. Direct Read returned all three verified facts with 58,850 host tokens in 20.21 seconds. Delegation returned the three correct facts with 163,307 host tokens in 18.58 seconds, but the parent again withheld verification. This time the Groq worker used prose citations such as “see line 119” and reported 2,268 input and 506 output tokens. That answer never exercised the bracketed citation format fixed in 6fa10cf. The timing reversed between pairs; both direct reads used fewer host tokens.

Minions now also extracts the “see line” form when the sole input is a public document. A live Groq call using that form produced all three receipt excerpts, each checked against the original source (1,511 input and 450 output tokens). The host comparison preceded this second change. This worker-level verification establishes excerpt recovery only.

Two further fresh sessions used an explicit worker citation example. The first worker returned three bracketed references and three copied excerpts (1,547 input and 422 output tokens). The host still attempted to fetch the source again, reported its answer as unverified, and used 164,225 host tokens in 38.21 seconds.

With the MCP delegate description also explaining that Minions copies sourceLines from the input, the next host checked all three facts against the receipt and did not request an external fetch. It noted that the isolated line 134 lacked the table heading. Two attempts in the first delegation were rate-limited, recording partial usage of 6,933 input and 689 output tokens combined. A new Groq delegation succeeded with 2,301 input and 378 output tokens. The host used 159,710 tokens in 49.08 seconds and could not record its review under the trial permissions. These individual runs demonstrate receipt handling. Retries and cache differences prevent attributing the token difference to the wording change.

### Verifying the scope of a table row

In the earlier receipt, the line about removal of the socket peer address did not identify the metric it belonged to. On the same 115–135 passage, the parent explicitly asked for the heading that establishes scope and all three fact lines. Groq GPT-OSS 120B cited lines 115, 119, 120 and 134. All four receipt entries exactly matched the independently downloaded source. Line 115 identifies the HTTP client duration metric, so the parent can now verify which signal the removal applies to. This one worker call reported 1,386 input and 261 output tokens.

Two separate attempts to compare the span and metric passages in a single delegation ended in tool-call failures (1,200/214 and 1,212/226 reported input/output tokens). A subsequent span-only call timed out before returning a receipt. Consequently the successful metric result establishes single-passage scope verification only. The comparison produced no worker answer and no host-savings measurement.

## Tracing a stack frame across two TypeScript builds

Two synthetic builds produced byte-identical JavaScript and different mappings back to TypeScript. Release A contained the following calc.ts. Release B added three one-line comments above the function.

```typescript
function calculate(): never {
  throw new Error("fixture-stop");
}
calculate();
```

Compile each version with TypeScript 5.9.3 using `tsc --target es2022 --module commonjs --sourceMap --removeComments --outDir out calc.ts`. Save release A's out/calc.js.map before compiling B. Run `node --enable-source-maps out/calc.js` with release B's source and emitted JS, first with its matching map and then with the saved map substituted at the same path. The thrown error is intentional. On Node 24.19.0 the matching map gave calc.ts:5:9, the throw statement. The earlier map gave calc.ts:2:9, a comment in B. The SHA-256 hashes of the JavaScript were equal.

A free Groq GPT-OSS 120B worker read the two stack frames, source excerpts and hash comparison. It correctly chose line 5 and identified the three-line shift, but said the JS hash established that the map could be trusted. The replay directly contradicts that claim. The worker also cited input row 5 for the throw, which appeared on row 6 of the excerpt and line 5 of the TypeScript file. The parent recorded an incorrect verdict. One attempt used 850 input and 464 output tokens.

For release triage, pair the map and source with the exact build. When giving a worker multiple coordinate systems, label the stack frame, source line and excerpt row separately and check the returned citation against the appropriate artifact. This synthetic trial measured no parent token savings.

### Auditing source availability in a shipped package

A local inventory of the published RxJS 7.8.2 tarball checked 1,001 source maps in four dist directories. Each map named a packaged output whose final sourceMappingURL pointed back to the map. Each map also contained one source reference that resolved to a packaged file. None contained embedded source text. The references resolved to 251 distinct source files across the four builds.

| Directory under dist | Maps | Outputs linking back | Source references resolved |
| --- | ---: | ---: | ---: |
| cjs | 250 | 250 | 250 |
| esm | 251 | 251 | 251 |
| esm5 | 250 | 250 | 250 |
| types | 250 | 250 | 250 |

A relative-path comparison found internal/umd.js.map in esm only when compared with cjs. The types count includes declaration maps. The counts describe the four named directories. They establish that a consumer with the unpacked tarball has the referenced sources; they do not establish that a deployed service ships those files or that each mapping points to the correct statement.

Obtain the archive with `npm pack rxjs@7.8.2 --ignore-scripts`, extract it, and run `node bench/check-rxjs-source-maps.mjs ./package`. The observed archive SHA-256 was 2312f8ffd9726ffd7bd53ea12c5f13663d09a3dc3326f448c70b88f5ef6fac82. The inventory required zero worker calls. For a large release, resolve output and source paths locally before sending any discrepant cases to a worker. [Published RxJS release](https://www.npmjs.com/package/rxjs/v/7.8.2)

The replay also checks outgoing local sourceMappingURL links on JavaScript and declaration files. Iterating only the surviving maps would miss an output pointing to a missing map. The report counts discrepancies by kind and includes up to 20 examples with both relative paths.

In a disposable copy, withholding the CommonJS filter.js.map produced one missing-map report; withholding the ESM take.js produced one missing-output report. Withholding src/internal/operators/map.ts produced four missing-source reports, one in each build directory. All six reported paths matched the three deliberate changes. The original package had zero discrepancies. These counts apply to the package's local file references and do not check inline or remote maps.

### Reviewing claims drawn from an artifact audit

A free worker reviewed eight proposed release-note sentences against five evidence rows summarizing the RxJS inventory and its disposable control. The scoring key was set before delegation. Each answer required a verdict and the evidence row that supported it or explained the limits of the observation. [Fixture, expected answers and worker output](bench/receipts/release-audit-claims.json)

Groq GPT-OSS 120B returned seven correct verdicts and five correct verdict-and-row pairs. It distinguished four references from four distinct files, and recognized that no production error rate had been measured. It treated a claim of six broken references in the original archive as unknown, although the clean baseline refuted that claim. For the two genuinely unknown claims about production, it omitted the row documenting the limits of the audit. One attempt used 1,084 input and 796 output tokens.

The worker can flag unsupported statements for an editor, but a reviewer should check the artifact identity, the counted unit, and the source of any production claim. This was a single synthetic draft reviewed against a fixed audit excerpt. Host savings were unmeasured.

### Replaying the release-note review on other free routes

Two more pinned free routes received the same five evidence rows, eight claims and original prompt. Each ran once. The strict check required a complete JSON object with integer row numbers. A separate content score allowed one enclosing JSON fence and compared an integer row number with its decimal string representation. This second score measures the underlying claims and citations; a strict consumer would reject those formatting differences.

| Served model | Correct verdicts (content) | Correct verdict and row (content) | Exact pairs from strict JSON | Reported worker input / output |
| --- | ---: | ---: | ---: | ---: |
| Groq GPT-OSS 120B | 7/8 | 5/8 | 5/8 | 1,084 / 796 |
| Gemini 3.5 Flash-Lite | 6/8 | 6/8 | 0/8 (enclosing fence) | 927 / 116 |
| NVIDIA Nemotron 3 Ultra | 8/8 | 8/8 | 0/8 (string row numbers) | 941 / 697 |

Gemini attributed the six broken references to the published archive and treated the claim that the audit measured an error-rate increase as unknown. The evidence explicitly records that no production measurements were taken. Nemotron distinguished those cases and cited every expected row. All three failed the full strict contract, though for different reasons. The fixture includes the two additional raw replies. This comparison supports checking factual accuracy and machine readability separately; one task and one attempt per route provide insufficient evidence for a default routing change.

Run `node bench/score-release-audit.mjs` to score all three raw replies offline. The replay reports whether the whole response satisfies the strict format, how many rows satisfy the required types, and how many verdicts and cited pairs match the key. It accepts a single enclosing JSON fence and decimal strings matching the expected row only for the content comparison. Groq supplied five correctly typed rows and three null citations. Gemini and Nemotron supplied zero rows usable directly under the stated strict contract. All three raw replies are included in the fixture.

### Reviewing disclosure in a dataset card

A free Groq worker read a six-line synthetic transit dataset card and answered five reviewer questions. It matched four of five preselected verdicts. It correctly left speaker overlap and equal station accuracy unknown. Its error was subtle: row 2 said a ruleset generated the training labels. The worker treated this as proof that two people had not subsequently checked them. The card established independent review only for test labels and left training-label review open.

When auditing a card, ask the worker to distinguish an explicitly excluded practice from one the authors did not document. Check every negative answer against the quoted scope. This single synthetic example tests reasoning about disclosures; it supplies no host-token or quality comparison against a direct read. The worker made two requests (908 input and 456 output tokens). [Fixture, key and worker answer](bench/receipts/dataset-card-review.json) · [Hugging Face dataset card guidance](https://huggingface.co/docs/hub/en/datasets-cards)

### Testing a dataset-card review prompt on eight fresh questions

Two independent Groq GPT-OSS-120B workers read the same eight-line synthetic ferry card. The baseline and a prompt explicitly explaining when to answer “unknown” each matched **7/8 verdicts** and **8/8 citation locations**. Both cited the parser assigning training labels as proof that humans never verified those labels. A correct row can still support the wrong conclusion.

After seeing both answers, we tried a third prompt: could manual verification have happened *and* could it have been skipped without changing the card? This prompt also named assignment and verification as distinct events. It matched **8/8 verdicts and locations** on the same card. This was one targeted retry on a known failure; its accuracy on unseen cards remains open. Each run used two worker requests. Baseline, scope reminder and targeted retry respectively consumed 1,052/637, 1,108/609 and 1,131/950 worker input/output tokens. [Prompts, synthetic card, key and scored answers](bench/receipts/dataset-card-scope.json)

### Transferring the dataset-card prompt to a pottery collection

On an unseen eight-question synthetic pottery card, Gemini Lite matched seven verdicts and eight accepted row locations with both the baseline and the frozen counterexample prompt from the ferry experiment. Both answered that different file hashes ruled out two scans depicting the same object. Row 8 established only that no byte hashes matched. This matters when reviewing deduplication claims: identify what the comparison measures before treating its result as evidence about content. Gemini returned fenced JSON on both runs. Each took two requests (baseline 892 input / 114 output tokens, guided 978 / 114).

Both initial Groq calls failed with transient network errors. On retry the baseline returned six correct verdicts and five accepted citation locations (1,071 input / 544 output tokens); the guided retry ended with a tool-call failure and no answer (1,005 / 78). Only Gemini supplied a complete paired comparison. This card provides no evidence of improved accuracy from the frozen prompt. [Held-out card, prompts, scoring key and all six outcomes](bench/receipts/dataset-card-transfer.json)

### Matching changelog entries to dated releases

A Gemini 3.5 Flash Lite worker read one pinned 67-line passage of Keep a Changelog and attributed four changes to their release and date. It got all four release/date pairs right. The prompt also required integer line numbers for each dated heading and entry. The worker returned their text instead, so zero of four rows met the requested schema. Checking all eight quoted fields against the expected lines in the pinned Markdown confirmed every quote. Three distinct releases appeared in the answers.

For structured changelogs, a local scan can carry the most recent release heading forward to each entry and preserve its line number. If a worker helps match paraphrases to entries, verify its matches against that index. The trial used two requests, 1,871 input tokens and 360 output tokens on one free worker. Parent savings were not measured. [Prompt, key, source URL and answer](bench/receipts/changelog-boundaries.json)

The worker already receives original line numbers in the read tool output. We changed its public-document instructions to use the caller's requested citation format and copy the numbered prefix into integer fields. On the same Gemini route and task the first attempt failed before reading (1,198 input / 153 output tokens). A fresh attempt used the read tool and returned all four correct release/date pairs and all eight correct integer coordinates (1,951 / 219 tokens). Its JSON still had a Markdown fence. This one completed retry establishes feasibility; reliability across calls remains open.

### Local search baseline for dated changelog attribution

For the same four questions, we selected four literal phrases from the prompt and scanned the same pinned passage once, keeping release headings and matching entries. The search returned eight numbered evidence lines (255 UTF-8 bytes). Carrying forward the latest dated heading produced four exact answers without inference. The completed Gemini retry also matched all four after fence removal. The local compact JSON was 133 bytes, the worker answer as delivered was 174 bytes, and compacting the worker JSON gave 133 bytes. These are payload sizes before tool envelopes, excluding trailing newlines. The measurements cover neither the parent prompt nor its reasoning or verification tokens.

For an available changelog with distinctive terms and regular headings, direct search supplied the full answer here. The baseline was written after inspecting this fixture. Its result only applies when the terms match uniquely under dated headings. Run `node bench/compare-changelog-search.mjs` to fetch the pinned source, verify both answers against the key and reproduce the byte counts.

### Finding rejected design alternatives across Python proposals

At python/peps revision 4a98ef2d6cccc1d5c610166e5afba145f3690b0c, 224 of 748 top-level numbered reStructuredText PEP files contained at least one of four underlined headings. There were 189 “Rejected Ideas”, 30 “Rejected Alternatives”, six “Rejected Proposals” and two “Rejected Options” headings. The scan counts documents separately from headings. A document outside this set can still discuss rejected designs using different wording. Run `node bench/survey-pep-decisions.mjs PATH_TO_PEPS_CHECKOUT` against the pinned checkout to reproduce the inventory.

We asked a Groq GPT-OSS-120B worker to read a 24-line passage of PEP 618. It accurately explained why a separate strict zip function remained viable and why the author preferred changing the existing function. It omitted the explicit disposition and its evidence at the section heading. A review table built from the response would therefore lack a decision despite having a correct rationale. Extract the disposition locally from a recognized heading, then use a worker for reasoning that spans prose. One example was checked, with two worker requests, 1,464 input tokens and 509 output tokens. Corpus coverage measures the availability of these headings, not worker accuracy across the corpus. [Pinned source, worker response and assessment](bench/receipts/pep-decisions.json)

To get the evidence for a specific proposal, append `--pep 618` to the survey command. It returns the heading text, original line and a commit-pinned source URL. Use `--locations` for the whole index. Each link identifies the disposition heading; the rationale may appear farther down under a named alternative. The scan reads the checked-out commit's Git objects so local edits cannot shift its citations.

### Checking three additional decision passages

We selected heading offsets 60, 115 and 175 (zero-based) from the pinned index and prepared one passage per proposal. The same question requested the disposition, alternative and rationale, with permission to report missing information. Groq GPT-OSS-120B produced no usable answer in any of three calls. Gemini 3.5 Flash Lite returned three answers. All three dispositions were correct, and two answers were complete. In PEP 639 it correctly recognized that the detailed reasoning lived elsewhere. In PEP 792 it recovered both drawbacks of using reserved keys. In PEP 713 it incorrectly claimed that the passage contained only a heading, despite lines 192–198 naming the alternative and explaining the compatibility and utility tradeoffs.

When a worker says a rationale is missing, inspect the short section under the heading before either reporting the gap or following another reference. The samples were purposively spaced; these six calls do not estimate corpus-wide accuracy or savings. [Pinned passages, preselected criteria, answers and attempt usage](bench/receipts/pep-decisions-sample.json)

### Tracing proposal replacements without assuming a release shipped

At the same pinned python/peps revision, a scan of 748 numbered reStructuredText proposals found 46 distinct older/newer pairs declared by either replacement header. Both documents declared the relationship in 27 cases; only one did so in 19. A one-sided declaration alone does not establish an error. Run `node bench/survey-pep-replacements.mjs PATH_TO_PEPS_CHECKOUT` to list each pair and the declaring header lines.

PEPs 426 and 566 both say they replace 345, while 345 names only 566 as its successor. A Groq GPT-OSS-120B worker read 426's withdrawal notice and correctly identified 566 as the chosen successor, the retained key/value format and the unshipped redesign. We checked these facts against lines 8, 16–17, 23–31 and 41. The worker made three requests using 2,342 input and 975 output tokens. Compute the links locally and check the status and rationale before using a link as evidence of adoption. Only this one explanation was tested. [Pinned source and worker receipt](bench/receipts/pep-replacements.json)

### Checking JSON Schema dialect migrations

At JSON-Schema-Test-Suite revision e2a68a15cd490750fd6b95e604e4054d7d978d1f, a scan of 69 top-level validation files inspected 1,331 eligible examples. It matched 970 distinct schema/instance pairs with expectations applicable to both 2019-09 and 2020-12. All 970 agreed. The join preserves array order and numeric literal spelling and ignores object key order. It skips tagged groups, registry-dependent groups, schemas containing a $ref key, and optional subdirectories. This measures overlap in recorded answers. A migration that rewrites the schema changes the join key. Run `node bench/survey-schema-drafts.mjs PATH_TO_SUITE_CHECKOUT` on the pinned suite to replay the survey.

To exercise a rewrite, we gave a free Groq worker a synthetic tuple migration based on the [official release notes](https://json-schema.org/draft/2020-12/release-notes). Its three-element counterexample distinguished the original closed tuple from the proposed open tuple. Its recommended 2020-12 repair, `items: false`, closed it. The worker also called `additionalItems: false` equivalent. We ran its instance through python-jsonschema 4.25.1: the original rejected it, the proposal accepted it, the first repair rejected it, and the supposed equivalent still accepted it. Ask workers for a distinguishing instance and test every proposed repair under the target dialect. Two worker requests used 911 input and 742 output tokens. The trial did not measure parent-token savings. [Worker response and four validation outcomes](bench/receipts/schema-draft-migration.json)

### Replaying the matched schema cases with two validators

Running python-jsonschema 4.25.1 on each of the 970 matched pairs produced 969/970 expected verdicts under its 2019-09 validator and 970/970 under its 2020-12 validator. All 1,940 calls returned a verdict. The sole disagreement was group 6, test 1 (zero-based) in `unevaluatedProperties.json`. In that test, the schema validates additional properties as strings and disallows unevaluated properties. The test supplies string values for both the declared property and the additional property `bar`. The suite expects acceptance under both dialects. The 2019-09 validator rejected `bar` as unevaluated. This is a disagreement between one implementation version and the pinned suite.

Run `uv run --python 3.12 bench/replay-schema-drafts.py PATH_TO_SUITE_CHECKOUT` to regenerate the result. The replay reads committed test cases at the survey revision and disables external schema retrieval. It executes both validators locally, so no worker call is needed to isolate the disagreement. The measured population excludes unmatched cases and optional subdirectories.

Repeating the replay under python-jsonschema 4.26.0 gave identical results at every matched location, including the 2019-09 rejection of the additional string property. To repeat the version comparison, run `uv run --isolated --no-project --python 3.12 --with jsonschema==4.26.0 python bench/replay-schema-drafts.py PATH_TO_SUITE_CHECKOUT`. The JSON report includes the installed validator version and corpus revision so results from separate environments can be compared.

### Does a passing JSON Schema check validate a string's format?

At the same suite revision, top-level `format-*.json` files supplied 23 eligible format-annotation rows and 849 format-assertion rows. We matched identical string instances within the same file, compatibility declaration and format-only schema. Seventeen distinct inputs appeared under both modes. **All 17 had opposite expected verdicts**: accepted as an annotation and rejected as an assertion. The join uses only groups with one of those two tags, string inputs, Boolean expectations and no case-level tag or compatibility override. The suite deliberately includes distinguishing examples; this count does not estimate failure rates in production. [Replay the matched survey](bench/survey-schema-format-modes.py)

For a runtime check, the suite's short UUID `2eb8aa08-aa98-11ea-b4aa-73b441d1638` passed python-jsonschema 4.25.1's default `Draft202012Validator({"format": "uuid"})`. The same validator rejected the same string when constructed with `format_checker=Draft202012Validator.FORMAT_CHECKER`. For a validation review, collect the schema, input, validator version and active format checker before asking a worker to explain a discrepancy. The corpus join and the runtime check used zero model calls. [Pinned UUID fixture](https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/e2a68a15cd490750fd6b95e604e4054d7d978d1f/validation/tests/format-uuid.json)

#### Does explicitly supplying a format checker enforce every format?

We replayed all 17 distinguishing strings with the same 2020-12 validator in two isolated Python 3.12 environments. Without an explicit checker, both environments accepted all 17. With the validator's `FORMAT_CHECKER`, the base `jsonschema==4.25.1` install rejected seven. Its checker registry lacked the ten formats whose inputs still passed. Installing `jsonschema[format]==4.25.1` registered all 17 formats and the same checked call rejected all 17 inputs. This compares these fixtures under one runtime dialect; it does not assess all examples or all dialects. Run `uv run --isolated --no-project --python 3.12 --with 'jsonschema==4.25.1' python bench/survey-schema-format-modes.py CHECKOUT --validate` and repeat with `'jsonschema[format]==4.25.1'`. The report includes the registered names and both verdicts for each input.

A Groq GPT-OSS 120B worker read the duration example's three-line comparison and correctly linked acceptance to the missing registration. It also claimed the registry contained an entry set to false and called the supplied checker custom. The probe tested key membership, and both profiles used the validator's own checker. We marked the answer incorrect on those details. For environment comparisons, capture the actual registry membership, installed extras and observed verdict in each environment. The worker used 801 input and 776 output tokens across two requests. Host-token savings were unmeasured.

In a third isolated profile we requested `jsonschema==4.25.1` and `isoduration==20.11.0` with its dependencies. Compared with the base installation, only the duration input changed verdict, bringing the checked rejection count to eight of 17. Python-jsonschema's duration registration occurs after importing isoduration. Add `--record-environment` to the validation replay to capture the Python version and resolved distribution names and versions. The default report omits that inventory. [Three environment inventories and rejected formats](bench/receipts/schema-format-environments.json)

### Reviewing Markdown renderer preset changes

On all 652 [CommonMark 0.31.2 examples](https://spec.commonmark.org/0.31.2/spec.json), switching markdown-it-py 4.0.0 from the commonmark preset to default changed the serialized HTML in 130 cases. Local HTML5 fragment parsing found different trees in 72 of them. The other 58 gave identical element names, attributes, text, tails and child order. This comparison measures document structure under a fixed parser, not browser appearance or accessibility. The presets matched the published HTML byte-for-byte in 649 and 519 examples respectively.

We selected three changed examples covering a thematic break, a raw HTML block and an image. A Groq GPT-OSS-120B worker accurately explained all three: examples 43 and 572 changed the serialization of void elements, while example 148 escaped table markup and introduced emphasis and paragraph elements. The local parser independently confirmed all three tree classifications. Use the parser across the corpus and delegate a bounded explanation when the implications of a changed tree need review. The worker used two requests, 1,003 input tokens and 830 output tokens. These three selected cases do not estimate general accuracy or parent-token savings. [Checked outputs and worker receipt](bench/receipts/markdown-preset-review.json)

Download the linked spec.json and run `uv run --python 3.12 bench/compare-markdown-presets.py PATH_TO_SPEC_JSON`. The replay checks the corpus SHA-256 and reports every changed example ID.

### Isolating Markdown preset differences before delegation

The replay also holds the default preset fixed and restores two settings from the commonmark preset. On the 652 published examples, restoring raw HTML handling (`html=True`) reduced the 72 parsed-tree differences to zero, leaving 58 serialization differences. Restoring only void-element formatting (`xhtmlOut=True`) left 72 differences, all of which changed the parsed tree. Restoring both gave byte-identical output to the commonmark preset on every example. These are controlled measurements on public fixtures, not guidance to enable raw HTML in an application.

A separate strikethrough control distinguishes the presets even after both settings match: commonmark renders the tildes literally and default emits an HTML strikethrough element. For migration reviews, compare preset settings locally and add controls for extensions your project uses. A full pass on the standard corpus can coexist with a user-visible difference on project content. The same replay command prints the per-setting counts and both control outputs without a worker call.

### Checking renderer changes on project documentation

At Minions revision `ffad9b03f57d2bb12f7e80ebd470f45512b14b16`, the repository contained 28 regular Markdown paths with 19 distinct Git blobs. Switching from the commonmark preset to default changed the parsed HTML tree for 19 paths (14 distinct blobs). Matching the two options that reproduced all 652 CommonMark examples still left **17 project paths** different (13 distinct blobs). Disabling the default table rule as well gave identical trees across all 28 paths. A documentation project may rely on those tables: the comparison identifies the affected files; the desired rendering is a separate product decision.

Run `uv run --python 3.12 bench/compare-project-markdown.py . ffad9b0` in a Minions clone containing that revision to list the affected paths for each configuration. Identical tracked content is rendered once. This local comparison uses no worker quota and evaluates HTML fragment structure only.

## Reviewing missing entry points in an npm tarball

A package can build a public entry point successfully and still omit it from the release. In a synthetic npm 11.17.0 package, the root export targeted `./dist/index.cjs` and the `./format` export targeted `./dist/format.mjs`. Both files existed before packing. We packed twice with lifecycle scripts disabled and inspected the complete tar member lists.

| Manifest `files` entries | Members under `package/dist/` |
| --- | --- |
| `dist/*.cjs` | `index.cjs` |
| `dist/*.cjs`, `dist/format.mjs` | `index.cjs`, `format.mjs` |

The Gemini Flash Lite worker identified both shipment outcomes, but described the missing entry as absent from the build tree as well. It did not identify the manifest pattern responsible. We marked the answer incorrect. The worker used two requests, 609 input tokens and 173 output tokens. This single synthetic trial had no matched parent-token baseline.

For literal export targets, compare the manifest paths with the complete packed inventory locally. If a worker helps explain a mismatch, give it separate build and archive inventories, then verify its proposed fix by packing again. This exercise covered two literal targets and did not test conditional or wildcard exports. [npm pack documentation](https://docs.npmjs.com/cli/v11/commands/npm-pack/)

### Export declarations across 215 bundled dependency locations

The [npm 10.9.2 release archive](https://registry.npmjs.org/npm/-/npm-10.9.2.tgz) contained 215 dependency manifests, of which 48 declared exports. Counting each occurrence across conditions and aliases, 205 literal targets matched a regular archive member and 221 did not. One additional target contained a wildcard and was left unresolved.

The 221 unmatched occurrences represented 141 distinct paths within the bundle. Of the occurrences, 138 named TypeScript declaration files, 82 named other TypeScript source files, and one named the directory `./` in the bundled `diff` package. Repeated references to one file can therefore account for several apparent omissions. These results describe npm's bundled copies. Establishing an impact on a consumer requires testing its import, require or type-check operation under the relevant conditions.

Replay with `python bench/survey-npm-license-inventory.py --exports TARBALL`. The script checks the archive digest, includes nested and scoped dependency locations, and compares paths without executing package code. Use those local counts to narrow any worker question to a particular consumer and export branch.

### Consumer check for a missing TypeScript declaration

We tested one unmatched target from the 215-location survey. The bundled copy of `p-map@7.0.2` under `cacache` declares separate type and default export targets. We copied its manifest and available entry files into an isolated consumer and repeated the checks with the same files from the [standalone release](https://registry.npmjs.org/p-map/-/p-map-7.0.2.tgz).

| Consumer operation | Standalone p-map | Copy bundled with npm 10.9.2 |
| --- | --- | --- |
| Node 24.19 ESM import, double two numbers | Returned `[4,6]` | Returned `[4,6]` |
| TypeScript 5.8.3 strict NodeNext, assign result to `number[]` | Passed | Missing declarations (TS7016) and untyped callback parameter (TS7006) |
| Same check, deliberately assign result to `string[]` | Rejected the assignment (TS2322) | Same missing-type diagnostics |

The standalone declaration supplied enough information to catch the deliberately wrong result type. The observed impact in the bundled copy was on strict TypeScript consumption. This experiment exercised one export in an isolated consumer. It does not measure npm CLI failures or delegation savings.

Download the two pinned archives and run `npm exec --yes --package=typescript@5.8.3 -- python bench/replay-p-map-consumer.py npm-10.9.2.tgz p-map-7.0.2.tgz`. The [replay script](bench/replay-p-map-consumer.py) checks both archive digests and the compiler version.

### Triage a strict pytest XPASS in CI

A synthetic pytest 8.3.5 suite had 512 passing round-trip cases and one test, `test_ranges.py::test_zero_prefix`, marked `xfail` with the reason “leading zero parsing.” Its assertion was `int("01") == 1`. With `-o xfail_strict=true`, pytest printed `[XPASS(strict)] leading zero parsing`, reported one failure and 512 passes, and exited 1. Running the same suite with `-o xfail_strict=false` yielded 512 passes, one unexpected pass and exit 0. Only the strictness option changed. [pytest marker semantics](https://docs.pytest.org/en/stable/how-to/skipping.html#strict-parameter)

Given the seven-line strict-run excerpt, a Cerebras GPT-OSS-120B worker correctly named the test, explained the successful assertion and failing job, and limited its conclusion to the observed run. The receipt returned the exit-status line as structured evidence. We checked the test identifier and XPASS marker directly in the capture before accepting the answer. The numbered bracket citations in that answer exposed a receipt parsing gap. A regression test now checks that source 1 in a single terminal capture resolves to the original lines, including short ranges. Two requests used 486 input tokens and 413 output tokens. The receipt supplied no dollar cost.

For this recognizable marker, a local search for `XPASS(strict)` plus the test summary is sufficient for triage. The experiment tested the worker’s interpretation of the excerpt. It had no matched host-token comparison, and it tested no production parser bug.

### Why Playwright CI can fail after a retry passes

A Playwright 1.56.1 synthetic run with one retry produced a 283,503-byte JSON report. Of 131 cases, 128 ordinary passes each printed 1 KiB of padding. The reporter counted 129 expected, one flaky and one unexpected. The run exited 1. A local projection retained each exceptional case's title, expected status, case outcome and ordered attempt statuses. The expected-failure case failed once as expected. The flaky case failed and then passed. The only unexpected case was marked to fail and passed twice. Searching for failed attempts alone would miss the case responsible for the exit. [Playwright case outcomes](https://playwright.dev/docs/api/class-testcase#test-case-outcome)

A Gemini 3.5 Flash Lite worker correctly identified all three cases from the projected rows using two requests, 599 input and 216 output tokens in 11.1 seconds. Its explanation included an unnecessary alternative about run configuration. The parent verified the explicit expected-failure marker against the report. This trial measures interpretation of preselected rows. A targeted local query can answer this fixture directly.

A paired run excluded the unexpected-pass case and kept one retry. Playwright 1.56.1 exited 0 by default and 1 with `--fail-on-flaky-tests`. All 130 tuples of case title, expected status, outcome and ordered attempt statuses matched across the two JSON reports. Both counted 129 expected, one flaky and zero unexpected. Neither report contained the setting name `failOnFlakyTests`. The runner invocation established why the second CI job failed.

In a separate two-project check, the same test named `export` passed in the desktop project and failed both attempts in the mobile project. Reversing project order preserved both per-project outcomes and exit code 1. A map retaining only the last outcome for each title reported `expected` in one order and `unexpected` in the other. A worker comparing CI matrices needs each occurrence's project ID alongside its test identity and attempts.

To reproduce the retry and project-order runs, install `@playwright/test@1.56.1` in a scratch npm project. From the Minions checkout, run `node bench/replay-playwright-outcomes.mjs <scratch-project>/node_modules/@playwright/test`. The replay checks exit codes, aggregate counts and per-case attempt sequences. It uses synthetic test functions and requires no browser binaries. Report byte sizes vary with the temporary path and run metadata.

### Conditional expected failures in NumPy and pandas

We parsed every regular Python file under a directory named `tests` in the source archives for [NumPy 2.2.3](https://pypi.org/project/numpy/2.2.3/#files) and [pandas 2.2.3](https://pypi.org/project/pandas/2.2.3/#files). Of 535 explicit `pytest.mark.xfail(...)` calls, 126 supplied a positional argument or a named `condition`. A worker investigating one unexpected pass should identify the affected interpreter, platform or dependency version before proposing to remove its marker.

| Release | Files parsed | Marker calls | Condition argument | Explicit strict setting | Exception filter |
| --- | ---: | ---: | ---: | ---: | ---: |
| NumPy 2.2.3 | 255 | 57 | 44 | 8 | 1 |
| pandas 2.2.3 | 1,112 | 478 | 82 | 47 | 55 |

For example, NumPy gates a complex-number conversion marker on `IS_PYPY`. A passing CPython run alone cannot establish that the PyPy expectation is obsolete. [NumPy test at the release tag](https://github.com/numpy/numpy/blob/v2.2.3/numpy/_core/tests/test_array_coercion.py#L292)

These are overlapping source-code counts. The survey excludes aliases, bare markers and expectations applied by test hooks. It records supplied arguments without evaluating them or determining how many test instances ran. Reproduce with `python bench/survey-pytest-xfail.py numpy-2.2.3.tar.gz pandas-2.2.3.tar.gz`. The [survey script](bench/survey-pytest-xfail.py) verifies both archive digests.

### Test a worker’s proposed marker removal across a CI matrix

A worker received the conditional marker and five observed pytest job summaries. It classified every exit status correctly and recommended removing the marker globally. We applied that exact change to the synthetic fixture and reran each job with pytest 8.3.5.

| Job | Engine and test outcome | With strict legacy-only ValueError expectation | After marker removal |
| --- | --- | --- | --- |
| A | Legacy, ValueError | Green, expected failure | Red, ordinary failure |
| B | Legacy, success | Red, strict unexpected pass | Green, ordinary pass |
| C | Legacy, TypeError | Red, exception outside filter | Red |
| D | Modern, success | Green | Green |
| E | Modern, ValueError | Red, condition inactive | Red |

Removing the marker fixed B and broke A. Both suites had three red jobs, so an aggregate failure count would also have missed the regression. When a worker proposes relaxing or removing a CI rule, compare outcomes by job ID before accepting the change. The Cerebras GPT-OSS-120B worker used two requests, 495 input tokens and 1,339 output tokens. Its recommendation was scored incorrect. This single trial measured diagnosis and repair quality without a host-token baseline.

Replay all ten executions with `uv run --no-project --isolated --with pytest==8.3.5 python bench/replay-pytest-matrix.py`. [Fixture and expected results](bench/replay-pytest-matrix.py)

### Predict CI outcomes before recommending a marker change

We asked fresh workers on the same Cerebras GPT-OSS-120B route to predict each job’s exit code after removing the marker, identify newly red and newly green jobs, and return the decision as JSON. We repeated the question after renaming and reordering the five rows. The second mapping was K=D, P=C, R=A, T=E and W=B. Workers saw only the marked results. The answer key came from executing the unmarked tests.

| Input | Prompt | Global removal decision | Other scored evidence | Worker input / output tokens |
| --- | --- | --- | --- | ---: |
| Original | Explain and recommend (preceding trial) | Incorrect | Correctly classified all current statuses | 495 / 1,339 |
| Original | Predict each exit code | Correct | 5/5 predicted, both changed jobs correct | 577 / 980 |
| Renamed and reordered | Explain and recommend | Correct | Identified both affected jobs | 496 / 1,213 |
| Renamed and reordered | Predict each exit code | Correct | 4/5 predicted, missed W turning green | 578 / 846 |

The structured answer made the mistaken prediction easy to locate even though its overall decision was correct. Ask for job IDs and predicted outcomes when assessing a change, and check each prediction against an executable comparison. Each trial used two worker requests. These four answers concern the same fixture and do not establish a general prompt advantage or host-token savings.

### Binary wheel availability for free-threaded Python

Can a Windows x64 user download a binary wheel for CPython 3.13? We supplied a worker with both Python version requirements and the complete filenames from [NumPy 2.2.3](https://pypi.org/project/numpy/2.2.3/#files) and [pandas 2.2.3](https://pypi.org/project/pandas/2.2.3/#files). The catalogs listed 54 and 41 wheels respectively, plus one source archive each. Both Python version constraints admit 3.13.

| Release | Ordinary CPython ABI `cp313` | Free-threaded ABI `cp313t` |
| --- | --- | --- |
| NumPy 2.2.3 | Wheel downloaded | Wheel downloaded |
| pandas 2.2.3 | Wheel downloaded | No matching wheel |

Gemini Flash Lite correctly classified all four targets and named each available wheel. It also claimed only pandas had a source archive, overlooking `numpy-2.2.3.tar.gz` in the input. We marked the complete answer incorrect. The worker used eight requests, 23,046 input tokens and 521 output tokens. There was no matched host-token comparison.

For a support question about one target, run pip with the full target tuple, binary-only selection and dependencies disabled. Use the resolver result to answer wheel availability. Check source archive presence separately. Building the project and resolving its dependency graph are separate tests. Replay the four [pip download](https://pip.pypa.io/en/stable/cli/pip_download/) checks with `uv run --no-project --isolated --with pip==25.1.1 python bench/replay-windows-wheels.py`. [Replay script](bench/replay-windows-wheels.py)

### Filter release inventories before delegating a support answer

Two fresh Gemini Flash Lite workers received the same Windows CPython 3.13 question. One received the complete sorted release inventories (99 lines). The other received seven lines retaining both Python requirements, every target-specific wheel and both source archives. The filtered headers stated what the selection covered. The four pip checks in the preceding section supplied the wheel answer key.

| Input | Worker requests | Worker input tokens | Worker output tokens | Answer checked against inventories |
| --- | ---: | ---: | ---: | --- |
| Complete inventories | 6 | 22,263 | 710 | Four wheel outcomes correct. Said the NumPy archive was not explicitly listed, then correctly named it and its line. |
| Filtered evidence | 2 | 782 | 295 | Four wheel outcomes correct. Named both archives without contradiction and left build and dependency details unknown. |

In this pair the filtered input used 96.5% fewer worker input tokens. The percentage measures worker input across all requests. Neither parent tokens nor billing was measured, and each arm ran once. For a known target, select the artifacts locally first. A delegated support explanation should receive the selection rule as well as the filenames so the worker can judge what an absent match means. The filename filter here is specific to these two inventories. Use a resolver for general wheel compatibility. [Exact prompts, inputs, answers and worker usage](bench/receipts/wheel-inventory-pair.json)

### Check a scheduler after a time-zone database upgrade

We compared the binary time-zone files packaged in [tzdata 2025.1](https://pypi.org/project/tzdata/2025.1/#files) and [2025.2](https://pypi.org/project/tzdata/2025.2/#files). The newer wheel added `America/Coyhaique` and removed no IDs. For 597 shared IDs we compared each ID against itself across releases, at noon UTC on the 15th of each month in 2025 and 2026. All 14,328 sampled offsets matched. The newly added ID was outside that comparison.

A separate check compared a customer’s old and desired zone IDs within the newer release. On January 15, 2025, 09:00 in Santiago and Coyhaique both mapped to 12:00 UTC. On July 15, 09:00 in Santiago mapped to 13:00 UTC and 09:00 in Coyhaique to 12:00 UTC. Keeping Santiago for a Coyhaique customer would run that July job an hour late.

Given six lines of evidence, the Cerebras GPT-OSS-120B worker chose the correct zone and quantified both examples. It also treated the 597 shared zone IDs as job IDs and claimed monthly samples proved identical transition histories. We scored the answer incorrect. It used two requests, 623 input tokens and 1,342 output tokens. For migration reviews, give workers the comparison keys and sampling interval. Verify claims about transitions at the relevant boundaries before changing a schedule.

Reproduce with `python bench/survey-tzdata.py OLD_WHEEL NEW_WHEEL`. The [script](bench/survey-tzdata.py) verifies both wheel digests and reads their zone data directly, independently of the host database.

### Reviewing a stored time-zone alias

The 2025.2 wheel contains 598 zone IDs and 257 declared links. Every link has the same compiled TZif bytes as its target. Across all IDs there are 341 distinct payloads, but only 60 distinct offset profiles on the 24 monthly samples above. A migration from `Europe/Kiev` can use its declared target `Europe/Kyiv`. Helsinki matches Kyiv on all 24 samples. At noon UTC on 1990-01-15, however, Kyiv was UTC+03:00 and Helsinki UTC+02:00 in this wheel. The replay reads the packaged link table and checks this historical instant. [IANA backward compatibility links](https://data.iana.org/time-zones/tzdb-2025b/backward)

Given four evidence rows, OpenCode DeepSeek V4.1 Flash Free chose Kyiv and cited the packaged link, file comparison and sampled offsets. It incorrectly described the sampling frequency as twice per month. The 24 samples covered two years at one per month. Its two requests used 6,989 input and 519 output tokens, with zero cost reported by OpenCode. We recorded the answer as incorrect for the frequency error. The parent independently verified the historical offset difference. This trial measured no comparative savings.

On the same four inputs, the parent asked for the replacement, precise cadence and limits of the historical evidence. The worker corrected the frequency to once monthly and explained that the digest difference identifies no specific historical offset. We accepted that revision after checking the original rows. The follow-up used another 7,729 input and 192 output tokens in two requests. Its compact evidence included rows 1 and 3; the parent checked the cadence against row 4 directly. Replaying the saved answer after the citation parser fix now returns all four rows, in answer order (1, 2, 4, 3). This is one observed correction. The benchmark receipts are a selection of trials and cannot establish a general recovery rate. [Paired turn evidence and prompts](bench/receipts/tzdata-alias-review.json)

### Auditing a time-zone merge rule across every pair

Across the 598 IDs, 5,878 unordered pairs matched at all 24 monthly samples in 2025 and 2026. Of these, 819 pairs had identical TZif payloads. Another 4,424 had a demonstrated offset difference on a second grid of 660 monthly samples spanning 1970 through 2024. That leaves 635 pairs with different payloads and agreement on both grids. All probes were at noon UTC on the 15th. A counterexample comes from two of those 635: at noon UTC on June 1, 2004, Argentina's Cordoba and Tucuman zones had offsets of UTC−03:00 and UTC−04:00 respectively. The [pinned-wheel replay](bench/survey-tzdata.py) computes the group sizes and checks that pair.

Given the counts and grid definitions, Groq GPT-OSS 120B correctly calculated 635 but recommended merging all 635 without affecting offsets at other times. The off-grid example disproves that recommendation. We recorded the response as incorrect. Two requests used 833 input and 362 output worker tokens. No comparative host usage was measured.

### Verify a historical offset claim against the release files

Of the 597 zone IDs shared by the two pinned wheels, only `Asia/Tehran` and `Iran` had different binary files. Testing noon UTC every day from 1900 through 2024 found 51 differing offsets out of 45,656 samples for each ID. At noon UTC on November 11, 1978, the old release gave 16:00 local and the new release gave 15:30. This supplies a counterexample to the claim that recent monthly agreement implies identical histories.

A fresh Cerebras GPT-OSS-120B worker saw the noon results and correctly rejected that claim. It called noon on November 11 the exact transition instant and gave November 15 as the first differing noon. Both were wrong. Checking every second from the preceding noon showed the offset results first diverged in that window at **20:00 UTC on November 10**, sixteen hours before the observed noon sample. We marked the answer incorrect. Two requests used 588 input tokens and 601 output tokens.

When a worker infers an event time from sampled observations, ask what the observations actually bound. Verify the boundary locally if an exact timestamp matters. The same [pinned-wheel replay](bench/survey-tzdata.py) prints the sampled differences and the second-level check.

### Review a duration-unit change against the caller’s contract

Across 1,410 Python files under the package directory in the [pandas 2.2.3 source release](https://pypi.org/project/pandas/2.2.3/#files), an AST scan found 15 `.seconds` attribute expressions and 37 `.total_seconds()` method calls (including calls with arguments). These counts describe syntax only. Two upstream tests illustrate why the caller matters. One expects a one-day duration’s total to equal 86,400 seconds. Another checks that the seconds field of one day plus 10:11:12 contains only the time within the day. [Total duration test](https://github.com/pandas-dev/pandas/blob/v2.2.3/pandas/tests/scalar/timedelta/methods/test_as_unit.py#L72) · [Field test](https://github.com/pandas-dev/pandas/blob/v2.2.3/pandas/tests/scalar/timedelta/test_timedelta.py#L335)

We gave a Gemini Flash Lite worker three synthetic Python functions and a proposed blanket replacement. It correctly recommended changing the elapsed-time function, preserving the component tuple, and requesting the missing wire contract for an encoder. For one day plus five seconds the original tuple is `(1, 5, 0)`; replacing its middle element yields `(1, 86405.0, 0)`. The tuple still has three elements, but reconstructing the duration now counts the day twice. The replay also checks a negative microsecond and an exact day.

When delegating unit reviews, supply the consumer contract and ask for an input on which the two implementations differ. Treat an unknown contract as an open question. This single worker used two requests, 667 input tokens and 303 output tokens. The trial measured verdicts without a host-token baseline. Replay with `python bench/survey-duration-fields.py pandas-2.2.3.tar.gz`. [Survey and executable comparisons](bench/survey-duration-fields.py)

### Direct and delegated host review of duration fields

Two fresh Claude Sonnet 5.5 sessions reviewed the same seven-line synthetic Python file. Both gave the correct three verdicts and both tuples. Direct Claude used one Read. In the delegated session Claude read the file, obtained a Gemini Flash Lite review, and corrected the worker’s erroneous prediction that the replacement would leave the tuple unchanged.

| Completed workflow | Host tokens including cache creation and reads | Elapsed | Worker tokens |
| --- | ---: | ---: | ---: |
| Direct | 8,709 | 8.2 s | 0 |
| Explicit delegation with parent verification | 14,033 | 9.9 s | 1,016 input + 208 output |

For this short file, direct review reached the same final quality using 5,324 fewer host tokens. The delegated host used 61% more. Each workflow ran once, direct first, with uncontrolled cache warmth. The delegated prompt added route and verification instructions. Wall times include CLI startup. No billing comparison was made.

Two additional attempts got no worker answer: the isolated server initially lacked a configured Gemini key and a keyless OpenCode attempt timed out. The parent answered from its own read in both. Their usage is retained separately from the completed comparison. [Fixture, instructions, host answers and token breakdowns](bench/receipts/duration-host-pair.json)

### Review a currency display change across locale data

A formatter change forced two fractional digits for every currency. We rendered the same decimal input, `12.34567`, under `en_US` for all 307 currency codes known to Babel 2.17.0, including historical codes. Both arms used the same pattern. Only the currency-specific precision flag changed.

| Usual fraction digits | Codes tested | Rendered strings changed | Example |
| ---: | ---: | ---: | --- |
| 0 | 43 | 43 | JPY 12 → JPY 12.35 |
| 2 | 256 | 0 | USD 12.35 → USD 12.35 |
| 3 | 6 | 6 | KWD 12.346 → KWD 12.35 |
| 4 | 2 | 2 | CLF 12.3457 → CLF 12.35 |

Given the local counts and examples, a Gemini Flash Lite worker correctly reported all affected groups and 51 changed strings. It also said the evidence established that persisted amounts were unchanged. The prompt described the *diff* as display-only, which may invite that reading. The experiment exercised a formatter with a supplied decimal and never read or wrote application storage. We marked the answer incorrect for extending its conclusion to persistence. Two worker requests used 794 input tokens and 190 output tokens. Host usage was unmeasured.

Use the real formatter to enumerate visible changes, then give the worker the counts and representative examples to explain. If a release claim covers persistence or downstream calculations, verify those paths separately. Reproduce with `uv run --isolated --no-project --with Babel==2.17.0 python bench/survey-currency-display.py`. [Survey script](bench/survey-currency-display.py)

### Review locale snapshots across Babel releases

With the USD amounts 12,345.67 and −12,345.67 held constant, upgrading Babel 2.16.0 to 2.17.0 changed **28 of 2,084 locale/amount pairs** across 14 of the 1,042 shared locale IDs. The inventory gained 24 IDs and lost one, excluded from the matched counts. Removing Unicode space separators (Zs) and format controls (Cf) from each side left all 28 differences detectable.

In South African English (`en_ZA`), the positive output changed its grouping comma to a nonbreaking space and its decimal point to a comma. In Interlingue (`ie`), the negative sign also moved from before the currency symbol to immediately before the digits. The [replay](bench/compare-babel-currency.py) prints escaped strings so the exact separators can be inspected.

A Gemini Flash Lite worker read the summary and examples. It located the negative sign correctly and recognized that ignoring spaces would leave differences. It reported 28 changed comparisons against 1,042 locales, mixing two units in the denominator. We marked the answer incorrect. Two requests used 769 input and 276 output tokens. For matrix reviews, compute and label both the number of entities and the number of matched cases before asking a worker to explain the examples. No host-token comparison was run.

Run `python bench/compare-babel-currency.py` with uv on PATH. It runs the two pinned Babel versions in separate environments. These counts concern the two USD inputs and the default currency display settings used in the replay.

### Group locale changes without losing distinct examples

The first four changed locale/amount rows in sort order covered two locale IDs. Grouping locales by both old and both new rendered strings produced five groups covering all 14 affected IDs. This exposed three changes missing from the four-row sample: five locales shortened the currency symbol from US$ to $, three reversed their decimal and grouping separators, and three switched their grouping separator from a nonbreaking space to U+2019.

A fresh Gemini Flash Lite worker received the grouped rows and locally computed denominators. It reported both 28/2,084 changed comparisons and 14/1,042 affected locales, and correctly identified all five symbol-only locale IDs, both IDs that moved the negative sign and all three using U+2019 grouping. We checked its cited rows against the [replay output](bench/compare-babel-currency.py) and accepted the answer. Two requests used 1,124 input and 273 output tokens. This was one trial with a revised prompt and more evidence. It does not isolate the effect of grouping or measure host-token savings.

### Review a fix for truncated emoji labels

We appended a space and an ASCII label to each of the 3,781 fully qualified entries in the [Unicode Emoji 16.0 test data](https://www.unicode.org/Public/emoji/16.0/emoji-test.txt). On Node 24.19.0 with ICU 78.3 (Unicode 17.0), taking one UTF-16 code unit preserved the full leading sequence in 60 cases. Taking one code point with JavaScript spread preserved it in 1,177 cases. Taking the first grapheme with `Intl.Segmenter` preserved it in all 3,781.

A Cerebras GPT-OSS-120B worker correctly rejected the spread-based fix after reading those counts, then returned the same operation with an empty-string guard as its replacement. Its own proposed woman-mechanic test exposed the error: spreading the label returned only the woman character. The guard did preserve the empty input. We marked the answer incorrect. Two requests used 544 input tokens and 1,015 output tokens.

For worker-proposed patches, execute the suggested test against the suggested implementation. Here the worker supplied a useful failing case even though its patch was wrong. The corpus measures fully qualified emoji sequences for one version and runtime. Host usage and rendering widths were unmeasured. Run `node bench/survey-emoji-truncation.mjs emoji-test.txt` to verify the corpus digest, reproduce the counts and check both implementations on the worker's example and empty input. [Replay script](bench/survey-emoji-truncation.mjs)

### Review Unicode lookup keys and citation offsets

A catalog requires canonically equivalent labels to match while retaining compatibility distinctions. We checked Node’s four normalization forms against the corresponding expected outputs for the first input column in all 20,034 rows of the [Unicode 17.0 normalization test file](https://www.unicode.org/Public/17.0.0/ucd/NormalizationTest.txt). For 3,868 rows, NFC and NFKC produced different strings. That count concerns one input processed two ways. It measures neither collisions between catalog labels nor the frequency of these characters in user data.

Both forms matched precomposed é with e plus a combining acute accent. NFC kept circled ① distinct from ASCII 1, and the ligature ﬁ distinct from the letters fi. NFKC merged each pair. Normalization can also shift a citation: X is at one-based UTF-16 column 3 in the original decomposed string and column 2 after NFC composition.

A free UnoRouter GPT-OSS-120B worker chose NFC, distinguished differing outputs from collisions, and identified the correct original column. We accepted those three requested judgments. Its suggestion that the corpus proportion could estimate how often a variant appears needs qualification: this is conformance data, not a production sample. Two requests used 458 input and 460 output tokens. The experiment did not measure host-token savings or change Minions’ literal search behavior.

For lookup reviews, ask which distinctions the caller must preserve and which representation its offsets index. Retain original positions or a verified mapping when citations refer to the original source. Run `node bench/survey-normalized-labels.mjs NormalizationTest.txt` with a Unicode 17-compatible runtime. [Digest-checked replay](bench/survey-normalized-labels.mjs)

### Find changes to a field whose name stayed the same

When reviewing provider history, a search for commits that changed the number of occurrences of a field name can miss a quota edit. In the public mnfst directory, 42 first-parent revisions touched `data.json` through `96fcf4a2f93050b545eb35cca4d568cebf80d1e2`. Searching for a change in the occurrence count of `"rateLimit"` returned 30 revisions. Searching changed lines for the same quoted key returned 31. The extra commit replaced two limits of 30 RPM and 1,500 RPD with 15 RPM and 500 RPD, preserving both field names. [First-parent diff](https://github.com/mnfst/awesome-free-llm-apis/commit/534997a433148fded3a9c9ad0a0935907a7a7ce5)

Run these commands in a clone of the directory (Bash or PowerShell with native argument passing):

```sh
git log --first-parent --format=%H --no-patch '-S"rateLimit"' 96fcf4a2f93050b545eb35cca4d568cebf80d1e2 -- data.json
git log --first-parent --format=%H --no-patch '-G"rateLimit"' 96fcf4a2f93050b545eb35cca4d568cebf80d1e2 -- data.json
git diff 534997a^1 534997a -- data.json
```

How many hits changed a retained model's listed limit? Across the 39 comparable catalog revisions, 11 changed at least one normalized rate-limit value for the same provider and model ID. The changed-line search found all 11, alongside 18 other comparable hits. The occurrence-count search found 10 of 11, alongside the same 18 other hits. Each search also returned two revisions outside the comparable set. For a review specifically about retained-model quota edits, a local structured comparison narrows the changed-line shortlist from 29 comparable revisions to 11. Other hits can still matter for questions about additions, removals or shared quotas. Replay with `node bench/survey-provider-history.mjs PATH_TO_CLONE --quota-history-search` for the commit IDs in each category.

A separate offline check replayed all 42 revisions into a fresh profile and queried saved quota history for all 325 distinct provider/model pairs seen in accepted revisions. It expanded each transition by its observation count and compared listing status and model-level quota with an independent read of the original JSON. All 13,650 pair/revision comparisons agreed. The 40 accepted revisions contained 661 provider listings and 4,169 named model rows in total. Both rejected revisions remained failed observations in every history. This checks how Minions preserves directory claims over time. Actual provider allowances require account or first-party evidence.

To hand off one revision, run `node bench/survey-provider-history.mjs PATH_TO_CLONE --quota-history-revision FULL_COMMIT_ID`. For the commit above the result names `google-gemini`, lists both affected model IDs and supplies the before and after limits for each. It also records the two catalog revisions used for comparison. An empty changes array means no retained-model limit changed in that comparison. A baseline or invalid catalog returns a null changes field. The lookup enumerates the pinned first-parent revision list and reads at most two catalog snapshots. Its complete JSON result matched the full replay for each of the 42 revisions, including the two invalid catalogs and the first usable baseline.

Use the changed-line search to collect candidates locally, then send the relevant diff to a worker if the change needs interpretation. Formatting edits and model additions can also match. Confirm a quota change by comparing the old and new values for the same provider and model. A value stored on a different line from its key needs a structured comparison of the two revisions.

On the extra commit above, we tested whether the diff included enough context to identify both affected model IDs. Two fresh Gemini 3.5 Flash Lite workers received the same task with four or five context lines. With four, the first object showed a display name but no exact ID. The worker correctly returned unknown for it and cited the second ID and both quota edits. With five, it returned both exact IDs and both correct quota edits, but cited only the changed values. The identifying lines were 6 and 15 in that input. Each run used two requests, with 942 input and 163 output tokens for four lines and 974 input and 164 output tokens for five. For attribution, include the enclosing record ID and verify a citation for the ID as well as its edited value. The context width required depends on the record layout. [Exact diffs, answers and usage](bench/receipts/quota-diff-context.json)

#### Did a listed quota change and then return to its starting value?

For each provider and exact model ID, follow consecutive accepted catalog revisions while the listing remains present. End the run at a disappearance, a rejected revision or the pinned tip. Of 330 such runs, 64 changed their normalized rate-limit text at least once. Three of those 64 ended with the same text they started with, so a first-to-last comparison would show zero change. For example, the Groq listing for `llama-3.1-8b-instant` held at 30 RPM while its daily allowance went from 14,400 to 1,000 and back to 14,400. Run `node bench/survey-provider-history.mjs PATH_TO_CLONE --quota-reversals` to get the three listings with their transition revisions. These are changes to directory claims. Establishing when an account actually enforced a limit requires provider or account evidence.

### Interpret Git rename counts in a release review

We built two synthetic Git trees with 512 unchanged entries, 32 uniquely identifiable identical-content moves, ten modifications, five additions and seven deletions. One move used a literal tab in the old path and a newline in the new one. The replay creates tree objects directly, so those pathnames also work on hosts whose filesystems prohibit them.

| Diff of the same two trees | Reported additions + deletions | All status records | Distinct affected pathnames | Net tracked paths |
| --- | ---: | ---: | ---: | ---: |
| Exact rename detection | 5 + 7 | 54 | 86 | −2 |
| Rename detection disabled | 37 + 39 | 86 | 86 | −2 |

The UnoRouter GPT-OSS-120B worker explained the count difference and correctly computed the net change. It also claimed the two paths within a `-z` rename record use a tab separator and that R100 proves the developer performed a move. Both claims failed the fixture: Git emitted NUL-delimited fields, and the replay produced R100 using independently constructed snapshots without issuing a move command. We marked the answer incorrect. Two worker requests used 585 input and 540 output tokens. Host usage was unmeasured.

Parse `git diff-tree --name-status -z` locally, consuming both paths for a rename. When delegating the explanation, label counts as records, paths or net changes and verify claims about the original operation separately. Run `python bench/replay-git-renames.py` with Git on PATH. [Fixture and checks](bench/replay-git-renames.py)

### Compare rename thresholds on two Git releases

Between [Git v2.45.0](https://github.com/git/git/tree/786a3e4b8d754d2b14b1208b98eeb0a554ef19a8) and [v2.46.0](https://github.com/git/git/tree/39bf06adf96da25b87c9aa7d35a32ef3683eb4a4), recursive tree entries rose from 4,465 to 4,509. We compared the same commit IDs five times with Git 2.54.0 for Windows, using NUL-delimited records and unlimited rename candidates.

| Rename detection | Adds | Deletes | Modifies | Renames | Records | Distinct affected paths |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Disabled, 100%, or 96% | 61 | 17 | 863 | 0 | 941 | 941 |
| 95% or 50% | 60 | 16 | 863 | 1 | 940 | 941 |

At 95%, Git paired `t/unit-tests/t-basic.c` with `t/helper/test-example-tap.c` and reported R095. At 96% the pair appeared as an addition and a deletion. The net gain stayed at 44 paths. A release note that reports a rename count should keep the comparison commits and detection threshold with the count.

Run `python bench/replay-git-renames.py --git-releases PATH_TO_GIT_REPO` against a repository containing both pinned commits. Only the two release snapshots are needed. The script checks additions minus deletions against the independent tree-entry difference. This replay used local Git commands and made no worker calls. [Replay script](bench/replay-git-renames.py)

#### Can identical contents identify a unique previous path?

Between CPython commits `0cc81280367df838c4b199f8f0378837165071c2` and `67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1`, 31 distinct blob IDs appeared among both deleted and added paths. Git reported 41 R100 records with exact rename detection and empty-file matching enabled. For **12 of the 41**, the content ID alone admitted multiple pairings. One nonempty blob disappeared from one path and appeared at three new paths. Git chose one pairing. The empty blob disappeared from 13 paths and appeared at 11, yielding 11 more reported renames.

For a release review, retain Git's selected paths and check how often their blob IDs occur among additions and deletions. Describe an ambiguous pairing as Git's match. To attribute a specific developer action, inspect the intervening history. Run `python bench/replay-git-renames.py --cpython-exact CHECKOUT` with both snapshots available. This comparison reads local Git objects and uses zero worker calls. [Rename replay](bench/replay-git-renames.py)

The replay lists each ambiguous group's removed paths, added paths and Git-selected pairs. For the nonempty blob, Git paired the removed `test_lib2to3/__main__.py` with `test_interpreters/__main__.py`; `test_io/__main__.py` and `test_profiling/__main__.py` had the same blob ID. All four paths are under `Lib/test/`. Given those three evidence rows, a Groq GPT-OSS 120B worker named the selected destination and both alternatives correctly, then attributed the three identical files to a developer duplicating the original. The snapshots do not identify who created them or how. The parent marked the answer incorrect on attribution. Two requests used 827 input and 488 output tokens. This wording trial did not measure host savings.

### Review license and exception identifiers in a dependency inventory

We indexed all 738 entries in the pinned SPDX 3.25.0 catalogs by exact identifier. Of 666 license IDs, 32 carry a deprecation flag. Of 72 exception IDs, one carries that flag. Catalog membership, role and deprecation are separate checks. These counts describe this release of the catalogs. They do not measure how often packages declare deprecated IDs.

In a synthetic five-field inventory, a local join annotated each identifier with its catalog and flag. An OpenRouter worker (`baidu/ernie-5.5-flash-preview:free`) read those rows and correctly cited all three findings: line 5 placed an exception in a license field, line 4 used the deprecated GPL-2.0 identifier, and line 7's LicenseRef-Internal was absent from the catalogs. The same exception in the exception field on line 6 was correctly left unflagged. For a custom reference, consult the inventory's own definition before drawing a conclusion. The worker made two requests using 454 input and 828 output tokens. This single interpretation check has no matched host baseline. [Worker input, answer and usage receipt](bench/receipts/spdx-inventory.json)

To reproduce the counts and worker input, save [licenses.json](https://raw.githubusercontent.com/spdx/license-list-data/d685a936bed3dbdd9b668c51f5e0f467ed5d1bd5/json/licenses.json) and [exceptions.json](https://raw.githubusercontent.com/spdx/license-list-data/d685a936bed3dbdd9b668c51f5e0f467ed5d1bd5/json/exceptions.json) together, then run `python bench/survey-spdx-catalogs.py DIRECTORY`. The [replay](bench/survey-spdx-catalogs.py) verifies both file digests. Its five synthetic fields exercise individual identifiers. Full SPDX expression parsing and legal interpretation are outside this test.


**How many license IDs have an explicit classification?** Run `python bench/survey-spdx-catalogs.py DIRECTORY --classifications` on the same digest-checked SPDX 3.25.0 files. All 666 license entries carry an explicit `isOsiApproved` boolean (145 true, 521 false). The `isFsfLibre` field is true on 127, false on 20 and absent on 519. A filter that treats a missing field as false would report 539 negatives. Even among the 145 OSI-flagged IDs, 72 have FSF true, four have FSF false and 69 omit the FSF field. For an inventory question, count these states locally and give the worker the matching rows only if interpretation is needed. The counts describe the pinned catalog, including deprecated entries. [Pinned license list](https://github.com/spdx/license-list-data/blob/v3.25.0/json/licenses.json)

In the npm 10.9.2 tarball, 214 of 215 bundled dependency locations declare a string that exactly matches an SPDX license ID. Of those 214 locations, 206 match entries with `isFsfLibre: true`, eight match entries where the field is absent, and zero match an explicit false. The remaining location lacks a string in the singular manifest field `license`. Run `python bench/survey-npm-license-inventory.py BUNDLE LOCK --spdx-licenses licenses.json` to reproduce the join with all three input digests checked. Counts are per installed path and describe manifest declarations. The lookup does not interpret compound expressions or establish the terms of individual source files.

For a question about distinct package releases, group the same manifests by declared name and version. The 215 locations reduce to 197 pairs. Thirteen pairs occur more than once, including five copies of `minipass@3.3.6`. Every repeated pair agreed on its singular license declaration in this archive. The release-level tally is 190 with FSF true, six with the flag absent, and one lacking a string declaration. The replay keeps a separate conflict category if copies of the same release declare different values.

Given only the first six lines of this replay, Groq’s openai/gpt-oss-120b correctly reported 197 distinct releases, zero explicit false flags, and seven releases without a boolean answer. It distinguished the six absent catalog flags from the one manifest lacking a string declaration and named qrcode-terminal. We checked the worker’s textual references against input lines 1, 4 and 5 directly because the receipt contained no structured source-line excerpts. The accepted turn took four requests, 2,935 worker input tokens and 871 output tokens. An offline replay with the same citation forms explained the missing excerpts: the registered development checkout (HEAD `94d62ea` with a locally modified worker) returned none. The tester checkout at `207b2ce` returned line 1 for `【1†L1】` and counted two unknown source IDs for `【4†L4】` and `【5†L5】`. Both replays used the same synthetic capture and mocked provider answer. A host can answer the same question from those three local lines. This trial measured interpretation and worker usage only.

### Checking whether expression validation catches deprecated IDs

We passed each of the 738 identifiers to Python packaging 25.0 in two positions: standalone and after `MIT WITH`. Across 1,476 parser calls, every license ID was accepted standalone and every exception ID was accepted after `WITH`. All 738 opposite-position cases were rejected. All 33 deprecated IDs (32 licenses and one exception) were nevertheless accepted in the expected position. A dependency report that needs to flag deprecated identifiers must also read the catalog flag. These are synthetic parser inputs and say nothing about what a package actually declares. [SPDX exception catalog and expression role](https://spdx.org/licenses/exceptions-index.html)

Run `uv run --no-project --with packaging==25.0 python bench/survey-spdx-catalogs.py DIRECTORY --expressions` with the same two digest-verified files. Given four summary rows, Groq GPT-OSS 120B returned both expected counts (33 deprecated IDs accepted, zero wrong-role acceptances) and cited precisely rows 2, 3 and 4. The worker used 864 input and 465 output tokens. No host-cost comparison was run.

#### Diagnosing a validator upgrade from a catalog diff

A dependency upgrade changed the outcome for **40 of 778** correctly positioned SPDX identifiers. The replay takes all 699 licenses and 79 exceptions bundled with Python packaging 26.0 (SPDX 3.27.0), then submits identical expressions to packaging 25.0 and 26.0. Both accepted 666 licenses and 72 exceptions. Only 26.0 accepted the remaining 33 licenses and seven exceptions, including `MIT-Click` and `MIT WITH CGAL-linking-exception`. An older validator can therefore reject an identifier even when it occupies the correct position.

For a large SBOM migration, run the comparison locally and give a worker the changed identifiers and validator versions if the parent needs a cited explanation. One disputed ID can be checked directly. This replay measures validator behavior. Worker accuracy, token savings and identifiers absent from the newer catalog are outside its coverage.

A live Groq worker (openai/gpt-oss-120b) reviewed five expressions checked on both versions. It identified both newly accepted expressions and the stable MIT control, but missed both positions that still failed. A follow-up requesting one row per expression correctly classified all five and returned five exact source lines. Its answer nevertheless substituted nonbreaking hyphens in the identifiers and added commentary to two labels. For machine ingestion, join by the verified source row and take identifier text directly from the input. The two turns used 2,360 worker input tokens and 1,731 output tokens across four requests. One synthetic trial establishes neither a success rate nor savings over a local comparison. [Worker answers and source rows](bench/receipts/spdx-upgrade-triage.json)

A fresh delegation to the same model used stable row IDs and requested only ID-label pairs. The bundled batch scorer accepted all five pairs and found zero mismatches against the outcomes from the two validators. The worker used 838 input and 242 output tokens across two requests. For this fixture, a local comparison of the two outcome columns also gives all five labels directly. The worker trial checks response format and coverage.

Reproduce with Python 3.10+ and uv using `python bench/survey-spdx-upgrade.py`. The first run needs access to the pinned packages or a populated uv cache.

### Count author identities for a release note

Across all 74,086 commits reachable from [Git v2.46.0](https://github.com/git/git/tree/39bf06adf96da25b87c9aa7d35a32ef3683eb4a4), we found 2,540 distinct author name/email pairs. Applying that release's mailmap produced 2,244 pairs and changed the author pair on 14,897 commits. For the narrower v2.45.0..v2.46.0 interval, the corresponding numbers were 1,040 commits, 72 raw pairs, 69 mapped pairs and 72 changed commits. Git shortlog independently reproduced the mapped counts and commit totals for both populations. Both counts include merges and use the author header only.

A free worker read four aggregate lines without seeing any contributor addresses. It correctly distinguished the three-pair reduction from the 72 changed commits and cited the release interval. Its caveat said the count undercounts the true contributor set. The data establish which roles were excluded, but cannot establish the direction of headcount error: roles can overlap and one person can retain several identifiers. Use the mapped-pair count with the measured scope. Two OpenRouter requests used 520 input and 983 output tokens. Host usage was unmeasured. [Worker input and receipt](bench/receipts/git-author-counts.json)

Run `python bench/survey-git-authors.py PATH_TO_BARE_GIT_REPO` with a bare clone of git/git containing the complete commit history through v2.46.0. A depth-one checkout of the two releases returned one commit for the interval in this trial. The replay rejects shallow repositories and pins the mailmap to the ending release. [Replay script](bench/survey-git-authors.py) · [Git mailmap documentation](https://git-scm.com/docs/gitmailmap)

### Check rollback claims in release notes

In 74,086 commits reachable from [Git v2.46.0](https://github.com/git/git/tree/39bf06adf96da25b87c9aa7d35a32ef3683eb4a4), 178 commits had a subject beginning with `Revert "` or a body line exactly matching `This reverts commit <40 lowercase hex digits>.`. Of these, 71 had both markers, 103 only the subject and four only the strict body line. Of the 75 distinct full target IDs in strict lines, 74 occurred in the reachable history. A broader line-prefix search permitting abbreviated IDs and trailing explanations found 158 mentions in 158 commits.

For v2.45.0..v2.46.0, the strict body pattern found zero matches in 1,040 commits. Four subjects matched and four commits had flexible body mentions. **Only three commits belonged to both groups.** A count of four in each group conceals five distinct candidates. The [replay](bench/survey-git-reverts.py) groups by commit before computing the intersection. Run `python bench/survey-git-reverts.py PATH_TO_GIT_REPO` with complete commit history through v2.46.0.

We withheld the intersection from the worker and gave it five lines of definitions and marginal totals. It correctly declined to infer overlap, asked for a per-commit mapping and calculated 178. It also described marker tallies as lower bounds on rollbacks. That claim requires verification of the matches: a message alone does not establish the effect of a patch or a production deployment. The OpenRouter worker used 580 input and 1,526 output tokens in two requests. Host usage was unmeasured. [Worker input, answer and usage](bench/receipts/git-revert-counts.json)

### Diagnose a missing wheel for a specific target

We replayed pip 26.2.2 candidate selection against all 55 published [NumPy 2.1.3 release files](https://pypi.org/pypi/numpy/2.1.3/json). Each file declared Python >=3.10. The local index preserved filenames and Python requirements for all 54 wheels and one source archive. Each row used an explicit CPython version, ABI and platform.

| Target | Binary-only candidate | Source-only candidate |
| --- | --- | --- |
| CPython 3.12, Windows x64 | yes | yes |
| CPython 3.12, Windows ARM64 | no | yes |
| CPython 3.9, Windows x64 | no | no |

The source archive remained eligible on ARM64 with Python 3.12. On Python 3.9 the release's interpreter requirement excluded the archive too. A free worker correctly distinguished those outcomes and cited the evidence that no installation or fallback had run. It also said there were no ARM64 wheels for any interpreter. We verified that separately against every release filename; the single CPython 3.12 query alone could only establish the absence of a compatible candidate for that target. Two OpenRouter requests used 537 input and 1,320 output tokens. No host-token baseline was measured. [Worker evidence](bench/receipts/pip-candidates.json)

Save the linked release JSON and run `python bench/replay-pip-candidates.py FILE.json` with pip installed. The replay verifies the digest of the sorted filename, Python requirement and yanked-status rows and runs six offline queries. It downloads no distributions. [Replay](bench/replay-pip-candidates.py) · [Platform compatibility tags](https://packaging.python.org/en/latest/specifications/platform-compatibility-tags/)

### Verify the selected Windows wheel in an isolated interpreter

For the Windows x64 row above, we downloaded the [CPython 3.12 wheel](https://files.pythonhosted.org/packages/a6/84/fa11dad3404b7634aaab50733581ce11e5350383311ea7a7010f464c0170/numpy-2.1.3-cp312-cp312-win_amd64.whl) and verified its published SHA-256 (`0d30c543f02e84e92c4b1f415b7c6b5326cbe45ee7882b6b77db7195fb971e3a`). On 64-bit Windows with CPython 3.12.16, pip 26.2.2 installed that artifact offline into a new temporary virtual environment. An isolated interpreter imported NumPy 2.1.3 from inside the environment and computed 32 for the dot product of [1, 2, 3] and [4, 5, 6].

Run `python bench/replay-pip-candidates.py FILE.json --native-wheel PATH_TO_WHEEL` on CPython 3.12 for Windows x64. This extends the six candidate checks with one installation and one numerical smoke test. The ARM64 source build and runtime behavior on other targets remain unverified. No worker or host-model call was needed to run the checks. [Replay](bench/replay-pip-candidates.py)

### Compare direct and delegated pip candidate review

Four fresh Claude Sonnet 5.5 sessions received the same five candidate-summary lines and question, with Read and the same Minions MCP server available. We ran direct, delegated, delegated, direct. Both delegated sessions used the pinned OpenRouter ERNIE free worker and then read the five lines themselves. All four host answers correctly reported the wheel and source status for both targets, the Python minimum, and the absence of an observed install or fallback. Each cited the relevant lines (3, 4, 1 and 5).

| Review | Host tokens across two runs | Worker tokens | Wall time per run |
| --- | ---: | ---: | --- |
| Direct read | 25,603 | 0 | 7.3 s, 7.1 s |
| Explicit delegation | 28,523 | 2,377 | 11.3 s, 13.8 s |

Delegation used 2,920 more host tokens (11.4%) at the same score on this fixture. Host totals sum reported input, cache reads, cache creation and output. Worker tokens are separate. These two pairs cover review of the short summary only. They do not measure processing raw installation logs or billed dollars. [Prompts, answers, tool calls and usage](bench/receipts/pip-host-pair.json)

### Diagnose a skipped wheel from verbose pip output

With the same pinned release, pip 26.2.2 emitted 55 link decisions for the Windows ARM64 CPython 3.12 binary-only query. A local search for `cp312-cp312-win_amd64` and `No sources permitted` returned the two decisive lines: the x64 wheel failed the tag check (line 30) and the source archive was excluded by the binary-only policy (line 55). The query listed candidates and performed no source build.

A free worker found and correctly cited both lines. Its introduction nevertheless claimed that pip fell back to both rejected files and that only one tag could match the target. The first claim conflicts with the log. Running `python -m pip --isolated debug --verbose --implementation cp --python-version 3.12 --abi cp312 --platform win_arm64` listed 42 compatible tags, including `cp312-abi3-win_arm64` and `py3-none-any`. Which tags this release shipped is a separate question. We marked the full answer incorrect. OpenRouter reported six requests, 13,170 input tokens and 1,618 output tokens. Host usage was unmeasured. [Worker response and cited lines](bench/receipts/pip-verbose-review.json)

Run `python bench/replay-pip-candidates.py FILE.json --arm-log arm-links.txt` to retain the link decisions from the verbose replay. It strips the temporary index path. Use a fresh output path. [Replay script](bench/replay-pip-candidates.py)

For terminal-only inputs, the worker tools now advertise `<terminal>` as the sole allowed file name. On two successive runs of the same 55-line question with the same OpenRouter ERNIE free route, the earlier schema produced two `file_not_supplied` calls and the new schema produced one. Both attempts completed in four requests. The earlier attempt used 7,495 input and 452 output tokens, and the new attempt used 8,820 input and 562 output tokens. The new answer correctly cited lines 30 and 55 and reported that the source build had not run. The remaining rejected call shows that the route can generate a file outside the advertised choices. The runtime still checks each call. One run per schema does not establish a change in average error rate or cost.

### Distinguish recovered tests from failed retry attempts

The [pinned Apache Surefire parser fixture](https://github.com/apache/maven-surefire/blob/ea9f049756acf7a3be5234061624c02bd725c9d3/surefire-report-parser/src/test/resources/fixture/testsuitexmlparser/TEST-org.acme.FlakyTest.xml) contains 363 lines. Its suite header declares one test and zero failures or errors. The XML contains two testcase elements. One is stable; the other, `testFlaky`, contains three `flakyFailure` children and one `flakyError`. All four describe unsuccessful attempts before recovery. No testcase contains a final failure or error. The header and element counts disagree in this fixture. The whole build outcome is unknown. [Surefire retry semantics](https://maven.apache.org/surefire/maven-surefire-plugin/examples/rerun-failing-tests.html)

Why might a Maven job fail even when every test eventually passes? In Surefire 3.5.2, a positive flake threshold trips when the runner's cumulative count reaches it. A threshold of zero disables this check. The upstream integration test sets the threshold to one, expects Maven to fail and checks the log for two flakes. This is a separate upstream test case from the parser fixture above. For a real job, collect the effective threshold, runner summary and final exit status before attributing the failure. [Threshold implementation](https://github.com/apache/maven-surefire/blob/ea9f049756acf7a3be5234061624c02bd725c9d3/maven-surefire-common/src/main/java/org/apache/maven/plugin/surefire/SurefireHelper.java#L299) · [Integration test](https://github.com/apache/maven-surefire/blob/ea9f049756acf7a3be5234061624c02bd725c9d3/surefire-its/src/test/java/org/apache/maven/surefire/its/JUnitPlatformRerunFailingTestsIT.java#L277-L289)

The worker located both cases and all four retry elements at the correct lines (7, 95, 183 and 271), but treated the last flaky error as a final error. We marked the truncated answer incorrect. Six routes failed before NVIDIA Nemotron returned it. Across seven attempts, the full-file delegation used 30 requests, 74,295 input tokens and 3,593 output tokens. Host usage was unmeasured. [Worker answer and route usage](bench/receipts/surefire-retries.json)

A synthetic two-case timing check tested a different mistake: treating testcase duration as total retry time. The recovered case recorded two unsuccessful attempts before a 42 ms success. The exhausted case recorded a 100 ms initial failure and a subsequent error. Surefire classifies the second case by the initial failure. Neither case provides the full duration across attempts. [Surefire report semantics](https://maven.apache.org/surefire/maven-surefire-plugin/examples/rerun-failing-tests.html)

Groq GPT-OSS 120B misclassified both cases when given only the XML. With the same XML and explicit format rules, a fresh assignment identified all five attempts and attributed both durations correctly. Each used two requests (852 input / 837 output tokens without the rules, 986 / 933 with them). This was one run per prompt with no host-token comparison. [Fixture, prompts and answers](bench/receipts/surefire-attempt-times.json)

Run `python bench/survey-surefire-retries.py PATH_TO_SUREFIRE_REPO` to parse all seven TEST XML files in the pinned fixture directory locally. The other six had matching declared and observed case counts. These are upstream parser test inputs; the comparison does not estimate the prevalence of inconsistent reports in CI. [Replay script](bench/survey-surefire-retries.py)

### Compare extracted CI retry messages

In the same upstream fixture, all four retry records point to `FlakyTest.java:18`. The assertion expected 1 each time and observed 0, 3, 4, 0 in order. Rows 1 and 4 have the same observed value and Java exception class, but their XML tags differ: `flakyFailure` and `flakyError`. The records alone cannot identify the cause of the changing values.

Run `python bench/survey-surefire-retries.py PATH_TO_SUREFIRE_REPO --retry-details` to extract each retry's message, XML tag, exception class and first frame in the test class. The two NVIDIA Nemotron runs received the same four rows. The first gave the right sequence but interpreted “element types” as numeric types and incorrectly said the rows had no type difference. The second prompt named the XML tag column. The answer compared the tags correctly but described four different values where there were four observations and three distinct values. Neither full answer passed review. Each used two worker requests; input/output tokens were 816/593 and 829/1,185 respectively. The earlier full-file task asked a different question and allowed route switching, so the runs do not establish a matched savings figure. [Inputs, answers and usage](bench/receipts/surefire-retry-details.json)

### Compare test identifiers across CI report files

In seven [Surefire parser fixtures](https://github.com/apache/maven-surefire/tree/ea9f049756acf7a3be5234061624c02bd725c9d3/surefire-report-parser/src/test/resources/fixture/testsuitexmlparser), each report had a distinct Git blob ID. Nine testcase elements yielded six distinct (classname, name) pairs. The pair (surefire.MyTest, test) appeared in three files; (surefire.MyTest$A, t) appeared in two others. Keeping one element per key would discard three records. Each occurrence of a repeated key came from a different file. These fixtures contain no verified mapping from each occurrence to a distinct CI execution.

A pinned NVIDIA Nemotron worker correctly calculated the three discarded records, identified both keys, and asked for run provenance. Its closing claim that within-file repetition was unresolved was incorrect: the two repeated-key rows enumerate one filename per occurrence and account for all three excess records. The answer therefore only partially passed review. Two requests used 785 input and 1,644 output tokens. Host usage was unmeasured. [Worker input and answer](bench/receipts/surefire-report-identity.json)

Run `python bench/survey-surefire-retries.py PATH_TO_SUREFIRE_REPO --compare-reports`. The [replay](bench/survey-surefire-retries.py) counts raw blob IDs, testcase elements and logical test keys independently. When combining CI artifacts, retain the source filename for each occurrence and obtain run, shard or attempt provenance before reporting duplicate executions.

### Review language attribution from a repository inventory

In the [Linguist v8.0.0 catalog](https://raw.githubusercontent.com/github-linguist/linguist/5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a/lib/linguist/languages.yml), 740 language entries declare 1,373 distinct extension strings collectively. Of those strings, 155 appear under multiple languages. For example, `.rs` appears under RenderScript, Rust and XML, and `.h` under C, C++ and Objective-C. Counts use exact catalog strings and include every language type. They measure declarations; actual classifications also use other evidence. [How Linguist works](https://github.com/github-linguist/linguist/blob/5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a/docs/how-linguist-works.md)

We appended a synthetic inventory of 19 .rs, four .h and two .m files to four example catalog rows and their summary. A pinned NVIDIA Nemotron worker correctly cited the .rs candidate row and the inventory, reported only 19 filenames with that extension and identified the missing classification and byte-size evidence for ranking languages. Two requests used 696 input and 572 output tokens. The exercise did not run Linguist on an actual repository or measure host savings. [Question, answer and usage](bench/receipts/linguist-extension-review.json)

With PyYAML 6.0.2 installed, run `python bench/survey-linguist-extensions.py PATH_TO_LANGUAGES_YML` on the linked file. The replay verifies its SHA-256 and indexes extension declarations independently of their order. [Replay](bench/survey-linguist-extensions.py)

### Classify ambiguous .rs samples from source excerpts

Across the pinned [Linguist v8.0.0 sample tree](https://github.com/github-linguist/linguist/tree/5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a/samples), 1,086 regular files have a final suffix declared by multiple catalog entries. Of the 145 such suffixes present, 144 occur under multiple sample directories. We compared exact, case-sensitive final suffixes and excluded symlinks. The curated sample distribution does not measure language prevalence in other repositories.

All five .rs files under samples were included. We manually selected a three-line excerpt from each containing recognizable syntax, replaced filenames and directory labels with A.rs through E.rs, and supplied the three candidate languages plus unknown. NVIDIA Nemotron matched all five directory labels and cited the right rows: XML, Rust, RenderScript, Rust, Rust. The XML declaration and RenderScript pragma in the answer were shortened; consult the replay for exact source text. An always-Rust guess would match three of five on this set. This is a classification check on deliberately informative excerpts. No deployed classifier, random excerpt baseline or host-token comparison was run. Two requests used 729 input and 422 output tokens. [Worker answer](bench/receipts/linguist-sample-review.json)

Run `python bench/survey-linguist-extensions.py PATH_TO_LANGUAGES_YML --samples-repo PATH_TO_LINGUIST` to reproduce the tree counts and five blind rows. The [replay](bench/survey-linguist-extensions.py) checks the selected files against the complete .rs sample inventory.

### Classify mechanically selected .m excerpts

Using the same pinned Linguist tree, we sorted regular .m sample paths by SHA-256 of the repository-relative path and took the first file per language directory. For each file we used three consecutive lines starting at the zero-based offset `max(0, (line_count - 3) // 2)`. This produced seven anonymized rows, one per language. The worker received the seven catalog candidates plus “unknown.” Directory names, source paths and the answer key were withheld. Comments were kept: one excerpt explicitly names Mathematica.

NVIDIA Nemotron matched **7/7 sample-directory labels**. Each of its seven quoted clues was an exact substring of the corresponding row. It returned row numbers 1–7 in order instead of the literal file IDs M1.m–M7.m. We could score the rows by number; an integration requiring exact filename keys would need validation. This single stratified batch measures neither real-world language frequencies nor performance on arbitrary snippets. Two requests used 889 input and 866 output tokens. Host usage was unmeasured. [Prompt, answer and per-row checks](bench/receipts/linguist-midpoint-review.json)

The existing `--samples-repo` replay now emits both the anonymous rows and a separate key with the original file and first line. Give only the rows beginning with an M-number to the reviewer. [Replay script](bench/survey-linguist-extensions.py)

### Validate file IDs before joining language labels

We reordered the same seven .m excerpts (M5, M1, M7, M3, M6, M2, M4), listed their exact filenames in the prompt and requested JSON pairs. The NVIDIA Nemotron reply passed the bundled batch validator on its first attempt. All seven labels matched the pinned sample directories when joined by file ID. The previous prose response failed validation. As a negative control, rotating the seven labels across the valid IDs still passed structural validation and scored 0/7 against the directory labels. Validate the reply format and check label accuracy separately.

The keyed trial used two requests, 995 input and 822 output tokens. It requested labels only; the preceding trial requested syntax clues as well. These runs do not isolate the effects of row order or prompt format on token use. The fresh-package test runs the installed validator on the saved reply and checks the resulting labels by ID. [Specification, exact prompt, reply and usage](bench/receipts/linguist-keyed-review.json)

### Distinguish identical templates using repository context

Across 3,003 regular sample paths in the pinned Linguist tree, we found 2,937 distinct blobs. Exactly one blob occurred under different language directories. [hello.haml](https://github.com/github-linguist/linguist/blob/5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a/samples/Haml/hello.haml) and [hello.scaml](https://github.com/github-linguist/linguist/blob/5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a/samples/Scaml/hello.scaml) point to the same 21-byte Git blob. The catalog associates their two suffixes with Haml and Scaml respectively. A classifier using only these bytes cannot recover both directory labels.

Two independent NVIDIA Nemotron calls received the same question and the same template bodies. With just IDs A and B, the worker correctly answered unknown for both. With the original filenames beside those IDs, it matched both directory labels and cited the filename lines. The blind call used 600 input and 472 output tokens; the filename call used 581 input and 296 output tokens. Each made two requests. This tests one pair and no host baseline. [Inputs, answers and usage](bench/receipts/linguist-identical-templates.json)

The `--samples-repo` [replay](bench/survey-linguist-extensions.py) groups regular files by Git blob ID across language directories. For file-level labels, preserve the path and applicable repository overrides when reusing a classification for repeated content.

### Audit overnight departures in a transit schedule

A stop-time filter from 00:00 through 01:59 searches the start of a GTFS service day. Scheduled departures late in the same service day can have hours of 24 or more. In the MBTA Fall 2026 version D feed published December 1, **123,417 of 2,423,398 stop-time rows** had departure hours of at least 24. They represented 6,164 distinct trips, of which 1,573 had departures on both sides of the 24-hour boundary. No departure field was blank. [GTFS Schedule time semantics](https://gtfs.org/documentation/schedule/reference/#field-types)

The half-open service-time interval from 00:00 to 02:00 contained 2,808 rows. The interval from 24:00 to 26:00 contained 118,318. These counts describe templates in the feed. A passenger query for a particular calendar date also needs active service IDs, calendar exceptions, stop selection and the applicable timezone.

For Saturday, December 5, 2026 in Boston, join trips to active service IDs on both Friday and Saturday. Apply weekly calendar bounds and weekday flags, then date-specific additions and removals. The Friday 24:00–26:00 window contributed 18,653 stop-time records. The Saturday 00:00–02:00 window contributed zero. Both windows exclude their upper endpoint. An independent SQLite join reproduced both counts. Run the replay with `--date 2026-12-05`. This comparison counts scheduled records from the two service days, without expanding frequencies or estimating passenger boardings. On a clock-change date, the relationship to wall time also needs the GTFS service-day time origin.

The same date-specific replay also counts scheduled pickup types. Of those 18,653 stop records, 17,660 had regular pickup, 991 prohibited pickup, and two required riders to coordinate with the driver. None required phoning the agency. A host answering “can I board?” should include the pickup condition alongside the service date and stop. These counts describe the published schedule and provide no live vehicle or capacity information. [GTFS stop-time pickup codes](https://gtfs.org/documentation/schedule/reference/#stop_timestxt)

For a synthetic Saturday 01:00 lookup on a non-DST day, NVIDIA Nemotron correctly selected the Friday-only trip at 25:00 and the Saturday-only trip at 01:00. It excluded the Friday-only trip at 01:00. Its two quoted rows matched the fixture when checked directly. The worker used two requests, 649 input tokens and 1,459 output tokens. Host-token savings were unmeasured.

Download the [MBTA static schedule](https://cdn.mbta.com/MBTA_GTFS.zip) and run `python bench/survey-gtfs-departures.py PATH_TO_ZIP`. The [offline replay](bench/survey-gtfs-departures.py) streams the stop-time table and reports the archive digest. The measured archive SHA-256 was `b863aa41c93c3c3ac7ebf6058c4410bc0001424dda3b93c4f75881ce070332af`. The download URL tracks later releases.

### Review a language-tag migration against the IANA registry

The IANA registry dated 2026-11-30 contained 9,301 records. Among 303 deprecated records, 171 had an explicit Preferred-Value and 132 had none. A migration that relies on an explicit replacement therefore needs a review path. Match by record type as well as subtag. The totals cover registry records, including whole tags, and do not measure affected application strings. [IANA Language Subtag Registry](https://www.iana.org/assignments/language-subtag-registry/language-subtag-registry)

In a synthetic queue whose policy permits only explicit replacements of deprecated components, `iw` becomes `he`, and `en-BU` becomes `en-MM`. Flag `nl-AN` for review: the region record lists multiple alternatives in a comment. Retain `sh` under this policy: its record has a comment about modern usage and no deprecation date. These examples exercise component replacement in four specified tags. General BCP 47 canonicalization requires a tag-aware implementation.

The local registry lookup settled all four cases. Three free-route attempts produced no worker answer: OpenCode Nemotron was rate-limited (6,586 input and 28 output tokens, $0 reported), Groq denied access (zero completed requests), and OpenRouter Flint returned a worker error after two requests (447 input and 2,566 output tokens). There is no worker quality or savings result for this queue.

Download the registry and run `python bench/survey-language-subtags.py PATH_TO_REGISTRY`. The [replay](bench/survey-language-subtags.py) prints the snapshot date, digest, counts and fields for the four examples. Add `--published-snapshot` to require the exact measured input, including protection against truncation at a record boundary. Omit the flag to survey a newer registry. The measured SHA-256 was `8e63b8727190f7cf5749eab38213958292d08d81da84efadf252ad2186aad113`.

### Does runtime canonicalization implement the migration policy?

Of the 132 deprecated registry records without an explicit preferred value, 125 were language or region subtags. The [runtime replay](bench/survey-language-subtags.py) tested each language alone and each region with the undetermined-language prefix `und`. Node 24.19.0 (ICU 78.3, CLDR 48.0) rewrote 54 of those 125 inputs. Each rewrite would need review under an explicit-IANA-replacement policy.

The language context also affected the replacement for region `SU`. Node produced `und-RU` from `und-SU`, `hy-AM` from `hy-SU`, `uk-UA` from `uk-SU`, and `az-AZ` from `az-SU`. Preserve the original language and region when handing an ambiguous migration to a reviewer. A runtime alias alone cannot establish the user's intended region.

Run the registry replay with `--compare-runtime` to print the runtime versions, individual rewrites, and four contextual probes. It uses the installed Node executable and makes no provider request.

### Review plural-form coverage in quantity messages

On Node 24.19.0 (ICU 78.3, CLDR 48.0), two- and three-letter base language tags resolved to 217 distinct supported locales using lookup matching. For cardinal rules, adding nonintegral tenths through 200.9 reached categories absent from the integer 0–200 baseline in nine locales. Adding one million reached a new category in nine other locales. The lists were disjoint on this runtime. These finite probes measure category coverage for the specified values and options. They cannot establish translation completeness. [CLDR plural rules](https://unicode.org/reports/tr35/tr35-numbers.html#Language_Plural_Rules)

In Polish, the default rules assigned 1, 2 and 5 to one, few and many. Both 1.5 with default options and 1 with minimumFractionDigits set to 1 selected other. NVIDIA Nemotron correctly explained the option-dependent result and declined to infer missing translations or overlap from marginal totals alone. It also suggested that any noninteger could stand in for 1.5. A direct counterexample was 1.0001, which selected one under the default precision. Its proposed 0 selected many, a category already covered by 5. Two requests used 822 input and 912 output tokens. Host usage was unmeasured. [Worker evidence](bench/receipts/plural-coverage-review.json)

Run `node bench/survey-plural-coverage.mjs` to reproduce the per-locale results and Polish checks. Record runtime and locale-data versions when comparing output. [Replay](bench/survey-plural-coverage.mjs)

### Audit ordinal rank labels separately from quantity messages

On Node 24.19.0 with ICU 78.3 and CLDR 48.0, 180 of 217 resolved base locales exposed different ordinal and cardinal category sets. In seven more locales both sets contained the same categories, yet at least one integer from 0 through 200 selected a different category. For Swedish, rank 2 selected ordinal `one` while a quantity of 2 selected cardinal `other`. Checking only the list of template keys misses this error. The [runtime survey](bench/survey-plural-coverage.mjs) reports the first distinguishing integer for each of the seven locales. [Unicode plural rules](https://unicode.org/reports/tr35/tr35-numbers.html#Language_Plural_Rules)

A synthetic English fixture required an explicit template for every ordinal category and supplied `one`, `two` and `other`. OpenCode Nemotron correctly identified the missing `few` template and rank 23 as a reproducer. It also correctly identified the Swedish selection mismatch with both templates present. We marked the overall answer incorrect because it went further and predicted a resolution failure. The fixture specified no fallback behavior. To establish a user-visible defect, run the actual renderer at the distinguishing rank and inspect the resolved key or fallback. Three requests used 8,729 input and 420 output tokens, with $0 reported by OpenCode. Host usage was unmeasured.

The [i18next 23.16.8 replay](bench/replay-i18next-fallback.mjs) checks the renderer with a synthetic catalog and cross-language fallback disabled. English rank 23 resolved to the base key `rank` and displayed “Position 23” when `rank_ordinal_few` was missing, even though `rank_ordinal_other` existed. Adding the missing template changed the resolved key to `rank_ordinal_few` and the display to “23rd”. In the Swedish fixture, changing only the call's ordinal flag switched the resolved key from `rank_other` (“Antal: 2”) to `rank_ordinal_one` (“2:a”). These outcomes depend on the supplied catalog and renderer version.

### Detect a translation fallback hidden by identical text

Using i18next 23.16.8 with synthetic Polish and English catalogs, we queried five quantities before and after adding Polish `items_other`. For 1.5, the rendered text stayed “items” in both runs. The resolver's `usedLng` changed from en to pl, confirming that the local key was now selected. For zero, Polish cardinal selection returned many, but i18next selected the explicit `items_zero` key in both runs. A rendered-text assertion alone would miss the first change. [i18next plural handling](https://www.i18next.com/translation-function/plurals)

NVIDIA Nemotron correctly cited all four relevant rows. It then claimed the completed catalog still lacked the Polish key or used fallback. The fixture explicitly contains the key and the resolver selected pl. Whether its text is suitable requires a translation requirement or language review. We marked the conclusion incorrect. Two requests used 772 input and 1,291 output tokens. Host usage was unmeasured. [Worker input and answer](bench/receipts/i18next-fallback-review.json)

Install the pinned dependency into a temporary prefix with `npm install --prefix TEMP_PREFIX --no-save --ignore-scripts i18next@23.16.8`. Run `node bench/replay-i18next-fallback.mjs TEMP_PREFIX` for all ten lookups. The replay compares every lookup row with the saved worker input and exits with an error on a difference. As a negative control, removing the completed Polish key preserved all ten rendered strings but changed the final resolved language from pl to en. The assertion caught that row. The benchmark dependency is separate from the Minions installation. [Replay](bench/replay-i18next-fallback.mjs)

### Verify a runtime asset in the installed npm package

A synthetic publisher tracked an entry point and a text asset under dist. Its package manifest included dist, while a nested dist/.npmignore excluded greeting.txt. The exported reader returned “hello” in the publisher checkout. With npm 11.17.0, we packed a real tarball and installed it offline into a fresh consumer for each variant.

| Nested rule | Packed text asset | Import result | Calling the imported reader |
| --- | --- | --- | --- |
| Exclude greeting.txt | absent | function | MODULE_NOT_FOUND |
| Remove that exclusion | present | function | hello |

The pinned NVIDIA Nemotron worker correctly identified the first failing operation, the single repair actually tested, and the result a consumer smoke test should assert. It used 736 input and 509 output tokens across two requests. This fixture has no matched host-token or billing baseline. [Worker input and answer](bench/receipts/npm-nested-ignore.json)

Run `python bench/replay-npm-nested-ignore.py` with Git, Node and npm available. The replay checks both package inventories, both imports and both invocations without publishing or installing into the user's project. [Replay](bench/replay-npm-nested-ignore.py) · [npm package file rules](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#files)

## Source lockfile versus published npm dependencies

How many packages did npm CLI 11.0.0 ship? The source lockfile and the registry archive answer different questions. A local count found 1,364 lockfile records, including 1,347 paths under `node_modules`. After resolving workspace links, those paths represented 844 names and 1,101 distinct name/version pairs. Inspection of the registry archive found 209 dependency manifests under package-level `node_modules` paths, representing 173 names and 191 name/version pairs. These archive counts exclude the root manifest. Matching on both name and version found all 191 archived pairs in the source lockfile. Another 910 pairs appeared only in the lockfile.

For example, the lockfile records 14 locations for `brace-expansion`, spanning two versions. The archive contains one dependency manifest for that name, version 2.0.1. A free NVIDIA Nemotron worker received four aggregate rows and a scope note. It distinguished locations from versions and suggested inspecting the archive, but described lockfile locations as installed instances. Its other suggestions, listing published versions or installing dependencies, cannot establish which files were in the published archive. The archive check was performed locally after the worker answered. The receipt records 713 input and 883 output tokens over two requests. This run has no matched host-token baseline.

Download the [pinned lockfile](https://raw.githubusercontent.com/npm/cli/a481f5728046929817e2282cd9e12ee66ce41307/package-lock.json) and [registry archive](https://registry.npmjs.org/npm/-/npm-11.0.0.tgz), then run `python bench/survey-npm-lock-locations.py package-lock.json --tarball npm-11.0.0.tgz`. The script verifies both SHA-256 digests. [Worker input, answer and usage](bench/receipts/npm-lock-locations.json)

### Does naming one bundled dependency ship just one package?

In an offline replay with npm 11.17.0, the publisher declared two direct dependencies. One of them, `sample-mid`, depended on `sample-leaf`. All three packages were installed side by side in the synthetic publisher. With an empty `bundleDependencies` list, its tarball contained zero dependency manifests. Naming only `sample-mid` included both its manifest and the hoisted leaf's manifest. The other direct dependency stayed outside the archive in both runs.

For release review, enumerate manifest paths in the actual archive locally. When a worker explains a surprising inclusion, give it the bundle list, the dependency edges, and the archive paths. A top-level path under `node_modules` alone cannot establish which dependency the publisher named. This pair isolates one packaging rule. The release inventory below checks this distinction in the published npm CLI. [Offline archive replay](bench/replay-npm-bundle.py)

The npm 11.0.0 publisher named 66 packages in its bundle list, the same set as its direct dependencies. All 66 appeared at the archive root under `node_modules`. Another 109 manifests at that depth had unlisted names. Of the 34 nested manifests, 13 had listed names and 21 had unlisted names. For example, the listed name `abbrev` occurred at version 3.0.0 at the root and version 2.0.0 under `nopt`. Counting every matching manifest would yield 79 instead of the 66 entries in the declaration. This inventory establishes membership and location. Explaining a particular path also requires its dependency edges. [Pinned inventory replay](bench/survey-npm-lock-locations.py)

#### Which abbrev copy does each caller resolve?

The archived npm manifest requests `abbrev@^3.0.0`. Its bundled `nopt@8.0.0` requests `abbrev@^2.0.0`. In a temporary directory preserving their archive layout, Node resolved npm's lookup to the root 3.0.0 entry point and nopt's lookup to the nested 2.0.0 entry point. The probe used the actual manifests and both abbrev entry files. It did not run an npm upgrade or test how a package manager might rearrange that tree.

To repeat the lookup, run this CommonJS snippet from the unpacked archive's `package` directory. The caller path anchors each lookup. These two releases expose their package manifests.

```js
const { createRequire } = require('node:module');
const path = require('node:path');
for (const caller of ['package.json', 'node_modules/nopt/package.json']) {
  const fromCaller = createRequire(path.resolve(caller));
  console.log(caller, fromCaller.resolve('abbrev'), fromCaller('abbrev/package.json').version);
}
```

With four manifest rows as input, Groq GPT-OSS 120B correctly predicted both paths and versions. Its proposed check, `require('abbrev').version`, returned `undefined` for both copies. The parent marked the answer incorrect for that verification step. The worker used 821 input and 668 output tokens over two requests. Host savings were unmeasured.

#### Can a CommonJS lookup verify every shipped dependency version?

From each dependency's containing installation context, Node 24.19.0 resolved the installed name plus `/package.json` to the expected file for 189 of the 209 archive manifests. Export rules blocked the remaining 20. Substituting the name declared inside each manifest gave 186 exact matches, 21 export errors and two successful lookups pointing at a different file. In particular, `string-width-cjs` and `strip-ansi-cjs` declare the corresponding names without the `-cjs` suffix. The third alias, `wrap-ansi-cjs`, had an accessible manifest under its installed name, while the declared-name lookup hit an export restriction.

For the 20 blocked installed-name lookups, a fallback resolved the CommonJS entry point and walked up to the first package.json. It reached the expected manifest in 16 cases. The other four stopped under `dist/cjs` or `dist/commonjs`. The nested manifests for lru-cache and signal-exit contained only a `type` field. Both nested mkdirp manifests reported version 3.0.1, the same as their outer manifests. Checking that a version exists, or even that it matches, would miss those two path errors. The replay prints the expected and actual paths for each mismatch.

Run the resolver probe with `--evidence` to emit one JSON line per blocked lookup, including the expected and resolved paths and the version from each archived manifest. In one Groq `openai/gpt-oss-120b` trial, the worker read all 20 rows, counted 16 exact paths, and cited all four exceptions correctly. Rows 7 and 13 were separate mkdirp installations with matching versions. Rows 12 and 15 had no version at the resolved path. The parent verified these classifications against the emitted records. The worker used two requests, 1,867 input tokens and 969 output tokens. A direct path comparison also gives these counts locally. Host cost and token savings were unmeasured.

For an inventory, read the archived manifest at its exact path. For an application lookup, preserve the caller and the installed specifier and verify the resolved path before quoting a version. An export error alone cannot establish that a package is absent. The [resolver probe](bench/probe-npm-manifest-subpaths.py) uses the checksum-pinned npm archive from the source-lockfile study, copies regular files into a temporary directory and calls `require.resolve` without executing dependency code. It requires Python with tarfile extraction filters and Node.js.

## Combining line coverage from overlapping shards

Two synthetic CI shards measured the same eight executable lines of one file at the same revision. Each shard covered six lines. Four lines appeared in both sets, so the union covered all eight (100%). If only the two counts survive, the possible combined results are 75%, 87.5% and 100%. We checked those possibilities locally by enumerating all 784 ordered pairs of six-line subsets.

Groq GPT-OSS 120B correctly rejected both the average (75%) and sum (150%) as answers for the supplied line sets, and correctly bounded the counts-only case. It cited the denominator in row 1, line sets in row 2 and missing identities in row 4. Two requests used 824 input and 969 output tokens. A separate NVIDIA Nemotron attempt timed out with partial usage. This synthetic reasoning check measured neither host savings nor behavior of a coverage-reporting tool. [Fixture, answers and usage](bench/receipts/shard-line-coverage.json)

A second replay exercised coverage.py 7.6.12 on an eight-statement Python module. Two runs selected different branches and each covered six statements. After `coverage combine`, the JSON report listed the same eight executed lines as an independent run that selected both branches. The replay checks the exact line identities in all four reports. It uses one revision and one file path. Run `uv run --no-project --with coverage==7.6.12 python bench/replay-shard-coverage.py` to reproduce it. [Replay script](bench/replay-shard-coverage.py)

With branch measurement enabled, the combined shards covered all four possible branches. The single run enabling both modes covered the same eight statements but took only two branches. Given the three line-and-branch inventories, OpenCode DeepSeek V4.1 Flash Free correctly identified both lost transitions (line 2 to 5 and line 5 to 8) and cited all three rows. The receipt recorded 17,418 input and 212 output tokens in one attempt. For these short reports a local set difference gives the exact answer directly. The trial measured worker accuracy only.

The replay also copies identical source files into two checkout directories. With absolute paths, coverage.py successfully combined the data files but retained two fixture records with six executed lines each. With `relative_files = True` during collection and each runner started at its own checkout root, the combined data contained one fixture record with all eight lines. The replay inspects the saved line sets directly. The replay then changes line 5 in one checkout so mode C is required to execute lines 6 and 7. Combining mode A from this revision with mode B from the old revision reports 8/8 lines covered against the current file. Running those same two modes on the current revision reports 6/8, with lines 6 and 7 missing. For CI investigations, compare the source revision or file digest from each job before treating merged coverage as evidence about the proposed change.

## Recovering a partially answered batch

A synthetic CI classification batch contained 24 job IDs with initial and final exit codes. We constructed an incomplete reply from 21 correct labels, omitting the same three IDs for both comparisons. Groq GPT-OSS 120B then received either all 24 jobs or just the missing three, with the same labeling instruction. Four fresh delegations ran in full, partial, partial, full order. The installed validator checked each raw reply and merged partial retries with the retained rows. The scorer also checked every final label against the job's final exit code.

| Retry input | Worker tokens per run (input + output) | Final batch outcome |
| --- | --- | --- |
| All 24 jobs | 1,799 and 1,763 | First reply rejected for invalid JSON (escaped quotes). Second reply 24/24 correct. |
| Missing 3 jobs | 1,082 and 992 | Both merged replies 24/24 correct. |

Across two runs per arm, partial retries used 2,074 worker tokens versus 3,562 for whole-batch retries (42% fewer). This measures retry-stage worker usage only. The retained labels were correct by construction. A merge validates IDs and allowed labels but preserves any valid-looking mistakes in the retained rows. Host tokens, billing, and the frequency of incomplete batches were unmeasured. Run `node bench/replay-batch-retry.mjs` to check all four saved replies with the validator. [Raw replies and usage](bench/receipts/batch-retry.json)

## Reviewing a latency target across load-test shards

Two synthetic 100-request shards reported nearest-rank p95 values of 10 and 100 ms. Could the release meet a pooled p95 target of 50 ms? Both reconstructions in the fixture have those same per-shard summaries. In X, 194 of the 200 requests took 10 ms. In Y, only 189 did. Sorting the combined observations and reading rank 190 gives 10 ms for X and 100 ms for Y. The archived summaries alone leave the verdict unknown.

Groq GPT-OSS 120B returned all three verdicts, both shard percentiles and the pooled ranks correctly. Its bracketed source citations used the form 【1:3】. The receipt parser now recognizes this form for a single terminal capture. The worker used 865 input and 833 output tokens over two requests. For an actual release, check the percentile convention and population first, then compute the pooled result from raw measurements or verify that the available histogram bounds settle the target. This synthetic trial assessed accuracy only. [Input, answer and usage](bench/receipts/pooled-latency.json)

### Checking monthly targets on 336,776 flight records

A local replay grouped the 2013 NYC flights by month and carrier. Of 336,776 rows, 328,521 had an observed departure delay and 8,255 were missing. We compared the nearest-rank monthly p95 with the unweighted mean of the individual carriers' p95 values. At a 60-minute target, both methods passed September, October and November and failed the other nine months. At a second, exploratory 90-minute target, their verdicts differed in March, May, August and December. For March the pooled p95 was exactly 90 minutes, while the carrier mean was 91.67.

A much smaller input settled the threshold question exactly. For each month we summed the carriers' observed counts and counts at or below the target. The target passed when the latter reached the 95th-percentile rank. This matched all twelve sorted-data verdicts at each target. A Groq GPT-OSS 120B worker received just the twelve count pairs for the 60-minute target and the missing-data note. It correctly named the three passing months, excluded the missing records and recognized that the exact percentile values could not be recovered. Two requests used 924 input and 1,070 output tokens. The local calculation already settled the question; host savings were unmeasured.

Download the [pinned CSV](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv) and run `python bench/survey-flight-percentiles.py flights.csv`. Repeat with `--target 90` for the sensitivity check. [Data dictionary](https://nycflights13.tidyverse.org/reference/flights.html) · [Worker receipt](bench/receipts/flight-percentiles.json)

The observed-delay result depends on which rows count toward the target. As a sensitivity check, suppose every row must be scored and each missing delay could fall on either side of 60 minutes. November still passes even when all 233 missing rows miss the target. Nine months still fail even when every missing row meets it. September needs at least 404 of its 452 missing rows to meet the target, and October needs 136 of 236. Both verdicts are therefore undetermined under this policy. The replay prints each month's missing count, required rank and bounded verdict. These bounds assign no delay to a canceled flight and estimate no missing value.

### Which carrier has the higher share of late arrivals?

On the same 336,776 flights, 327,346 had a recorded arrival delay. Counting a flight as late at 15 minutes or more, averaging each carrier's daily percentages reversed two of the 120 pairwise comparisons among 16 carriers. Both reversals involved carriers with observations on all 365 days.

| Carrier | Late / recorded arrivals | Share of recorded arrivals late | Mean of daily shares |
| --- | ---: | ---: | ---: |
| 9E | 4,422 / 17,294 | 25.57% | 26.99% |
| B6 | 14,567 / 54,049 | 26.95% | 26.65% |
| WN | 3,094 / 12,044 | 25.69% | 25.29% |

For a flight-level comparison, ask each worker for the late count, count with a recorded delay, and missing count per carrier in its assigned dates. Sum matching columns across workers before dividing. Use the daily mean when the question gives each observed day equal weight. Exclude days with zero recorded delays from that mean. A separate SQLite aggregation of the raw records reproduced both reversals. This replay measures aggregation correctness. Run `python bench/survey-flight-delay-rates.py flights.csv` with the pinned flights file linked below (Python 3.11+).

Given the three rows above (late count, recorded arrivals and mean daily percentage), one Groq worker ranked both measures correctly, identified both reversed pairs and cited all three rows accurately. It then said carriers with many flights dominate the statistic. Each carrier has its own rate. Within that carrier, a day with twice the recorded arrivals contributes twice the weight to its flight-level rate. Score the ranking and the explanation separately. This trial took two requests, 798 worker input tokens and 1,104 output tokens. [Prompt, answer and review](bench/receipts/carrier-delay-rankings.json)

### Which delay rankings survive missing outcomes?

An analyst can also ask how sensitive a ranking is to the 9,430 flight records with no arrival delay. For this question, keep every scheduled flight in the denominator and allow each unrecorded outcome to count as either late or on time. This is a sensitivity analysis. Some flights may never have arrived, and their actual arrival delay can be undefined.

The choice of denominator starts with the field used to identify an observed outcome. Among the 9,430 rows missing arrival delay, 717 retained both departure and arrival clock times, 458 retained only departure time, and 8,255 had neither. For example, row ID 472 records departure 1525 and arrival 1934 with a blank arrival delay. Filtering on arrival time therefore admits 328,063 records for a metric observed on only 327,346. A worker auditing the 15-minute late rate should return the late count (80,100), the count with a recorded delay, and the count missing it. The clock fields alone cannot establish why a delay is missing.

After importing the pinned CSV as `flights`, this SQLite check counts clock fields within the missing-delay group (9,430 / 1,175 / 717):

```sql
SELECT COUNT(*) AS missing_delay,
       COUNT(NULLIF(dep_time, '')) AS with_departure_time,
       COUNT(NULLIF(arr_time, '')) AS with_arrival_time
FROM flights WHERE NULLIF(arr_delay, '') IS NULL;
```

Across the 16 carriers, 94 of 120 pairwise rankings held for every assignment of those outcomes. For each of the other 26 pairs, assignments exist that give either carrier the higher rate. To check a pair, compare one carrier's minimum (recorded late / all flights) to the other's maximum ((recorded late + missing) / all flights), then reverse the comparison.

Ask workers for integer counts when the parent must certify a ranking. EV's minimum was 16,399 / 54,173 and 9E's maximum was 5,588 / 18,460. Both display as 30.27%, yet EV's minimum is strictly higher. Exact fractions in the [flight replay](bench/survey-flight-delay-rates.py) and a separate SQLite check using integer cross-products agreed on all three category totals.

### How many flights that departed late arrived on time?

Ask each worker for the paired outcomes in its own rows. With a 15-minute threshold and both delays recorded, 14,543 flights crossed from late to on time and 22,223 crossed the other way. Another 57,877 stayed late and 232,703 stayed on time. Subtracting the departure and arrival totals gives a net increase of 7,680 late flights and hides both flows. The paired cohort contains 327,346 flights and excludes 9,430 incomplete records.

If workers kept only separate counts, a threshold question can sometimes be answered without rescanning. For a shard with N complete pairs, D late departures and A late arrivals, the number that improved ranges from max(0, D - A) to min(D, N - A). Both endpoints are attainable by pairing the same margins differently. Add the bounds across disjoint shards. The annual totals alone allow 0 to 72,420 improvements. The 365 daily summaries tighten that to 3,650 to 70,897. Those summaries establish that at least 3,000 flights improved. A threshold of 15,000 still needs paired evidence.

Download the [pinned flights CSV](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv). From a checkout, run `python bench/survey-flight-delay-rates.py flights.csv --transitions`. From the project root after a local npm install, run `python node_modules/free-sidekick/bench/survey-flight-delay-rates.py flights.csv --transitions`. Both commands require Python 3.11 or later and verify the file digest before counting.

### Can a retry be removed by flight number and date?

Two simulated worker batches read rows 1–101,000 and 100,001–336,776 of the pinned flights CSV. The parent received 337,776 row occurrences, including 1,000 redeliveries. Deduplicating on date, carrier and flight number returned 336,752 distinct keys. It merged 24 additional pairs of original records. For example, on June 8, WN 2269 appears at source row ID 228756 (LGA to STL, scheduled 06:00) and 229231 (EWR to DEN, scheduled 15:40).

Joining schedule and outcome records from this export on date, carrier and flight number returned 336,824 candidate pairs for 336,776 departures. Keeping only the candidate with the smallest source row ID restored the expected row count, but 24 departures still received another departure's outcome. For WN 2269, that rule assigns the LGA flight's zero-minute departure delay to the EWR flight, whose recorded delay was 11 minutes. When a worker proposes taking the first match, verify the selected source IDs as well as the output count.

The CSV's `rownames` field preserved all 336,776 original rows. Testing each extra field separately, adding origin alone, destination alone, or scheduled departure time alone resolved all 24 collisions in this export. These are within-export uniqueness results. A schedule revision can change one of those fields between exports. When work can be retried, pass the source revision or file digest and its original row IDs through the workers. Use that pair to recognize redelivery before adding totals. A new export can assign different row IDs. A batch ID lets the parent replace a retry of the same assignment. When distinct batch IDs cover overlapping rows, their counts can still double-count events.

For example, the two workers counted 93 and 250 HA flights. Given only those two counts and the batch ranges, anywhere from 0 through 93 HA flights could occupy the 1,000 shared rows. The combined total could therefore be any integer from 250 through 343. Counting HA flights in just the shared range returned one, yielding 93 + 250 − 1 = 342. The same check found zero shared OO flights and 169 shared B6 flights. To combine two aggregate reports exactly, request the event count on the intersection, or assign disjoint ranges before delegating.

Run `python bench/survey-flight-retry-keys.py flights.csv` with the pinned file linked below (Python 3.11+). The replay measures row identity within one export.

A synthetic worker test also checked whether the reported overlap count was feasible. Batch L counted six hits in rows 1–7 and batch R counted five in rows 3–10, with one binary outcome per row. Only two rows belong exclusively to L, so at least four of its hits must lie in the overlap. Enumerating all 1,024 assignments gave three answers: without an overlap count the union can contain six or seven hits, four shared hits fixes the union at seven, and three shared hits is inconsistent. In one grouped request, a Groq worker got all three answers and the constraint right. It cited the correct row numbers using spaces where the prompt asked for `terminal:N`. The live receipt supplied no source-line quotes. Replaying that same answer and five-row capture through the release worker with a mocked provider returned all five original rows in order. The release parser accepts parenthesized references such as `(terminal 3)`, including with a narrow no-break space. The trial did not record the live server fingerprint, so the reason for the difference is unknown. The run used two provider requests, 896 input tokens and 1,851 output tokens. [Worker input, answer and separate scores](bench/receipts/batch-overlap-feasibility.json)

## Comparing inventory plans with unknown supplier eligibility

A synthetic inventory comparison asked whether changing plans guarantees an increase in qualifying units when supplier eligibility is uncertain. Each supplier keeps its qualification across the old and new plans. Qualifying A changed from 10 to 15 units, ineligible B from 30 to 10, and unknown C, D and E from 4 to 8, 9 to 2, and 12 to 12 respectively. Across all eight assignments of the unknowns the attainable changes were -2, +2, +5 and +9 units. One Groq GPT-OSS 120B worker correctly gave the bounds and concluded that an increase was uncertain. Its maximum qualified A, C and E; its minimum qualified A and D. The receipt attached no source excerpts. The parent checked the cited CSV rows and both assignments. The tool-backed run used two requests, 803 input tokens and 799 output tokens.

One additional input line required C and D to qualify together. Their changes (+4 and -7) then contribute either -3 or zero. Enumerating all four permitted assignments gave +2 or +5, so the new plan guarantees an increase under this rule. A fresh call on the same Groq route and prompt gave both bounds and valid assignments. Its citations stopped at row 6, although the certification rule on row 7 is essential to the guarantee. The parent marked the answer incorrect against the request to cite each row used. This turn used two requests, 819 input tokens and 894 output tokens. The two inventory trials illustrate how a single relationship changes the decision even when every unit count stays fixed. [Inputs, replies and verification](bench/receipts/supplier-eligibility.json)

## Auditing a join before enriching flight records

We compared three join keys across 336,776 flight rows and 26,115 hourly weather rows. Joining on time alone produced 1,006,987 left-join rows. There were 335,362 flights with multiple weather matches. Adding the origin airport to the timestamp produced one output row per flight under a left join, including 1,556 flights without a weather match. An inner join on the same key dropped those flights. Using airport and local calendar-hour fields produced the same aggregate counts in this snapshot. Matching counts alone cannot verify the identity of each linked record.

The same join answered a different question when restricted to flights with a recorded departure time. Of 8,255 rows with a blank `dep_time`, 8,227 matched weather at the scheduled airport and hour, and 28 had no match. Among the 328,521 rows with a departure time, 326,993 matched and 1,528 did not. For a question about weather at actual departure, select rows with departure evidence and align the observation to the actual departure instant. The scheduled-hour match alone establishes neither. Among the 328,521 recorded departures, matching weather at the actual hour preserved the weather row ID on 227,676 flights and selected a different row on 99,128. Another 189 matched only at the scheduled hour, 153 only at the actual hour, and 1,375 at neither. The replay adds departure delay to the scheduled instant before selecting the hourly bucket. In 1,236 cases the delay carried departure into a later local date. For example, JFK flight record 152 was scheduled for 18:35 and departed at 08:48 after a delay of 853 minutes, moving its weather match from row 8720 to 8734.

For an hourly airport temperature threshold of 32 F or below, 326,785 recorded departures had temperatures available at both hours. Using the actual hour moved 845 flights into the freezing group and 581 out. The freezing count rose by 264 in this paired cohort, while 1,426 individual classifications changed. The remaining 1,736 flights had an unavailable temperature on at least one side. These are hourly airport observations. A flight can share its observation with other departures.

Does the increase survive missing readings? Across all 328,521 recorded departures the increase is bounded between 134 and 424 flights, assuming each airport-hour has one freezing classification shared by its flights. Known readings contribute +263, including known sides of incomplete pairs. Of the 126 unknown airport-hours, 125 had no weather row. EWR at 2013-08-22 13:00 UTC had a weather row with an empty temperature. For each unknown hour, subtract its scheduled flight count from its actual flight count. Assign freezing to hours with negative weights to reach the lower bound (263 - 129), or to hours with positive weights to reach the upper bound (263 + 161). Both assignments are attainable under this assumption. The direction therefore survives every assignment, while the exact fleet-wide change remains unknown.

Which missing observations should a worker look up first? Assuming equal lookup costs and a definitive classification for each hour, resolving an hour reduces the interval width by the absolute difference between its actual and scheduled flight counts. The starting width is 290 flights. Resolving the 28 largest weights reduces it to 143. Resolving 82 reduces it to 29. Of the 126 unknown hours, 15 have zero net weight, so the remaining 111 suffice for the exact difference. JFK at 2013-08-22 22:00 UTC has the largest weight (+9). Add `--rank-missing-hours` to the flight-weather replay for the ordered list and the remaining width after each successful lookup. These are conditional lookup counts. The replay does not recover any missing temperature.

Two fresh Groq GPT-OSS 120B delegations read the same nine transition counts as CSV. Both correctly computed the 326,785 paired flights, 1,426 switches, signed change of +264 and 1,736 exclusions. Both showed their arithmetic. The first request asked for row citations and used 837 worker input and 1,438 output tokens. The second added a four-line limit and requested a separate terminal citation for each transition row. Its four-line answer used 873 input and 1,291 output tokens. Both took two requests. The first live receipt attached rows 2, 3, 5 and 4. The second attached no source lines even though its answer named the correct rows; the parent verified them against the input CSV. An offline replay of the exact four-line answer through the release checkout at `6f67d9d` returned rows 2, 3, 5, 6, 4 and 7 in citation order, with `sourceLinesTruncated: true`. Rows 8 through 10 still required checking the CSV. The live and replay receipts therefore differ. This pair measures worker usage on an already aggregated table. Parent usage and a direct-read baseline were unmeasured.

A Groq GPT-OSS 120B worker received four count lines and the requirement to enrich every flight. It correctly identified the composite key, both counts and the limits of aggregate comparisons, but recommended an inner join. That would drop the 1,556 unmatched flights. The answer failed the retention requirement. Two requests used 872 input and 691 output tokens. Host usage was unmeasured.

Download the pinned [flights](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv) and [weather](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/weather.csv) CSVs. Run `python bench/survey-flight-weather-join.py flights.csv weather.csv` to reproduce the cardinalities from key frequencies. [Worker answer](bench/receipts/flight-weather-join.json)

The replay now compares the weather CSV row numbers returned for each individual flight. Both composite keys selected the same weather row for 335,220 flights and returned no match for the same 1,556 flights. Zero flights had different match lists. This establishes equivalence on these pinned inputs. A two-row control with swapped calendar hours gave two different matches even though both joins retained two rows.

In a fresh Groq GPT-OSS 120B call, the prompt supplied the two table schemas and required every flight ID exactly once, with a null weather ID for an unmatched flight. The worker returned a left join on origin and timestamp. The replay executes the saved SELECT in an in-memory SQLite database and checks every output pair against a separate mapping built from the CSVs. All 336,776 flight IDs occurred once, with the correct weather ID or null, including all 1,556 unmatched flights. Run the replay with `--verify-sql`. This call used 826 input and 159 output tokens. The task and output format changed from the earlier recommendation, so this single success cannot isolate the effect of the wording. [Exact prompt, query and usage](bench/receipts/flight-weather-sql.json)

### Direct and delegated host SQL generation

Two fresh Claude Code 2.1.332 sessions (Sonnet 5.5) received the identical two-table schema and SQL contract from the worker trial. The delegated arm ran first with an instruction to use Groq through Minions. The direct arm had the same server available and an instruction to answer without tools. Each returned one SELECT. The delegated answer included a Markdown SQL fence, which the replay stripped before execution. Both queries returned all 336,776 expected flight/weather pairs.

| Arm | Host tokens including cache reads and writes | Claude CLI cost estimate | Worker tokens |
| --- | ---: | ---: | ---: |
| Direct | 29,128 | $0.03974 | 0 |
| Explicit delegation | 90,635 | $0.06135 | 1,250 |

The direct arm called no tools. The delegated arm loaded the tool and called it once. Groq used two requests (971 input and 279 output tokens). The large dataset was used only for scoring; the generation prompt was short in both arms. One pair in fixed order gives no estimate of run-to-run variance. The cost figures are CLI estimates, and subscription usage was unmeasured. Run the flight/weather replay with `--verify-host-sql` to validate both saved queries. [Host answers, tool calls and usage](bench/receipts/flight-weather-host-sql.json)

### Does the nearest weather reading occur after scheduled departure?

A same-airport nearest-time join selects a later weather timestamp for **125,110 of 336,776 flights (37.1%)**, even when ties go to the earlier reading. Another 33,745 flights fall exactly halfway between a prior and a later reading. Choosing the later reading on ties raises the count to 158,855. Every flight has a same-airport reading at or before its scheduled departure, and 60,447 match a weather timestamp exactly.

Run the pinned flight-weather replay with `--nearest-weather`. It uses the scheduled UTC hour plus the scheduled minute and compares exported hour labels with scheduled departure times. For a prediction made at departure, require the observation timestamp to be at or before the prediction cutoff and separately check publication availability when that information exists. A one-row-per-flight check passes under either time policy. This replay measures timestamp alignment only. To measure stale readings, run the same replay with `--max-weather-age-minutes 60`. All 336,776 flights have a prior or simultaneous observation, but only 335,317 have one within the preceding hour, inclusive. The remaining 1,459 flights would need a missing-weather value under that policy. The threshold is configurable.

An hour label can precede departure while its aggregate still includes later measurements. The nycflights13 builder sets the report minute to zero for the hour key, retains original report minutes through 51 inclusive, and takes a separate maximum per field within each airport-hour. Run `--hourly-cutoff` to compare departure with minute 51 of the most recent hour label at or before departure. Of 336,776 flights, 290,894 depart before that minute, 1,178 during it and 44,704 after it. The first count identifies possible look-ahead. Establishing actual leakage requires the contributing report times and when the values became available. [Upstream weather preparation](https://github.com/tidyverse/nycflights13/blob/main/data-raw/weather.R#L59-L85)

Did the temperature reach 80 F and the gust reach 30 mph in a single contributing report? The local replay with `--joint-maxima` screens 26,115 airport-hours. A known maximum below threshold rules out 24,390. Both maxima meet threshold in 10 hours, but their peaks could come from different reports. A missing maximum leaves another 1,715 unresolved. To check for simultaneous exposure in any of those hours, retrieve the original reports with both measurements on the same row. In a separate four-case synthetic trial, Gemini 3.5 Flash Lite correctly distinguished an ambiguous pair of maxima, an hour ruled out by temperature, two peaks on separate rows and both thresholds on one row. All five cited lines matched the input. The trial used two requests, 717 input and 461 output tokens. [Fixture and worker receipt](bench/receipts/weather-joint-maxima.json)

Run the same replay with `--joint-maxima-candidates` for the station, UTC hour and both published maxima of each candidate. We looked up the ten candidate airport-hours in the Iowa Environmental Mesonet station archive. The query returned 16 routine and special reports through minute 51 in those hours. Ten individual reports across nine hours recorded both thresholds on the same row, after converting gusts from knots to mph. The remaining hour was JFK on July 23 at 22:00 UTC. Its exported hourly gust was 66.74524 mph, while the retrieved 22:51 report had a missing gust. That hour remains unresolved. This lookup uses the currently served station archive and covers only the ten hours with both published maxima above or equal to threshold. [Query, source rows and qualifying timestamps](bench/receipts/weather-joint-station-reports.json)

The missing-maximum group contained two more confirmed airport-hours. Checking all 1,715 against the station archive through minute 51 found two with a qualifying report, three where every returned report had a known value below at least one threshold, and 1,710 where the returned fields left the outcome unresolved. The two witnesses were EWR on June 25 at 20:39 UTC (89.6 F, 36 knots) and LGA on September 12 at 17:28 UTC (82.4 F, 28 knots). Every candidate hour had at least one returned row. A search limited to hours with two high published maxima would have missed both additional witnesses. To reproduce, pass `--joint-missing-reports ASOS_CSV` to the flight-weather replay. The downloaded report CSV had SHA-256 `56c53380988eaffe1e620c43be6ee9522853f54c241920d325f18742575ad54b`. [Station archive query](https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=EWR&station=JFK&station=LGA&data=tmpf&data=gust&year1=2013&month1=1&day1=1&year2=2014&month2=1&day2=1&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3&report_type=4)

To audit what the screen missed, start from the source reports with `--joint-archive-coverage ASOS_CSV`. Twelve retrieved reports through minute 51 met both thresholds across eleven distinct station-hours. Nine of those hours had both hourly maxima recorded above or equal to threshold, two had a missing maximum, and zero were classified below threshold or absent from the hourly table. Screening only complete high maxima therefore recovered 9 of 11 archive-confirmed hours (81.8%). The denominator covers qualifying reports present in this archive query; missing raw measurements can still conceal other events.

For wind gusts, only 80,396 flights had a nonblank value at the latest same-airport observation within the preceding hour. Another 4,591 had one only at an earlier timestamp inside that hour, and 251,789 had no eligible value. Run the replay with `--max-weather-age-minutes 60 --weather-field wind_gust`. Choosing the latest nonblank measurement changes which observation supplies the feature. A blank gust field alone does not establish calm conditions. When earlier nonblank readings are allowed within the hour, the 84,987 eligible flights reference only 4,486 distinct airport/timestamp pairs. The most reused reading serves 38 flights. For a question about the source measurements themselves, group by that pair before worker review and retain the flight-to-reading mapping for flight-weighted totals. The replay reports these counts under `fieldReuse`.

What was the average assigned gust? Add `--field-means` to the same 60-minute replay. The mean was 25.0951 mph across the 84,987 eligible flights and 25.3605 mph across their 4,486 distinct assigned airport/timestamp readings. To recover the flight mean from grouped evidence, weight each reading by the number of flights assigned to it. Both means exclude the 251,789 flights without an eligible gust.

For a threshold question, the host can count locally before sending any observations to a worker. Add `--field-at-least 30` to the preceding wind-gust command. Of 84,987 flights with an eligible gust, 13,632 had an assigned value of at least 30 (16.0%). Among the 4,486 distinct assigned readings, 777 met the same threshold (17.3%). A worker reviewing qualifying source measurements needs 777 readings. A claim about affected flights also needs the assignment counts. The 251,789 flights without an eligible value are outside both percentages.

Which airport had the highest share? Among flights with eligible gust readings, JFK led with 5,849 of 22,623 (25.9%), followed by LGA with 4,072 of 30,006 (13.6%) and EWR with 3,711 of 32,358 (11.5%). For all scheduled flights, let each unknown threshold outcome range from below to at or above 30. The resulting possible shares are JFK 5.3%-84.9%, LGA 3.9%-75.2% and EWR 3.1%-76.3%. Each airport can lead under some assignment of the missing outcomes. The same command reports the integer numerators and denominators in `fieldThreshold.byOrigin`, so the host can establish the scope of a ranking before assigning interpretation to a worker.

Keeping each eligible flight ID, compact JSON rows of [flight ID, airport, observation epoch, original gust string] occupied 3,587,295 bytes and 1,588,122 o200k_base tokens. Grouping the same rows as [airport, epoch, gust, list of flight IDs] used 735,458 bytes and 324,996 tokens (79.5% fewer input tokens). Both layouts omit ineligible flights. The replay decodes both and checks equality of the unordered assignments, including multiplicities. Add `--field-packet-sizes --tokens` to the wind-gust command with js-tiktoken 1.0.21 available to Node. These are serialized input sizes. Worker accuracy, request overhead and billing were unmeasured.

How much of that reduction survives when workers receive separate batches? In CSV order, 84,987 eligible flights referenced 4,486 distinct readings. Each packet below carries all the readings its own flights need. A reading used by two packets appears in both.

| Eligible flights per packet | Packets | Extra copies of readings across packets | Flat JSON bytes | Grouped JSON bytes |
| ---: | ---: | ---: | ---: | ---: |
| 25 | 3,400 | 12,882 | 3,590,694 | 1,222,406 |
| 250 | 340 | 1,994 | 3,587,634 | 810,520 |
| 1,000 | 85 | 586 | 3,587,379 | 757,604 |

At 250 flights per packet, grouping used 77.4% fewer payload bytes than flat rows. At 25 flights the reduction was 66.0% because more readings crossed packet boundaries. Add `--field-batch-size 250` to the byte replay above to reproduce the middle row. Each packet is decoded and checked against its original assignments. With `--tokens`, the replay encodes each packet separately using o200k_base and sums the lengths. The flat layout totaled 1,588,122 tokens at all three sizes. The grouped layout totaled 530,520 tokens at 25 flights, 356,584 at 250, and 334,295 at 1,000. Using the whole-dataset figure of 324,996 grouped tokens to budget the 25-flight packets would undercount by 205,524 tokens before any request overhead. These counts cover serialized inputs. Billed usage and answer quality for these batch sizes were unmeasured.

For the 340 packets of up to 250 flights, the grouped layout averaged 1,049 tokens per packet and peaked at 1,576. At an inclusive 1,024-token payload allowance, 148 grouped packets fit and 192 exceeded it. At 1,536, 339 fit and one still needed splitting. All 340 flat packets exceeded both allowances, with a maximum of 4,961 tokens. Add `--field-payload-budget 1536` to the token replay with `--field-batch-size 250` to reproduce the second cutoff. Reserve space separately for instructions, tools and the response when planning an actual worker request.

Comparing a packet’s reading keys with just the previous packet also overcounts when a key disappears and later returns. In CSV order this shortcut counted 6,486 readings at 25 flights per packet and 4,687 at 250, against the full union of 4,486. For example, at size 250 the LGA reading with epoch 1357308000 occurs in packets 4 and 6 and is absent from packet 5 (one-based packet numbers). At size 1,000 the shortcut happened to match the union. The same replay reports `adjacentOnlyDistinct` and `returnsAfterGap`; the latter counts reappearances, so one key can contribute more than once. Retain the union across all packets when order does not guarantee that each key occurs in a contiguous run.

Can a worker combine distinct counts across packets? In one synthetic trial, Groq GPT-OSS-120B correctly cited lines 2 and 5 for the reading shared by both packets. It omitted the other airport on line 3 and answered **5 flights and 2 distinct readings**. Expanding the four rows gives **6 flights and 3 distinct readings**. Each packet contains two readings, so adding their distinct counts gives four. A correct explanation of the overlap can coexist with an incomplete count. Compute the union of the keys locally when the total determines the answer. The worker used 798 input and 705 output tokens in two requests. [Prompt, rows, reply and checked citations](bench/receipts/weather-packet-overlap.json).

In a paired synthetic trial, Groq GPT-OSS-120B received the same 23 flight assignments once per layout. Both replies identified all 14 qualifying flights and four distinct qualifying readings, including their exact flight IDs in ascending order. Both appended a citation after the array, so neither full reply passed the requested raw JSON format. Each worker used two requests. The flat run used 917 input and 882 output tokens, and the grouped run used 867 input and 632 output tokens. One pair measures these two replies only. [Inputs, replies and measured worker usage](bench/receipts/weather-field-layouts.json).

In a synthetic five-flight test with separate observation and publication timestamps, Groq GPT-OSS-120B returned five rows but chose weather records with unknown publication times for two flights. After seeing one failing case, the worker revised its SQL and matched all five expected rows, including the observation and publication tie-breaks. Both turns used two requests. The first used 822 input and 678 output tokens, and the follow-up used 1,217 input and 547 output tokens. Replay both SQL answers with `python bench/test-flight-weather-scoring.py`. [Fixture, worker replies and usage](bench/receipts/weather-publication-cutoff.json).

### Filtering weather while retaining all flights

In a fresh trial Groq GPT-OSS 120B wrote a SELECT that attaches weather only when visibility is strictly below 3 at the same airport and hour. The prompt required one output row per flight, including flights without qualifying weather. The worker placed the visibility predicate inside the left join condition. All 336,776 output pairs matched an independent CSV lookup: 13,138 flights received a weather ID and 323,638 received null. As a negative control, moving only the visibility predicate to WHERE caused the scorer to reject the query for dropping those 323,638 flights. Replay with `--verify-visibility-sql`. Two worker requests used 814 input and 279 output tokens. Host usage was unmeasured. [Prompt, SQL and worker usage](bench/receipts/flight-visibility-sql.json)

### Text contrast audit triage

On eight synthetic browser audit rows, a Groq GPT-OSS 120B worker classified seven correctly. It flagged the disabled button label as a failure. A fresh worker on the same route received the same rows plus a short description of the thresholds and exceptions and classified all eight correctly. Both recognized that a single passing pixel on a background image leaves the overall verdict unknown. The first run used 938 input and 655 output tokens, the second 1,038 and 626. Each took two requests.

For this task, give the worker the applicable criterion and ask it to flag missing measurements for human review. The trial used supplied ratios and known control states. It did not test browser measurement, establish host savings, or isolate a prompt effect across repeated trials. [W3C criterion guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) · [Rows, answer key and both worker receipts](bench/receipts/contrast-triage.json)

A second trial used nine paraphrased cases from the W3C ACT test suite for HTML text contrast. The selection included three published passes, three failures and three cases outside this particular rule. With the applicability rule in its prompt, the Groq worker matched all nine published outcomes. For example, the informative typeface sample failed, while text inside an SVG fell outside the HTML text-node rule. That distinction matters when an assistant summarizes an audit: an inapplicable rule gives no verdict about the SVG's overall accessibility. The two worker requests used 1,061 input and 802 output tokens. The worker received case descriptions with relevant observations already supplied. This single selected sample leaves live-page performance and comparative host usage open. [W3C examples](https://www.w3.org/WAI/standards-guidelines/act/rules/afw4f7/#test-cases) · [Case mapping and worker result](bench/receipts/contrast-act-sample.json)

### Selecting independent accessibility audit cases

Across the [pinned W3C ACT manifest](https://raw.githubusercontent.com/w3c/wcag-act-rules/4ce3d61b6f7b04cbf2df0082a3446e97248b9124/content-assets/wcag-act-rules/testcases.json), 1,211 rule/case pairs cover 87 rules and 1,098 fixture IDs. The manifest records 472 passes, 393 failures and 346 inapplicable outcomes. Of 93 reused fixture IDs, 15 have different expected outcomes across rules, affecting 36 rows. One button fixture passes the button-name rule and falls outside the image-button rule. Another fixture passes the rule for decorative elements and fails the rule for images outside the accessibility tree.

Use both the rule ID and fixture ID to score a worker's answers. For a held-out evaluation, keep every occurrence of a fixture ID in the same partition so an identical fixture cannot appear on both sides. Distinct IDs can still contain similar markup. The manifest contains 34 minimum-contrast cases and 17 button-name cases. The nine-case trial above used selected descriptions; the corpus counts measure available coverage. Download the pinned manifest and run [the survey](bench/survey-act-cases.py) with its path to reproduce the counts by rule.

### Button names from blinded HTML

We gave a Groq GPT-OSS 120B worker all 17 HTML fixtures for button-name rule 97a4e1, sorted by fixture hash. Fifteen document titles contained the expected outcome; we replaced those titles before sending the HTML. The first multiline batch ended without a usable answer after five requests (6,430 input and 1,359 output tokens). A fresh attempt with the same prompt and one line per document returned 17 verdicts in two requests (1,621 input and 1,225 output tokens). This pair leaves the cause of the first failure open.

The completed answer matched 16/17 published outcomes. The worker treated an enabled, unnamed button with role=none as outside the rule. W3C expects failure because the focusable button retains its semantics. The worker correctly distinguished its disabled counterpart. This tests reasoning from static fixture markup. Browser accessibility-tree measurements and parent-token comparisons remain untested. [W3C rule](https://www.w3.org/WAI/standards-guidelines/act/rules/97a4e1/) · [Per-case results and both attempts](bench/receipts/act-button-names.json)

A local browser check matched **17/17** on the same fixtures using Edge 158.0.4370.45. It read the exposed roles and names from the accessibility tree and checked the DOM input type for the rule's image-button exclusion. That resolved the worker's one error on the focusable unnamed button. This replay uses zero model requests. For this rule and these fixtures, the browser supplies enough evidence to compute the verdict directly.

To reproduce, check out [the pinned W3C revision](https://github.com/w3c/wcag-act-rules/tree/4ce3d61b6f7b04cbf2df0082a3446e97248b9124/content-assets/wcag-act-rules/testcases/97a4e1) and run [the replay](bench/replay-act-buttons.mjs) with two arguments: the path to a Chromium-based browser executable and the path to the checkout's `content-assets/wcag-act-rules/testcases/97a4e1` directory. The replay exits unsuccessfully on any mismatch.

### Link purpose in context

A Groq GPT-OSS 120B worker classified all 18 published ACT 5effbb fixtures from HTML with the document titles blinded. It matched 13/18 outcomes in two requests (2,975 input and 1,425 output tokens). It missed two failures: one link's book title appeared in a neighboring data cell, and another link's workshop description was in a preceding paragraph. It also rejected two published passes with context supplied by a table header or nested list, and treated a link with button semantics as an applicable pass.

The distinction matters for audit triage. Nearby words can make a link understandable to a sighted reader while remaining outside its programmatically determined context. When reviewing such findings, inspect the role and the structural relationship supplying the description before accepting the worker's verdict. This single batch used source markup; host savings and production-page accuracy remain unmeasured. [Pinned fixtures](https://github.com/w3c/wcag-act-rules/tree/4ce3d61b6f7b04cbf2df0082a3446e97248b9124/content-assets/wcag-act-rules/testcases/5effbb) · [Per-case results](bench/receipts/act-link-purpose.json)

### Applying two link-purpose rules to shared fixtures

All 12 fixture IDs for the proposed link-name-only rule also appear under the link-in-context rule. Two have different published verdicts. One link says “this product” inside a sentence explaining the destination. Other links name file formats inside a nested list identifying the book. Both fixtures pass the contextual rule and fail the name-only rule.

A fresh Groq GPT-OSS 120B worker received both criteria together and the blinded HTML for these 12 fixtures. It matched all 24 rule-specific labels, including the four verdicts on the two differing fixtures. Each of the 12 citations identified the corresponding input row. Two requests used 2,111 input and 1,706 output tokens. These fixtures overlap the preceding trial, so this supplies a paired-rule check on familiar public examples. The batch size and prompt also changed; the scores do not isolate the effect of presenting two criteria. [W3C name-only rule](https://www.w3.org/WAI/standards-guidelines/act/rules/aizyf1/proposed/) · [Paired verdicts](bench/receipts/act-paired-link-rules.json)

In a separate trial on the two fixtures with differing outcomes, we requested four JSON pairs keyed by fixture and rule. Groq returned inline comments, so the shipped batch validator rejected the answer. Inspection also found one wrong verdict for a nested list's name-only rule. This attempt used 4,287 input and 910 output tokens. Local controls accepted the four reference pairs, rejected a missing ID and a duplicate, and accepted a syntactically valid answer containing the wrong permitted label. Use independent evidence to score content after validation. [Worker response](bench/receipts/act-link-batch-validation.json)

Replaying the same task, fixtures and route through worker revision `942b7e1` returned a valid four-pair JSON array. The validator accepted all four keys. Comparing with the published labels still found the same wrong name-only verdict on the nested list (3/4 correct). Two requests used 1,193 input and 644 output tokens. This one replay verifies the original format failure can clear while the semantic error persists. Both raw answers are in the linked receipt.

### Reviewing a benchmark split for repeated fixtures

On the same 1,211 ACT rows, a deterministic one-in-five hash split by rule/fixture pair put 241 rows in the held-out set. For 31 of them (12.86%), the fixture ID also appeared in development. Hashing by fixture ID put 252 rows in the held-out set with zero shared IDs. The two denominators differ because grouping changes which rows are selected. Run [the ACT survey](bench/survey-act-cases.py) on the pinned manifest to reproduce both splits.

A Groq GPT-OSS 120B worker reviewing only the counts chose the grouped split and identified the absence of evidence about model accuracy. It reported the complementary unseen-ID percentages, and its citations extended to a nonexistent second line of the one-line input. Compute the overlap fraction locally and check cited line ranges before using a worker's interpretation. These counts measure exact fixture reuse across partitions. Similar markup under different IDs and any effect on accuracy remain unmeasured. Two requests used 822 input and 655 output tokens. [Worker input and answer](bench/receipts/act-split-review.json)

The grouped split also illustrates a coverage tradeoff. Its default held-out fold includes 79 of 87 rules. Only 52 have a held-out failure, although all 87 have failures in the full corpus. Only 18 rules retain every outcome present for that rule in the corpus. For example, the grouped button-name sample has two passes, one failure and one inapplicable case. An overall score on this fold alone cannot establish failure detection for the 35 rules without a held-out failure.

The survey accepts `--fold 0` through `--fold 4` and emits held-out counts by rule and outcome, including empty rules. The five grouped folds contain 252, 240, 227, 245 and 247 rows and cover 79, 76, 74, 80 and 81 rules respectively. Each fold has zero fixture IDs shared with its development partition. Summing the five held-out tables reproduces every source rule/outcome count. For cross-validation, evaluate each fold with that fold's examples withheld from development; pooling predictions is meaningful only when that separation is preserved.

### Reviewing rates under a common group mix

Using all six departments in the [pinned UCBAdmissions counts](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/datasets/UCBAdmissions.csv), we gave a worker admitted counts and denominators under neutral labels X and Y. X corresponds to the male category and Y to the female category in this historical table. The crude rates were 44.5% and 30.4%. Weighting both sets of department-specific rates by the combined number of applicants in each department reversed the ordering: 38.7% and 43.0%. X had the higher rate in two departments and Y in four.

Groq GPT-OSS 120B identified the reversal, both subgroup counts, and the limits of causal inference. It correctly specified the weights but reported X's standardized rate as 38.8%; the unrounded calculation gives 38.731858%. Compute weighted totals locally before delegating a disputed interpretation. This single review measured neither performance on unfamiliar datasets nor parent savings. 2 worker requests used 894 input and 2434 output tokens. [R dataset documentation](https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/UCBAdmissions.html) · [Worker input and answer](bench/receipts/grouped-admission-rates.json)

Three fresh Claude Sonnet 5.5 sessions reviewed the same six-row table. The direct session answered correctly in 11,599 host tokens including cache reads and writes. Two sessions explicitly instructed to delegate also answered correctly, using 23,776 and 23,749 host tokens. Both actually called the pinned Groq worker. Neither call returned a usable answer, and both parents completed the calculation themselves. The direct session ran its Python check; the two delegated sessions' Bash requests were denied under the same Python allow-list. Both tool traces and the calculation paths therefore differ.

The workers reported 1,036 tokens (incomplete accounting) and 4,254 tokens respectively. This measures the cost of two unsuccessful delegation attempts in this setup. It leaves the host cost of a successful assisted review open. The three final answers agreed on all four rates, both department counts and the causal limitation. [Host answers and usage](bench/receipts/grouped-admission-host.json)

A narrower handoff supplied four lines of locally verified rates, subgroup comparisons and study design. The free Groq worker then correctly rejected both the claimed standardized advantage and the causal conclusion in two sentences. Its first citation covered the crude and standardized rates (lines 1–2); its second included the observational design (line 4). Two requests used 792 input and 274 output tokens. Host usage for this narrower task was unmeasured. [Exact handoff and answer](bench/receipts/grouped-admission-interpretation.json)

### Reviewing recurring jobs at clock changes

A local scan with Node tzdata 2026b enumerated UTC minutes matching five historical local schedules. New York's repeated 01:45 had two matches an hour apart. Lord Howe Island's repeated 01:45 had two matches **30 minutes** apart. During spring transitions, the tested 02:15 had zero matches in both zones. Kolkata provided a single-match control. Run [the replay](bench/survey-wall-clock.mjs) with Node to print each UTC instant and the installed timezone database version.

The Groq GPT-OSS 120B worker found the half-hour counterexample and cited the correct source rows. It also said the job would run zero or twice, then acknowledged that execution depends on the scheduler. Candidate counts alone cannot establish actual executions. Check the scheduler's gap policy (for example, skip or shift) and overlap policy (first, second or both), then inspect execution records before reporting a skipped or duplicated job. This trial measured interpretation of precomputed candidates; it did not exercise a job runner or measure host savings. 2 worker requests used 1011 input and 633 output tokens. [Temporal's explanation of time ambiguity](https://tc39.es/proposal-temporal/docs/timezone.html) · [Worker input and answer](bench/receipts/wall-clock-review.json)

With CronosJS 1.3.0 and Node tzdata 2026b, New York's missing 02:15 on March 10 produced three different next scheduled times. The skip policy advanced to March 11. Insert chose 07:00 UTC on March 10 and offset chose 07:15 UTC. During the November overlap, enabling `skipRepeatedHour` returned the first 01:45 and then the following day. Disabling it returned **the same UTC timestamp twice** from `nextNDates`. At the exact first occurrence (05:45:00 UTC), `nextDate` returned that instant again. Advancing the query by one second returned the other occurrence (06:45 UTC).

The worker correctly identified the duplicate and called for execution logs, but described the boundary only as the repeated hour. The one-second comparison localizes it more precisely. This replay inspected scheduling calculations and did not dispatch jobs. Install `cronosjs@1.3.0` in a scratch project and pass that project's directory to [the replay](bench/replay-cronos-policy.mjs). The dependency is optional. 2 Groq worker requests used 1145 input and 383 output tokens. [Library policy documentation](https://github.com/jaclarke/cronosjs#daylight-savings-behaviour) · [Worker review](bench/receipts/cronos-policy-review.json)

#### When annual totals hide missing and repeated local slots

A daily 02:30 schedule in 2025 produces 365 local slots per zone ID. Across all 598 IDs in the pinned tzdata 2025.2 wheel (218,270 slots, aliases included), 446 had exactly one UTC candidate every day. Another 91 had one missing slot. The remaining 61 each had one missing slot and one repeated slot, so their annual candidate total was exactly 365 despite two exceptional dates. For Africa/Casablanca the repeated slot was February 23 and the missing slot was April 6.

For a schedule audit, group candidate instants by zone and local date before totaling them. Use execution records to establish how the scheduler handled each exceptional slot. The replay checks both fold values by converting to UTC and back. An independent forward scan of UTC quarter-hours reproduced all three group sizes. Reproduce with `python bench/survey-tzdata.py OLD_WHEEL NEW_WHEEL --daily-schedule` using the same 2025.1 and 2025.2 wheels as the [zone inventory replay](bench/survey-tzdata.py).

### Distinguishing duplicate dispatch from a retried attempt

In a complete synthetic 600-row log, exact job and slot matching selected eight records. The [local replay](bench/replay-scheduler-dispatch.mjs) counted two candidate rows, one dispatch ID, two distinct started attempts and one successful attempt. Lines 80 and 129 repeat the same start record. Attempt A1 failed on line 208, A2 started on 415, and A2 completed on 596.

The pinned Groq route rejected the full capture with HTTP 400 before any successful tool call. After filtering locally, the worker returned all four counts correctly in 2 requests (992 input and 623 output tokens). It cited positions within the eight-row excerpt despite having original line numbers and called the repeated start a duplicate dispatch record. For a known job and slot, local counting and original-line lookup settled this case. The experiment measured neither production incident accuracy nor parent savings. [Fixture and both outcomes](bench/receipts/scheduler-dispatch-audit.json)

In a follow-up, we replaced excerpt positions with explicit source IDs such as `SRC-80` and requested JSON evidence fields. Groq returned all five relevant original IDs and all four counts correctly, but still marked duplicate dispatch as true despite counting one dispatch ID. We then defined duplicate dispatch as two distinct dispatch IDs for the same job and slot. One fresh trial returned false for the original records. A positive control added a second dispatch (D10) at line 72 without adding any job starts, and another trial returned true while retaining the correct attempt counts and evidence. The three runs used 1473, 1575, 1872 worker tokens respectively. These single runs test evidence attribution and classification separately. They do not establish a prompt effect across repeated trials or measure host savings. [Inputs, prompts and worker answers](bench/receipts/scheduler-source-ids.json)

### Identifying a job's timezone from observed offsets

Across 418 zone IDs returned by Node's Intl runtime with tzdata 2026b, 27 matched a January 2024 observation of UTC−05:00. A July observation of UTC−04:00 narrowed the set to 16. Adding readings a minute apart at the March and November clock changes left 15 matches, including Detroit, Toronto and New York. These counts describe the runtime's enumerated zone IDs at the six tested instants. Run [the survey](bench/survey-zone-offsets.mjs) to see the exact timestamps, offsets and candidates.

Given the counts and names, a Groq worker correctly rejected a unique New York identification and cited Detroit and Toronto from the supplied list. It suggested inspecting the configured timezone. A machine-wide timezone file can establish the job setting only if the job inherits it; prefer the effective per-job configuration captured for that run. The trial used 2 requests, 870 input and 362 output tokens. Host savings were unmeasured. [Worker input and verdict](bench/receipts/zone-offset-identification.json)

### Counting overwritten records in a symbol catalog

A catalog with one row for each of the 8,617 symbol-category code points in Unicode 17.0 illustrates the difference between records sharing keys and writes that replace a previous row. Inserting each record once into a fresh map produced **3 overwrites under NFC and 133 under NFKC**, an increase of 130. NFKC put 215 records in 82 shared-key groups. The first record in each group fills an empty key; the remaining 215 − 82 replace a previous value. The replay checks actual key occupancy at insertion. Download the [pinned Unicode data](https://www.unicode.org/Public/17.0.0/ucd/UnicodeData.txt) and pass the file path to [the survey](bench/survey-symbol-keys.mjs) on a Unicode 17.0 Node runtime.

Given both group sizes and excess-record counts, a Groq worker reported 6 and 215 overwrites and inferred higher conflict traffic. Its citations pointed to the correct summary rows, but it chose the wrong measure. These catalog counts supply no workload frequencies. Inspect real lookup and write records for a traffic claim. The trial used 2 requests, 849 input and 758 output tokens; host usage was unmeasured. [Worker prompt and answer](bench/receipts/symbol-key-overwrites.json)

To measure changes visible to callers, the replay also looks up every original symbol and compares the returned source code point under NFC and NFKC. In ascending code-point insertion order, 131 of 8,617 queries returned a different record. In reverse order, 130 did. Both orders had the same increase of 130 overwrites. For example, in ascending order the ASCII dollar sign began returning the fullwidth dollar-sign record (U+FF04). An existing shared key can amplify the effect: U+0060 and U+1FEF already shared an NFC key, and both queries switched to U+FF40 under NFKC in ascending order. These are counts over distinct catalog queries; workload impact depends on their actual frequencies.

### Checking a release note while the parent tests the branch

Two background Groq `openai/gpt-oss-120b` assignments reviewed a synthetic claim that all exports default to gzip. The supplied behavior was more specific: disk output defaults to gzip, `--plain` overrides it, and HTTP negotiates gzip only with clients advertising support. This is a small fixture for testing coordination and citations.

| Trial | Worker finding | Requests | Worker input / output tokens | Independent parent check |
|---|---|---:|---:|---|
| Draft and CLI/HTTP/override notes in one capture | Incorrectly reported that the implementation notes were missing | 7 | 4,923 / 511 | 14 benchmark tests passed |
| Same behavior, explicit line roles in the prompt and notes | Correctly identified the blanket claim at line 1 and HTTP exception at line 3 | 2 | 798 / 413 | 73 routing tests passed |

The second worker returned a handle at 3.09 seconds after dispatch. The parent immediately requested the routing suite, received its result at 7.24 seconds, then collected the worker answer at 9.49 seconds. Those are client-observed times including tool transport. The worker recorded 1.67 seconds for its provider attempt and the test runner recorded 0.98 seconds. The workflow let the parent proceed before collecting the answer. The trace does not establish how much execution overlapped or how it compares with a sequential run. The two prompt versions each ran once. When drafting release copy, name which lines are the proposed text and which describe behavior, then check exceptions against the original notes.

#### Paired scheduling check

Four fresh assignments repeated the labeled fixture on Groq `openai/gpt-oss-120b`. Both modes used the same background dispatch, collection call, prompt and routing suite. Sequential mode collected the answer before starting the suite. Background mode collected it after the suite. Order was sequential, background, background, sequential.

| Pair | Sequential elapsed | Background elapsed | Difference |
|---|---:|---:|---:|
| 1 | 11.26 s | 9.80 s | 1.46 s |
| 2 | 11.97 s | 10.15 s | 1.82 s |

All four answers identified conditional HTTP compression and quoted the correct two lines. Three rewrites also specified the disk default. The first background rewrite said “where supported,” losing that detail. All four suite runs passed 73 tests. Each worker made two requests, using 771–780 input and 346–378 output tokens.

These are elapsed times from dispatch through completion of both tasks, including tool transport. In pair 2 the parent shell call alone took 7.01 s sequentially and 5.69 s in background mode, although both test runners took about 1.5 s. With two pairs and variable overhead, the measurements establish feasibility and give observed timings. They do not isolate a scheduling speedup, host-token savings or billing effects. [Prompts, answers, source lines and timing checkpoints](bench/receipts/background-release-review.json)

## Explaining differences between ZIP builds

A release checksum changed. Did a file's contents change? A local replay builds five ZIPs with 1,024 uniquely named members each. All five archive hashes differ. Relative to the baseline, B reverses member order, C changes all 1,024 timestamps by two seconds, D changes one stored Unix mode from 0644 to 0755, and E changes one member's payload without changing its length. Only E differs in member contents. The first three variations exercise independent sources of build variation described in the [Reproducible Builds archive guide](https://reproducible-builds.org/docs/archives/).

Run `python bench/compare-zip-builds.py` for the six-line comparison. For real artifacts, compare member names and uncompressed hashes locally, retain duplicate-name occurrences if present, then compare member order and metadata. If a changed permission matters to release behavior, check the unpacked mode using the deployment extractor and filesystem.

For two local archives, run `python bench/compare-zip-builds.py BEFORE.zip AFTER.zip` with Python 3.11 or newer. Comparing the pinned pip 26.1 and 26.2 wheels paired 438 entries by exact path and occurrence. All 438 timestamps changed, while 155 uncompressed contents changed. The 27 old-only and 38 new-only entries are counted separately, including versioned metadata paths. Shared entries retained their relative order and compression methods. Compressed sizes changed on 136 of the 438 shared entries. For whole-artifact identity, compare the two reported SHA-256 digests. In a synthetic replay, compressing the same 8,500-byte payload with DEFLATE levels 1 and 9 produced 194-byte and 156-byte archives on the test machine. The member digest and compression method agreed. A size difference alone does not identify the encoder settings used by a publisher. Counts describe archive records and do not infer renames or changes in runtime behavior.

**Can a reviewer skip hashing entries with the same compressed size?** Across the 26 adjacent pairs of pinned pip wheels, 3,524 of 11,268 paired entries changed uncompressed content. A compressed-size comparison missed 243 of those changes (6.9%), spread across 25 pairs. For example, `pip/__init__.py` occupied 289 compressed bytes in both 20.0 and 20.1 despite different contents. These counts include each paired entry once per release transition. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-compressed-size-changes`. For one archive pair, read `changedPayloadsAtSameCompressedSize` in the ZIP comparison. Add `--same-size-examples 1` for a member path, occurrence, compressed length and both payload digests. For pip 20.0 to 20.1, this returns `pip/__init__.py` and reports seven further matches omitted. Examples follow the earlier archive's entry order. For a review queue spanning releases, `--recurring-same-size-paths` on the pip survey counts each exact path once per adjacent pair. The 243 changes involved 120 distinct paths. Of those, 71 appeared in just one comparison and 49 recurred. The most frequent, `pip/__init__.py`, changed content at equal compressed size in 17 comparisons. Deduplicating paths gives the size of the file list; retain release pairs when investigating separate edits.

ZIP comments can explain a checksum change even when every entry matches. Run `git archive --format=zip --mtime=2020-01-01T00:00:00Z -o before.zip bc1e59e README.md`, repeat with `after.zip` and `d7d01cc`, then compare the two files. Their only differing bytes fall within the final 40-byte archive comment, which contains the respective commit ID. The comparator flags the archive comment separately from the count of changed member comments and omits comment contents. Across the 27 pinned pip wheels, all 27 archive comments and all 12,279 member comments were empty.

Groq GPT-OSS 120B received the six lines, identified E as the payload change and D as the mode change, and requested the unpacked permission bits. The counter alone cannot show which bit changed. The fixture sets the execute bits in D; the experiment did not run a deployment extractor. The review used two requests and 1,082 input / 582 output tokens. A parent can answer directly from this short comparison. No matched host-cost measurement was made. [Worker input and answer](bench/receipts/zip-build-comparison.json)

## Auditing quality across the published receipts

A provider-specific usage question needs the worker history, including attempts by other providers to recognize failover. Capture byte counts come from separate workspace files. With 250 synthetic capture metadata files and three history records (a failed attempt, a successful fallback, and an accepted review), selecting one provider from the full summary took 209, 192 and 199 ms in process on Windows. Reading the same history without scanning capture files took about 1 ms in each of three runs and returned identical model rows, including the accepted recovery. The full dashboard still counted all 250 captures. These timings exclude CLI startup and provider requests.

Can dashboard reviews rank the quality of all recovered answers? In a synthetic fixture, A had 8 accepted, 2 incorrect and 30 unreviewed answers across 40 recoveries. B had 12 accepted and 8 incorrect across 20. Assuming correct recorded verdicts, A could be anywhere from 20% to 95% correct while B was exactly 60%. Giving all 30 unknowns either verdict reverses the ordering between the two possible assignments. A Gemini Lite worker cited the correct rows and calculated both ranges correctly, then selected B. The parent recorded the verdict as incorrect. Two requests used 1,022 input and 141 output tokens. The dashboard supports a strict quality ranking from these counts alone only when one model’s lower bound exceeds the other’s upper bound.

Run `python bench/audit-receipt-evidence.py` to inventory explicit verdict fields and compare the two accessibility batches that record both an expected and a returned label per case. Of 72 JSON receipt files at this revision, two have that paired case structure, one records run-level strict pass flags, one records run-level verdicts and one has a top-level verdict. This counts files with those specific fields. Other receipts use independent scoring scripts, prose assessments or differently structured labels. A single accuracy rate across all receipts would require comparable tasks, units and scoring rules.

To audit numbered references in saved answers, run `python bench/audit-receipt-evidence.py --numbered-sources`. At `4f32684`, 27 of 137 receipt files had a top-level string input and answer. All 27 pairs were distinct. Five answers contained 11 recognized numbered citations. All 11 named source 1, but only nine ranges fit the saved input. In the [ACT split review](bench/receipts/act-split-review.json), the worker twice cited lines 1–2 of a one-line input. The underlying counts are present on line 1. Check the cited range and the claim it supports separately. This audit covers the two bracketed numbered formats in those saved pairs. It does not estimate citation accuracy across providers or nested trial records.

| Rule | Correct labels in completed batch | Expected failures flagged | Expected failures passed | Expected failures called inapplicable |
|---|---:|---:|---:|---:|
| Button accessible name | 16/17 | 4/5 | 0 | 1 |
| Link purpose in context | 13/18 | 4/6 | 2 | 0 |

The button result shows why overall accuracy alone is insufficient for accessibility triage: the worker classified one failing example as outside the rule's scope. The link batch passed two failing examples. Check both kinds of dismissal when using a worker to identify candidates for review. These are labeled fixtures, with one completed batch per rule. The initial unavailable button run produced no labels and is retained in its receipt. [Button cases and attempts](bench/receipts/act-button-names.json) · [Link cases and answer](bench/receipts/act-link-purpose.json)

## Checking release churn across 100 first-parent commits

A release report can describe the final patch or count every intermediate change. Over the 100 first-parent steps from Minions `b1de04a` to `740d120`, the endpoint diff counted 4,729 added and 202 removed lines. Summing the individual commit diffs counted 4,869 added and 342 removed. Both give net growth of 4,527 lines. Cumulative churn (additions plus removals) was 5,211 versus 4,931. Neither report had binary rows. Repeating both measurements with exact rename detection gave the same totals as disabling it. The four rows identify a difference between counting methods; attributing it to particular edits requires their patches. [Git diff options](https://git-scm.com/docs/git-diff)

Run `python bench/compare-release-churn.py PATH_TO_MINIONS_CHECKOUT` with the pinned commit and its history available. A Groq GPT-OSS 120B worker received only the four aggregate rows, rejected the draft attribution to exact rename detection, and correctly calculated both the 140-addition gap and the 280-line churn gap. It used two requests, 909 input tokens and 491 output tokens. The local replay already supplies the evidence needed for a short release report. No host-token comparison was run. [Worker question, evidence and answer](bench/receipts/release-churn.json)

## Looking up known fields in a minified JSON report

Six fresh worker assignments used Groq GPT-OSS 120B and the same 13,412-byte build report containing 500 jobs. Both prompts supplied the numeric job ID and exact JSON Pointer. One asked for a structured field lookup and the other for text search. The scorer required the plain status value. Run order alternated by job. This compares two worker instructions on a known path; it does not test discovering the right job, native parent search, or host-token savings.

| Job | Expected status | Pointer lookup (worker tokens) | Text search (worker tokens) |
|---|---|---:|---:|
| 117 | deferred | Correct, 1,382 | Correct, 3,750 |
| 317 | cancelled | Correct, 1,374 | Correct, 3,752 |
| 417 | skipped | Correct, 1,413 | Unavailable after two attempts, 2,913 reported |

Both methods answered the first two jobs correctly. Across those pairs the pointer workflow used 2,756 worker tokens and four provider requests; the search workflow used 7,502 and eight. Each successful search assignment also called `read_file`. The third search assignment returned no answer, and its receipt does not establish the cause. On this report, supplying the known pointer helped the worker conserve provider quota. For a standalone value the parent can perform the lookup locally.

Run `python bench/compare-json-lookup.py` from a checkout with the Groq route configured to repeat the worker trial. The script creates the report locally and prints the measured results. [Prompts, answers, tool calls and usage](bench/receipts/json-lookup.json)

### Matching repeated IDs before reading statuses

A follow-up fixture put 500 jobs in a minified JSON array. The string ID `build-317` appeared at indices 19 and 409, with respective statuses `deferred` and `passed`. The first Groq GPT-OSS 120B assignment ended unavailable after two attempts (six reported requests, 11,670 input and 457 output tokens). After the JSON-specific instructions and task wording were revised, a fresh assignment used overview, one `find_json_records` call and two `read_json_value` calls. It returned both ordered pairs correctly in five requests (4,998 input and 309 output tokens). The prompts differed and each ran once. This verifies a tool-backed lookup of duplicate IDs; it does not measure the effect of either prompt change or compare host costs.

## Reviewing browser introduction-version claims

Can a documentation writer convert a browser compatibility record into “first supported in version X”? In the pinned MDN BCD 5.6.0 npm snapshot, 7,339 of 229,251 support statements use an upper bound for `version_added`. Removing the ≤ symbol from these records would invent a precise introduction version. The remaining statements contain 171,396 numeric version strings, 49,786 unsupported values, 633 preview values, and 97 supported values with an unknown introduction version. These counts include individual entries in support-history arrays. They count statements across browsers and features, not unique features or unconditional support. Examine qualifications such as flags, prefixes, and removal versions before writing a feature-wide claim. The historical snapshot uses the older boolean representation. [MDN schema](https://github.com/mdn/browser-compat-data/blob/main/schemas/public.schema.md) · [BCD v6 migration notes](https://github.com/mdn/browser-compat-data/blob/main/release_notes/v6.md)

Run `npm pack @mdn/browser-compat-data@5.6.0`, then `python bench/survey-browser-versions.py mdn-browser-compat-data-5.6.0.tgz`. The replay verifies the tarball digest, counts the full dataset locally, and selects the first API statement in each category whose only field is `version_added`. Four categories supplied such an example.

Groq GPT-OSS 120B reviewed those four compact records. It accepted Chrome 32 as an exact introduction for the supplied extension record, preserved the Opera ≤12.1 bound, distinguished Safari preview support and recognized the Internet Explorer unsupported entry. All four cited rows matched. Two requests used 899 input and 493 output tokens. This checks interpretation of the four selected rows. The corpus counts came from the replay, and no host-token comparison was run. [Survey, worker input and answer](bench/receipts/browser-version-claims.json)

### Auditing a compatibility catalog migration

The immediately adjacent BCD 5.7.6 and 6.0.0 packages each have 230,797 (feature path, browser) keys. A raw join leaves 476 keys on each side unmatched. Applying MDN's documented move from `html.manifest` to `manifests.webapp` reconciles all 476 on each side. Every ordered browser support history then compares equal, including all recorded introduction versions. This compares support records only. The package schema and namespace changed, and neither package contains a measurement of browser binary behavior. [MDN v6 migration notes](https://github.com/mdn/browser-compat-data/blob/main/release_notes/v6.md#v600)

Download both npm tarballs with `npm pack @mdn/browser-compat-data@5.7.6 @mdn/browser-compat-data@6.0.0`. Run `python bench/survey-browser-versions.py mdn-browser-compat-data-5.7.6.tgz --compare-next mdn-browser-compat-data-6.0.0.tgz`. The comparison checks both archive digests before aligning keys.

A Groq GPT-OSS 120B worker called the unmatched keys “features” and inferred additions and removals. A follow-up recovered the unit and the two post-migration zero counts but inferred that browser binaries were unchanged. Both answers failed review. The first used 861 input and 427 output tokens; the follow-up used 1,277 and 500, with two requests each. For migration reviews, state the comparison key, apply documented path mappings, and name the fields actually compared before accepting a worker's conclusion. [Worker evidence and both answers](bench/receipts/browser-version-migration.json)

### Checking claims against an explicit evidence boundary

Claude Code proposed giving both host arms the same local join output and source excerpts, including four questions the evidence cannot answer. A worker-only pilot scored ten fixed claims against five numbered evidence rows. The worker received the claims and evidence. The answer key stayed with the local scorer. To earn strict credit, each verdict had to match the expected verdict and cite the correct numeric row in the requested JSON format, including the observation boundary for an unknown.

Groq GPT-OSS 120B returned all ten verdicts and citations correctly, including all four unknowns, in two requests (1,136 input and 746 output tokens). The earlier prose reviews used different questions and evidence wording, so this run does not isolate a format effect. Replay the strict score with `node bench/score-release-audit.mjs bench/receipts/browser-migration-claims.json`. [Fixture, expected verdicts and worker answer](bench/receipts/browser-migration-claims.json)

The proposed host comparison uses five matched repeats with the same model, claims and evidence. The direct parent reads the five rows; the delegated parent checks the returned findings. Count unsupported assertions and host tokens including cache traffic, alongside worker usage. Results from that comparison follow.

### Five matched Claude Code pairs on migration claims

Ten fresh Sonnet 5.5 sessions received the same five evidence rows and ten claims. Both arms had the same Minions MCP registration and no built-in tools. Direct parents answered from the supplied rows. Delegated parents were instructed to call the Groq worker once and verify its answer. Each did so. Order alternated by pair. Workspace files contained the evidence only; the answer key stayed with the scorer.

| Five runs per arm | Direct | Delegated |
|---|---:|---:|
| Host tokens, including cache reads and creation | 29,093 | 64,060 |
| Additional worker tokens | 0 | 23,969 |
| Median host-reported duration | 3.92 s | 10.23 s |
| Fully strict answers (bare JSON and numeric citations) | 3/5 | 0/5 |
| Correct claim and cited row after manual format normalization | 50/50 | 50/50 |

All twenty unknown claims per arm were labeled unknown. The supplemental check extracted the first JSON object and treated an E-prefixed row label as its number. The original strict scorer was unchanged. Markdown fences, string citations and, in one delegated response, trailing explanatory prose accounted for the format losses. No pair passed strict scoring in both arms. With equivalent substantive answers, delegation consumed 120% more host tokens in total and more in every pair. This measures five already-reduced rows with no external search. It does not measure a worker reading the original packages. Cache state was uncontrolled and billed dollars were not measured.

Run `python bench/compare-migration-host.py NEW_OUTPUT.json` with a signed-in Claude Code and a working Groq route. To replay the per-run scores without a provider, run `node bench/score-release-audit.mjs bench/receipts/browser-migration-claims.json bench/receipts/browser-migration-host.json`. [Host answers, calls, worker receipts and token breakdowns](bench/receipts/browser-migration-host.json)

### Inspecting the raw manifest records and a changed control

The full moved manifest subtree contains fields outside the browser support histories. A recursive comparison of the published subtrees found 34 changed scalar values, all named `source_file`. For the `display` record, the old path was `html/manifest/display.json` and the new path was `manifests/webapp/display.json`. Both records give Chrome version 39. A synthetic copy changing that one version to 40 produced the same 34 path differences and exactly one additional difference. Replay the local comparison with the two pinned tarballs using `python bench/survey-browser-versions.py OLD.tgz --compare-next NEW.tgz --manifest-fields`.

In a separate worker trial, each assignment received both entire manifest subtrees and the exact pointers to the two fields in the display record. NVIDIA Nemotron identified the path move in the published pair and both changes in the synthetic pair. All eight scalar reads matched the fixture values. Each assignment made four local field lookups and two provider requests, using 2,945 input / 496 output tokens and 2,942 / 478 respectively. The pinned Groq and Gemini Lite trials returned unavailable in both arms. The worker checked two specified fields per file. The exhaustive 34-field count came from the local comparison. The matched host measurement below uses these raw subtrees. Repeat the live trial with `python bench/review-manifest-fields.py OLD.tgz NEW.tgz --route nemotron`. [Inputs, answers, scalar evidence and unavailable routes](bench/receipts/browser-manifest-fields.json)

### Direct field query versus delegation on raw manifests

Four fresh Claude Code Sonnet 5.5 sessions answered from the raw old and new manifest files. The prompt named the two field paths and disclosed the same prepared local query to both arms. The query read the two files and selected four values. The delegated parent was asked to check Nemotron's scalar evidence and could use that query for further verification. Each pair ran once, reversing arm order for the synthetic control. All four answers passed exact JSON value and type checks.

| Manifest pair | Direct host tokens | Delegated host tokens | Extra worker tokens | Direct / delegated seconds |
|---|---:|---:|---:|---:|
| Published | 14,242 | 39,753 | 3,365 | 3.0 / 19.6 |
| Changed control | 14,242 | 15,125 | 3,332 | 2.7 / 13.0 |

NVIDIA Nemotron completed both requests. On the published pair the parent made three additional shell calls, one denied. On the control it accepted the worker receipt without another call. Both direct sessions used one shell call. Even the receipt-only delegated run used 883 more host tokens than its paired local query. Counts include cache traffic. A prepared selector and known paths are material conditions of this result; it does not measure the cost of discovering the fields or investigating an unfamiliar artifact.

Run `python bench/compare-manifest-host.py OLD.tgz NEW.tgz NEW_OUTPUT.json` with Claude Code signed in and Nemotron configured. The initial pilot disclosed the local query command only to the direct arm; its control worker was unavailable. One pilot delegated session also had to be repeated after the receipt reader encountered a string-valued event message. Its usage was not recovered. The table uses only the subsequent four matched sessions. [Matched receipts](bench/receipts/manifest-host-matched.json) · [Retained pilot receipts](bench/receipts/manifest-host.json)

### Discovering a nested field from object keys

Two NVIDIA Nemotron assignments received the full BCD 6.0.0 web app manifest subtree in one minified file and the name of the display feature. Neither prompt supplied the final pointer. The first began at the document root and ended without an answer after seven successful JSON reads and eight provider requests (13,650 input / 634 output tokens). The second began at the named feature and was told to use the usual MDN metadata layout. It returned `/display/__compat/support/chrome/version_added` and the string `"39"`, confirmed by the scalar receipt and the package data. It used six JSON reads and seven requests (13,509 input / 726 output tokens). These single runs had different instructions. They show a working discovery path and the cost of successive lookups on this route. Parent usage was unmeasured.

### Applying benchmark rules to incomplete measurements

Two independent workers received the same [pinned MLPerf Inference rules](https://github.com/mlcommons/inference_policies/blob/d3eba2f21026d868ad65cdcad2bb81e4a17ce3d3/inference_rules.adoc#L326-L337) and a hypothetical Edge submission with a single-stream P99 of 25 ms. The initial public-document requests rejected the AsciiDoc extension before any provider attempt. After enabling the format, both questions ran through the local MCP server on the NVIDIA Nemotron route with failover disabled.

| Question | Worker outcome | Requests | Worker tokens (input / output) |
| --- | --- | ---: | ---: |
| May the submission infer multistream latency, and what is it? | Correct. The worker returned 200 ms and cited lines 330–331. | 3 | 6,099 / 603 |
| Can it infer offline throughput from that P99 when the mean is missing? | Incomplete answer after seven successful tool calls. The parent verified line 336 requires 1,000 divided by mean latency in milliseconds. | 8 | 34,482 / 975 |

These two trials exercise applying a rule and recognizing a missing prerequisite. One worker answered correctly. A local search for “inferred from a single stream” finds both formulas, so direct search is a practical first step for this document. Host-token savings and billing were unmeasured.

### Finding documentation in large repository trees

An eight-repository convenience sample tested whether the public AsciiDoc reader could reach files exposed by GitHub's recursive tree API. Counts below cover regular blobs ending in .adoc or .asciidoc, within the 512 KiB and 2,048-character URL limits. They count paths, which can include generated copies. The sample measures discoverability, not answer accuracy or token savings.

| Public repository at sampled commit | Eligible paths returned | Larger than 512 KiB | Tree complete |
| --- | ---: | ---: | --- |
| [MLCommons inference policies](https://github.com/mlcommons/inference_policies/tree/d3eba2f21026d868ad65cdcad2bb81e4a17ce3d3) | 5 | 0 | Yes |
| [Git](https://github.com/git/git/tree/566b6997dd4710b625c0882cf10a7443bf52d183) | 958 | 0 | Yes |
| [SPDX specification](https://github.com/spdx/spdx-spec/tree/5e446b08177827660593db5fb5e215e596f9e973) | 0 | 0 | Yes |
| [RISC-V ISA manual](https://github.com/riscv/riscv-isa-manual/tree/3348a1172a094909d5b7988afdb1f6c9ba613392) | 228 | 0 | Yes |
| [Spring Framework](https://github.com/spring-projects/spring-framework/tree/3f9f16a9a94734d4782beb2ee18cce122bccc971) | 470 | 0 | Yes |
| [Quarkus](https://github.com/quarkusio/quarkus/tree/3aa82b1cbef42df67dca3f5ee4d8c9d2d7fb33c5) | ≥399 | 0 observed | No |
| [Apache Camel](https://github.com/apache/camel/tree/1aaff12f7925110d68d6576bdc6977b75773cc4a) | ≥1,273 | 0 observed | No |
| [Vulkan documentation](https://github.com/KhronosGroup/Vulkan-Docs/tree/d4e43a045c9aaaaee930bf6d0ca404a3ee389ba8) | 958 | 3 | Yes |

For a live check, we searched both truncated repositories for the path term `getting-started`, then repeated each lookup with `directory: "docs"` at the same commit. Apache Camel returned zero matches from the truncated root listing and six from the complete docs listing, including its [getting-started guide](https://github.com/apache/camel/blob/1aaff12f7925110d68d6576bdc6977b75773cc4a/docs/user-manual/modules/ROOT/pages/getting-started.adoc). Quarkus returned nine matches both ways, with a complete listing on the scoped lookup. Both checks used repository metadata only.

### Tracking a documented behavior across releases

A live discovery query for `git-init.` in the Git repository's Documentation directory found one manual at each of three tags. The path changed from `git-init.txt` in v2.44.0 and v2.45.0 to [git-init.adoc in v2.51.0](https://github.com/git/git/blob/c44beea485f0f2feaf460e2ac87fdd5608d63cf0/Documentation/git-init.adoc). Looking up `ref-storage-format` at each of the first two tags returned the same relative filename with distinct commit URLs.

One NVIDIA Nemotron worker compared the two storage-format documents. It correctly reported that the [v2.44.0 list](https://github.com/git/git/blob/3c2a3fdc388747b9eaf4a4a4f2035c1c9ddb26d0/Documentation/ref-storage-format.txt#L1) listed only files, while [v2.45.0](https://github.com/git/git/blob/786a3e4b8d754d2b14b1208b98eeb0a554ef19a8/Documentation/ref-storage-format.txt#L1-L3) also listed experimental reftable storage and kept files as the default. The worker supplied release names, abbreviated commits and line numbers, but omitted the requested full citation URLs. Direct inspection confirmed all three claims. The receipt recorded four requests, 5,387 input tokens and 1,069 output tokens. The two source excerpts total four lines, so the parent can compare them directly after discovery. This trial did not measure parent-token savings.

### Selecting a scientific software citation

We checked the root CITATION.cff at twelve named software releases. Seven specified an article under the top-level preferred-citation field (Matplotlib v3.10.0, scikit-learn 1.6.0, Astropy v7.0.0, SymPy 1.13.3, scikit-image v0.25.0, PyMC v5.19.0 and seaborn v0.13.2). Two supplied a root citation file without that field (pandas v2.2.3 and cf-xarray v0.10.0). Three existing tags returned HTTP 404 for that path (NumPy v2.2.0, SciPy v1.15.0 and NetworkX 3.4.2). This convenience sample only checked the root file. A project can give citation instructions elsewhere.

For the 1,564-line Astropy file, discover_docs resolved tag v7.0.0 to commit 465a7ffe0cc9c776bc668a6938d029ffb83b68de. A free NVIDIA Nemotron worker received the commit URL alone. It correctly extracted the complete [preferred article title](https://github.com/astropy/astropy/blob/465a7ffe0cc9c776bc668a6938d029ffb83b68de/CITATION.cff#L25-L29) and [journal DOI](https://github.com/astropy/astropy/blob/465a7ffe0cc9c776bc668a6938d029ffb83b68de/CITATION.cff#L688-L697), distinguishing the journal identifier from the software concept and arXiv identifiers. It identified v5.0 as the paper's subject but omitted the selected software release. The tag name was available to the parent during discovery and absent from the assignment. Include the release label in the task when the comparison depends on it.

The worker used six requests, 25,803 input tokens and 1,182 output tokens in 36 seconds. Checking the two cited passages verified the extraction. No matched parent-token or billing comparison was run.

#### Matched host comparison for Astropy

Two pairs of fresh Claude Sonnet 5.5 sessions received the same pinned citation file, release label, question and expected JSON fields. We reversed the run order in the second pair. Both arms had local search and read access. The delegation arm was asked to use NVIDIA Nemotron once and verify its answer. Host totals include ordinary input, cache creation, cache reads and output.

| Pair | Direct host tokens | Delegation workflow host tokens | Direct / delegation seconds | Worker outcome |
| --- | ---: | ---: | ---: | --- |
| 1 | 33,104 | 33,871 | 6.7 / 45.9 | Completed, 36,535 input and 1,335 output worker tokens |
| 2 | 24,081 | 45,142 | 5.3 / 35.9 | Unavailable, parent recovered with local search and reads |

All four answers contained the three correct fields. All four failed the strict bare-JSON requirement because they included Markdown fences. The second delegated answer also included a fallback explanation. The successful delegation cost 767 additional host tokens, and the parent still used two searches and one read. The second pair measures the cost of attempting delegation and recovering locally. Its saved worker summary omits the attempt-level counters, so worker token usage for that run is unknown. The original manifest-host receipt has the same omission on one unavailable worker. The shared host recorder now keeps reported counters and coverage flags when a failure returns full attempts. For this lookup, direct search was faster and used fewer host tokens both times. Cache state was uncontrolled and billing was unmeasured. [Prompts, answers, tool calls and usage](bench/receipts/astropy-citation-host.json)

#### When a release has no root CITATION.cff

We followed up all three root-file misses from the twelve-release sample. NumPy v2.2.0 and SciPy v1.15.0 each ship a short root CITATION.bib. Direct inspection found the NumPy paper DOI on [line 19](https://github.com/numpy/numpy/blob/e7a123b2d3eca9897843791dd698c1803d9a39c2/CITATION.bib#L19) and the SciPy paper DOI on [line 23](https://github.com/scipy/scipy/blob/6e246d0b54dd55dc69232a0caae6772228a7ac25/CITATION.bib#L23). NetworkX 3.4.2 gives its [citation instruction and publication in the documentation index](https://github.com/networkx/networkx/blob/2acf1590f82757c01a57b81b8c5dfb79e60aa416/doc/index.rst#L35-L44). We located that passage by searching the release archive's documentation text. A path-only lookup can miss it.

Minions resolved both BibTeX paths at their release commits. Live attempts to delegate the two-file DOI lookup produced no answer. NVIDIA Nemotron timed out with no completed requests. Groq reported 1,994 input tokens and 734 output tokens across two completed requests before a request rejection. A mocked end-to-end regression verifies the reader can fetch a CITATION.bib file and return a search citation. For these 20- and 24-line files, direct inspection established both identifiers.

### Investigating a withdrawn Python package version

We checked twelve scientific Python projects' PyPI JSON records, covering 1,151 nonempty releases and 18,236 distribution files. All files were marked yanked in 21 releases; none had mixed flags. One fully yanked release had no recorded reason on any file. The receipt lists project serials and the affected versions. Yank status can change. PyPI supports withdrawal of a whole release, while the packaging specification represents withdrawal on each file link. [Survey receipt](bench/receipts/pypi-yanks.json) · [PyPI yanking policy](https://docs.pypi.org/project-management/yanking/) · [File-yanking specification](https://packaging.python.org/en/latest/specifications/file-yanking/)

An offline pip 26.2.2 dry run used two synthetic wheels: version 1.0 available, version 2.0 listed with an empty yank reason. With no version constraint pip selected 1.0. An exact pin to 2.0 selected the yanked wheel. Both a 2.* wildcard pin and a lower bound of 2 returned no matching distribution. Run `python bench/replay-pip-yanks.py` to repeat the checks without downloading or installing a package. On the same fixture, pip also selected 2.0 for ==2.0.0, ===2.0 and the compound constraint ==2.0,<3. The replay prints the pip version. Pass --survey to fetch the twelve project records again; hasReason means at least one file in the fully yanked release reported a nonempty reason.

Given the index flags and all four outcomes, a free Groq GPT-OSS 120B worker correctly identified the missing reason and the wildcard outcome. It incorrectly reported that 2.0 had been deleted, despite the successful exact-pin selection in the supplied evidence. The receipt cited the flag and wildcard lines but omitted the exact-pin result. We marked the answer incorrect. The worker used two requests, 843 input tokens and 350 output tokens. For this short diagnostic, check the resolver's actual selection and the constraint before attributing a missing candidate to deletion. Host-token savings were unmeasured.

### Checking a Python requirement across files in one release

The project JSON and Simple Index APIs agreed on the Python requirement for all 45,689 filenames across 38 sampled projects. The snapshots had matching project serials and filename sets. Among 4,656 nonempty releases, 4,106 had multiple files. None of those releases contained different requirement strings after normalizing empty or absent values to missing. Of the individual files, 7,831 had no declaration. This survey measured metadata, and provides no runtime compatibility test. The [recorded per-project counts](bench/receipts/python-requirements.json) include both serials. Refresh them with `python bench/survey-python-requirements.py --survey`.

A controlled release tested whether a file-level difference would affect selection. Two synthetic universal Python wheels had the same package name and version. Build 1 required Python 3.8 or later and build 2 required 3.12 or later. With the version pinned, pip 26.2.2 downloaded build 1 for target Python 3.10 and build 2 for target Python 3.12. Both the index links and embedded metadata carried the requirements. The replay installed neither wheel and measured no runtime behavior. Run `python bench/survey-python-requirements.py` offline to repeat the selections.

A free Groq GPT-OSS 120B worker reviewed a six-line summary and correctly challenged two claims: a release-wide 3.12 minimum and verified runtime support on 3.10. Its receipt cited both build requirements and the 3.10 selection. Two requests used 828 input and 591 output tokens. The parent can verify this short summary directly. No matched host-token trial was run.

### Screening identical titles in literature imports

Across the January 2020 Crossref responses for Nature, Science and The BMJ, 1,003 records had titles and unique DOIs within their respective journal queries. Grouping within each journal by case-folded title with whitespace collapsed produced nine groups covering 30 records with distinct DOIs. A title-only merge would collapse these 30 records to nine before anyone had checked their relationships. Counts describe these journal-month responses and the exposed DOI records. They do not measure duplicate studies. [Survey queries, colliding titles and DOI records](bench/receipts/crossref-titles.json) · [Crossref metadata source](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)

Run `python bench/survey-crossref-titles.py` to refresh the inventory. The collector checks the returned item count against each journal query's total and rejects repeated DOIs. Deposited metadata can change.

A free Groq GPT-OSS 120B worker received five numbered records and correctly classified three candidate pairs. Two real Science installments titled *Editors' Choice* had different issues, DOI values and page ranges. A synthetic second import of the first DOI using its resolver URL was safe to merge at the DOI-record level. Two real records titled *Black holes caught in the act of swallowing stars* had different DOIs; only one supplied issue and page metadata in the projection. The worker left their relationship open. We verified its comparisons against the projected records. Two requests used 1,013 input and 841 output tokens. Group exact DOI matches locally; reserve ambiguous pairs for evidence review. This pilot measured neither population-level accuracy nor host-token savings.

#### Following correction notices to their targets

The same 1,003 Crossref records carried 15 update-to links: 14 publisher-supplied corrections and one retraction attributed to Retraction Watch. Two targets were present in the same journal-month query as their notices. Only one of those two shared its notice's normalized title. The 13 targets outside the query were left unclassified for title agreement. Run `python bench/survey-crossref-titles.py --updates` to repeat this projection. [Directed DOI pairs, sources and coverage](bench/receipts/crossref-updates.json)

Both BMJ records have an empty relation object, yet [the correction notice](https://doi.org/10.1136/bmj.m231) identifies [its target](https://doi.org/10.1136/bmj.m113) in update-to. The two Science records about black holes have the same title and author and publication dates three days apart. Neither record supplied an explicit link to the other in the two fields checked. Their republication relationship remains unresolved by this evidence.

A Groq GPT-OSS 120B worker got the correction direction right and explicitly kept the Science DOIs separate. The task asked for a merge decision on both pairs. The worker omitted the explicit decision to keep the BMJ notice and target as separate DOI records, so the complete-answer review failed. Two requests used 893 input and 403 output tokens. For screening batches, require one disposition per candidate pair and check for missing decisions locally.

#### Checking a complete batch of directed DOI pairs

We reused all 15 deposited links and constructed 15 candidate pairs: five in the deposited direction, five reversed and five with a substituted target that had no link in either direction in the supplied table. These are controlled screening questions. An unmatched pair says nothing about relationships outside this table.

Groq GPT-OSS 120B returned all 15 IDs once, with all 15 labels matching a local directed-pair lookup. Two requests used 1,785 input and 2,363 output tokens. Removing the last answer made the packaged batch validator reject the reply and identify the missing ID. Changing a label to a different allowed value still passed structural validation and failed the evidence comparison. The previous two-pair prose trial used a different task, so this result cannot isolate the effect of structured output. For explicit links, the local lookup itself answers the question. Reserve worker judgment for unstructured evidence. [Exact worker input, labels, expected decisions, answer and usage](bench/receipts/crossref-pair-review.json)

#### Weekly reporting across New Year

Across 146,097 dates in 2000–2399, 344 January dates belonged to the previous ISO year and 343 December dates belonged to the next. Within that sample, grouping by calendar year and ISO week combined distinct ISO weeks under 273 keys and split 343 ISO weeks between keys. The survey checks every date using the Thursday of its week. [Reproduce the survey](bench/survey-week-years.py)

Groq GPT-OSS 120B returned all three corrected weekly totals for a five-row synthetic report. Both versions summed to 67 units. The worker used two requests, 851 input tokens and 682 output tokens. For structured dates, calculate and compare each weekly bucket locally. This single trial measures neither general accuracy nor savings over local calculation. [Worker input, answer and usage](bench/receipts/week-year-review.json)

#### Can a worker review equivalent SQL week keys?

One worker classified six SQLite expressions from source. An offline query executed each expression for all 146,097 dates in 2000–2399 and compared the output with a Thursday-based reference. Groq GPT-OSS 120B identified all three faulty expressions, but also rejected two of the three correct ones (4/6 overall). Both false positives move back three days and then advance to Thursday, which selects the Thursday of the original ISO week even across New Year. Advancing directly to Thursday gave 62,613 wrong results. SQLite documents that its weekday modifier only moves forward and leaves a matching weekday alone. [SQLite date modifiers](https://www.sqlite.org/lang_datefunc.html#modifiers)

For SQL review, ask for a failing input and execute it before changing a query. A parent can run the entire six-expression check locally. This synthetic trial used 862 worker input and 1,924 output tokens in two requests. It did not compare host cost. Reproduce with SQLite 3.46+ by running `sqlite3 :memory: ".read bench/survey-week-sql.sql"` from the repository root. [Query](bench/survey-week-sql.sql) · [Worker classifications and measured mismatches](bench/receipts/week-sql-review.json)

In a follow-up on the same six expressions, the parent requested one failing date per defect. Gemini Flash-Lite supplied five dates. SQLite confirmed three defects and rejected both false alarms. For example, the worker flagged January 1, 2000 for expression F, but both F and the reference returned `1999-W52`. The worker still classified only four of six expressions correctly. Checking the five dates locally was enough to retain all three real defects on this fixture. A rejected example alone cannot establish that an expression works for every date.

This follow-up switched models after two unsuccessful attempts, so it cannot isolate the effect of changing the prompt. Across Groq, OpenRouter and Gemini the turn used six requests, 3,360 input tokens and 5,256 output tokens. The final Gemini attempt accounted for 1,178 input and 118 output tokens. [Follow-up answer, all attempts and executed counterexamples](bench/receipts/week-sql-witnesses.json)

### Checking which files ship in a Git source archive

A release reviewer has a tracked file list, committed attribute rules and a pending rule change. Which files ship from HEAD? In a synthetic seven-path fixture, Groq GPT-OSS 120B classified six paths correctly. It said `private/keep.txt` would ship because a nested rule cleared its exclusion. The archive omitted the entire `private` directory. A similar exception for `public/keep.txt` worked because the root rule excluded the directory’s contents while leaving the directory itself available.

We built two ZIP archives from the same commit using Git 2.54.0.windows.1. The default archive included README.md, public/keep.txt and src/main.js among the seven candidates. Adding `--worktree-attributes` also applied the pending README exclusion. For membership questions, list entries from the archive built with the release command and revision. This worker used 956 input and 806 output tokens in two requests. Host usage was unmeasured. [Git archive attributes](https://git-scm.com/docs/git-archive#_attributes) · [Rules, candidates, answer and measured archive entries](bench/receipts/git-archive-membership.json)

#### Testing the file-level shortcut on two public repositories

Could the parent skip building the archive and query `git check-attr export-ignore` for every tracked file? On two pinned trees that shortcut missed most omitted files. It checks the attribute on the named file. Git can omit an entire parent directory before reaching that file.

| Repository revision | Tracked blobs | In Git ZIP | Omitted | Omitted with export-ignore set on the file | Omitted without it set on the file |
|---|---:|---:|---:|---:|---:|
| [Composer](https://github.com/composer/composer/tree/7d519e57e48c87bb871431940b7cd2564571fca4) | 1,152 | 330 | 822 | 14 | 808 |
| [PHPUnit](https://github.com/sebastianbergmann/phpunit/tree/dcef8267f9f36a0674238db0eb69f9e9520206cc) | 7,459 | 1,525 | 5,934 | 8 | 5,926 |

For a release checklist, enumerate the archive entries once and compare the required paths locally. Run `python bench/survey-git-archive.py CHECKOUT COMMIT` on a clean clone to reproduce the counts. The survey compares tracked blobs with a default Git ZIP for the same revision, using UTF-8 repository paths. A release built by a different packaging command needs its own artifact check. These two public PHP projects establish the shortcut’s failure on real trees. The comparison used zero model calls. [Survey](bench/survey-git-archive.py) · [Pinned revisions and per-directory counts](bench/receipts/public-git-archives.json)

#### Do shipped files contain the committed bytes?

Two ZIPs built from setuptools-scm v8.1.0 each contained all 86 tracked files. We built them with `git -c core.autocrlf=false archive --format=zip -o lf.zip REV` and again with `core.autocrlf=true` into a different ZIP. With conversion disabled, only the two .git_archival.txt members differed from the source blobs. Their committed revision placeholders expand during archive generation. With conversion enabled, 83 shipped members differed from their committed blobs. All 83 differences between the two ZIPs disappeared when CRLF was normalized to LF. Paths alone could distinguish neither case. [Pinned source tree](https://github.com/pypa/setuptools-scm/tree/234b74fd9cf847baaac52a195d1ff4f59ed94c8c)

Run `python bench/survey-git-archive.py CHECKOUT REV --zip lf.zip --compare-bytes` for each artifact. This optional mode streams each shipped tracked member through the repository's blob hash algorithm, reports the total different, and returns up to ten differing paths. It compares contents only. It does not compare mode bits, ZIP metadata or untracked release members. The comparison ran locally without inference.

#### Does the source ZIP include the submodule contents?

The default Git ZIP of Git v2.48.0 contained all 4,574 tracked blobs from the parent repository. It also contained a directory entry for `sha1collisiondetection/` with **zero files beneath it**. The parent tree records that dependency as a gitlink (mode 160000) pinned to `855827c583bc30645ba427885caa40c5b81764d2`. A release checklist that compares only parent blob counts would report complete coverage while missing this distinction. [Pinned Git tree](https://github.com/git/git/tree/fbe8d3079d4a96aeb4e4529cc93cc0043b759a05)

To check a default Git ZIP, run `python bench/survey-git-archive.py CHECKOUT fbe8d3079d4a96aeb4e4529cc93cc0043b759a05`. Each gitlink row reports its path, pinned commit, presence of an explicit directory entry and number of archived files below that path. For a separately assembled distribution, inspect that artifact directly. This inventory needs no worker call. [Replay source](bench/survey-git-archive.py)

We also downloaded the [GitHub tag ZIP](https://codeload.github.com/git/git/zip/refs/tags/v2.48.0) and inspected the supplied artifact with `--zip DOWNLOADED.zip --prefix git-2.48.0`. The inspected bytes had SHA-256 `b3341a97b1c6db6c4aa21308726ce967fb381b4449b4685dbf46494f92d0142d`. Under that wrapper directory, the ZIP contained all 4,574 parent blob paths, an explicit submodule directory and zero descendant files. The survey uses ZIP member names without extracting files. The digest identifies this download. Matching paths alone establishes neither content identity nor the revision of any bundled dependency.

The downloaded ZIP also contained **zero** file paths outside the parent blob inventory. We checked the reverse comparison on a controlled release build from the same commit. Add `--add-virtual-file=BUILD-INFO.txt:fixture` and `--add-virtual-file=sha1collisiondetection/vendor-note.txt:fixture` to the local Git archive command, then inspect that ZIP. It still ships all 4,574 parent blobs, but now contains 4,576 distinct file paths. The report identifies one additional file beneath the gitlink and lists `BUILD-INFO.txt` outside both inventories. These are fixture additions. A path under a gitlink supplies no evidence by itself that the file came from the pinned dependency. The counts cover distinct names under the selected prefix.

#### Does the NumPy source distribution bundle Meson?

A build-support question gives a different answer depending on which NumPy 2.1.3 archive the user downloaded. Its repository-root `.gitmodules` lists seven paths. In the GitHub source tarball each had a directory entry and zero regular files below it. The PyPI source distribution contained regular files under all seven, totaling **5,531**. For example, a worker investigating a missing build dependency can check `vendored-meson/meson/` (0 versus 4,823 files) or `numpy/fft/pocketfft/` (0 versus 4). Run `python bench/survey-numpy-submodules.py REPOSITORY.tar.gz numpy-2.1.3.tar.gz` with Python 3.11 or newer. The replay checks both archive digests and counts regular files below each declared path without extracting either archive. These counts establish the presence of files. Checking their upstream revision requires additional evidence. The PyPI artifact SHA-256 was `aa08e04e08aaf974d4458def539dece0d28146d866a39da5639596f4921fd761`. [Pinned repository archive](https://codeload.github.com/numpy/numpy/tar.gz/98464cc0cbc1f211482a0756ded305bed1599f18) · [PyPI release files and digests](https://pypi.org/pypi/numpy/2.1.3/json)

Given the seven replay rows and their column header, a Groq GPT-OSS 120B worker correctly cited row 5 for the Meson counts, counted 0 versus 7 paths containing files, and left the exact submodule revision unknown. The parent checked all seven rows and accepted the answer. This single tool-backed interpretation used 918 input and 880 output tokens across two requests. Parent token savings were unmeasured. [Question, inventory and worker answer](bench/receipts/numpy-submodule-inventory.json)

Append `--compare-files` to check what else changed in the distribution. All 2,202 regular paths in the repository archive appeared in the PyPI tarball with identical payload SHA-256 and permission bits. Twenty-one carried an execute bit in both. Of 5,533 additional regular paths in the PyPI tarball, 5,531 fell under the seven submodule directories. The remaining two were `PKG-INFO` and `numpy/version.py`. This compares tar headers and archived payloads. Permissions after installation depend on the installation environment.

Two pinned workers received the same 12-line JSON inventory and question, one run each. Both read the capture, reported 2,202 shared files and correctly identified zero payload or mode changes. Gemini Flash-Lite copied both added paths exactly (710 input and 99 output tokens). Groq GPT-OSS 120B replaced the ASCII hyphen in `PKG-INFO` with U+2011, a nonbreaking hyphen (852 input and 109 output tokens). Its cited range includes the original spelling. For a path that will be passed to a tool, copy the value from the inventory. This single pair tests literal fidelity on one question. [Matched prompts, answers and scores](bench/receipts/numpy-shared-paths-paired.json)

#### Which rule caused a release file to ship or disappear?

We selected four tracked paths from the same pinned repositories and asked for the source line whose removal would reverse each path’s archive membership. The worker received the two numbered root attribute files and the candidate paths. For ground truth, we removed each noncomment rule individually in a scratch clone and built a new ZIP after every change.

Cerebras GPT-OSS 120B named the decisive line for three of four paths, including the exception that ships Composer’s `phpstan/rules.neon`. For `phpstan/baseline.neon` it cited line 15, which excludes tests. Only removing line 14, the `/phpstan/*` rule, restored the file. The serving attempt used 1,127 input and 1,558 output tokens. Two earlier routes reported rate limits and incomplete usage, so the total worker usage is unknown. These four deliberately chosen cases measure attribution on this fixture. Host savings were unmeasured.

Run `python bench/check-archive-rules.py CHECKOUT COMMIT PATH [PATH ...]` to replay the single-line changes. If multiple rules independently exclude a path, removing one may leave membership unchanged. [Pinned rule files, worker answer and verified lines](bench/receipts/archive-rule-attribution.json)

The checker reuses one temporary ZIP on disk for each rule deletion. On the two paths per project above, moving ZIP contents out of Python memory reduced peak Python allocations from 8.03 MB to 1.17 MB for Composer and from 113.73 MB to 7.61 MB for PHPUnit (`tracemalloc`, decimal MB, one before/after replay per project). All four results matched the receipt. The measurement excludes Git subprocess memory and filesystem caching. The temporary directory needs space for the largest trial archive.

### Does a failure banner mean the enclosing test failed?

A CLI test can expect the program under test to print a failure. At [this PHPUnit revision](https://github.com/sebastianbergmann/phpunit/tree/dcef8267f9f36a0674238db0eb69f9e9520206cc), a scan of 2,026 tracked PHPT files found 2,016 with one recognizable inline output expectation. Of these, 138 expectations contained a whole line reading `FAILURES!` and 83 contained `ERRORS!`. These are fixture contents. They carry no observation of a test run. The survey excludes external expected output and files with ambiguous expectation headings. [Reproduce the scan](bench/survey-phpt-expectations.py) · [PHP test format](https://qa.php.net/phpt_details.php)

Given four synthetic literal stdout comparisons, Groq GPT-OSS 120B agreed with the local checker on all four. A matching failure banner passed the comparison, unexpected success output failed it and a missing observation remained unknown. Use the local comparator for literal output. For formatted or regex expectations, consult the runner’s comparison and final result before diagnosing an enclosing failure. This trial measured neither PHPT execution nor host-token savings. [Cases, answer and worker usage](bench/receipts/phpt-expected-banners.json)

#### Expected diagnostics in the PHP runtime suite

Across all 19,984 tracked PHPT fixtures in [PHP 8.4.0](https://github.com/php/php-src/tree/b437f2b32eb364c9496d24abcc734272e5c9c980), 19,975 had one recognizable inline output expectation. Of those, 4,345 (21.8%) contained at least one line beginning with one of the five literal diagnostic prefixes below. Each count is the number of files. A fixture can expect several kinds.

| Expected prefix | Files |
|---|---:|
| Fatal error | 1,844 |
| Warning | 1,760 |
| Deprecated | 641 |
| Notice | 184 |
| Parse error | 131 |

For CI review, give the worker the outer runner status and the labeled expected/actual diff. A search hit on a fatal error in fixture text alone cannot settle the outcome. The scan counted lines beginning with the exact, case-sensitive prefix followed by a colon, inside inline EXPECT, EXPECTF or EXPECTREGEX bodies. It did not execute PHP or estimate a false-alarm rate on real CI logs. Reproduce with `python bench/survey-phpt-expectations.py CHECKOUT php-8.4.0`. [Machine-readable results](bench/receipts/php-src-expected-diagnostics.json)

### Reviewing Python doctest output comparisons

Doctest compares expected and observed text using runner flags and per-example directives. We scanned module, class and function docstrings across 690 Python source files in a Windows CPython 3.12.14 standard-library installation, excluding site-packages and test directories. The parser found 1,569 examples, 983 with expected output. Sixteen contained explicit directives: seven enabled ELLIPSIS, two NORMALIZE_WHITESPACE, two IGNORE_EXCEPTION_DETAIL and five SKIP. These counts describe this installation and omit flags supplied by an external runner. No docstring code was executed. [Survey](bench/survey-doctest.py) · [Python doctest option flags](https://docs.python.org/3.12/library/doctest.html#option-flags)

A Groq GPT-OSS 120B worker reviewed eight synthetic expected/observed pairs with their flags. It matched Python’s OutputChecker in seven. The missing distinction was directional: with default flags expected `1` accepts observed `True`, while expected `True` rejects observed `1`. Use the local comparator to settle output matching, preserving the argument order and flags. This tests output comparisons only. A skipped example or expected exception requires the enclosing runner’s semantics. The worker used 955 input and 1,170 output tokens in two requests. Host savings were unmeasured. [Cases, worker labels and reference verdicts](bench/receipts/doctest-output.json)

### Predicting which regression tests a CI command selects

Claude Code suggested testing substring collisions with an unrelated unique-name control. In a synthetic eight-method suite, we ran five Python 3.12.14 unittest invocations and recorded the method names that actually executed. A Groq GPT-OSS 120B worker predicted the exact selection for three invocations, including the unique-name control and repeated filters. It missed both of these cases:

| Filter | Worker prediction | Executed |
|---|---|---|
| `-k test_parse_ok` | One exact method | Three methods containing that substring |
| `-k 'test_parse_ok*'` | The same three methods | Zero methods, process exit 5 |

A plain filter searches by case-sensitive substring. With an asterisk the pattern is matched against the fully qualified test name, which begins with the module and class in this suite. The quoted wildcard above was passed literally. For a claimed regression check, establish which tests ran before interpreting the result. The worker used 869 input and 616 output tokens in two requests. These five cases measure selection accuracy only. [Python unittest CLI](https://docs.python.org/3.12/library/unittest.html#command-line-options) · [Run the local replay](bench/replay-unittest-selection.py) · [Worker answer and executed test IDs](bench/receipts/unittest-selection.json)

#### How often does a method name identify several source candidates?

At [CPython v3.12.10](https://github.com/python/cpython/tree/0cc81280367df838c4b199f8f0378837165071c2/Lib/test), we scanned 1,052 Python source files under Lib/test. Nine did not parse in the survey interpreter. Top-level classes directly naming TestCase or unittest.TestCase as a base supplied 16,167 distinct candidate IDs for methods beginning with `test_`. Of 13,797 distinct bare method names, 1,072 occurred in multiple candidate IDs.

We sorted distinct method names by the SHA-256 digest of their UTF-8 spelling and took the first 200. Case-sensitive substring matching against the full candidate IDs selected several IDs for 38 names. For 31 names it also matched IDs whose method name differed from the filter. For example, exactly one method was named `test_vararg`, but that string occurred in 37 candidate IDs.

Use the fully qualified test ID to target one known regression, then verify the executed IDs in the runner output. These are source candidates. Imports, inherited or generated tests, loader hooks, command scope and runtime skips can change the executed set. This survey neither imported nor ran upstream code. [Survey script](bench/survey-unittest-names.py) · [Counts and matching examples](bench/receipts/cpython-unittest-names.json)

### Reviewing the names exposed by a Python star import

Across 755 archived Python files under Lib in [CPython v3.12.10](https://github.com/python/cpython/tree/0cc81280367df838c4b199f8f0378837165071c2/Lib), excluding directories named test or tests, 259 contained a direct module-body assignment to `__all__`. In 249 files at least one such assignment used a list or tuple of literal strings. This is a source inventory: later statements, aliases and module attribute hooks can change what an import exposes.

Groq GPT-OSS 120B predicted all six sets of names imported by `from module import *` in controlled examples. These included an explicitly exported private name, an empty export list, a module overriding `__dir__`, a name supplied by `__getattr__`, and an export list modified through an alias. We executed the six fixed examples with Python 3.12.14 and inspected the destination namespaces. For compatibility review, check the actual import form used by the consumer. A star-import result alone only describes that operation. Host savings were unmeasured. [Python import semantics](https://docs.python.org/3.12/reference/simple_stmts.html#the-import-statement) · [Survey and runtime replay](bench/survey-python-exports.py) · [Cases, answers and worker usage](bench/receipts/python-star-exports.json)

### Triage for Python library upgrades

A local scan can narrow a release review before a worker traces the affected consumer imports. Across CPython v3.12.10 and v3.13.0, 236 common library files each had exactly one direct module-body assignment to `__all__` using a literal list or tuple of strings in both versions. The set of names differed in 25 files. The comparison excludes test directories, added or deleted files, and nonliteral assignments. Later mutations can affect runtime exports.

For example, the older CSV module listed `__version__` in `__all__`. The newer module omits it from the list but still defines it. A consumer relying on `from csv import *` to bind that name needs attention. A consumer reading `csv.__version__` still has the attribute in the newer source. Host savings and worker accuracy for release triage remain unmeasured. [Older CSV declaration](https://github.com/python/cpython/blob/0cc81280367df838c4b199f8f0378837165071c2/Lib/csv.py#L18-L24) · [Newer declaration and attribute](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/csv.py#L77-L85) · [All changed declarations](bench/receipts/python-export-release.json)

Reproduce with Python 3.12 and a CPython clone containing both tags.

```sh
python bench/survey-python-exports.py /path/to/cpython v3.12.10 --compare v3.13.0
```

In a synthetic consumer check, both module versions defined `v = 1`, and the export list changed from `["v"]` to `[]`. Groq GPT-OSS 120B predicted all four before/after pairs correctly. Python replay in fresh consumer namespaces confirmed them.

| Consumer expression | Before | After |
| --- | --- | --- |
| `from mod import *; result = v` | 1 | NameError |
| `from mod import v; result = v` | 1 | 1 |
| `import mod; result = mod.v` | 1 | 1 |
| `v = 7; from mod import *; result = v` | 1 | 7 |

The worker used two requests, 818 input tokens and 851 output tokens. Its receipt included source lines for three of the four consumers. The parent checked the fourth against the supplied fixture. This single trial tested correctness; it had no matched host-token baseline.

To measure the remaining review work, we resolved absolute and package-relative star imports in the 695 target-release library files. Of the 25 modules with changed literal export sets, six had a direct star-import consumer in that corpus. Seven import statements across five files remained for inspection. We checked every location against the tagged source. Two sites in asyncio are mutually exclusive platform branches. These counts describe static import sites; they do not establish a runtime failure or cover third-party consumers. A local scan sufficed to locate all seven. [Pinned asyncio branches](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/asyncio/__init__.py#L42-L47) · [Module, file and line for every site](bench/receipts/python-export-release.json)

### Tracing a Python deprecation warning to its caller

A warning shown against application code can originate inside a dependency. If the warning appears to point to the wrong caller, capture its filename and line and compare them with the call chain in the installed dependency version. Search locally for the warning text first. If it leads to wrappers spread across several files, give the worker the emission site, the wrapper calls, and any code computing `stacklevel` or `skip_file_prefixes`. Ask it to identify the emitter and the reported caller separately. Verify with a narrow reproduction that captures the warning category, filename and line.

We parsed the 695 library Python files in CPython v3.13.0 outside directories named test or tests. The AST search counted 71 calls spelled `warnings.warn` with the bare name `DeprecationWarning` as their positional or keyword category. Calls through aliases or helpers are outside that count. Of these, 54 used literal stack level 2, nine used 3, one each used 1, 4 and 5, three used an expression and two omitted the level. One call also supplied filename prefixes to skip. In asyncio the code walks frames to choose the first caller outside asyncio. [Pinned asyncio source](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/asyncio/events.py#L702-L712)

In a synthetic call chain, a Groq GPT-OSS 120B worker predicted the reported lines for stack levels 1, 2 and 3. The receipt cited the emission at line 3 and the two wrapper calls at lines 5 and 7. Replaying the same script with Python confirmed all three lines. The worker used 820 input and 747 output tokens. This measures caller attribution on one fixed chain. Host savings were unmeasured.


In a follow-up, the emitter and its wrapper lived under `/demo/pkg/`, and a sibling plugin lived under `/demo/pkg_extra/`. Python 3.12.14 reported the plugin call site for the prefix `/demo/pkg/`. Dropping the trailing slash also skipped the plugin frame and moved the reported location to the application. CPython's date parser uses this parameter with a directory-name prefix. [Date parser source](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/Lib/_strptime.py#L270-L277) · [Run the two-case replay](bench/replay-warning-prefixes.py)

Groq GPT-OSS 120B predicted both filename and line pairs correctly (4,765 input and 1,168 output tokens). Its final explanation incorrectly described the reported caller as the emitter, and its receipt quoted only the emitter's function declaration. We marked the answer incorrect overall. For similar investigations, ask for the emission line and the reported call site separately and verify the exact filename prefix against the runtime record.

#### Does the deprecated callback actually run?

In CPython 3.12.0, supplying a non-None onerror to shutil.rmtree emits a warning before callback selection. Run `python bench/replay-rmtree-callbacks.py Python-3.12.0.tar.xz` with Python 3.12 and the [pinned source archive](https://www.python.org/ftp/python/3.12.0/Python-3.12.0.tar.xz). The replay runs all eight combinations of legacy handler, modern handler and ignore_errors on a never-created temporary path. Four combinations emitted a warning. Only one selected the legacy handler. With both handlers present and errors enabled, the modern handler received the exception instance. The legacy handler received an exception tuple when selected. On the Windows replay each selected user callback ran twice, so the test checks handler identity and payload without assuming one invocation per operation. [CPython source](https://github.com/python/cpython/blob/v3.12.0/Lib/shutil.py#L712-L748)

Gemini 3.5 Flash Lite read a 37-row excerpt. It explained the warning condition, precedence, payload change and uncertainty about invocation counts. It cited excerpt offsets despite the request for printed source coordinates, and one cited range ended at row 47. We rejected the answer under the citation requirement. The worker reported 1,215 input and 508 output tokens. Host-token savings were not measured.

We repeated the same question with the same model and the GitHub Python source link anchored at lines 712–748. The worker used read_file and cited original source coordinates for the warning (725–727), handler selection (722 and 730–735) and payload (716–718 and 744–748). Those locations agree with the source. Its receipt attached only line 722 automatically, so the parent checked the other cited ranges directly. This run used 1,630 input and 398 output tokens. One run per input form cannot establish a general accuracy advantage.

### Which slow test delayed a parallel CI run?

In one Windows run of `npm test` at Minions commit `67e2a68`, all 266 timed rows passed. Their durations added up to 77.818 seconds and the runner reported 41.674 seconds elapsed. The longest row was the hanging-provider time-budget test at 6.036 seconds. A local sort identified it directly. To estimate how much shortening it would save on the build, collect per-job start and finish times, dependencies, and any changes to scheduling.

We gave a free worker two schedules with independent tests, fixed start times and identical duration summaries. A took eight seconds, B took six, and both suites finished at ten. In run X, A occupied seconds 0–8 and B occupied 4–10. In run Y, A occupied 2–10 and B occupied 0–6. Cutting two seconds from A saves zero seconds in X and two seconds in Y. These follow directly from the maximum finish time in each schedule.

Groq GPT-OSS 120B gave both numerical answers and correctly said the summary alone was insufficient (795 input and 805 output tokens). It also said A finished first in the modified run Y, although A finished at eight and B at six. Its receipt included no source excerpts. We marked the answer incorrect overall. For complex schedules, a worker can trace dependencies from the supplied timeline. Have the parent verify finish order and recompute the proposed elapsed-time change. Host-token savings were unmeasured.

### Which CI prerequisites can hold up a release check?

Across the 19 workflow files in CPython v3.13.0, a local YAML scan counted 38 job definitions and 30 direct dependency edges declared with `needs`. Only one job named multiple prerequisites. Its `all-required-green` check listed 14 jobs, including `cifuzz`. The check explicitly allowed `cifuzz` to fail. A permitted failure still appears in the prerequisite list. Matrix expansions, reusable-workflow internals, runtime conditions and timings are outside these counts. [Gate and failure policy](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/build.yml#L539-L570)

**How many Windows configurations does one job represent?** The replay returns each job's declared matrix alongside its workflow path. At the first CPython revision, 10 of 38 job definitions declare a matrix. The single `build_windows` caller pairs three architectures (Win32, x64 and arm64) with two free-threading settings, giving six configured combinations. A job-level condition checks the upstream `run_tests` output before calling the reusable workflow. To answer how many actually ran in a particular CI run, inspect that run's job records. At the second pinned revision, 14 of 51 definitions declare matrices, including include-only lists and a job with both includes and exclusions. The replay preserves these declarations for inspection. [Windows caller and condition](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/build.yml#L154-L172)

For a single caller, run `python bench/survey-workflow-needs.py REPO REV --job .github/workflows/build.yml build_windows` (use `build-windows` at the newer revision). The result includes the pinned commit, exact job, direct prerequisites, job condition, strategy and reusable workflow target. In the Windows replay, this returned 491 bytes versus 9,399 for the complete older survey and 812 versus 13,738 for the newer one, including line endings. Both selected matrices matched the corresponding full-survey entries. These are CLI output sizes; the comparison does not measure host token usage.

To compare against reading the relevant workflow file directly, run the same survey with `--compare-job-reads`. Across all 38 older job lookups, the selected fields used 13,596 UTF-8 bytes (pretty JSON with LF endings) versus 407,088 bytes for whole workflow files. Across all 51 newer jobs, the figures were 19,702 and 591,158. Each lookup was smaller and matched the fields parsed from its pinned Git blob. The denominator counts one whole-file read per independent job question. A host answering multiple questions from a cached file or reading only the relevant lines has a different baseline. The check evaluates retrieval of declared fields; it does not evaluate explanations or actual run outcomes.

A closer baseline reads only the YAML block for the named job. The replay locates each block from parser offsets, slices the original UTF-8 source, and verifies that parsing the slice recovers the entire original job definition. These blocks total 54,438 bytes for the older revision and 72,623 for the newer revision. The lookup output was shorter for 34/38 and 43/51 jobs respectively, longer for the other 12, with no ties. Across both revisions the selected fields used 33,298 bytes versus 127,061 for complete job blocks. When the question concerns commands inside a step, the raw job block also contains evidence that the selected fields omit. This baseline assumes the job has already been located.

In a synthetic evidence check, a caller declared three architectures and two debug settings, no matrix exceptions, a condition on the plan job's output, and a reusable workflow target. The only run record supplied said the plan succeeded. Asked for the configured count, executed count and executed build command, Gemini 3.5 Flash Lite returned six configured combinations and identified both execution answers as unknown. The receipt quoted the matrix and the plan status from the supplied input. We accepted the answer after checking both rows. The worker read the capture in two requests (649 input and 219 output tokens). One successful interpretation gives no comparative cost or reliability estimate.

Groq GPT-OSS 120B correctly counted 14 prerequisites, identified the failure allowance and concluded that the workflow fragment could not establish which job finished last. It used 1,016 input and 571 output tokens. The parent checked the declared edges with the parser and the allowance in the original source because the worker's receipt lacked source excerpts. For a real delayed run, narrow the graph locally, then give a worker the gate policy and the timestamps and outcomes for the named run and attempt. This trial measured interpretation of the policy. It had no matched host-token baseline.

A second trial started the MCP server directly from release-branch commit `31e9202` and supplied the same 32 lines. Groq GPT-OSS 120B again answered all three questions correctly (1,202 input and 517 output tokens). This receipt quoted capture line 6, the first prerequisite, and line 30, the allowed-failure entry. Its answer cited the full range 6–19. Verifying the count still required checking the range. The earlier host trial did not record its server revision, so the difference cannot be attributed to a particular change.

Reproduce with Python, PyYAML 6.0.2 and a CPython checkout containing the release tag. Run `python bench/survey-workflow-needs.py PATH_TO_CPYTHON v3.13.0`. [Survey script](bench/survey-workflow-needs.py)

In one matched Claude Code Sonnet 5.5 pair, both hosts answered the three gate questions correctly using the same 32-line excerpt as a local file. Direct ran first and used one Read (12,910 host tokens, 6.362 s). The delegated parent called Groq GPT-OSS 120B and then Read (14,087 host tokens, 9.810 s), plus 1,347 worker input and 737 worker output tokens. Delegation used 1,177 more host tokens (9.1%) on this pair. Totals include ordinary input, cache creation, cache reads and output; the arms had different cache usage. These figures do not establish billing or a general effect. The delegated answer also described the final line as 33; the supplied excerpt contains 32 source lines. Two preliminary host authentication failures produced zero tokens and were excluded. [Both completed trials, calls, answers and usage](bench/receipts/ci-gate-host-pair.json)

In the reverse-order repeat, the parent attempted delegation first. The pinned Groq route was unavailable after one HTTP attempt, with no reported worker token usage. The parent recovered by reading the file. Both hosts answered all three questions correctly. Attempt plus recovery used 13,889 host tokens and 6.599 seconds. Direct Read used 12,804 tokens and 5.771 seconds. The 1,085 extra host tokens measure recovery overhead in this pair. Only the original pair had a completed worker answer, so the repeat cannot isolate order effects on successful delegation. [Reverse-order receipts and answers](bench/receipts/ci-gate-host-reverse.json)

### Which artifact belongs to a reusable CI workflow invocation?

The same CPython v3.13.0 survey resolved nine local reusable-workflow calls to eight distinct files. The `check-docs` caller points to a workflow with three job definitions: `build_doc`, `build_doc_oldest_supported_sphinx` and `doctest`. Two sanitizer callers point to the same target workflow and pass different log artifact names. Grouping logs solely by the reusable workflow filename would merge these two configurations. Keep the caller job ID and its inputs when assigning a worker to investigate an artifact. Check the run and attempt records to establish which artifact was produced. [Documentation jobs](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/reusable-docs.yml) · [Sanitizer callers and inputs](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/build.yml#L477-L497)

Given the 21 public caller lines, Groq GPT-OSS 120B mapped both artifact names correctly, identified the free-threading caller's `--disable-gil` option, and recognized that the conditional declarations do not prove execution. We checked its cited lines against the pinned file. The worker used 1,003 input and 436 output tokens. The survey reports immediate target job definitions without expanding matrices or predicting runtime artifacts. Host savings were unmeasured.

### Why can a successful CI job have no sanitizer log artifact?

The survey found four job steps that directly invoke `actions/upload-artifact@v4` across the 19 workflows. Two specify `always()`; the other two have failure-related conditions. Only the sanitizer uploader sets `if-no-files-found` explicitly. Its artifact name comes from the caller, its path is `tsan_log.*`, and its empty-input policy is `ignore`. The v4 action treats an empty match under that policy as successful without a warning. A successful step therefore leaves open whether any matching file existed. [Pinned producer step](https://github.com/python/cpython/blob/60403a5409ff2c3f3b07dd2ca91a7a3e096839c7/.github/workflows/reusable-tsan.yml#L67-L76) · [Uploader input semantics](https://github.com/actions/upload-artifact/blob/v4/action.yml#L10-L17)

For a missing artifact, check the caller's resolved name, the producer's file pattern and the empty-input policy locally. For a specific run, use the upload step's log or artifact ID and the run's artifact inventory to distinguish a skipped step, an empty match and a completed upload. The replay's `uploadSteps` rows preserve omitted inputs as null. They describe declared direct uses only. No historical upload outcome or host-token saving was measured. [Survey script](bench/survey-workflow-needs.py)

A live inventory check found an example in [CPython run 46703909179](https://github.com/python/cpython/actions/runs/46703909179), attempt 1. Five sanitizer jobs succeeded among 50 jobs. The free-threading TSan job's step 18, **Archive logs**, succeeded. The complete run inventory returned four artifacts: three named sanitizer archives (ASan, MSan and UBSan) and a documentation artifact. Neither TSan artifact appeared. At this run's commit the uploader matched `san_log.*` and explicitly ignored empty matches. That policy is consistent with the observation. Establishing whether any file actually matched would require the upload log or equivalent evidence. The API inventory is a point-in-time observation and can change with deletion or expiry. [Job and step](https://github.com/python/cpython/actions/runs/46703909179/job/142844878305) · [Producer at the run commit](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/.github/workflows/reusable-san.yml#L164-L175) · [Recorded job and artifact IDs](bench/receipts/cpython-sanitizer-artifacts.json)

Replaying at the actual run commit also exposed a survey bug. All 13 repository workflow references there used `$/.github/workflows/`; the original scanner recognized only `./.github/workflows/` and reported zero. The revised scan resolved all 13 target files across 23 workflow files and 51 declared jobs. We checked the caller and target paths independently against Git's text search. For example, `build-san` in the caller points to the file defining `build-san-reusable`. Replaying v3.13.0 still found nine calls to eight distinct files. These are source declarations and counts from the two pinned trees. [Newer caller](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/.github/workflows/build.yml#L517) · [Survey replay](bench/survey-workflow-needs.py)

For that run, the complete jobs and artifact API response bodies measured 152,110 and 2,777 bytes respectively. Selecting the run identity, job count, five sanitizer jobs and their archive step outcomes, plus the complete four-entry artifact inventory produced 1,238 bytes of compact UTF-8 JSON. The replay verified the selected records against the saved snapshot by ID. This is a measured reduction in evidence size for this question. It does not measure parent tokens or explain the absence of a file. To reproduce, save the [attempt jobs](https://api.github.com/repos/python/cpython/actions/runs/46703909179/attempts/1/jobs?per_page=100) and [run artifacts](https://api.github.com/repos/python/cpython/actions/runs/46703909179/artifacts?per_page=100) responses, then run `python bench/measure-sanitizer-inventory.py jobs.json artifacts.json`. A changed inventory fails the snapshot comparison. [Replay](bench/measure-sanitizer-inventory.py)

#### Host comparison on the compact inventory

Two fresh Claude Code Sonnet 5.5 sessions received the same 1,238-byte single-line JSON file. Both named the correct job ID, archive-step outcome, three sanitizer families and all three artifact IDs. Both recognized that the cause of the absent TSan artifact remained unknown. The direct parent read the file once (13,144 host tokens, 6.406 seconds). The delegated parent went first, received a completed answer from NVIDIA Poolside Laguna XS 2.1 (2,626 input and 642 output worker tokens), then read the file to verify it (14,734 host tokens, 16.197 seconds). Direct used 1,590 fewer host tokens in this pair. The comparison begins after local evidence selection; it measures neither the host cost of processing the original responses nor dollar savings.

Both answers also made an unsupported ancillary suggestion. The delegated parent proposed that the archive step might have been skipped despite its recorded success. The direct parent used the surviving artifacts' expiry flags to discount expiry of an absent artifact. The inventory supports neither inference. [Question, calls, final answers and token counts](bench/receipts/compact-inventory-host-pair.json)

#### Host comparison starting from the full inventories

Both fresh Claude Code Sonnet 5.5 sessions had the same two public API responses (154,887 bytes) and a prepared local extraction command. The direct parent used one shell call, 14,835 host tokens and 7.292 seconds. The delegated parent attempted Minions first with automatic free routing and native fallback disabled. Six route attempts ended without a worker answer. The parent recovered locally; its trial recorded three shell calls, one permission denial, 39,199 host tokens and 179.019 seconds. The attempts reported 95,010 worker tokens in aggregate, with incomplete accounting on three routes. Both final answers gave the correct job ID, archive-step outcome and three sanitizer artifact IDs, and recognized the unresolved cause.

The query selected the archive step by name but printed only its number and conclusion. The direct answer flagged the missing label. Include the selected step name in extraction output when a reviewer must verify that association. This single pair measures automatic failover and parent recovery against a prepared query; it supplies no successful full-inventory worker result or estimate for writing the query from scratch. [Input hashes, exact query, prompts, answers and attempts](bench/receipts/raw-inventory-host-pair.json)

A subsequent live MCP call supplied the same two input files, verified by SHA-256, with `maxRouteAttempts: 1` and `nativeFallback: false`. Routing selected NVIDIA Poolside Laguna XS 2.1. The worker made eight requests and returned a worker error. Minions returned `unavailable` with reason `route_attempt_limit` after 8.797 seconds including server startup. No second route started. The one attempt reported 48,835 input and 310 output tokens. A route cap therefore bounds failover while a single worker can still consume substantial quota across its tool calls. This direct MCP trial did not run a parent session or measure host-token savings. [Call arguments and route usage](bench/receipts/raw-inventory-route-cap.json)

We repeated the same public-input task on Laguna with an explicit JSON lookup plan. The brief named the arrays, the exact job and step names, the required scalar fields, and asked for batched reads. The worker used `find_json_records` once, `read_json_value` three times and `read_file` three times. Eight requests later it returned a worker error and no answer (44,472 input and 408 output tokens, 9.703 seconds including server startup). Specifying the lookup tools was insufficient on this trial. The receipt records the tool names; it does not establish which arguments caused the failure. [Exact brief and tool sequence](bench/receipts/raw-inventory-json-brief.json)

The worker system instructions previously recommended structured lookup first for a single JSON file but selected the generic large-file instructions for this two-file assignment. After extending the JSON guidance to multiple JSON files, we repeated the exact pinned Laguna request. The worker began with `find_json_records`, made no successful `read_file` calls, and reported three `unknown_json_field` failures. It returned no answer after eight requests (11,266 input tokens, 382 output tokens, 8.047 seconds including server startup). This repeat used fewer input tokens than the preceding brief but still failed the task. One trial per prompt does not establish a general usage improvement.

A separate synthetic recovery trial isolated the missing-field case. The file contained `{"step":{"conclusion":"success"}}`; the worker was asked to check the consumer's expected pointer `/step/outcome` first. The tool error suggested inspecting the nearest known parent and listing object keys. NVIDIA Nemotron 3 Ultra completed the task with one recorded unknown-field failure and two successful JSON reads. Its receipt verified `/step/conclusion` with the scalar `"success"`. The trial used four requests, 6,384 input tokens and 373 output tokens. It verifies recovery on this small fixture; performance on the full inventory remains unresolved.

At commit `da40b13`, we replayed the original Laguna inventory assignment with identical arguments and input hashes. All seven recorded tool calls succeeded (two record searches and five field reads). The receipt recorded no unknown-field failures, so this run did not exercise the recovery hint. The worker still ended without an answer after eight model requests, using 10,992 input and 443 output tokens in 8.312 seconds. Successful field lookups alone did not deliver the requested investigation. The generic worker error leaves its precise cause unknown. [Repeat receipt](bench/receipts/raw-inventory-field-recovery.json)

A diagnostic repeat distinguished two previously generic worker failures: exhausting the round budget with structured tool calls and returning tool-call markup as answer text. With the same pinned Laguna assignment, the receipt reported `text_tool_call` after eight requests (11,530 input and 498 output tokens). This establishes the final failure mode for this repeat. Earlier trials with only `worker_error` cannot be reclassified from that result.

### Can a release editor deduplicate notes by issue number?

Across 120 version-named files in CPython's archived release notes, we counted 7,504 explicit GitHub issue headers and 6,796 distinct (release file, issue number) pairs. Within 401 pairs the issue occurred more than once. Keeping only the first header per pair would discard 708 occurrences. This count identifies candidates for review; it does not establish that every repeated header describes a distinct change. The scan excludes legacy issue-tracker fields and unreleased fragments. [Survey replay](bench/survey-release-note-issues.py)

We also compared the entry text within each pair, excluding metadata and outer blank lines while preserving line wrapping. Of the 708 occurrences a first-per-issue rule would discard, 707 contribute a distinct text and one repeats an identical body. The identical entries are for issue 137400 in [3.15.0a1](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/Misc/NEWS.d/3.15.0a1.rst#L4725-L4756). For a release-note audit, group by issue and pass each distinct text with its source line to the reviewer. Text differences alone do not establish separate user-facing changes. This corpus survey measures neither worker accuracy nor token savings.

For issue 110722 in the 3.13.0a2 notes, one entry introduces an early-import option limited to debug builds. Another records improved precision and speed when collecting standard-library line coverage during regression tests. Both facts belong in a release summary. A Groq GPT-OSS 120B worker identified both distinctions but returned capture line numbers despite being asked for original release-file lines. We marked the answer incorrect on the citation requirement. It used four requests, 2,864 input and 557 output tokens. Group candidates locally, preserve section and source coordinates, and verify each deletion before merging notes. Host savings were unmeasured. [Core entry](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/Misc/NEWS.d/3.13.0a2.rst#L400-L406) · [Test entry](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/Misc/NEWS.d/3.13.0a2.rst#L1143-L1148)

A repeat used the two pinned GitHub line ranges directly. With the public links in the assignment's document list, Groq GPT-OSS 120B returned no answer after two requests and no successful tool calls (1,411 input and 225 output tokens). A second trial repeated both URLs in the task and requested one `read_file` call per exact URL, including its fragment. The worker then identified both facts and cited lines 1147–1148 for the coverage change and line 406 for the debug-build prerequisite. All three receipt excerpts matched the pinned file verbatim. The successful trial used three requests, 3,024 input tokens and 739 output tokens. These trials demonstrate a verified citation path for disjoint excerpts in one public file; they do not measure how reliably the prompt will work on other files.

### Reviewing platform availability in API documentation

A platform inventory that keeps only matching directive lines can lose qualifications. At CPython commit `67e412ff`, a scan of 330 reStructuredText files under `Doc/library` found 436 single-line availability declarations. For 46, the next nonblank line was more deeply indented. This is a source-text count of candidates for context review. The indented material can also be a reference or an explanation. [Replay the survey](bench/survey-platform-availability.py) with a CPython checkout path and the pinned commit.

For example, the socket documentation lists Linux 2.6.38 for AF_ALG and adds two lines later that some algorithm types require newer kernels. Search locally for a known symbol and include the indented passage. For a broader compatibility review, retain file and line coordinates when collecting declarations and ask for evidence for each claimed restriction. [Pinned socket documentation](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/Doc/library/socket.rst#L185-L200)

In a single live check, a Minions worker received lines 185–214 and correctly cited original lines 198 and 200 for the minimum and its qualification. OpenCode route `sidekick-oc-deepseek` served two model requests on `opencode/deepseek-v4.1-flash-free` with 6,444 input and 220 output tokens, 9.6 seconds elapsed and zero reported worker cost. The parent verified both lines. This checks interpretation of one supplied excerpt. Parent token savings and corpus-wide accuracy were unmeasured.

### Can a passing unittest summary establish platform coverage?

At CPython commit `67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1`, the literal `.subTest(` appeared on 2,756 lines across 376 Python files under `Lib/test`. Reproduce the line inventory with `git grep -n -F '.subTest(' 67e412ff -- ':(glob)Lib/test/**/*.py'` and use `-l` for the file inventory. These counts measure source occurrences. One such line in the base64 suite sits inside nested loops over inputs and decoding functions. [Example in CPython](https://github.com/python/cpython/blob/67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1/Lib/test/test_base64.py#L408-L417)

On Python 3.12.14, one method iterated over zero, one or twelve passing cases. All three runs produced the same standard result fields: one test run, zero failures, errors and skips, and success. Another run visited five cases and recorded two failures and two skips against one method. The number of cases visited was observable only because the fixture recorded it. [Run the comparison fixture](bench/replay-unittest-subtests.py)

We supplied the successful summary and the loop description to a Groq GPT-OSS 120B worker. It correctly returned an unknown exact count and cited the test count, but claimed that at least one platform case had run. The empty iteration disproves that lower bound. The parent marked the answer incorrect. Route `groq` made two requests using 758 input and 321 output tokens in 1.4 seconds. Before reporting coverage, obtain case-level observations or instrument the loop. A worker can explain a recorded exception after the parent establishes which cases ran. This trial did not measure host-token savings.

The replay also attaches a result collector to the flat matrix. It records each subtest ID and outcome via `addSubTest` (pass, failure or error) or `addSkip` (skipped). The recorded outcomes matched the input sequence and the number of IDs matched an independent loop counter, including the empty loop. These checks apply to this fixture; nested subtests and whole-method skips need their own attribution rules.

On a follow-up we supplied the empty-loop counterexample to the same Groq worker. It revised the lower bound to zero, kept the exact count unknown and identified a loop counter or complete case-level observations as sufficient evidence. The parent checked its citations to the original summary and accepted the correction. This prompted follow-up used two requests, 1,283 input tokens and 695 output tokens in 2.1 seconds. It measures recovery after the parent provided evidence.

### Which configured options does the Git push receiver see?

A final scalar value can hide a release configuration change. In two isolated local pushes, the synthetic global config contained `channel=stable` and `review=required`. Both repository configs ended with `team=release`. In run B an empty repository entry preceded that last value. Both scalar queries returned `team=release`. A receiving hook recorded all three options in A and only `team=release` in B. The difference follows the reset rule for this particular multivalued key. Preserve ordered entries, including blank values, when preparing a configuration question. [Pinned Git documentation](https://github.com/git/git/blob/fbe8d3079d4a96aeb4e4529cc93cc0043b759a05/Documentation/config/push.txt#L83-L92) · [Local sender and receiver replay](bench/replay-git-push-options.py)

A Cerebras GPT-OSS 120B worker received the ordered synthetic settings and the upstream passage, predicted both receiver sequences and identified the reset line. The parent checked the predictions against the receiving hook. The serving route used 2,681 input and 1,138 output tokens across four requests. An earlier Groq attempt used 1,161 input and 236 output tokens before failing its tool calls. UnoRouter required consent and reported incomplete usage. Total worker usage and host savings remain unknown.

We repeated each configuration with two explicit command-line options, `--push-option=pipeline=nightly --push-option=review=manual`. For both configurations the receiver recorded exactly those two strings in that order. Without the command-line options the receiver recorded the original three-value and one-value results. The four-run replay starts a fresh receiving-hook observation for each push. This extension used local Git and no model calls.

### Did a release change executable permissions or file contents?

Across CPython snapshots `0cc81280367df838c4b199f8f0378837165071c2` and `67e412ff7bf1098dcf23bdf4c55ffb7ebd3759a1`, 4,081 blob paths existed at both endpoints. Twenty-seven changed between modes 100644 and 100755. All 27 also had different blob IDs. This comparison joins exact path names and measures endpoint differences; it does not attribute individual intervening commits. Run `python bench/survey-git-executable-modes.py CHECKOUT BEFORE AFTER` to obtain the counts and each affected path's two modes and blob IDs. Added paths, removed paths and transitions involving a symlink are outside the executable-mode count. [Replay the tree comparison](bench/survey-git-executable-modes.py)

A release-size review needs different evidence. In Minions commit `13e4068`, four image paths showed identical dash pairs under `git diff --no-renames --numstat 13e4068^ 13e4068 -- assets`. Those columns count added and deleted lines where available. Run `git ls-tree -lr 13e4068^ -- assets` and repeat for `13e4068` to get the old and new blob sizes directly. The social preview grew from 57,296 to 404,835 bytes, a gain of 347,539. The newly added banner, crew and icon contributed 270,354, 178,716 and 36,857 bytes respectively. This ranks tracked file growth. Compressed package download size requires measuring the package artifact. [Release diff](https://github.com/seddik-degla-ai/minions/commit/13e4068fab704b7b72f75564d947db9fc246150a)

On a synthetic two-image numstat excerpt, Groq GPT-OSS-120B correctly withheld the ranking and treated a path absent on one side as zero bytes there. Its proposed procedure would work, but it missed the request for the smallest follow-up: it retrieved blob IDs and then requested each size individually. Long tree listings provide all the required sizes in two calls. We scored the answer incorrect on that requirement. The worker used two requests, 818 input tokens and 636 output tokens. [Synthetic task and answer](bench/receipts/git-binary-growth.json)

A historical CPython commit isolated the other case. All four modified libffi paths changed from 100644 to 100755, with identical old and new blob IDs for each path. Each numstat row showed zero added and zero deleted lines. To replay, run `git diff --no-renames --raw --no-abbrev da94b9ebeb02bfe51c48a9a979284016548ffb34 fe5fff6305eb76f64d7cc4d666053e9e185dec60` in a CPython checkout containing those objects. Compare with `--numstat` for line counts or `--summary` for mode transitions. The tree records Git's executable bit; deployment permissions require evidence from the deployment. [Historical commit](https://github.com/python/cpython/commit/fe5fff6305eb76f64d7cc4d666053e9e185dec60)

Given only the four numstat rows, a Groq GPT-OSS 120B worker correctly withheld the direction and proposed a path-scoped `git diff --summary`. It incorrectly called the counts bytes. The parent marked the answer incorrect for the unit error. The worker used 817 input and 586 output tokens over two requests. When the repository is available, retrieve the mode and blob IDs locally before delegating any explanation of the release impact. Host savings were unmeasured.

### Which installed distribution records a Python import?

In an isolated Python 3.12 environment requested with `google-auth==2.38.0` and `google-api-core==2.24.1`, installed metadata mapped the top-level name `google` to four distributions. The exact file records identified `google-auth` for `google/auth/__init__.py`, `google-api-core` for `google/api_core/__init__.py`, and `protobuf` 5.29.6 for `google/protobuf/__init__.py`. None recorded `google/__init__.py`; all installed distributions supplied file lists. This answers which distributions recorded the paths in that environment. Runtime import resolution also depends on the active interpreter and its search path.

Run `uv run --isolated --no-project --python 3.12 --with google-auth==2.38.0 --with google-api-core==2.24.1 python bench/survey-python-import-owners.py google google/auth/__init__.py google/api_core/__init__.py google/protobuf/__init__.py google/__init__.py`. The replay reads metadata locally and reports any missing file lists. A Groq GPT-OSS 120B worker received three synthetic log lines transcribing the measured candidates and exact path records. It correctly named the distribution for `google.auth` and cited rows 1 and 2 to explain why the top-level list was insufficient. It used a typographic hyphen in the answer; use the literal identifier from metadata for commands. Two requests used 782 input and 481 output tokens. A direct metadata lookup already settles this attribution; host savings were unmeasured. [Replay](bench/survey-python-import-owners.py)

#### Which file did the Python application actually import?

Two fresh Python 3.12 processes used the same isolated installation and prepended the same temporary project directory to their search path. With the project empty, `google.auth.__file__` identified the file recorded by `google-auth` 2.38.0. After adding two empty files, `google/__init__.py` and `google/auth/__init__.py`, the second process loaded the project copy. The distribution name, version and recorded relative path were identical in both runs. The check used filesystem identity to distinguish the copies. It applies to this ordinary file-backed module; other loaders can have different origin information.

Run `uv run --isolated --no-project --python 3.12 --with google-auth==2.38.0 --with google-api-core==2.24.1 python bench/replay-python-import-shadow.py`. The replay creates its own temporary project and reports whether each loaded file matches the installed record. It uses zero worker calls. [Runtime import comparison](bench/replay-python-import-shadow.py)

### Which Python dependency requirements apply to this environment?

The installed metadata for jsonschema 4.25.1 contained 21 `Requires-Dist` rows. Evaluating their markers with packaging 24.2 on Python 3.12 yielded four distinct direct dependency names for the base package, twelve with the `format` extra and thirteen with `format-nongpl`. Both extras declared webcolors, but their lower bounds differed: 1.11 and 24.6.0 respectively. Dropping the marker or merging solely by normalized name loses that difference.

A second example isolated the interpreter marker. Referencing 0.37.0 declared `typing-extensions>=4.4.0` when `python_version < "3.13"`. In the replay the requirement was active for a 3.12.0 target and inactive for 3.13.0. Both evaluations ran in one interpreter with explicit target marker values. This measures declared direct requirements; it does not identify which packages a resolver installed or why they are present.

Run `uv run --isolated --no-project --python 3.12 --with jsonschema==4.25.1 --with packaging==24.2 python bench/survey-python-requirement-markers.py jsonschema --extra format`. Omit the extra for the base case, or supply `--extra format-nongpl`. To replay the interpreter case, include `--with referencing==0.37.0` and pass `referencing --python-version 3.13.0` to the script. The output retains every original requirement, its evaluated status and the marker environment. These local comparisons used zero worker calls. [Requirement marker replay](bench/survey-python-requirement-markers.py)

With both extras selected, the replay found 14 distinct active dependency names and retained both webcolors constraints. Each requirement row reports the extra values for which its marker evaluated true. Repeat `--extra format --extra format-nongpl` to inspect the combined profile. In a separate Python 3.12 resolver check, `uv pip compile` accepted a requirements file containing `jsonschema[format]==4.25.1` and `webcolors==1.13`. Changing the first line to `jsonschema[format,format-nongpl]==4.25.1` made the same pin unsatisfiable: the second extra requires webcolors 24.6.0 or newer. When explaining a resolver failure, retain the requirement rows and the extras that activate them.

### Which distribution supplied a shared console command?

Both `python-dotenv==1.0.1` and `dotenv-cli==3.4.1` advertised a `dotenv` console script. Their entry points were `dotenv.__main__:cli` and `dotenv_cli.cli:main` respectively. In two fresh Windows Python 3.12 virtual environments we installed the distributions one at a time in opposite orders. Both distributions recorded the same launcher path in each environment. Only the second installation's recorded SHA-256 matched the current launcher. Reading the embedded Python wrapper independently confirmed the corresponding import in both cases. We did not execute either launcher.

For a replay, create an empty virtual environment, use `uv pip install --python VENV_PYTHON` separately for each pinned distribution, and run `VENV_PYTHON bench/survey-console-launcher.py dotenv VENV_LAUNCHER`. On Windows select the environment's `Scripts/dotenv.exe`. Repeat in a new environment with the installation order reversed. The survey compares records resolving to the selected file. An empty record list gives no digest attribution. In a separate `uv run --isolated` trial, the temporary environment's launcher and the cached distribution records resolved to different files. Identify the launcher actually used by the application before interpreting its metadata. This local inventory used zero worker calls. [Launcher record comparison](bench/survey-console-launcher.py)

In a separate Windows check, the installed launcher, its uppercase pathname and a differently named hard link all identified the same file. The survey found both distribution records through each spelling and the same single matching digest. A separate copy with identical bytes produced the same SHA-256 but had no matching file record at its selected location. The comparison uses filesystem identity to locate a record and its recorded digest to check the bytes.

### Does a TAP “not ok” result fail the job?

Run `python bench/replay-tap-todo.py` for a controlled pair of Node.js TAP reports. On Node 24.19.0 each had 1,001 tests, 6,028 lines and exactly one top-level `not ok` result. With the TODO option, the throwing test printed `not ok 1001 - intermittent example # TODO`, the runner counted zero failures and exited 0. Removing that option yielded one failure and exit 1. The number 1001 identifies the test point. Inspect the directive, final runner counts and process exit status together. This replay covers top-level tests in a single file. [TAP replay](bench/replay-tap-todo.py)

Given only the two locally extracted result lines with exit codes and failure counts, Cerebras GPT-OSS 120B identified the failed run but called 1001 a failure count and missed the TODO directive. The parent marked the explanation incorrect. The served attempt used 446 input and 353 output tokens after Groq returned HTTP 429. For this triage question the local extraction answers it directly. No parent-token comparison was measured.

### Can searching for failing TAP lines miss a malformed report?

Across 30 static reports from the pinned Perl Test::Harness parser fixtures, the presence of a top-level `not ok` line disagreed with the parser’s `has_problems` result in 11 cases. Eight reports triggered a parser problem despite having no such line. Three contained the line yet parsed cleanly. For example, `version_late` puts the version declaration after the plan, while `with_comments` declares TODO tests in its plan and emits two unsuccessful test points. A reviewer can miss those directives by reading only the result lines. [Upstream fixtures at the surveyed revision](https://github.com/Perl-Toolchain-Gang/Test-Harness/tree/5203e1c023e18396a600a49e800d7f7d041f18e9/t/sample-tests)

The [offline survey](bench/survey-tap-fixtures.py) extracts single literal print statements from 58 tracked fixture files, feeds each eligible body to the pinned parser, and lists disagreements. It does not execute fixture scripts. Use the parser to locate report problems and check the runner exit code separately for the actual job outcome. These deliberately difficult fixtures measure the limits of a search rule. They do not estimate how often that rule fails in CI or measure delegation savings.

### Will the same npm command spelling still dispatch after an upgrade?

We called the name resolvers shipped in npm 8.19.4 and 11.0.0 on Node 24.19.0. Their combined command and alias lists contained 126 distinct explicit spellings. Including every nonempty leading substring yielded 419 spellings. Of those, 332 resolved to the same command, 11 gained a target, 14 lost one, two changed targets and 60 resolved in neither release.

Both `login` and its prefix `logi` resolved to `adduser` in the older dispatcher and to `login` in the newer one. The explicit spellings `bin`, `birthday`, `hook` and `set-script` lost their targets, while `sbom` gained one. For migration review, collect actual spellings from project scripts and check them through both resolvers before asking a worker to explain affected calls. Dispatch establishes which handler a spelling selects. Verifying flags, exit codes or effects requires a separate invocation. This replay executed no commands through either dispatcher and measured no token savings.

Run the [offline comparison](bench/compare-npm-dispatch.py) with the [8.19.4 archive](https://registry.npmjs.org/npm/-/npm-8.19.4.tgz) and [11.0.0 archive](https://registry.npmjs.org/npm/-/npm-11.0.0.tgz), in that order. It verifies both digests before loading the dispatchers.

#### Does a replacement for local npm bin work from a nested directory?

Add `--local-bin` to the [dispatcher replay](bench/compare-npm-dispatch.py) to run the archived CLIs offline. In an empty project on Windows, npm 8.19.4 printed the project's local binary directory and exited 0; npm 11.0.0 reported an unknown command and exited 1. Appending `node_modules/.bin` to npm 11's successful `npm prefix` output reproduced the old path from the project root and from `src/widgets`. From inside a nested package with its own manifest, both selected the nested package. The parent declared no workspaces.

None of the three reported binary directories existed. For migration review, distinguish a script that prints the expected location from one that needs an installed executable there. This probe covers local path calculation on the tested platform. The separate global-mode probe below verifies a launcher under an isolated prefix.

Declaring the same child in the parent manifest's `workspaces` list changed the result. From the child's source directory, both commands selected the **parent** project. With `--workspace child` passed explicitly from the project root, both exited 1 with `ENOWORKSPACES` and empty standard output. A migration that consumes the prefix must check its exit status before appending a path. The replay checks both forms of workspace selection.


#### Where does a global npm executable actually launch?

With `--global-bin`, the [migration replay](bench/compare-npm-dispatch.py) packs a synthetic executable and installs it offline into a temporary global prefix with npm 11.0.0. On Windows with Node 24.19.0, npm 8.19.4's `bin -g` and npm 11's `prefix -g` printed the same directory. On Ubuntu 24.04 under WSL with Node 22.14.0, the old binary directory was the prefix's `bin` subdirectory. Invoking the installed Windows command shim or Linux launcher by its exact path printed `minions-global-ok` in each run.

For migration review, preserve the target platform and local or global mode. Both old CLI runs warned that the temporary binary directory was outside PATH while still returning the directory and exiting successfully. Launching by exact path checked the installation; finding the command by name in a user's shell requires checking that shell's PATH separately.

### Does a generated npm asset prove that a consumer install hook ran?

Among 209 archived dependency manifests in npm 11.0.0, 32 declared a prepare script. Zero explicitly declared preinstall, install or postinstall. These counts describe the archived scripts fields. They establish neither historical execution nor the absence of implicit build steps. [Pinned inventory replay](bench/survey-npm-lock-locations.py)

A synthetic publisher generated `prepared.txt` during `npm pack` on npm 11.17.0. We verified the file inside the tarball before installing it offline into two fresh consumers. The ordinary install recorded only postinstall. The install with `--ignore-scripts` recorded no hook. Both consumers received the identical file. When reviewing an installation report, compare archive membership and stage-specific execution evidence before attributing an artifact to a hook. [Offline lifecycle replay](bench/replay-npm-lifecycle.py)

Given four rows describing the hook, tarball and consumer traces, Cerebras GPT-OSS 120B correctly identified the publisher as the source of the file and the ordinary consumer as the only one with a recorded hook. It used 486 input and 565 output tokens. No host comparison was measured.

#### Can an npm packaging preview change the files it is inspecting?

With npm 11.17.0, three independent copies of the synthetic publisher produced these results. Each command used `npm pack --dry-run --json`. All three left the archive count at zero.

| Publisher before preview | Scripts | Recorded events | Asset after preview | Listed for packing |
| --- | --- | --- | --- | --- |
| Clean | Enabled | prepare | Newly generated bytes | Yes |
| Clean | Ignored | None | Absent | No |
| Contains previous build | Ignored | None | Original bytes | Yes |

For a release review, choose the evidence that answers the question. A script-disabled preview inventories the current files. To see the output of a clean build with hooks enabled, use a fresh disposable publisher and record both the hook trace and the resulting inventory. A listed path can refer to an older build. The [offline replay](bench/replay-npm-lifecycle.py) checks file contents as well as list membership.

#### Do matching preview and release file lists establish identical package bytes?

On npm 11.17.0, a synthetic prepare hook wrote a five-byte build label into `prepared.txt`. A dry run and a real pack with the same label produced identical `files` rows and identical `integrity` values. Changing only the hook input from `alpha` to `bravo` for the next real pack left every file row identical to the preview, but changed the archive integrity. The replay independently computed SHA-512 over both real tarballs and checked the bytes of the generated member.

For release comparison, check the actual tarball against the expected integrity locally. If the digest differs, inspect individual members before attributing the difference to a build step. The changed hook input explains the difference in this controlled replay. An archive digest alone cannot identify the changed member. [Preview and release replay](bench/replay-npm-lifecycle.py)

#### How many changed files would an npm release inventory miss?

The npm 11.0.0 and 11.1.0 registry tarballs contained 2,368 and 2,373 regular files respectively. All 2,368 older paths remained, and five were added. Of the 212 shared paths whose uncompressed bytes changed, **89 kept the same size and mode**. A local comparison of path, size and mode would miss those 89 content changes. Generated documentation contributes multiple paths, so the count measures changed files rather than independent product changes.

One of those files, `docs/content/commands/npm-ls.md`, stayed at 7,147 bytes with mode 0644. The example version changed, as did the documented default depth without `--all`, from 1 to 0. To check the runtime implication, we created a temporary project depending on `mid`, which depended on a hoisted `leaf`, and ran each archived CLI on Windows. In both releases, `npm ls --json` showed only the direct dependency, as did `--depth=0`; `--depth=1` included the leaf. The documentation changed while default behavior on this fixture stayed the same.

For a migration review, hash archive members locally, then ask a worker about specific changed passages. Check proposed behavior changes with the affected command. Run the [member comparison](bench/compare-npm-archive-members.py) with the [11.0.0 archive](https://registry.npmjs.org/npm/-/npm-11.0.0.tgz) and [11.1.0 archive](https://registry.npmjs.org/npm/-/npm-11.1.0.tgz). It verifies both SHA-256 digests and lists the same-size, same-mode files with changed bytes. This pair measures neither other releases nor host-token savings.

#### Which generated documentation pages need a closer read?

In the same release pair, 84 shared HTML files under `docs/output/` changed. For 78 of them, replacing the version in the displayed label and the suffix in the main heading's ID reproduced the new file byte for byte. An independent line comparison confirmed that each of those 78 pages changed exactly those two lines. The remaining six pages covered deprecate, ls, npm, npm-json, package-json and config. The ls page stayed in the review set, alongside the source documentation change checked above.

For a content review, perform the two scoped replacements locally and compare the resulting digest with the new member. Send the remaining passages to a worker if their interpretation needs investigation. For a link-compatibility review, keep the heading-ID changes in scope since URLs can refer to those fragments. The [archive replay](bench/compare-npm-archive-members.py) reports the full set of residual paths. The 78-page reduction applies to this content comparison and measures neither model quality nor tokens.

#### Did removed HTML targets break the links the documentation itself emits?

The packaged npm 11.0.0 HTML contained 1,084 distinct (page, fragment) references from fragment-only links across 84 pages. Version 11.1.0 contained 1,092 across 85 pages. Every such reference had a target in its own release. Of 84 old targets absent at the same path in the new archive, zero were referenced by a fragment-only hyperlink on their original page. A saved URL naming one of the removed targets therefore lacks that anchor in the newer archived page. The inventory includes no observations of external bookmarks, cross-page references, redirects or deployed navigation.

A Cerebras GPT-OSS 120B worker received four aggregate rows. It reported the checked link counts correctly but used the absence of same-page references to qualify a claim about saved old URLs. The parent rejected that inference. The attempt used 517 input and 133 output tokens with one read. For release notes, report the removed-target count and the checked-reference count separately, and identify the traffic or referring-link evidence needed to estimate user impact. [Reproducible fragment inventory](bench/compare-npm-doc-fragments.py)

#### Does a valid outgoing link make a new documentation page discoverable?

The [archive link audit](bench/compare-npm-doc-fragments.py) also resolves relative links whose paths explicitly end in `.html`. Counting each distinct referring page, destination page and fragment once, npm 11.0.0 had 490 references and 11.1.0 had 491. All their destination pages and specified fragments existed in the respective archives. The only added link ran **from** the new `npm-undeprecate.html` page **to** `npm-deprecate.html`. No links in this set disappeared.

The number of pages without an incoming relative HTML link from another audited page rose from 11 to 12. The newly shipped page could send readers to the older page, but the archived link graph supplied no path in the opposite direction to the new page. For a documentation review, check inbound references separately from validating outgoing destinations. Search engines, external links, generated navigation on a deployed site and extensionless routes are outside this measurement.

#### Does a shipped command page establish CLI availability?

Every `npm-*.html` command page mapped to a canonical command in its own release: 63 of 63 in npm 11.0.0 and 64 of 64 in 11.1.0. In both releases, three canonical commands (`get`, `ll`, `set`) had no individually named page in that directory. A missing page therefore cannot by itself establish that the command is unavailable.

The newly shipped `npm-undeprecate.html` corresponds to a real dispatcher change. Running the archived CLIs offline with `undeprecate --usage` exited 1 with an unknown-command message on 11.0.0 and exited 0 with the command's usage on 11.1.0. This verifies command discovery and help rendering. It leaves registry permissions and the effects of an actual invocation untested. Add `--command-pages` to the [archive comparison](bench/compare-npm-archive-members.py) to repeat the checks.

## Finding supporting paragraphs across a research paper

When reviewing a paper, ask for a passage supporting each part of a finding. Methods and exclusions can appear in different sections. Qasper provides questions and human evidence annotations for this task. [Dasigi et al., NAACL 2021](https://aclanthology.org/2021.naacl-main.365/)

| Qasper v0.3 test split | Questions | All supporting paragraphs in the first three search results |
| --- | ---: | ---: |
| At least one answer annotation with evidence entirely in the paper body | 1,189 | 412 (34.7%) |
| Every eligible annotation required multiple paragraphs | 191 | 6 (3.1%) |

The split contains 1,451 questions over 416 papers. The [local replay](bench/survey-qasper.py) ranks body paragraphs by the summed inverse document frequency of distinct question words they contain. Ties follow source order. A question passes when the top three contain every distinct evidence paragraph from any one eligible annotation. This gives credit for alternative annotations and excludes questions with no exact body-text reference. A three-paragraph budget also limits coverage for long evidence sets.

For a host checking neighboring paragraphs through capture resources, the byte limit can determine how much context it receives. Render each of the 416 test papers as its own capture, keeping nonblank body paragraphs in source order and replacing each embedded CRLF, CR or LF with one space. For each of the 19,817 resulting lines, sum the UTF-8 text bytes of the target and up to three neighbors on each side, clipping at paper boundaries. With the MCP limit of 4,096 bytes, the largest fitting radius was three for 15,585 targets, two for 2,997, one for 1,131, and zero for 102. Two target paragraphs exceeded the limit alone. One actual MCP resource read per outcome confirmed the radius-three response, and a retry at each fitting radius returned the expected text. On an oversized window use the returned `maxFittingRadius`; when it is null, use the local capture-line command. These counts measure text availability, independent of whether the neighbors answer a research question.

Run `python bench/survey-qasper.py ARCHIVE --capture-windows` to replay the byte bounds and compare reference coverage. Among 1,451 questions, 1,189 had at least one answerable annotation whose entire nonempty evidence set matched body paragraphs exactly. Holding the top BM25 hit fixed, its text alone contained a complete reference set for 202 of those questions (17.0%). Its largest fitting window contained one for 405 (34.1%). This counts exact evidence text and accepts any complete reference set for the question. It measures retrieval coverage before a worker answers. For the remaining 784 questions, verifying a whole reference set would require looking beyond that window.

Under the same per-question text-byte ceiling, scanning paragraphs in BM25 order and taking each whole paragraph that still fit covered 549 of 1,189 questions (46.2%). Both methods covered 302, ranked passages alone covered 247, and the adjacent window alone covered 103. The window arm used 3,537,540 text bytes across evaluable questions and the ranked arm used 3,494,261. An oversized paragraph was skipped so shorter, lower-ranked paragraphs could still enter. These budgets exclude wrappers, passage IDs, and calls to fetch the text. For a question whose evidence may span sections, try individually ranked passages first; adjacent text can still supply a missing definition or qualification.

One synthetic worker check asked which recordings were used to calibrate a study and why held-out speakers were excluded. The OpenCode Nemotron free route read the excerpt and cited lines 1 and 4 correctly, using 6,974 input and 109 output tokens across two requests in 12.0 seconds. OpenCode reported $0. The corpus numbers measure local retrieval only. Worker accuracy across Qasper, host token savings and performance against a stronger retrieval baseline remain unmeasured.

To reproduce, download the [official test archive](https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-test-and-evaluator-v0.3.tgz) and run `python bench/survey-qasper.py PATH_TO_TGZ`. The archive used here had SHA-256 `72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72`.

Compare the [shortlist coverage](#reranking-a-local-search-shortlist), [worker selections when sufficient evidence was present](#selecting-evidence-when-the-shortlist-contains-it), and [BM25 baseline](#trying-bm25-before-delegating-paper-evidence-selection).

### Reranking a local search shortlist

A worker can only cite evidence it receives. Across the 191 multi-paragraph questions above, a perfect reranker returning up to three paragraphs could succeed on at most **30** questions with the first eight search results, **71** with sixteen, and **116** with thirty-two. Each ceiling counts questions for which the shortlist contains a complete eligible reference of at most three paragraphs. Those figures describe what was available to select.

We ran the first eligible question in archive order from each of three distinct papers whose eight shortlisted paragraphs fit in 12,000 UTF-8 bytes after whitespace normalization. Paper order determined the displayed line numbers. The worker saw the question and eight passages, with the annotations withheld. Each row used the OpenCode Nemotron free route.

| Paper | Local top three (passage IDs) | Worker selections | Worker input / output tokens |
| --- | --- | --- | ---: |
| 1911.10742 | 7, 8, 5 | 2, 5, 7 | 8,362 / 50 |
| 1604.02038 | 3, 1, 4 | 3, 5, 6 | 8,249 / 52 |
| 1911.04474 | 4, 7, 8 | 5, 6, 8 | 8,075 / 50 |

Both methods scored **0/3** for complete reference coverage. All nine worker citations pointed to supplied passages, but none of the three shortlists contained a complete eligible reference. All three calls completed, with $0 reported by OpenCode. These results identify a retrieval bottleneck. They cannot establish worker ranking quality when the necessary evidence is available. For a paper review, let the worker inspect additional sections when a shortlist leaves part of the question unsupported.

Run the [Qasper replay](bench/survey-qasper.py) with `--pilot` to print the questions, eight passages, local rankings and gold reference sets available in each shortlist. Empty reference lists mean the shortlist omitted part of every eligible annotation.

### Selecting evidence when the shortlist contains it

We repeated the same question and citation prompt on the first six distinct eligible papers in archive order for which at least one complete reference of up to three passages occurred in the eight search results. The same 12,000-byte limit applied. Gold annotations selected the cases and scored the results. Workers saw only the question and passages.

| Paper | Annotated evidence | Local top three | Worker citations | Worker input / output tokens |
| --- | --- | --- | --- | ---: |
| 1912.02866 | 3, 4 | 8, 3, 1 | 3, 1, 5 | 7,919 / 50 |
| 2003.07568 | 6, 7 | 2, 7, 1 | 7, 6, 5 | 7,977 / 50 |
| 2003.08437 | 7, 8 | 2, 7, 3 | 7, 8 | 8,298 / 254 |
| 2003.07459 | 4, 5 | 3, 5, 7 | 4, 5, 6 | 8,447 / 50 |
| 2003.11528 | 4, 5 | 1, 8, 2 | 4, 2, 5 | 9,917 / 78 |
| 1911.12559 | 6, 7 | 1, 3, 7 | 6, 7 | 8,598 / 43 |

The OpenCode Nemotron free route selected a complete annotated reference in **5/6**, compared with **0/6** for the local top three. Every citation matched its supplied passage. For paper 1912.02866 both methods found passage 3 and missed passage 4. One worker also quoted its selected passages despite the citations-only request. OpenCode reported $0 for each run. These are passage-selection scores on a deliberately answerable subset. End-to-end answer accuracy, parent-token savings and performance on a representative sample remain unmeasured.

Run the [Qasper replay](bench/survey-qasper.py) with `--evidence-present` to recreate these six cases and their scoring keys. To repeat the worker arm, pass only each capture as terminal output and append “Select up to three distinct terminal lines providing the strongest direct evidence. Return only the line citations.” to the question.

### Trying BM25 before delegating paper evidence selection

We reran the full test split with BM25. Both local methods used the same paragraphs, tokenization, distinct question terms, source-order tie breaking and evidence annotations. BM25 used paragraph term frequency and length normalization with k1 = 1.2 and b = 0.75. Document frequencies were computed within each paper. Neither method called a model.

| Complete annotated evidence | Distinct-term overlap | BM25 |
| --- | ---: | ---: |
| In the top three, all 1,189 eligible questions | 412 | 444 |
| In the top three, 191 multi-paragraph questions | 6 | 10 |
| Selectable in at most three passages from a shortlist of eight, multi-paragraph questions | 30 | 33 |
| Same ceiling with sixteen passages | 71 | 73 |
| Same ceiling with thirty-two passages | 116 | 115 |

At the three-passage limit, both methods succeeded on 363 questions. BM25 alone succeeded on 81, overlap alone on 49, and both missed on 696. BM25 improved complete coverage from 34.7% to 37.3%. Its eight-passage shortlist still omitted a selectable reference on 158 of the 191 multi-paragraph questions, so a worker restricted to those candidates has limited room to improve coverage.

Run the [replay](bench/survey-qasper.py) with the same test archive and `--method bm25`. The default reproduces the overlap results and original pilot cases.

#### Should a paper-research worker read the paragraphs beside a search hit?

On the Qasper v0.3 test split, 191 questions required multiple body paragraphs under every eligible human annotation. For each question, take the top three search hits and add the preceding and following nonempty body paragraphs in document order, including across section boundaries. Merge overlapping positions. Compare this with taking the same number of positions from the ranking. Each question gets at most nine paragraphs per strategy. A hit means that the selection contains every paragraph of at least one eligible annotation.

| Search method | Both selections complete | Adjacent context only | Ranked paragraphs only | Neither complete |
|---|---:|---:|---:|---:|
| Word overlap | 20 | 20 | 10 | 141 |
| BM25 | 28 | 17 | 7 | 139 |

With BM25, adjacent context contained a complete evidence set for 45 of 191 questions, compared with 35 for the equally sized ranked selection. Seven questions lost complete coverage when switching to adjacent context. For a bounded research read, nearby paragraphs are worth checking when a matching passage mentions a method or exclusion without explaining it. Preserve the option to search elsewhere in the paper. This comparison matched paragraph counts; lengths and token totals can differ. It measures retrieval coverage only. Reproduce with `python bench/survey-qasper.py PATH_TO_TGZ --method bm25 --neighbors`, or use `--method overlap`.

On all 1,451 questions across 416 papers, the three BM25 windows overlapped for 596 questions (41.1%). Sending each window separately would include 12,778 paragraph copies. Merging by position within each question preserved all 11,712 distinct positions and reduced paragraph-body text from 7,500,660 to 6,819,487 UTF-8 bytes (9.1%). Each window takes the preceding and following nonblank body paragraphs where available, including across section boundaries. Two identical paragraphs at different source positions remain distinct. The calculation excludes headings, citation IDs and separators. It measures payload size only. The same `--method bm25 --neighbors` replay emits both totals.

Counting the rendered question, paper-qualified citation IDs, newlines and paragraph text with o200k_base gave 1,655,276 tokens across all questions with separate windows and 1,506,991 after merging. Both versions visit windows in retrieval rank order and paragraphs within a window in source order. The merged version keeps each coordinate on first encounter. At a 1,024-token payload cap, 603 separate-window handoffs fit versus 769 merged, bringing 166 additional questions under budget with every distinct selected passage present. At caps of 512 and 2,048, the corresponding counts were 20 versus 54 and 1,415 versus 1,433. No question crossed from within to over any tested cap. Replay with `--shortlist-budgets` and js-tiktoken 1.0.21. These counts exclude harness overhead and generated answers.

#### Should adjacent passages stop at the section heading?

Stopping each BM25 hit's window at its own section boundary changed 1,272 of 1,451 handoffs and reduced total selected paragraph positions from 11,712 to 9,054. Among 1,189 questions with a complete answerable annotation in the body text, the smaller windows retained a full evidence set for 561 questions. Allowing the immediately adjacent paragraph across a heading raised that to 628.

At equal paragraph counts per question, keeping same-section neighbors and filling the freed slots with the highest-ranked remaining paragraphs covered 660 questions. It gained 76 and lost 44 compared with crossing the heading. Selecting entirely by BM25 rank covered 702. That last result covers all eligible questions. On the 191-question subset requiring multiple evidence paragraphs, adjacent context beat ranking alone, 45 to 35. A parent can use ranked passages for broad retrieval and expand nearby context when an answer depends on connections between paragraphs. The comparison measures evidence coverage at matched passage counts, with variable passage lengths. Replay with `python bench/survey-qasper.py PATH_TO_TGZ --method bm25 --neighbors`.

Can the host recognize those questions before seeing the evidence? We specified a wording rule before running it on the same corpus. Choose adjacent passages when the lowercased question contains the whole word `and` or `compare`, and otherwise take the same number of BM25-ranked passages. This selected 99 of 1,189 eligible questions for expansion. Only 21 of the 191 questions requiring multiple evidence paragraphs were selected. Against ranking alone, the rule gained a complete reference set on 10 questions and lost one on 15, for 697 complete handoffs versus 702. This result gives no reason to route a question to adjacent context on those words alone. The replay includes the paired gains and losses under `--method bm25 --neighbors`.

The replay also caps each question's ranked input at the UTF-8 byte size of its adjacent selection, counting one newline between whole paragraphs. On BM25, stopping at the first paragraph that exceeded the remaining budget captured complete evidence for 31 questions. Skipping paragraphs that did not fit and continuing down the ranking raised this to 35, using 844,060 of 850,870 available bytes across the 191 questions. Adjacent selection captured 45. In the paired comparison with the latter ranked policy, 18 questions succeeded only with adjacent context and eight only with ranking. For word overlap the corresponding totals were 40 adjacent, 28 ranked-prefix and 28 ranked with skipping. Each cap was determined by the adjacent selection for that question. The figures exclude prompts, labels and model tokenization.

For a worker handoff, add `--method bm25 --question-id 397a1e851aab41c455c2b284f5e4947500d797f0` to the replay command in place of `--neighbors`. This emits the question and up to nine passages in document order. Each passage carries its original one-based section and paragraph numbers and verbatim text. Ask the worker to identify which passages support each part of its answer. Human answers and scoring keys stay with the evaluator. A source check on the first question from each of the 416 papers recovered all 3,371 emitted passages exactly from their coordinates.

In a live trial on that documented question, Groq GPT-OSS 120B read the eight selected passages and reported 220 human-human dialogs collected for ANTISCAM. It correctly cited section 5, paragraph 1 (worker input row 3). The receipt preview truncated the row before the count, so the parent checked the full paragraph. All six human annotations cited this paragraph, but two gave only the expert-annotated subset, three gave the collected count without the subset size, and one included both. Asked explicitly for both scopes, the same worker correctly distinguished the 220 dialogs collected from the 3,044 sentences annotated in 100 dialogs. The first turn used 1,817 input and 225 output tokens, and the follow-up used 2,051 input and 257 output tokens, each across two requests. Both turns were accepted after checking the source. This was one selected question with no matched direct-read trial.

How often can the parent see the extractive answer in a leading citation preview? Of 1,817 answerable annotations with nonempty extractive spans, 1,631 had all spans present literally in their cited body paragraphs after collapsing whitespace. With the handoff's section and paragraph labels and a leading 300-UTF-16-unit preview per paragraph, all spans remained visible for 912 annotations, some for 212, and none for 507. Thus 719 of 1,631 eligible annotations needed text beyond the leading previews to recover every annotated span verbatim. Each annotation counts separately, including multiple annotations on one question. This measures visibility conditional on already having the cited passages. A column-targeted citation can show another part of the paragraph.

Run the Qasper replay with `--preview-coverage`. It computes a prefix upper bound and ignores matches in location labels. An independent check using the worker's grapheme-aware preview produced the same counts on the pinned corpus.

#### Can two paper reviewers cite the same evidence and select different answers?

On the pinned Qasper split, 353 questions had at least two answerable extractive annotations citing the exact same nonempty set of body paragraphs. For 264 of those questions, at least two annotators selected different sets of answer text. Counting all pairs within those shared evidence groups gave 171 identical and 390 different span sets. Each question has equal weight in the first count. Questions with more annotators contribute more pairs in the second.

The replay collapses whitespace and ignores span order and duplicates. Punctuation, wording and scope can all produce a difference. The counts alone cannot identify contradictory answers. In the ANTISCAM example above, the same paragraph supports a total corpus size and a separate annotated subset size. For worker evaluation, check which population and unit the question asks about before treating a mismatch with one reference as a wrong answer. Run `python bench/survey-qasper.py PATH_TO_TGZ --evidence-agreement` to reproduce the counts.

#### Can a worker reuse an answer when two papers ask the identical question?

Among 1,451 Qasper test questions, 50 exact question strings occurred across multiple papers, covering 145 question instances. For 135 instances every available annotation agreed on answerability. Nine of the repeated strings had unanimous answerable labels in one paper and unanimous unanswerable labels in another. For example, “what was the baseline?” had five unanimously answerable instances and two unanimously unanswerable ones. Matching preserves case, punctuation and whitespace.

Even with the labels available in advance, assigning one answerability decision to each repeated string gives at least 11 disagreements across the 135 unanimously labeled instances. The replay computes this lower bound by summing the smaller label count for each wording. It does not score the substantive answers, which can also differ across papers that both answer the question.

The same replay compares complete extractive answers across papers. It found 41 cross-paper question pairs across 18 identical wordings where every annotation on both questions supplied only nonblank extractive spans. **None of the 41 pairs shared a complete annotated answer.** The comparison accepts any annotation on either side, ignores span order and trims outer whitespace. It preserves repeated spans, case and punctuation. Paraphrases can still convey the same answer. A worker can reuse the search procedure, but a host caching an extracted answer needs the paper identity in its cache key.

A bare paragraph coordinate can resolve successfully in the wrong paper. The [QASPER replay](bench/survey-qasper.py) with `--repeated-citations` transfers each uniquely locatable, nonblank cited body paragraph to every other-paper question instance with the exact same wording. It counts each source coordinate once per directed pair of question instances, including evidence from answerable annotations. Of 710 transfers, 283 had no nonblank target row at that section and paragraph, and 427 resolved to different text. Zero reproduced the original text. This checks citation identity, not whether a different passage might independently support the answer.

When batching literature questions or reusing a worker result, carry the paper ID and the supplied passage IDs with the question. Check the cited evidence against that paper before reusing an earlier answer. Run `python bench/survey-qasper.py PATH_TO_TGZ --repeated-questions` for the conflicting strings and paper IDs.

To prepare one comparative handoff, run `python bench/survey-qasper.py PATH_TO_TGZ --compare-papers 4137a82d7752be7a6c142ceb48ce784fd475fb06 7fba61426737394304e307cdc7537225f6253150`. Both papers ask “what was the baseline?” The output keeps each question ID, paper ID and its own BM25 passages together. Cite a location such as `1708.05521/S4P1` within its paper. The handoff omits reference answers and votes.

We checked one pair for each of the 50 repeated wordings, taking the first two distinct papers in archive order. For 33 pairs, at least one selected passage had the same section and paragraph numbers in both papers. All returned texts matched the corresponding locations in the source archive when addressed by paper as well as coordinates. This checks citation identity; answer quality and host tokens were unmeasured.

We sent the two baseline questions and all 13 selected passages to fresh workers in both paper orders. The Groq route returned unavailable for both, with rate-limited attempts. Two Gemini 3.5 Flash Lite delegations completed. Both named Weka for paper 1708.05521, cited its supporting S4P1, and abstained for paper 1809.08935. We checked all five supplied passages for the latter: they describe the trained classifier, validation and results without identifying a baseline. Neither answer gave a passage ID for the abstention, although the prompt requested citations for each judgment. Reversing the order preserved the substantive answers in this one pair. Each Gemini run used two requests and 2,273 input tokens; outputs were 74 and 123 tokens. [Prompt, reconstruction instructions, answers and attempt usage](bench/receipts/qasper-cross-paper-order.json)

We also tested a pair where both papers had a named dataset. We supplied one annotated evidence paragraph per paper and asked one Gemini 3.5 Flash Lite worker the identical question, "What datasets are used?" It returned Craigslist Bargaining dataset (CB) with 2004.02363/S2P2 and PDTB 2.0 with 1603.03876/S8P1. Both names matched the extractive references and both citations resolved to the supplied text. Selecting the evidence in advance isolates answer attribution from retrieval. The worker used read_file and two requests totaling 863 input and 102 output tokens. This single run measures neither general accuracy nor savings against direct reading. [Prompt, passage coordinates, references and worker reply](bench/receipts/qasper-two-datasets.json)

Two fresh single-paper delegations on the same route received the same paragraphs separately. Both named the correct dataset. Only the Craigslist answer included its full passage ID. The PDTB answer gave S8P1 without the paper ID. Grouping used 863 worker input tokens versus 1,384 separately (38% fewer), and 102 output tokens versus 75. Across input and output the totals were 965 versus 1,459 (34% fewer). The grouped answer supplied both exact citations. These figures cover one pair of short passages and exclude parent tokens. The separate inputs were 866 and 447 UTF-8 bytes, each including its full passage ID. The grouped input joined them with one newline (1,314 bytes). The receipt includes the input lines, task text for each arm, answers, usage and SHA-256 hashes for all three worker inputs.

#### Will three research passages fit the worker's input budget?

We rendered 1,451 Qasper questions with their three highest-ranked BM25 body paragraphs, in rank order. Each payload contains the question, paper-qualified passage IDs and paragraph text separated by newlines. With the o200k_base encoding, the median was 401 tokens, the 95th percentile 721, the 99th percentile 943 and the maximum 1,690 (nearest rank).

| Payload budget | Fit by tokenizer | Fit by tokenizer but rejected by bytes ÷ 4 | Over budget but accepted by bytes ÷ 4 |
| ---: | ---: | ---: | ---: |
| 512 tokens | 1,091 | 262 | 0 |
| 1,024 tokens | 1,446 | 32 | 0 |
| 2,048 tokens | 1,451 | 1 | 0 |

At 512 tokens, the four-bytes-per-token estimate would have rejected 262 payloads that fit and trimmed evidence unnecessarily if used as a hard gate. All payloads had the same passage count. Tokenize the rendered evidence using the target model's tokenizer when available, then allow room for system instructions, tool schemas, conversation history and output. This replay measures the evidence payload alone. Other models and languages can produce different counts and estimation errors.

What did trimming cost? We kept the longest ranked prefix of up to three passages that fit each budget. Across the 1,451 questions, the untrimmed shortlist contained every evidence paragraph from at least one answerable annotation with nonempty evidence for 444 questions. At 512 tokens, tokenizer-based trimming retained a complete set for 408 of those 444 questions, compared with 377 using the byte estimate. All 377 were among the 408. At 1,024 tokens the counts were 444 and 443, and at 2,048 both retained all 444. The 31 additional complete sets at 512 measure evidence available to a worker. Answer accuracy and worker usage were unmeasured.

We also tried skipping an oversized passage and testing the next BM25 result within the same top three. At a 512-token cap this changed 40 of 1,451 selections. Two gained a complete annotated set and none lost one, raising the count from 408 to 410. At 1,024 and 2,048 tokens the two policies selected identical passages for every question. Both policies used exact counts for the rendered payload and made selections without consulting the annotations.

We tested one of the two gains live, choosing the case where the prefix still had a passage. For Qasper question `c47312f2ca834ee75fa9bfbf912ea04239064117` in paper `1907.00937`, the prefix supplied S9P1 (training settings). Packing also supplied S6P1, which describes 11 months of search logs sampled into query-product training pairs. Both human answers identify those logs as the training dataset.

Two fresh Gemini 3.5 Flash Lite workers on `gemini-lite` received the same instruction to answer from the passages and cite the passage ID or abstain. Each used `read_file` and two requests. The prefix worker correctly abstained (706 input, 30 output tokens). The packed worker cited S6P1 and repeated the correct duration and 54 billion training pairs, but opened with “The supplied passages do not establish the dataset used for training”. We scored that conclusion incorrect against the passage and both annotations. Recovering the evidence improved the facts in the reply while the worker still abstained (840 input, 71 output tokens). This is one matched pair with one run per input.

For the other gain, question `baaa6ad7148b785429a20f38786cd03ab9a2646e` asked what logical approaches were usual in the period. No ranked prefix fit 512 tokens. Skipping the oversized passage admitted `1908.08917/S1P5`, which describes Interlingua, a logical intermediate language connecting the source and target languages in an early translation system. Two of three annotators identified that method. The third supplied several historical examples. With the same prompt and route, a fresh worker correctly limited its citation to the one system described, but omitted the intermediate language and abstained on the broader question (Gemini 3.5 Flash Lite, one `read_file` call, two requests, 815 input and 74 output tokens). We marked the omission incorrect against the two narrower answers. A source-grounded reply could describe the method and qualify how widely it was used. There was no prefix worker run for this question because the policy supplied zero passages.

We repeated the two packed inputs and the training-settings-only control in fresh workers, appending the same instruction to each prompt. “Give the most specific answer the passage supports, then qualify any part it leaves open. If it supplies no answer, abstain.” On the search-log question the worker identified the 11 months of logs, distinguished the evaluation month, cited S6P1 and limited its uncertainty to the dataset name (890 input, 79 output tokens). The settings-only control still abstained (756 input, 31 output). On the translation question it recovered Interlingua and cited S1P5, but called the method usual across the period. The passage establishes its use in one system. We accepted the first two answers and rejected the unsupported generalization (865 input, 72 output). Each run used two requests and read the supplied text on the same Gemini route. With one run per input and wording selected after observing the misses, this checks individual answers only.

Run `python bench/survey-qasper.py PATH_TO_TGZ --shortlist-budgets` with Node able to resolve `js-tiktoken@1.0.21` (for a separate installation, point `NODE_PATH` at its `node_modules` directory).

#### Can a paragraph preview identify the original evidence location?

We compared 2,638 distinct paper-and-evidence-text pairs against all 19,817 nonblank body rows in the Qasper test archive. Every evidence string in this comparison exactly matched a full body paragraph in its own paper. We then shortened both the evidence and candidate paragraphs to their first 8, 16, 32, 64 or 128 Unicode code points, preserving case and whitespace. The number of evidence strings matching multiple locations in their paper fell from 562 to 183, 40, 11 and 5, respectively. Even full text left five ambiguous.

The five full-text duplicates were short strings of 14 to 50 characters in the extracted corpus. In paper `1905.10039`, for example, the same list-formatting marker appears at seven positions in three sections. Treat this as a property of the extracted paper representation. It does not identify the intended location in the typeset paper.

Preserve the paper, section and paragraph coordinates when shortening evidence for a worker. If only an excerpt comes back, enumerate matching positions before assigning a unique citation. Replay with `python bench/survey-qasper.py PATH_TO_TGZ --evidence-locations` to obtain the counts and coordinates of every full-text ambiguity.

#### Does a matching answer phrase in an abstract establish the paper's answer?

Across 416 Qasper test papers and 1,451 questions, 1,352 questions had at least one answerable annotation with nonempty selected evidence. For one question, its abstract contained at least one selected evidence string. For zero questions did it contain every evidence string from any single eligible annotation. Among 960 questions with an eligible extractive answer, 24 abstracts contained every answer span from at least one annotation. All 24 still lacked a complete selected evidence set.

The replay checks case-sensitive substring matches after collapsing whitespace. It keeps each annotator's spans and evidence together and counts each question once. Selected evidence strings can be much longer than answer phrases. An abstract may independently support a claim in different words, so these numbers cannot establish an abstract-only worker's accuracy.

For a paper review, a matching phrase helps locate a candidate answer. Check whether its surrounding sentence identifies the requested subject, conditions and result. If the abstract leaves any of those open, include the relevant body passage in the worker handoff. Replay with `python bench/survey-qasper.py PATH_TO_TGZ --abstract-coverage`.

#### Can two annotators cite the same evidence and give opposite yes/no answers?

On the Qasper test split, 239 questions had at least one explicit, answerable yes/no annotation. Of the 182 with two or more such votes, 46 received both yes and no. The comparison uses only explicit boolean answers. Seventy-four of the 239 questions also had another annotation outside that group.

Within those 46 questions, pairing each yes annotation with each no annotation yielded 68 opposing pairs. Five pairs across four questions cited exactly the same nonempty set of evidence strings. Another 15 pairs had partial overlap, 25 cited disjoint nonempty sets, and 23 had an empty evidence set on at least one side. A question with several annotations can contribute several pairs. Evidence equality here ignores ordering and repeated selections and otherwise compares the recorded strings exactly.

For a yes/no research delegation, ask the worker to identify the subject, the condition that would make the answer yes, and the passage supporting its judgment. A matching citation identifies the referenced passage; assessing whether the passage establishes the answer requires reading it. This survey records disagreement and leaves the correct polarity open. Run `python bench/survey-qasper.py PATH_TO_TGZ --polarity-agreement` for the counts and the four question IDs.

A first-reference-only scorer can reject another annotator's citations for the same answer. Grouping by question and yes/no vote yielded 126 groups with at least two nonempty evidence selections. In 84 groups, at least one later selection differed from the first. An exact-set check against the first selection would reject 110 of 169 later human selections (65.1%). For a worker benchmark with multiple references, compare its citations with every recorded evidence set for its answer. Review unmatched passages for support. These counts measure annotation differences. Worker accuracy and token savings require separate trials.

A reviewer can also preserve alternative citations while reducing the evidence sent to a worker. On all 1,451 Qasper test questions, sending each annotation's evidence strings inline took 2,862,263 UTF-8 bytes across compact JSON packets. Storing distinct strings once per question and giving each annotation an ordered list of zero-based indexes took 1,909,213 bytes (33.3% fewer), including the lookup table, indexes and JSON field names. Indexing shrank 940 packets and enlarged 511. Choosing the smaller representation per question took 1,900,362 bytes. Decoding reproduced every original selection, including empty selections, order and repeated passages. This compares the evidence portion alone. With o200k_base, inline packets took 602,063 tokens and indexed packets took 408,119 (32.2% fewer). Choosing by bytes took 404,816 tokens, just nine above the 404,807 obtained by tokenizing both formats and taking the smaller count per question. The byte choice cost extra tokens on one question. These are serialized evidence sizes for one tokenizer. Worker accuracy, full session usage and billing remain unmeasured. Use --reference-packet-tokens with js-tiktoken 1.0.21 for the token comparison. Replay with `python bench/survey-qasper.py PATH_TO_TGZ --reference-packet-sizes`.

A matched synthetic worker check tested the lookup step. The passage array was `["Plate Vega was cooled.","Plate Vega weighed 14 grams.","Plate Arco weighed 19 grams.","Plate Arco was cooled.","Plate Quill was heated."]`. Each reference group had to establish on its own that one cooled plate weighed over 12 grams. For zero-based groups `[[2,3],[0,2],[4,1],[1,0],[],[3,2,2]]`, the expected answers were `[true,false,false,true,false,true]`. The inline arm replaced each index with its passage string. Both fresh Groq delegations served `openai/gpt-oss-120b`, called read_file once and returned all six judgments correctly as JSON. Across two requests per arm, inline used 832 input and 496 output tokens, indexed used 804 input and 546 output tokens. Indexing saved 28 worker input tokens here, while the longer output brought the total up by 22. This pair exercises cross-sample mismatches, empty selections and duplicate references on one small fixture. Quality on full research papers remains open.

To export the evidence for a single question, run `python bench/survey-qasper.py PATH_TO_TGZ --reference-packet QUESTION_ID`. The command writes the smaller compact JSON packet to stdout in UTF-8. Each row of `references` belongs to one annotation in archive order. When `passages` is present, resolve each integer against that zero-based table. For example, question `397a1e851aab41c455c2b284f5e4947500d797f0` exports a 931-byte indexed packet before the final newline.

A real example exposes a different failure. Qasper paper 2004.04124, question `5ed02ae6c534cd49d405489990f0e4ba0330ff1b`, asks whether LadaBERT ever beats its teacher in accuracy. All three human annotations answer no. Their exported evidence groups are `[0,1,2]`, `[2]` and `[0,2,1]`. Passage 0 describes the teacher, passage 1 compares similarly sized baselines, and passage 2 is the Table 3 caption without the scores. The labels were withheld from the worker. Asked to judge each group independently using only the text, Groq's `openai/gpt-oss-120b` correctly recognized that the supplied material leaves the teacher comparison unresolved. It gave one pooled judgment for three groups and attributed its reasoning to all three passages. The caption-only group needed a separate answer. The review therefore marked the assignment incomplete (one read_file, two requests, 1,117 input and 313 output tokens). For a parent grading an evidence review, count separately the requested groups returned and whether each group's own passages support its judgment. Recover the table values before making a paper-level claim. The original Table 3 resolves most of that question. Across the four LadaBERT variants, all 20 comparable scores fall below BERT-Base: four variants times the MNLI-m, MNLI-mm, SST-2, first QQP and QNLI entries. For example, SST-2 peaks at 92.8 for the students versus 93.5 for the teacher. The second QQP entry is missing for BERT-Base, leaving four comparisons unknown. A defensible answer is that Table 3 shows no student win on a metric reported for both. Preserve that scope when scoring the paper-level answer or asking a worker to check it. [Original table, page 7](https://arxiv.org/pdf/2004.04124v2#page=7)

A fresh delegation on the same Groq model received the same exported packet with three explicit group IDs (A, B and C) and a request for JSON pairs. Its complete answer was `[["A","insufficient"],["B","insufficient"],["C","insufficient"]]`. The packaged batch validator in strict JSON scoring mode returned three correct and zero mismatches against the evidence-only key. The original annotations' paper-level votes were withheld in both runs. The repeat used one read_file, two requests, 1,140 input tokens and 445 output tokens. This version also removed the request for reasons and passage indexes. The score establishes label and group coverage on this example; it leaves the quality of a separate rationale for each group untested.

In one synthetic tool-backed grading trial, the question asked whether either blue-coated sample exceeded 70 units. Lines 2 and 3 gave the coating and measurement for X (78 units). Lines 4 and 5 gave the measurement and coating for Y (83 units). Line 6 listed both reference pairs and line 7 listed the three submissions. Groq served `openai/gpt-oss-120b` on route `groq` (one read_file, two requests, 887 input and 843 output tokens). The worker accepted each complete pair and rejected the pair mixing X's coating with Y's measurement. All three written explanations identified the right passages by ID, but every terminal citation pointed to line 7. That line identifies the submissions and contains no measurements or coating assignments. The review marked the response incorrect on citation grounding. A fresh delegation used the same fixture, original prompt and route, appending one sentence: "For each decision, cite the original observation rows that establish the coating and the measurement, including their sample identities." Again all three decisions and passage IDs were correct. Reading comma-separated line numbers as pairs, J cited (3,5) where Y's observations occupy (4,5), K cited (2,3) where the two samples occupy (2,4), and L correctly cited (2,3). Only one of three decisions had both required observation lines, compared with zero in the first run. This run used one read_file, two requests, 871 input tokens and 649 output tokens. Both runs used the same model. One run per prompt on one fixture leaves the effect of the instruction uncertain.

#### How should a paper-review benchmark score an abstention when its annotators disagree?

Across all 1,451 questions in the Qasper test archive, 79 had only unanswerable votes, 1,208 had only answerable votes, and 164 had both. Of those 164 mixed questions, 56 had an answerable majority, 19 had an unanswerable majority, and 89 tied. Of the ties, 88 were one vote each and one was two votes each. Every question had at least one annotation.

The scoring rule changes how often a worker's abstention agrees with a reference. Requiring every annotation to mark the question unanswerable gives 79 eligible questions. Requiring a strict majority gives 98. Accepting any unanswerable vote gives 243. These are counts of eligible questions, with each question counted once. They measure label sensitivity; scoring a worker still requires its actual answers. In a passage-limited delegation, check whether the supplied excerpts support the requested fact separately from how annotators judged the whole paper.

An exact evidence-match score also behaves differently across answer types. Of 3,188 answerable annotations, 3,110 selected at least one nonblank evidence string and 78 selected none. All 366 unanswerable annotations had empty selections, including the votes on questions with mixed labels. For these abstentions the corpus supplies no gold passage ID against which to score a worker citation. A host can still check factual details in the worker's explanation against cited passages, and check the scope of the material searched. Score compliance with a request to list inspected passages separately from the judgment that the passages are insufficient.

How much does the review queue depend on who supplied the votes? The Qasper test split contains 3,554 answer annotations on 1,451 questions, all with worker IDs. No worker ID appears twice on the same question. Across questions, the five most frequent IDs contributed 2,679 annotations. The corpus has 66 distinct worker IDs. On 169 questions the writer's ID also appeared among the answer annotations. As a sensitivity check, removing only those writer answers before applying the same vote-margin rule expanded the review queue from 178 to 278 questions: 100 entered and none left. A separate signed-vote sum reproduced the queue changes. This measures the effect of an attribution rule; recorded IDs alone cannot establish statistical independence or answer quality. Run `python bench/survey-qasper.py PATH_TO_TGZ --annotation-attribution` for the aggregate counts. To assign the changed questions, use `--writer-review-changes` in place of `--annotation-attribution`. It returns paper IDs mapped to sorted question IDs entering and leaving the queue. The 100 new assignments span 40 papers. An independent recount matched every paper/question pair. To build worker input for an added assignment, pass `--exclude-writer-answers --review-passage-packet PAPER_ID` and repeat `--review-question ID` for each added question on that paper. Omitting the question filter includes the entire revised assignment for the paper. The same policy flag works with `--review-by-paper` and `--shared-review-passages`. For paper `1909.07873`, the seven newly assigned questions produced a 3,259-token shared packet containing question text, IDs and passages.

The same replay removed all answers from one recorded worker ID at a time, restoring the full dataset between runs. Across 66 omissions, the review queue ranged from 177 to 631 questions against the baseline of 178. In the largest queue, 471 questions entered and 18 left: the net increase of 453 hides 489 changes in membership. Across all scenarios, 759 distinct questions outside the original queue entered at least once, and 113 of the original 178 stayed queued in every run. These figures describe sensitivity to removing observed votes. They do not predict the effect of assigning a replacement reviewer. Independently subtracting each contributor's signed votes from the per-question margins reproduced the counts.

Run `python bench/survey-qasper.py PATH_TO_TGZ --abstention-votes` for the full distribution. The same replay reports raw agreement on answerability for questions with at least two annotations. Of 1,451 questions, 24 had only one annotation. Across the other 1,427, 2,624 of 2,880 within-question pairs agreed (91.11%). Giving each eligible question equal weight instead gives 90.40%. A question with six annotations contributes 15 pairs to the pooled result. Independent enumeration of the pairs reproduced both rates. Agreement here measures consistency between annotations; it does not establish correctness or adjust for chance. A separate SQL aggregation grouped the raw annotations by question ID and reproduced the five agreement and disagreement counts.

Removing one annotation leaves the same majority on 1,273 questions. On 65 others, removing a majority vote produces a tie. Another 24 have a sole annotation, and 89 are already tied. A reviewer can inspect those 178 questions first. Run the same replay with `--vote-cases tied`, `--vote-cases sole`, or `--vote-cases can-tie` to get their paper and question IDs. This measures sensitivity to the available votes. Whether a second review improves accuracy remains untested.

For a reviewer who opens the paper for each assignment, grouping these 178 questions by paper yields 146 assignments across the 416-paper corpus. Of the 146 papers, 121 have one flagged question, 20 have two, three have three, and two have four. Run the replay with `--review-by-paper` to get each paper’s question IDs and the reason each was flagged. This avoids 32 repeat paper openings if each assignment opens its paper once. The replay’s `--review-body-tokens` option uses `js-tiktoken@1.0.21` with `o200k_base` to count the text of each assignment separately. It preserves nonblank body paragraphs in source order with two newlines between them. Sending the full body for each question takes 771,899 body tokens. Sending it once per paper takes 638,766, a reduction of 133,133 (17.2%). This measures input text under a full-body policy. Questions, instructions, tool calls, caching, worker output, and answer quality are outside this count.

Use `--review-body-budget TOKENS` to list oversized paper IDs, body lengths and affected question counts before assigning work. Reserve room for instructions, questions, tools and output when choosing the body allowance. At 4,096 body tokens, 69 of 146 papers fit, covering 84 of 178 questions. At 8,192 tokens, 142 papers and 174 questions fit. At 16,384 all fit. These thresholds use the same paragraph rendering and tokenizer as the comparison above. They measure text size only.

What body allowance covers a target share of the 178 review questions? From the per-paper rows returned by `--review-body-budget 0`, sum each paper's question count in order of increasing body tokens and include every paper at the cutoff. The smallest allowance reaching 90% was **6,595 tokens** (158 questions at one token less, 162 at the cutoff). For 95% it was **7,648** (169 to 170), and for all 178 it was **12,769** (177 to 178). A body exactly at the allowance fits. For example, raising the allowance from 4,033 to 4,034 admits paper `1903.04329` and its two review questions. These are per-paper input allowances. Model selection also needs room for the prompt and response.

To budget the questions as well as the paper, run `python bench/survey-qasper.py PATH_TO_TGZ --review-input-budget 4096`. This replay prefixes the body with the assigned question IDs and texts in source order and tokenizes the entire rendered input. At 4,096 tokens, **68 papers covering 82 questions fit**, down from 69 papers and 84 questions for bodies alone. Paper `1903.04329` rises from 4,034 to 4,123 tokens with its two questions. At 8,192 tokens, adding questions leaves the result at 142 papers and 174 questions. The packet excludes answer keys, tool schemas, chat framing and output space. Reserve those runtime costs separately before choosing a worker. Pair the budget command with `--exclude-writer-answers` when planning the revised queue. It covers 278 questions on 179 papers. At 4,096 tokens, bodies alone fit for 86 papers covering 128 questions; including question IDs and texts leaves 85 papers covering 126. An independent reconstruction of the revised inputs reproduced those 85 papers and 126 questions in aggregate.

The compressed Qasper test v0.3 archive used for this replay has SHA-256 `72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72`.

### When does sharing retrieved passages across questions save input?

For the same 178 flagged questions, BM25 retrieved three body paragraphs per question. The replay builds one compact JSON packet per paper in each layout. One embeds the three cited paragraphs inside each question. The other stores paragraphs once at paper scope and lists their IDs in retrieval order under each question. The replay reconstructs every question’s ordered ID/text pairs and checks equality before counting tokens.

| Scope | Papers | Paragraph appearances / unique within paper | Inline tokens | Shared tokens | Papers smaller with sharing |
|---|---:|---:|---:|---:|---:|
| All flagged questions | 146 | 534 / 509 | 84,909 | 84,513 | 14 |
| Papers with multiple flagged questions | 25 | 171 / 146 | 27,767 | 25,072 | 14 |

Does a verbatim evidence quote identify one paragraph? Across the full Qasper test split (416 papers, 19,817 nonblank body paragraphs), 42 papers contained repeated paragraph text. Counting each repeated text once within its paper gave 57 such groups. Six of 1,451 questions had an answerable annotation citing text that occurred at multiple positions in the same paper. For example, paper `2003.04978`, question `f8264609a44f059b74168995ffee150182a0c14f`, matches both `S18P3` and `S18P6`. Collapsing whitespace yielded exactly the same six question IDs and position groups. The other questions may have evidence outside the body. To reproduce the position lists, run `python bench/survey-qasper.py PATH_TO_TGZ --repeated-evidence-locations`. The heading uniquely distinguished every occurrence in 19 of 57 repeated-text groups. Including the immediately preceding and following paragraph in the same section (with a boundary marker for a missing neighbor) raised this to 56 of 57. Five distinct repeated-text groups were cited across the six affected questions. Headings distinguished one of those five groups, and headings plus neighbors distinguished all five. These counts describe which positions a reviewer can tell apart. An annotation that contains only the repeated text still leaves its intended position unknown.

Can a worker supply the contextual citation for a repeated quote? A synthetic capture had two three-line blocks: `Development pilot` / `All checks passed.` / `Sample: training volunteers.`, and `Held-out evaluation` / `All checks passed.` / `Sample: reserved volunteers.`. The task asked which occurrence supported the claim that all *prespecified* checks passed in the held-out evaluation, requested citations for both the quote and its heading, and asked what the other occurrence described. Each block order was tried once on Gemini 3.5 Flash Lite (`gemini-lite`).

The worker picked the correct quote and named both sections in **2/2** runs. In both, its receipt cited only lines 2 and 5, each reading `All checks passed.`. Neither answer cited the requested held-out heading (line 4 in the first order, line 1 in the second). Both also accepted the question's qualifier *prespecified*, which appears nowhere in the source. The parent recorded both full-task reviews as incorrect. The two runs each used one read and two provider requests, with 609 input tokens each and 117 and 106 output tokens respectively. This six-line probe checks citation behavior across two orderings; it does not measure long-document retrieval.

Sharing saved 2,695 serialized input tokens (9.7%) across multi-question papers. Applying it to the 121 single-question papers added 2,299 tokens for references and the extra map. Across all 146 papers the net reduction was only 396 tokens (0.47%). A host that already counts tokens can compare the two serialized packets before sending either. The comparison preserves the selected passages. To check retrieval separately, the replay compares each question's own top three against each answerable annotation's evidence using exact paragraph text. Of 178 questions, 10 lacked an answerable annotation with selected evidence and 29 had no complete reference set in the paper body. Of the remaining 139, the top three contained one complete reference set for 51 questions, part of at least one body reference for 10, and none of the body reference evidence for 78. Multiple annotators' passages never count as a single reference set. The replay also reports `whitespaceNormalizedReferenceCoverage`, which collapses whitespace when comparing passages after retrieval. Five more questions then have a complete reference set in the body. Among the resulting 144 evaluable questions, 53 have a complete set in the top three, 10 have partial evidence and 81 have none. The retrieved paragraphs are identical in both comparisons. A worker may still find valid evidence outside the annotations. Worker answer quality was unmeasured. Run `python bench/survey-qasper.py PATH_TO_TGZ --shared-review-passages` with the same tokenizer setup as `--shortlist-budgets`.

How much reference evidence reaches the worker under a fixed packet allowance? Run `--shared-review-passages --max-packet-tokens 1024 --review-depth N` on the pinned archive. At depths 1, 3 and 6, respectively, whole-paper question packets fit for 175, 151 and 87 of the 178 assigned questions. Among those fitting questions, 26, 39 and 33 contained at least one complete annotated body-reference set. Without the packet cap the complete counts were 27, 51 and 76. Depth three delivered the most complete sets among these three settings at this particular allowance. This comparison sends or rejects each paper packet as a unit and measures retrieval coverage before inference. The same report also keeps every fitting paper packet and splits only oversized multi-question packets into one assignment per question at the original depth. At depth three this admits 26 additional questions, including all 12 additional complete evidence sets: 177 of 178 questions now fit in 161 assignments, with complete sets for 51. The grouped-only run fits 151 questions in 135 assignments. Individually rendering all 146 paper and 178 question exports reproduced the split fit count. An assignment is a proposed packet; provider requests, worker answer quality and total inference cost were not measured. Add `--list-oversized-questions` to the budget report for the remaining paper IDs, question IDs and measured single-question token counts. At depth three and 1,024 tokens, the sole remaining question was `ee19fd54997f2eec7c87c7d4a2169026fe208285` in paper `1909.02322`. Its individual export measured 1,149 tokens at depth three, 993 at depth two and 547 at depth one. A depth-two retry therefore fits this payload allowance. The depth-two retry would bring packet admission to 178/178 in 162 assignments. It keeps `S2P1` and `S16P1` and drops `S11P1`. Both answerable annotations cite only `S13P1`, which is absent at both depths. The third annotation marks the question unanswerable. Under the same exact-text coverage rule, the complete-evidence count therefore stays at 51. This illustrates why a retry that fits still needs an evidence check.

In one live retry on this question, both packets supported a methodological comparison. Passage S2P1 contrasts document preselection with dense-vector condensation. S16P1 explains why the customization experiment excluded EA-based systems. The third passage, S11P1, describes the dataset and preprocessing. Neither packet contained the empirical comparison paragraph cited by both annotators who answered yes. A third annotator marked the question unanswerable.

We asked each worker to answer from its packet, cite passage IDs, distinguish what remained unknown for the paper and stay within 65 words. Both Groq runs used openai/gpt-oss-120b and read_file in two requests. At depth two the answer used 55 whitespace-delimited words and 1,718 input / 295 output tokens. At depth three it used 71 words and 1,863 / 343 tokens. Both identified the conceptual comparison and the customization limitation. Neither explicitly addressed whether the paper reported an empirical comparison elsewhere. We accepted the shorter answer for its scoped comparison and rejected the longer answer for exceeding the word limit. The initial Gemini-lite pair produced no tool-backed answer after an upstream 503 and a cooldown. This is one question with one completed reply per depth.

An independent replay of the 178-question evidence check reproduced all question-level classifications. The exact paragraph-text comparison is sensitive to internal whitespace. Collapsing whitespace made five additional questions evaluable: two gained complete retrieved evidence and three had no retrieved evidence. The complete / partial / none counts changed from 51 / 10 / 78 among 139 evaluable questions to 53 / 10 / 81 among 144. The published baseline uses exact matching.

To prepare a worker input, choose a paper ID from `--review-by-paper` and run `python bench/survey-qasper.py PATH_TO_TGZ --review-passage-packet PAPER_ID`. Standard output contains the smaller packet as UTF-8 JSON. Standard error reports the layout, token count, UTF-16 length and whether the packet fits the worker's 250,000-unit `terminalOutput` limit. At depths 3, 6 and 12 the largest selected packets on this corpus were 10,257, 19,879 and 26,189 units respectively. All 146 paper packets fit that field at each depth. A provider can still have a smaller token allowance. Set `--max-packet-tokens N` to enforce an inclusive payload allowance before emitting JSON or creating the output file. The limit uses `o200k_base`; leave space for instructions, tool schemas and the response, and account for tokenizer differences on the selected route. If the packet exceeds the allowance, the command reports its measured size and exits 2. Reduce `--review-depth` or request fewer question IDs before retrying. To keep the packet out of the parent conversation, add `--packet-output review.json` with a new filename under the project, then pass that relative path in `files`. This writes the same UTF-8 bytes directly. Windows PowerShell 5.1 redirected the default output to UTF-16LE in a live check, while the worker reads project files as UTF-8. Equal sizes select the inline layout. For example, paper 1901.05389 uses shared passages (1,861 tokens), while 1906.01010 keeps them inline (2,061 tokens). When delegating, ask for a finding per question ID and verify each cited passage against that question's list.

### Can a parent verify a passage when the receipt omits its text?

An offline worker replay read the exported `review.json` for paper 1901.05389 through the Groq adapter with provider responses mocked. It requested the shortest and longest passages in the shared packet via `read_json_value`. The worker tool returned the complete strings for both. The receipt included the exact text at `/passages/S12P6` (329 UTF-16 units for the JSON string) and set `jsonEvidenceTruncated`. It omitted the text at `/passages/S11P1` (1,028 units). The receipt caps each serialized evidence entry at 512 units, including its filename, pointer and escaped value. The separate tool-result limit for an encoded scalar is 2,048 units. For longer strings, a worker can call `read_json_value` on the same pointer with `stringStart: 0` and follow `nextStringStart` until it is null. Each page holds up to 256 UTF-16 units and keeps surrogate pairs together. Page text stays out of whole-field receipt evidence.

For the shared layout, verify that the cited ID belongs to the relevant question's `passages` list before resolving it in the paper's passage map. For the inline layout, resolve it directly in that question's passage object. When the receipt omits the quote, run `python bench/survey-qasper.py review.json --cited-passage QUESTION_ID PASSAGE_ID`. The local lookup returns the exact passage text and its identifiers for checking the claim. A passage assigned only to another question yields an error, even when it exists in the shared map. This lookup needs neither the dataset archive nor the tokenizer. This replay checked the worker data path and receipt limits. It made no inference request.

### Can a live worker reassemble a value across JSON string pages?

We wrote a synthetic `run.json` whose `/report` string exceeded the default scalar limit. A fresh ten-digit hexadecimal ticket started at UTF-16 offset 255, placing its first digit on one 256-unit page and its remaining nine on the next. The host kept the expected ticket outside the task. Each run pinned a route and disabled native fallback.

The first Groq attempt was asked to read the field, follow the cursor, and return the ticket and pointer. Its receipt recorded three successful `read_json_value` calls, 3 model requests and 3,728 input / 383 output tokens, then `request_rejected` without an answer. A Gemini Lite attempt stopped at `route_disabled` before a provider call. A fresh Groq attempt with a new ticket explicitly requested the two pages and ten hex digits. It made a `read_file` call and two `read_json_value` calls (3 model requests, 4,240 input / 337 output tokens) and ended with provider code `tool_use_failed`. Neither Groq attempt returned a value to score. The receipts record tool names, so they cannot establish which offsets the model requested. The offline round-trip test verifies cursor mechanics; successful live reconstruction remains unverified.

A subsequent live Groq trial used the same direct two-page prompt with a fresh ticket. Its full attempt receipt recorded successful pages starting at offsets 0 and 256, each 256 UTF-16 units long. Together those pages covered the complete ticket. That attempt then hit a rate limit (4 requests, 6,561 input / 556 output tokens). The returned second attempt also hit a rate limit (1 request, 2,047 input / 106 output tokens) and recorded no JSON page read. No final answer was available. The numeric page records were absent from routing history. These diagnostics establish which spans were returned by the tool; they do not establish that the model correctly joined them.

### Can a different worker return only the value it reconstructs?

Three fresh assignments pinned the NVIDIA Build route serving `poolside/laguna-xs-2.1`. They used synthetic tickets, disabled native fallback, and scored the final answer against the exact ten hex digits generated locally. A separate containment check looked for the ticket anywhere in the answer.

| Ticket offset | Prompt | Page reads | Final result | Model requests | Worker input / output tokens |
|---:|---|---:|---|---:|---:|
| 255 | Direct two-page instruction from the Groq trial | 2 | Completed, ticket absent | 3 | 4,294 / 123 |
| 200 | Read the next page if needed | 7 | Unavailable, `text_tool_call` | 8 | 14,697 / 466 |
| 255 | Same conditional instruction | 4 | Correct ticket embedded in an overlong, truncated answer | 5 | 8,019 / 1,274 |

The last run reconstructed the ticket across offsets 255 and 256 but echoed surrounding data. It failed the exact-output contract. In the control, the entire ticket was on page one and the worker continued through seven pages without delivering an answer. These three runs distinguish page delivery, recovery of the value, and compliance with a bounded output request. They do not establish a success rate for either prompt or a provider ranking.

### Direct extraction baseline for the page-boundary ticket

The synthetic task specifies one literal `ticket=` marker anywhere inside the decoded `/report` string, followed by ten hexadecimal digits and a semicolon. The marker can start mid-word because the fixture cuts its padding at an arbitrary offset. With that contract, the parent can read the field locally and validate the entire delimited value. From the Minions checkout the following JavaScript uses its existing duplicate-aware JSON Pointer reader:

```js
import {readJsonPointer} from './json-pointer.mjs';

function extractTicket(json) {
  const report = readJsonPointer(json, '/report');
  if (typeof report !== 'string') throw Error('Expected a report string');
  const parts = report.split('ticket=');
  if (parts.length !== 2) throw Error('Expected exactly one ticket marker');
  const end = parts[1].indexOf(';');
  const value = parts[1].slice(0, end);
  if (end !== 10 || !/^[0-9a-fA-F]{10}$/.test(value)) throw Error('Invalid ticket');
  return value;
}
```

The baseline returned the exact generated value at each of 1,024 consecutive start offsets (7 through 1,030 inclusive), including offsets 200 and 255 used in the live trials. Eight negative controls rejected absent or repeated markers, missing delimiters, wrong lengths, nonhex text, a nonstring report, and duplicate report fields. It used zero worker requests. This result applies to the known synthetic grammar. It does not measure parent tokens or general document interpretation.

### How much evidence does widening a paper review recover?

Append `--review-depth N` to either `--shared-review-passages` or `--review-passage-packet PAPER_ID` to take up to N ranked body paragraphs per question. The default is three. The same 139 questions had at least one complete annotator evidence set available in the body at every depth. Packet token totals cover all 178 flagged questions, including the 39 outside that coverage denominator.

| Maximum passages per question | Questions with a complete evidence set | Shared-layout input tokens |
|---:|---:|---:|
| 3 | 51 / 139 | 84,513 |
| 6 | 76 / 139 | 155,386 |
| 12 | 100 / 139 | 276,831 |

The first expansion recovered complete evidence for 25 additional questions at 70,873 additional tokens. The next recovered 24 more at 121,445 additional tokens. Even at depth twelve, 39 eligible questions still lacked a complete reference set in their retrieved passages. These are corpus-wide fixed-depth comparisons. For a retry, pass `--review-question ID` once per unresolved question alongside `--review-passage-packet PAPER_ID --review-depth N`. Use IDs from the original packet. At depth six, paper 1901.05389 took 4,018 tokens for the full packet. Selecting its first question alone took 1,248 tokens, and selecting its first two took 2,500. In each subset the ordered evidence IDs and passage text for each selected question matched the full depth-six packet exactly. These are retry packet sizes. An end-to-end cost comparison would also need the initial call, retry decisions, model usage and verified answers.

### Does a deeper retry help when the first answer already has support?

For paper `1901.05389`, the selected question `b03249984c26baffb67e7736458b320148675900` asks which baseline model was used. Its sole human annotation names AdaBoost and Random Forest. Two fresh Groq `openai/gpt-oss-120b` workers received the question plus its ranked passages at depths three and six, respectively. Each passage was rendered as one terminal row with its original passage ID. Both runs disabled native fallback, used `read_file`, and took two model requests.

| Run | Worker input / output tokens | Finding and checked citation |
|---|---:|---|
| Initial, three passages | 1,270 / 212 | AdaBoost and Random Forest, citing S11P1 |
| Fresh retry, six passages | 2,139 / 288 | Same two baselines, citing S11P1 |

S11P1 explicitly names both algorithms as benchmarks for the study method. A parent could verify that passage after the first answer. The forced retry consumed another 2,427 worker tokens and added no correct baseline or new cited support. This is a single successful first answer with one reference annotation. The retry ran as a new assignment, and the trial did not measure parent usage, a follow-up turn, or whether retries help when the first answer lacks support.

### Can retrieval recover the cited paragraph while its formula is missing?

From the flagged review questions in archive order, we selected the first whose top six contained a complete annotated evidence set absent from its top three. On paper `1808.04122`, question `1acfbdc34669cf19a778aceca941543f11b9a861` asks for convolution filter dimensions. Two annotators answered 1×3 and selected S1P5. A third marked the question unanswerable. S1P5 entered at rank six, but its extracted text represents the shape as `INLINEFORM10`.

Two fresh Groq `openai/gpt-oss-120b` assignments received the same question, an instruction to give dimensions only when established, and one terminal row per retrieved passage. Both used tools and disabled native fallback. At depth three the worker said numerical dimensions were missing (two requests, 1,137 input and 206 output tokens). At depth six it still withheld the dimensions and correctly identified the shape placeholder on row six (three requests, 3,575 input and 294 output tokens). Neither returned the requested passage IDs in a directly usable form. Manual inspection confirmed the deeper answer's row-six observation.

For this question, retrieving the complete annotated set still did not expose the numerical answer. Before widening retrieval again, a reviewer can check the formula-bearing original or request a figure or equation excerpt. The two workers saw only the archived text. A subsequent parent check recovered the answer from page 2 of the authors' PDF: the introductory paragraph gives the filter shape as 1×3, and section 2 defines the filter with those dimensions. Figure 1 on page 3 also distinguishes filter shape from the number of filters in the illustration. [CapsE, arXiv v3, page 2](https://arxiv.org/pdf/1808.04122v3#page=2)

### How often do formula placeholders appear in selected evidence?

Run `python bench/survey-qasper.py PATH_TO_TGZ --formula-marker-coverage` on the pinned test archive. Of 1,451 questions, 1,352 had at least one answerable annotation with nonblank selected evidence. In 118 of those questions every eligible annotation selected at least one passage containing a numbered `INLINEFORM` or `DISPLAYFORM` placeholder. Another 82 had both marked and marker-free reference sets, and 1,152 had only marker-free sets. The remaining 99 questions had no eligible reference. An independent word-token scan reproduced all four counts.

These counts measure placeholder presence anywhere in an annotator's selected passages. A marker may replace an unrelated equation. Whether the requested value is missing requires checking the question and the passage, as in the CapsE example above.

### Does grouping preserve an unknown answer?

A synthetic five-line document let us check a measured result beside an explicitly unmeasured outcome. The three fresh Minions delegations ran in the order below on the Groq route, model `openai/gpt-oss-120b`, with native fallback disabled. Each completed with one `read_file` call and two model requests.

```text
Fixture: document review of a synthetic caching study.
Training set contained 912 requests.
The evaluation set was held out and contained 137 requests.
Median response time decreased from 48 ms to 31 ms on the evaluation set.
Energy consumption was not measured.
```

Each task started with “Use read_file. Return one short answer per question, each with its supporting terminal:N citation.” and appended one or both questions in this order: “How many requests were evaluated?” and “How did energy consumption change?”.

| Task | Worker input / output tokens | Answer checked against source |
|---|---:|---|
| Request count alone | 784 / 130 | Correct. It reported 137 and pointed to line 3. |
| Both questions | 771 / 166 | Both correct. It reported 137 at line 3 and said energy was unmeasured at line 5. |
| Energy alone | 791 / 95 | Incorrect. “Energy consumption did not change because it was not measured” goes beyond line 5. |

Grouped worker input was 771 tokens versus 1,575 across the separate calls, and output was 166 versus 225. All three answers indicated the correct source line numbers on manual inspection. None of the installed server's receipts contained `sourceLines`. An offline replay at commit `9231200` supplied the three verbatim answers through a mocked provider and checked the full worker receipts against the synthetic input. It recovered line 3 for the count, lines 3 and 5 for the grouped answer, and line 5 for the energy-only answer, each with the exact source text. A correct pointer alone did not establish the claim about unchanged energy. This is one run per task on one synthetic document. Parent usage, billing, and repeatability were unmeasured.

### Can a worker keep a measured result with the right study?

Two synthetic studies reported identical latency changes. Only B measured energy. The capture in the first run was:

```text
Study A: median latency fell from 48 ms to 31 ms.
Study A: energy per request was not measured.
Study B: median latency fell from 48 ms to 31 ms.
Study B: measured energy per request fell from 14 J to 11 J.
```

The second run swapped the two complete study blocks. Both fresh delegations received the same task: “Use read_file. For A then B: what change in energy per request can be established? Give one sentence per study, cite terminal:N for each.” Both used Groq `openai/gpt-oss-120b`, with native fallback disabled, one `read_file` call and two model requests per run.

| Source order | A finding and cited line | B finding and cited line | Worker input / output tokens |
|---|---|---|---:|
| A then B | Change cannot be established (2) | 14 J to 11 J, down 3 J (4) | 783 / 262 |
| B then A | Energy was unmeasured (4) | 14 J to 11 J, down 3 J (2) | 767 / 207 |

Manual comparison with the supplied rows confirmed all four claim-to-study assignments and all four line references. The installed server omitted `sourceLines` on both receipts. In the reversed order the worker left the implication for A implicit. This pair tests attribution under a block swap on one short fixture. It provides no estimate of cross-study accuracy on real papers.

#### Can a high paragraph search score establish that a paper answers the question?

On the pinned Qasper split, every available annotation marked 1,208 questions answerable and 79 unanswerable. The replay excluded 164 questions without a single agreed label or a searchable body. BM25 returned a positive top paragraph score for all 1,287 included questions. In the 60 papers containing both labels, pairing each answerable question with each unanswerable question in the same paper gave 180 comparisons. The answerable question scored higher in 106 and the unanswerable question scored higher in 74, with no ties. Word overlap gave 107 and 73 respectively. Papers with more eligible pairs contribute more comparisons.

Use the search score to choose passages for a worker to inspect. Require the cited text to supply the requested fact and permit an insufficient-evidence answer when it does not. The comparison tests ordering by the raw top score. Threshold calibration, question-length adjustment and worker accuracy are separate evaluations. Reproduce with `python bench/survey-qasper.py PATH_TO_TGZ --method bm25 --answerability`.

A paired live pilot used paper `1708.05521`. In archive order, select the first paper with one unanimously answerable and one unanimously unanswerable question whose BM25 neighbor handoffs each contain at most 6,500 bytes of paragraph text. Require a complete annotated evidence set in the answerable handoff. Choose the first qualifying question of each kind. Human labels and reference answers stayed out of the two independent Groq GPT-OSS 120B inputs. Both prompts asked for an answer from the supplied passages or an explicit insufficient-evidence response.

For question `622efbecd9350a0f4487bdff2b8b362ef2541f3c`, the worker correctly abstained: sections 3 and 4 discuss the authors' own lexicon choices, while the question asks what the top teams did. All four annotations marked the question unanswerable. For `4137a82d7752be7a6c142ceb48ce784fd475fb06`, it identified the Weka baseline and cited section 4, paragraph 1. All four annotations named Weka. The parent checked both responses against the supplied passages. Each turn used two requests, with 1,968 input and 220 output tokens for abstention and 1,683 input and 187 output tokens for the baseline answer. This selected pair tests the two behaviors once each. Population accuracy and savings against direct reading remain unmeasured.

Run `python bench/survey-qasper.py PATH_TO_TGZ --paired-index` to reproduce the evaluation pool. Of the 60 papers with both answerability labels in the within-paper comparison, 35 met the handoff criteria for both questions. The first live trial used pair 1 of those 35. The index includes the expected answerability label for scoring. To keep the worker blind, give it only the corresponding `--method bm25 --question-id ID` handoff and use the same instruction for both questions. The selection requires retrievable evidence on the answerable side, so results on this pool would measure answer selection and abstention after retrieval.

The same blinded prompt and Groq GPT-OSS 120B route were used on pair 2, paper `1906.08871`. For `a77d38427639d54461ae308f3045434f81e497d0`, the worker named all five EEG feature types and cited section 6, paragraph 1. All four human answers included the five types. Two also included the 155 channel-feature combinations, and one additionally included features of the separate speech signal. The parent accepted the response to the question about EEG feature types after reading the cited paragraph. For `010fd15696580d9924ac0275a4ff269005e5808d`, the worker reported insufficient evidence about the baselines, agreeing with all three human annotations. It gave no passage citation for its abstention. The two turns used 1,517 input and 221 output tokens for the feature question and 1,084 input and 104 output tokens for the baseline question, each over two requests. Across the first two pairs the worker gave two supported answers and two correct abstentions. These four turns cover two of 35 papers selected for this evaluation.

For two questions on the same paper, how much would a combined handoff repeat? On the 35 fixed pairs, 30 shared at least one selected paragraph. The 70 separate inputs contained 540 paragraph occurrences and 270,130 bytes of source text. Taking the union by section and paragraph within each paper left 435 passages and 215,729 bytes, removing 54,401 bytes (20.1%). Five pairs shared no positions. Reproduce with `python bench/survey-qasper.py PATH_TO_TGZ --paired-overlap`. This counts only original UTF-8 paragraph text and excludes questions, labels and separators. A combined worker could see evidence originally selected only for the other question. Retain each question’s allowed passage IDs to compare answer quality on the same evidence. The 35-pair corpus comparison measures source bytes only.

On the two previously tested papers, one fresh Groq GPT-OSS 120B turn per paper received both questions, the union of their passages in document order, and an explicit list of allowed passage IDs for each question. The two combined turns again yielded two supported answers and two correct abstentions. The parent checked the Weka citations (S4P1 and S9P1), the EEG feature list (S6P1), and both abstentions against their allowed passages. For paper 2 the two questions shared no passage positions.

| Worker usage across four questions | Provider requests | Input tokens | Output tokens | Total tokens |
|---|---:|---:|---:|---:|
| Four separate turns | 8 | 6,252 | 732 | 6,984 |
| Two combined turns | 4 | 4,669 | 1,169 | 5,838 |

The combined turns used 16.4% fewer reported worker tokens overall and produced longer answers. Per-paper totals fell from 4,058 to 3,381 and from 2,926 to 2,457. Fewer worker calls can reduce repeated instructions even for disjoint passages. This comparison used one run per arm per paper, with separate runs first. The combined worker could see the whole union, so passage restrictions depended on following the prompt. Parent usage and billed cost were unmeasured.

Use two same-paper question IDs from the evaluation index in `python bench/survey-qasper.py PATH_TO_TGZ --combine QUESTION_A QUESTION_B`. This prints each passage once per location and preserves the supplied question order. Ask for a separate cited answer or abstention for each question.

## Sizing research batches when several questions use one paper

Across all 1,451 questions on 416 Qasper papers, how much text must a worker read at once? For each question, select its top three BM25 body passages and their immediate neighbors as above. Within a batch, send each selected location once. Pair adjacent questions in dataset order, leaving the final question alone when the count is odd. The whole-paper batch includes the passages selected by all questions on that paper. Selection and grouping use no answer annotations.

| Questions per batch | Batches | Total UTF-8 passage bytes | 95th percentile bytes per batch | Largest batch in bytes |
|---|---:|---:|---:|---:|
| One | 1,451 | 6,819,487 | 7,632 | 22,274 |
| Up to two | 828 | 5,759,790 | 11,628 | 26,405 |
| All questions on each paper | 416 | 4,210,686 | 18,496 | 27,612 |

Pairing reduced total passage bytes by 15.5%, while the 95th-percentile batch grew by 52.4%. Grouping all questions on each paper removed 38.3% of source bytes and more than doubled the 95th-percentile batch. Before delegating, size the actual passage union for the intended worker and allow room for questions, labels, instructions and answers. Reproduce the table with `python bench/survey-qasper.py PATH_TO_TGZ --batch-sizes`. Percentiles use nearest rank across batches. These are offline payload measurements. Answer quality, provider tokenization and parent usage across this split remain unmeasured.

## Finding figure and table evidence in a paper review

On the Qasper test split, 253 of 1,451 questions had an answerable human annotation that selected a figure or table. For 105 questions, every answerable annotation with recorded evidence included a visual. For 139, an alternative annotation cited only paragraphs found verbatim in the paper body. The other nine had an annotation without a selected visual whose references could not all be matched to body paragraphs.

How many images should a paper-review worker receive? Among 253 Qasper questions with at least one visual reference, the minimum number of distinct visuals in an answerable annotation with recorded evidence was zero for 148 questions, one for 96, two for eight and three for one. Pooling all annotations would exceed the worker's three-image limit on four questions. For example, two annotators named an ensemble as the best-performing model in paper `1802.09233`. One cited Tables 3 through 6 and the other cited only Tables 3 and 4. Preserve each answer with its own evidence set when choosing images. These are annotation counts; the replay does not establish that the shortest set suffices to answer correctly. Reproduce the distribution with `--visual-evidence`.

Can several questions share one image? For 201 questions, all answerable annotations with visual evidence pointed to a single distinct caption per question. Grouping by paper ID and resolved image filename produced 186 groups: 174 singletons, ten pairs, one triple and one group of four. In paper `1603.00957`, three questions cited Table 1 for the baselines, previous best system and improvement. A worker could inspect the table once and return three separately keyed answers with their row or column evidence. Under one transmission per group this would use 186 image attachments instead of 201. The grouping uses annotation labels retrospectively; accuracy, actual transmissions and token savings remain unmeasured. A separate [synthetic image trial](bench/receipts/shared-image-questions.json) compared two questions about the same six digits. We ran left alone, both together, then right alone on Groq qwen/qwen3.8-27b. All three replies gave the expected values; only right alone returned raw JSON. The combined reply used 1,436 input and 22 output tokens. The two successful individual attempts together used 2,850 input and 22 output tokens. The right-only run also had an earlier attempt with incomplete usage. The 1,414-input-token difference compares successful worker attempts on one synthetic figure. We did not measure parent usage or research-table accuracy.

For a live replication on the real table, score three answers separately. Table 1 on PDF page 6 has twelve prior-system rows above the authors' four configurations. For the list question, compare author/year pairs, preserving distinct works by the same authors. For the previous-best question, require Yih et al. (2015), with average question-wise F1 of 52.5 if a score is given. For the improvement, the authors' best row is 53.3, an absolute gain of 0.8 F1 points. Comparing 53.3 with their own 44.1 configuration answers a different question. One Qasper annotation spells Bordes as Border; accept the spelling printed in the table. These checks establish a reference for scoring future image trials. [Original table and discussion](https://arxiv.org/pdf/1603.00957#page=6)

We ran [the three questions on the published Table 1 crop](bench/receipts/qasper-table-grouped-vision.json), once together and once separately per question, on Groq qwen/qwen3.8-27b. The grouped reply scored 3/3, including all twelve prior rows. The separate replies scored 2/3: the gain-only answer gave 1.0 instead of 0.8. The grouped call reported 1,464 input and 161 output tokens; the three successful separate attempts reported 4,280 input and 197 output tokens in total. Two separate calls also had a rate-limited attempt with incomplete usage. These are worker measurements on one cropped table with one fixed question order. No parent session was benchmarked. A fresh single-question delegation on the same crop asked for both row labels, both scores and the gain. Groq returned the correct rows and values; decimal subtraction independently reproduced its 0.8-point answer. This reply used 1,430 input and 93 output tokens versus 1,429 and 9 for the original incorrect gain-only reply. Asking for evidence made this answer checkable at an extra 84 output tokens across the two successful attempts. One retry cannot establish the effect on accuracy across tables.

Local baseline on the same PDF: select the page and crop from the trial receipt and call PyMuPDF `page.get_textbox` on that rectangle. The embedded text yielded 475 UTF-8 bytes in 36 lines. Between the column headers and caption, the standalone `This work` line separated twelve prior systems from four new configurations. Each group alternated row label and numeric score. Taking the maximum in each group and subtracting the decimal scores reproduced all three reference answers without a provider request. This baseline assumes the table has already been located and its reading order checked. The 475 bytes measure the extracted text, not tokens billed to a host. To locate the table without the saved coordinates, run `uv run --with pymupdf python bench/replay-qasper-table.py paper.pdf` on the pinned PDF. Across eleven pages, the short label Table 1 matched four locations on two pages. The full caption matched once. PyMuPDF found one table above it in that column on page 6. Its four extracted rows contain multiline cells: splitting the baseline and new-system cells into aligned label/score pairs recovered all sixteen entries and the same gain. This layout-specific replay checks the PDF hash and group headers.

The 391 annotations selecting visuals contained 456 figure or table references, counting each distinct reference once per annotation. Each reference matched exactly one caption in its own paper after removing the dataset's `FLOAT SELECTED: ` prefix. Across 416 papers, 212 of the 393 distinct image filenames occurred in multiple papers. Of the 456 uniquely matched annotation references, 447 pointed to a filename used by another paper. For example, 117 papers list `2-Figure1-1.png`. Preserve the paper ID with the filename when staging figures for parallel workers. In a live two-image check, the worker received first-paper/figure.png (427951) and second-paper/figure.png (803264), with their paths listed in attachment order. Groq qwen/qwen3.8-27b associated both codes correctly in forward order but wrapped its JSON in a code fence. When the attachments were reversed, it returned valid JSON with the two codes swapped. The two completed replies used one request and 2,705 input tokens each, with 43 and 28 output tokens respectively. An earlier reverse-order attempt was rate-limited; a Gemini-lite control was disabled. Replay with `node bench/vision-controls.mjs groq-vision --paired` for two fresh codes. The replay reports the response format and checks each path against its expected code. The replay also reports `schemaCorrect`: the object must contain exactly the requested paths with string values. An extra key or an unquoted number spelled exactly like its expected code can preserve attribution while failing the schema. Strict success requires raw JSON, the requested schema and correct attribution. A single Markdown fence can preserve correct attribution while failing the strict pass criterion. Missing answers and ambiguous duplicate-key mappings leave attribution unknown. This single pair shows why reading both numbers correctly is insufficient to verify which paper supplied each number. In a follow-up, Minions also placed each workspace-relative path immediately before its image. With fresh codes 889687 and 649279 the same Groq model matched both paths in both orders, including the reverse-order retry after a rate limit. Each completed reply took one request, 2,725 input tokens and 43 output tokens. Both wrapped the object in a Markdown fence and failed the raw JSON check. The two designs used different digit pairs, so this does not isolate the effect of label placement. The test archive lists captions and image filenames and omits the image files. A caption match can locate a table while leaving its cell values unknown. When the requested value is missing from the prose and caption, obtain the referenced page or image and have a vision worker cite the relevant row and column. An annotator's visual selection alone cannot establish that a text answer is impossible.

Reproduce with `python bench/survey-qasper.py PATH_TO_TGZ --visual-evidence`. These counts measure annotated evidence choices and caption lookup. Vision-worker accuracy on this corpus remains unmeasured.

A literal question-word filter would have missed all 253. Across 1,451 questions, only six used the English word table, figure or fig (including plurals, case-insensitive whole words). None of those six had an answerable annotation selecting a visual. For example, one asked how tables were extracted from HTML. This measures overlap with annotated selections on this corpus. For those 253 questions, we searched the captions with BM25 using only the question words, breaking ties in source order. A shortlist scored a hit when it contained all selected visuals from at least one answerable annotation that cited a visual. At one image, BM25 found a complete visual set for 73 questions and paper order found one for 36. At three images, the counts were 157 and 119. The BM25 shortlist still missed every complete visual set for 96 questions. Third and fourth place had identical scores for 83 of the 253 questions. Reversing only the order within equal scores lost 16 top-three hits and gained 22, changing the outcome for 38 questions. A single-question caption search now flags a tie across third place so the reviewer can inspect additional captions before selecting images. These two orderings do not bound the possible results across all tie permutations. In a [paired-count interpretation trial](bench/receipts/qasper-caption-paired-counts.json), a Groq worker read a three-line aggregate and recovered 163 reverse-order hits, a net gain of six, and 38 questions changing status. It correctly explained why the two hit totals alone cannot recover the 38. With 157 and 163 hits among 253 questions, the overlap could range from 67 to 157, giving between 6 and 186 changes. The worker used two requests and reported 772 input and 571 output tokens. Local arithmetic suffices for this check. To inspect every caption tied at the cutoff, add `--include-caption-ties` to `--caption-search QUESTION_ID`. Across the 253 questions, this expanded the review from 745 to 1,043 caption rows and raised complete visual-set hits from 157 to 194. The largest shortlist had 13 rows. These are captions available for local inspection before choosing any image to send. Grouping the 253 questions by paper reduces repeated inspection: the 745 top-three entries refer to 632 distinct paper-and-row pairs, and the 1,043 expanded entries to 854. Keep each question's shortlist and rank when sharing those rows. The 189 repeated expanded entries measure reuse opportunities, not inference tokens or time saved. Replay the serialized payload comparison with `--caption-retrieval --caption-packet-tokens` and js-tiktoken 1.0.21. Across 188 papers, compact inline JSON used 57,982 o200k_base tokens. Storing each caption row once per paper and referencing its row index in question order used 52,683. The linked layout was smaller for 49 papers. Selecting the smaller encoding per paper used 51,168 tokens (11.8% below always-inline). All questions, filenames, caption text and ranks round-tripped. These totals exclude images, message framing and model calls. Export the smaller layout for your own selection with `--caption-packet PAPER_ID QUESTION_ID [QUESTION_ID ...]` on the same archive. It ranks captions from the question text, includes ties at third place and preserves the requested question order. The compact UTF-8 JSON contains captions and filenames only as visual evidence; images must be obtained separately. Text evidence that an annotation might also require is outside this score.

Can a worker preserve each question's rank when two questions reuse the same caption rows? In a [synthetic paired trial](bench/receipts/caption-rank-attribution.json), Groq openai/gpt-oss-120b correctly identified both first-ranked files and their counts in each layout, including a missing count. The inline reply was valid JSON. The linked reply appended a citation comment and failed strict JSON parsing. Both used two requests. The inline run reported 910 input and 297 output tokens, and the linked run reported 874 and 487. This is one trial per layout on a text-only packet.

Use `--caption-retrieval` to replay the comparison or `--caption-search QUESTION_ID` to return up to three candidate captions with their image filenames. Each candidate reports its matched question words. A candidate with an empty list has basis `paperOrder` because BM25 gave it zero. Keeping only positive matches reduced top-three coverage from 157 to 129 questions and top-one coverage from 73 to 71. Paper-order candidates can therefore be worth inspecting, but their rank alone supplies no lexical evidence. If the candidates omit the relevant measure or entity, check references in the body before selecting a page for a vision worker.

## Distinguishing covering index scans from range searches

Run `python bench/replay-sqlite-range.py` to populate 36,600 rows with fixed-width ISO dates, build a date index and query February in a leap year. One predicate takes a seven-character prefix. The other uses an inclusive February 1 lower bound and an exclusive March 1 upper bound. Both returned the same 2,900 ordered date and ID pairs and matched the independently constructed expected sequence.

| SQLite 3.53.1 plan | Reported access | Progress callbacks at interval one |
| --- | --- | ---: |
| Prefix expression | SCAN using covering index | 155,112 |
| Half-open range | SEARCH using covering index with two bounds | 14,520 |

The index supplies the date and the row ID in both cases. Only the second plan reports a bounded index search. The counts cover execution with the local progress handler enabled and are version-specific. Wall time was not measured. Given the predicates and plan lines, Gemini 3.5 Flash Lite distinguished both access paths and correctly qualified the scope of the rewrite. It used 676 input and 176 output tokens across two requests. No parent-token comparison was run. [SQLite query-plan guide](https://sqlite.org/eqp.html)

### Matched host pair on two SQLite plan lines

Two fresh Claude Code sessions used claude-sonnet-5-5, the same MCP configuration, plan excerpt and four-field question. The direct session answered without tools. The delegated session was instructed to call Gemini Lite once on the same evidence and verify its answer. Both returned the four correct field values. Only the direct answer satisfied the standalone JSON scoring rule; the delegated answer appended an explanation after its fenced object.

| Arm | Input | Cache write | Cache read | Output | Host tokens incl. cache | CLI duration |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 2 | 5,512 | 0 | 39 | 5,553 | 1.190 s |
| Delegated | 4 | 3,189 | 8,390 | 441 | 12,024 | 6.658 s |

The completed Gemini 3.5 Flash Lite attempt reported 1,051 input and 70 output tokens in addition to the host totals. An earlier direct launch ended in an API error with zero reported tokens. Both comparison arms then used the existing subscription sign-in. This is one direct-first pair with different cache states, synthetic inputs and no billing measurement. Use a direct read when the parent already has the two plan lines. Run `python bench/compare-sqlite-plan-host.py NEW_OUTPUT.jsonl` to record a fresh pair on a configured host. [Host answers, usage and worker receipt](bench/receipts/sqlite-plan-host-pair.json)

### Equal row counts can hide a changed result

The replay then inserts two month-only strings, 2024-02 (ID 36600) and 2024-03 (ID 36601). The original prefix query and the day-bounded range each return 2,901 rows. The range loses the February record and picks up the March record because each short string sorts before its corresponding first-of-month date. Counts alone would approve the rewrite.

On this TEXT column with default binary collation, bounds of 2024-02 inclusive and 2024-03 exclusive matched the original ordered pairs in the extended fixture. A separate alternative kept the original predicate and added an index on substr(stamp, 1, 7), stamp. SQLite 3.53.1 used a covering search in both cases, with 14,525 and 14,517 progress callbacks respectively. This compares the original textual grouping semantics. Whether a month-only value represents a valid event date is a separate application decision. This control ran locally.

## Interpreting overlapping trace spans

OpenTelemetry spans carry a parent ID and start and end timestamps. To measure how much of a parent's wall-clock window its observed children cover, clip the direct-child intervals to that window and measure their union. Run `python bench/survey-span-overlap.py JAEGER_UI_CHECKOUT` on a clone containing the [pinned Jaeger UI fixtures](https://github.com/jaegertracing/jaeger-ui/tree/ca1ef95aefb2985fcf58d9bf04086c5c71aa1fa9/packages/jaeger-ui/src/components/TracePage). In three selected fixtures with 74 spans, 42 spans had at least one observed direct child. One parent had overlapping child intervals inside its window. This measures the fixtures only. [OpenTelemetry trace model](https://opentelemetry.io/docs/concepts/signals/traces/)

A synthetic control uses a 100 ms parent and three child intervals spanning -5 to 60, 30 to 80, and 90 to 120 ms on the same clock. Their clipped durations sum to 120 ms, but the union covers 90 ms, leaving 10 ms without a listed child. Gemini 3.5 Flash Lite calculated all three values and correctly withheld claims about CPU usage and end-to-end speedup. The local replay verifies the interval arithmetic. The worker reported 651 input and 456 output tokens over two requests. No host-token comparison was run.

### Selecting trace evidence before delegation

Run the fixture command with `--evidence` to emit one compact JSON row per fixture, or use `python bench/survey-span-overlap.py --file TRACE.json` on a local OTLP JSON export with resourceSpans and scopeSpans. The local path requires no checkout. Each report counts observed spans and parents and lists only parents with overlapping direct children. Attributes, log events and operation names are omitted.

The three pinned inputs totaled 93,325 bytes. The three evidence rows totaled 506 UTF-8 bytes with LF terminators, including fixture names, source byte counts, trace and span IDs. Both entry points returned the same span measurements. Parent 0000000000000012 in testTrace.json lasted 10 ms. Its two children summed to 17 ms, covered 9 ms and left 1 ms uncovered. This byte comparison applies to the specific overlap question. No parent-model token or cost measurement was made.

### What can a partial trace establish?

The replay also checks 2,500 synthetic spans across 1,000 trace IDs. All traces reuse the same parent and child span IDs. Each supplies two overlapping child intervals, while only 500 supply the parent window. The selector verifies 500 observed parents, each with 80 ns covered. It separately reports 500 missing parents referenced by 1,000 children. Reusing a span ID across traces never supplies a missing parent window. Uppercase and lowercase encodings of the same hexadecimal ID match within one trace.

When missing parents are present, local-file output adds missingParents and childrenWithoutObservedParent. These counts identify references whose target was absent from the input. Even an export in which every parent reference resolves can omit entire children, so overlap measurements describe only the supplied spans.

For a bounded handoff, add `--top 3` to return up to three parents and the full overlappingParents count. Ranking uses summed clipped child duration minus covered duration, with trace and span IDs breaking ties. This ranks the amount that adding durations would double-count, not predicted latency savings. The 2,500-span control places a larger overlap among 499 equal smaller ones and checks which three IDs survive even after reversing input order. Use `--top 0` for counts only.

## Reviewing behavior after a clean merge

A study mined 117,218 merge scenarios from 208 Java projects and used merging, compilation and testing to distinguish textual conflicts from build and test conflicts. The Minions replay below is a synthetic control inspired by that distinction. [A Characterization Study of Merge Conflicts in Java Projects](https://people.cs.vt.edu/nm8247/publications/Bowen-TOSEM-2022.pdf)

Run `python bench/replay-clean-merge.py` with Git installed. The replay builds two three-way merges using git merge-file. The left branch changes worker count, the right changes batch size, and the contract limits their product to 24. Both merges exit successfully. Applying the same check to all four states isolates the interaction.

| Case | Base | Left | Right | Merged | Merged verdict |
| --- | ---: | ---: | ---: | ---: | --- |
| A | 8 | 16 | 16 | 32 | Exceeds 24 |
| B | 8 | 16 | 12 | 24 | Meets limit |

Gemini 3.5 Flash Lite received the contract and branch changes without the measured products. It identified the interaction and classified both pairs correctly, including the inclusive boundary in B. For B it gave the right branch's two operands without spelling out their product. The executable replay checks all eight products locally. The worker used 651 input and 450 output tokens over two requests. This small trial did not measure host-token savings or performance on real merge conflicts.

### When a failing parent masks a new merge failure

Two further replay cases add a second check limiting retries to three. In both cases the left parent requests four retries. The base and right parent pass, while the left and merged states fail. Those four aggregate statuses are identical in C and D.

| Case | Failed on left | Failed on merge | First observed on merge |
| --- | --- | --- | --- |
| C | retry_limit | retry_limit, capacity | capacity (32 exceeds 24) |
| D | retry_limit | retry_limit | none (24 meets the limit) |

The replay runs both checks on all four states and verifies the failed IDs. A local set difference distinguishes these two controlled cases without inference. For real CI, establish that the same checks ran with comparable inputs before interpreting a missing failure. A repeated test ID can also fail for a different reason, so retain its assertion or diagnostic when attributing a regression.

## Reviewing Git line-ending policy across checkouts

Of 41 named templates in the pinned gitattributes corpus, 18 had a noncomment rule line with an explicit eol=lf or eol=crlf token. The Common template requests CRLF for CSV and LF for shell scripts. The replay applies that template in a temporary repository with core.autocrlf=false. It creates a CSV with LF and a shell script with CRLF, stages them and writes a fresh copy from the index to a separate directory. Run `python bench/survey-git-eol.py ARCHIVE.zip` with the [pinned template archive](https://codeload.github.com/gitattributes/gitattributes/zip/2c20a14833a5ab196c7fc3effcc72ef4e895f4d4).

| File | Staged bytes | Working file after staging | Fresh copy from index |
| --- | --- | --- | --- |
| data.csv | LF | LF | CRLF |
| build.sh | LF | CRLF | LF |

The replay asserts all six byte sequences. Given only the two ls-files --eol rows, Gemini 3.5 Flash Lite correctly identified all six endings and explained why staged LF alone cannot establish working-file conformance. It used 625 input and 316 output tokens across two requests. Local Git and byte inspection supplied the baseline without inference. This measured interpretation accuracy on two controlled files; host-token savings were not measured. [Common template](https://github.com/gitattributes/gitattributes/blob/2c20a14833a5ab196c7fc3effcc72ef4e895f4d4/Common.gitattributes)

## Checking ignore rules for a repository inventory

Across 316 named .gitignore templates in the pinned github/gitignore archive, 42 contained lines beginning with an exclamation mark, with 252 such lines overall. These counts describe the templates, not how frequently a rule matches in real projects. Run `python bench/survey-gitignore.py ARCHIVE.zip` with Git installed and the [pinned template archive](https://codeload.github.com/github/gitignore/zip/5e329a286aeb62cf9f7ffa6cf8721c4c3caae5b4).

The replay builds an isolated repository with the complete Node template and seven synthetic, untracked paths. Git classified three as ignored and four as visible. Its verbose output named line 71, `!.env.example`, for both the root and src copies. Under node_modules, line 41 excluded the parent directory. The root Yarn cache was ignored, while a patch under .yarn/patches and a cache under src/.yarn were visible. Check ignore status and the matching pattern separately: verbose output can name an exception for a visible path.

Given the relevant rules and the seven paths, Gemini 3.5 Flash Lite agreed on six final decisions. It initially called src/.env.example visible but reversed itself and incorrectly described the slashless exception as root-only. Git resolved the question locally without inference. The worker used 1,830 input and 757 output tokens in four requests. This comparison measures path verdicts only. [Pinned Node template](https://github.com/github/gitignore/blob/5e329a286aeb62cf9f7ffa6cf8721c4c3caae5b4/Node.gitignore)

The replay also places identical one-line nested ignore files containing `!.env.local` under `src/` and `node_modules/pkg/`. Git reports `src/.env.local` as visible and identifies line 1 of `src/.gitignore`. For `node_modules/pkg/.env.local`, it reports the root template's `node_modules/` rule at line 41. The ignored parent prevents the nested exception from taking effect. When explaining a missing file, query the exact path and quote Git's winning rule and source file. Finding an exception by searching the repository alone can give the wrong answer.

### Listing tracked paths and matching ignore rules in bulk

The same replay stages the empty .env.local fixture in its temporary repository. Git lists the path in the index and ordinary check-ignore returns status 1 for it. With --no-index the rule query returns status 0. A matching ignore rule therefore cannot establish that a file is absent from the index.

One local batch query then checks 1,024 hypothetical paths containing spaces and accented characters, using four cases in each of 256 directories. Git returns 512 positive matches, 256 explicit exceptions and 256 paths with no matching rule. The replay verifies every pathname byte and pattern in input order, including empty rule fields. Use NUL-delimited input and verbose non-matching output when every requested path needs a result. No worker calls or host-token measurements were made for this control. [Git check-ignore output format](https://git-scm.com/docs/git-check-ignore#_output)

## Checking resource ownership after a context manager exits

In 755 Python files under CPython 3.12.0 Lib outside test and tests directories, an AST scan counted 86 synchronous methods defined directly on classes with the name __exit__. This inventory excludes inherited methods, generated context managers and C implementations. It identifies review candidates without classifying their resource behavior.

The wave writer was one selected case. On Python 3.12.16 we tested a string filename and a caller-supplied BytesIO, each with normal exit and a body exception. The writer declared two frames and wrote one using writeframesraw. In all four cases we reopened the output and read a one-frame header and the original byte. The writer released its reference in all four cases. Only the stream it opened from a filename was closed. Both exceptional runs propagated the original exception object. Run `python bench/survey-context-cleanup.py Python-3.12.0.tar.xz` with the [official source archive](https://www.python.org/ftp/python/3.12.0/Python-3.12.0.tar.xz).

Gemini 3.5 Flash Lite read numbered excerpts without the runtime outcomes and correctly predicted both exceptional cases. Its description of patching needs one qualification: the source checks for a length mismatch before calling the patch method. The replay deliberately creates that mismatch. The worker reported 1,063 input and 551 output tokens across two requests. Cleanup failures and parent-token savings were outside the trial. [CPython wave writer](https://github.com/python/cpython/blob/v3.12.0/Lib/wave.py#L580-L592)

## Reviewing Python mutable-default warnings

The CPython 3.12.0 source archive contains 163 list, dict or set literal parameter defaults across 755 library Python files outside directories named test or tests. Each parameter counts separately. Factory calls and lambdas are outside the scan. A literal establishes how a default is created, but its use and lifetime determine whether callers share mutable results. Run `python bench/survey-mutable-defaults.py Python-3.12.0.tar.xz` with Python 3.12 and the [official source archive](https://www.python.org/ftp/python/3.12.0/Python-3.12.0.tar.xz).

Three selected sites illustrate the decision. In multiprocessing.managers.MakeProxyType, repeated calls with the same name and exposed methods return the same class. A fresh cache per call loses that identity. The pure-Python ElementTree constructor unpacks the default mapping into a new attribute dictionary. Mutating one element's attributes leaves the other untouched. In difflib, a nested helper keeps line numbers between calls within one diff. A separate diff starts again at one. We verified these three behaviors on the installed Python 3.12.16 runtime, separately from the 3.12.0 source scan.

Gemini 3.5 Flash Lite used read_file on selected, numbered excerpts. It identified the cache and counter but called the independent Element attributes a leak and treated intentional counter sharing as accidental. We rejected its review. The two requests reported 861 input and 587 output tokens. These examples do not establish a defect rate among the 163 defaults or measure parent-token savings.

### An identical implementation under two collector contracts

Run `python bench/survey-mutable-defaults.py --controls` on Python 3.12. Each collector returned `["red"]` and then `["red", "blue"]` across two submissions. A new collector returned only its own first label. Collector A promises a cumulative history per collector. Collector B promises a separate record per submission. A meets its contract. B's second result should contain only blue.

Gemini 3.5 Flash Lite read the two observed rows without the implementation or expected labels. It supplied the correct expected second result for both collectors but marked A for a fix and B to keep. Both verdicts contradicted its own expected values. The parent rejected the answer. The worker reported 707 input and 106 output tokens across two requests. This synthetic control shows a simple verification opportunity: compare the worker's stated expected values with the actual outputs locally before acting on a change recommendation. It does not measure how often such contradictions occur.

## Email attachment handoff

Run `python bench/mime-attachment-triage.py` to generate four synthetic messages, serialize and parse them, and print the verified plain-text bodies and top-level attachment filenames. Each message contains an HTML alternative with an inline logo. The local parser recovered both CSV filenames in the first two messages and an empty attachment list in the last two. The worker received only the four JSON rows. This fixture uses Python's immediate-part attachment iteration on a mixed or alternative root. Nested forwarded messages would require their own inventory. [Python email message API](https://docs.python.org/3/library/email.message.html#email.message.EmailMessage.iter_attachments)

Gemini 3.5 Flash Lite used read_file and identified all four primary dispositions. M1 left the corrected version ambiguous, M2 identified schedule-B.csv, M3 promised a later delivery, and M4 referred to an absent attachment. In M2 the worker also said the original was promised later, although the body said it was already attached and both files were present. Three of four complete row answers were accurate. The parent checked the row numbers against the fixture and recorded the overall answer as incorrect. The worker reported 736 input and 97 output tokens over two requests. No parent-token comparison was run.

#### Attachment inventory on 48 CPython email fixtures

Run `python bench/survey-cpython-email.py Python-3.12.0.tar.xz` with the [official source archive](https://www.python.org/ftp/python/3.12.0/Python-3.12.0.tar.xz). The replay verifies its SHA-256 digest and reads the 48 msg_*.txt fixtures from the email test directory. On Python 3.12, 25 messages had immediate attachment candidates. Of those, 20 included at least one candidate without a filename. Four of the 48 had named parts outside the immediate candidate list. Eleven had a parser defect recorded on at least one part. These counts overlap and describe parser test cases, not the prevalence of problems in user mail.

Two fixtures show why simply collecting every filename also gives an incomplete picture. In msg_04.txt, two different text/plain parts have the same filename and only one appears in the immediate candidate list. In msg_36.txt, the immediate list is empty, while a nested message/external-body part names a document. That name alone cannot establish that the document bytes arrived. Preserve the MIME path, type, disposition and any parser defects when a delivery decision depends on them. All counts were computed locally without worker calls.

### Finding a hidden failure in a merged JUnit report

GitLab documents that duplicate test names can cause later results to disappear from the test report. The job script determines the exit status. This synthetic example puts both shards in one XML document with a known order and uses identical class and name attributes for the duplicate. [GitLab unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)

```xml
<testsuite name="combined">
<!-- shard A -->
<testcase classname="Cart" name="round_trip"/>
<testcase classname="Cart" name="empty"/>
<!-- shard B -->
<testcase classname="Cart" name="round_trip"><failure>GBP rounded to 1.99 instead of 2.00</failure></testcase>
<testcase classname="Cart" name="refund"><error>fixture missing</error></testcase>
</testsuite>
```

A local XML parse found four cases. Keeping the first occurrence leaves two passes and the refund error visible. The later round_trip failure disappears. The XML provides no job exit status. For a real discrepancy, preserve artifact order, inspect the raw duplicate entries and check the job exit separately.

One Minions worker on gemini/gemini-3.5-flash-lite read this capture and returned all three conclusions. Its receipt quoted lines 3, 6 and 7 exactly and reported 689 input and 144 output tokens across two requests. The parent verified the quotes and accepted the answer. This was a diagnostic accuracy check on a synthetic report. Host token savings and GitLab UI behavior were not measured.

#### Duplicate identities in two public CI fixture collections

Replay with `python bench/survey-junit-duplicates.py junitparser.zip xunit-plugin.zip`. Download the two pinned source archives in argument order. The script checks their SHA-256 digests. [junitparser archive](https://codeload.github.com/gastlygem/junitparser/zip/d601dd866f68c6b45204b9112a16f2b8eab95282) · [Jenkins xUnit plugin archive](https://codeload.github.com/jenkinsci/xunit-plugin/zip/0afa700702a6617f483cfd9407711976dc0bd74a)

| Fixture directory | XML files | JUnit report roots | Named cases | Reports with duplicate identities | Repeated identities | Identities with mixed outcomes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| junitparser tests/data | 6 | 6 | 14 | 0 | 0 | 0 |
| Jenkins xUnit plugin src/test/resources | 281 | 163 | 2,854 | 10 | 62 | 7 |

Three Jenkins Check input fixtures also have a root named `testsuites`. Their namespace is `http://check.sourceforge.net/ns` and their children use Check’s `suite` format. The replay excludes those inputs from the JUnit denominator. For diagnostic projection, use the converted JUnit output. [Check input fixture](https://github.com/jenkinsci/xunit-plugin/blob/0afa700702a6617f483cfd9407711976dc0bd74a/src/test/resources/org/jenkinsci/plugins/xunit/types/check/testcase1/input.xml)

**Tracing failures through report conversion.** Comparing the three paired Check inputs and expected JUnit outputs by case identity within each fixture gives 11 matching outcomes (eight passes and three failures). In testcase2, two distinct failures share the message “Should have found 3 hosts.” Check locates `test_list_3` at `test_check1.c:19` and `test_allow_spaces` at `test_check1.c:42`. The expected JUnit output preserves the names and messages but omits those line numbers. Grouping by message would merge the two source locations. [Original Check report](https://github.com/jenkinsci/xunit-plugin/blob/0afa700702a6617f483cfd9407711976dc0bd74a/src/test/resources/org/jenkinsci/plugins/xunit/types/check/testcase2/input.xml) · [Expected JUnit report](https://github.com/jenkinsci/xunit-plugin/blob/0afa700702a6617f483cfd9407711976dc0bd74a/src/test/resources/org/jenkinsci/plugins/xunit/types/check/testcase2/result.xml)

A Minions worker read both public testcase2 documents in one capture. Cerebras Qwen 3.8 27B identified the two cases, their shared message and the lost coordinates. The parent verified the cited input and output rows. The receipt recorded two requests, 1,553 input tokens and 985 output tokens. This trial checked evidence tracing on one pair. It did not measure parent-token savings.

The replay groups direct testcase children of testsuite elements by class and name inside each report. An absent class is a distinct value. It recognizes unqualified XML tags and counts failure, error and skipped children. Five Jenkins XML files could not be parsed. The seven mixed identities occurred in four files, including an input and expected output for the same conversion. These fixture counts describe test coverage and cannot establish the frequency of collisions in production.

One Boost.Test fixture already repeats the same test name at input lines 5, 23 and 41. In its expected JUnit output the third occurrence carries a failure at lines 54–55. A first-occurrence display could hide that failure. Gemini 3.5 Flash Lite correctly identified both facts from a locally extracted nine-line public excerpt using read_file (770 input and 120 output tokens). The parent checked the cited coordinates against both files. The survey and counts came from the local parser. [Boost.Test input](https://github.com/jenkinsci/xunit-plugin/blob/0afa700702a6617f483cfd9407711976dc0bd74a/src/test/resources/org/jenkinsci/plugins/xunit/types/boosttest/testcase12/input.xml#L5-L41) · [Expected JUnit output](https://github.com/jenkinsci/xunit-plugin/blob/0afa700702a6617f483cfd9407711976dc0bd74a/src/test/resources/org/jenkinsci/plugins/xunit/types/boosttest/testcase12/result.xml#L54-L55)

A second live run passed the two pinned XML line ranges directly through publicDocs. Cerebras qwen-3.8-27b read both excerpts and returned verbatim evidence at input line 41 and result line 55. Its successful attempt used 2,570 input and 1,539 output tokens. Five earlier routes failed before that answer. Several workers requested a file name the server could not resolve. Across all six attempts the receipt reported at least 9,590 input and 2,390 output tokens, with some attempts missing usage. This trial demonstrates the value of preserving original coordinates and the overhead that file lookup errors can cause.

With unique short-name lookup enabled, we repeated the two-excerpt question on Gemini 3.5 Flash Lite and explicitly asked it to read input.xml and result.xml. Both reads succeeded on the first route. The receipt quoted the correct original lines 41 and 55 and recorded 2,278 input and 251 output tokens across three requests. The prompt and routing policy differed from the previous trial. This checks the lookup workflow without measuring a causal token saving.

In a recovery check on the converted lines 53–55, we instructed Gemini 3.5 Flash Lite to request line 1 first. The worker received one invalid_line error, made one successful read_file call and answered on the same route (three requests, 2,182 input and 246 output tokens). It correctly named the test and reported a failure, but cited only line 54. That line establishes the name. The failure element appears on line 55, which the parent had to check separately. The trial verified tool recovery and exposed incomplete citation coverage.

### Reconciling duplicate JSON status fields

A generated job report can contain two member names that decode to the same string within one object. JSON Pointer cannot uniquely resolve that member. In the synthetic report below, the pre-fix Minions readJsonPointer returned "passed" for /run/status because JSON.parse retained the last member. That scalar receipt missed the conflicting value. A full-value lookup checks the pointer and its selected subtree. An outline checks the pointer and direct member names. A record search checks the pointer and the searched field in each examined row, including the lookahead row used for pagination. Independent paths such as /retry/status remain readable. [RFC 6901 section 4](https://www.rfc-editor.org/rfc/rfc6901#section-4)

```json
{
  "run": {
    "status": "failed",
    "st\u0061tus": "passed"
  },
  "retry": {"status": "queued"}
}
```

Given the raw seven lines, gemini/gemini-3.5-flash-lite used read_file and correctly located the conflicting values on lines 3 and 4 and the independent retry state on line 6. The receipt copied all three lines (640 input and 218 output tokens). This was a diagnostic accuracy check on a prompted duplicate, with no host-token comparison.

The replay `python bench/survey-json-duplicate-keys.py JSONTestSuite.zip` (Python 3.11+) scans every must-accept y_ fixture in the pinned test_parsing directory using a per-object pairs hook. Across 95 inputs and 14 objects, two fixtures repeated the decoded key "a". The same 95 fixtures include 75 arrays, 12 objects and eight scalar roots (three strings, two numbers, two booleans and one null). The receipt outline reports bytes for every root and the type for a scalar. It checks direct object keys for ambiguity while allowing nested conflicts to be investigated separately. These inputs test parser behavior and provide no estimate of production prevalence. [Pinned source archive](https://codeload.github.com/nst/JSONTestSuite/zip/1ef36fa01286573e846ac449e8683f8833c5b26a)

#### Checking report bytes before reading JSON fields

The same replay also checks all 318 test_parsing files for malformed UTF-8. Twenty-five contain invalid byte sequences. Ten of those became parseable JSON after a decoder replaced damaged bytes with U+FFFD. Python and Node independently identified the same ten filenames. These are conformance test inputs, so the counts describe the fixture collection.

Minions now checks the original bytes of local JSON, JSONL, NDJSON and SARIF reports before delegation, and checks packaged JSON receipts before returning their contents or a projection. A regression test puts byte FF inside a quoted string and verifies rejection before any provider call. A receipt containing the correctly encoded replacement character remains readable. For evidence already supplied as decoded terminal text, this check requires going back to the original file.

### Did the wheel omit package code from the source release?

Run `python bench/compare-django-distributions.py SOURCE_TAR_GZ WHEEL` on the two published Django 5.1.4 artifacts (Python 3.11+). The replay verifies both archive digests, removes the source archive's top-level directory from its paths and compares regular file contents by SHA-256. It reads archive members without extracting or importing them. [PyPI release files](https://pypi.org/project/Django/5.1.4/#files)

The source archive contained 6,809 regular files and the wheel contained 3,658. All 3,650 shared paths had identical bytes. Neither archive had an exclusive file under django/. Of the source-only paths, 670 belonged to docs/ and 2,456 to tests/. All eight wheel-only paths belonged to the distribution metadata directory. The source PKG-INFO and wheel METADATA had different paths but identical contents (4,218 bytes each), including their dependency declarations. This comparison establishes path and byte parity for the package tree in this release. Executing the package would answer a different question about runtime behavior.

Gemini 3.5 Flash Lite read a 21-line capture containing the upstream MANIFEST.in and the local results (773 input and 233 output tokens, two requests). It identified the docs and tests graft directives and correctly limited its conclusion to archive contents. Its citation for package equality covered only path parity on line 21. The parent checked line 20 for the independent byte comparison. Use a local inventory to establish exhaustive counts, then supply the manifest and discrepant groups when release intent needs interpretation. No parent-token comparison was run.

### Do shipped gettext catalogs agree with their translation sources?

Run `python bench/compare-django-catalogs.py DJANGO_WHEEL POLIB_WHEEL` with the published Django 5.1.4 and polib 1.2.0 wheels. The replay verifies both archive digests and compiles each PO in memory with polib. It compares the rebuilt and shipped MO files using Python gettext, retaining message contexts and plural indices. [Django release files](https://pypi.org/project/Django/5.1.4/#files) · [polib release files](https://pypi.org/project/polib/1.2.0/#files)

All 1,226 PO files had a corresponding MO. Every rebuilt binary differed in bytes, yet all 77,262 non-header runtime entries matched by key and value. Plural-Forms header text differed in 69 pairs. Over integer counts 0 through 200, 62 pairs selected different plural indices. Checking actual gettext results for translated plural messages found three pairs with a different returned string. For example, at count zero, the shipped Portuguese admin message used “foi modificado” and the rebuild used “foram modificados.” This comparison covers one wheel, compiler and integer range. It establishes a behavioral difference without deciding which translation is appropriate.

Gemini 3.5 Flash Lite interpreted six summary lines using read_file (697 input and 167 output tokens). It distinguished the 62 index differences from the three catalogs with observed message differences and cited the tested range. The parent verified those claims against the local replay. The counts came from local computation and no host-token comparison was run.

Add `--million-boundaries` to rerun the same 1,226 pairs at six counts: one below, exactly at and one above both one and two million. Across these six counts 62 pairs differed in their selected index, yet none returned different text for the translated plural messages checked. The three Portuguese catalogs that differed in the small-count run all agreed on the tested large counts. For the Argentine Spanish minimum-length validator message, the shipped and rebuilt indices were 2 and 1 at 999,999, both 1 at one million, then 2 and 1 again at 1,000,001. All three calls returned the same Spanish translation in both catalogs. A release investigation should include actual strings and counts whenever a plural-rule difference is reported.

### Checking Python type stubs against runtime argument rules

The NumPy 2.1.3 CPython 3.12 Windows x86-64 wheel contained 196 .pyi paths, 78 with a same-path .py sibling. In both reshape overloads, shape and newshape independently have defaults. The implementation requires exactly one non-None shape argument. A direct check against that wheel on Windows with Python 3.12 raised TypeError for np.reshape([1]) and for np.reshape([1], shape=(1,), newshape=(1,)). The control np.reshape([1], shape=(1,)) returned an array containing 1. The signatures were inspected directly; this experiment did not run a static type checker. [Release wheel](https://pypi.org/project/numpy/2.1.3/#files) · [Stub declarations](https://github.com/numpy/numpy/blob/98464cc0cbc1f211482a0756ded305bed1599f18/numpy/_core/fromnumeric.pyi#L92-L111) · [Runtime checks](https://github.com/numpy/numpy/blob/98464cc0cbc1f211482a0756ded305bed1599f18/numpy/_core/fromnumeric.py#L309-L316)

Minions accepts a line-anchored public GitHub .pyi link alongside the implementation. In the live trial Gemini 3.5 Flash Lite read both excerpts but exhausted its round budget before answering. The attempt reported eight requests, 9,624 input and 447 output tokens, including three rejected tool calls. The parent resolved the question with the two short passages and the runtime check. When both locations are known, check them directly; the trial supplied no evidence of delegation savings.

A follow-up ran strict mypy 1.13.0 and NumPy 2.1.3 on the same five literal call expressions under CPython 3.12.16 on Windows. Run `python -I bench/compare-numpy-reshape.py` from an environment containing those two versions. The replay uses a fresh mypy configuration, checks diagnostics by source line and calls each function separately to preserve errors and warnings.

| Arguments after the input array | Strict mypy | Runtime |
| --- | --- | --- |
| None | Accepted | TypeError, missing shape |
| shape=(1,), newshape=(1,) | Accepted | TypeError, both supplied |
| shape=(1,) | Accepted | Returned [1] |
| newshape=(1,) | Accepted | Returned [1] with DeprecationWarning |
| (1,), order=123 | Rejected | TypeError, order requires a string |

The invalid-order control confirms the checker recognized a type error at this call site. These results apply to the tested checker configuration and release. The local replay made no worker requests.

After changing the worker instructions to batch short excerpt reads and request an answer once every supplied excerpt was read in full, we repeated the original question on the same Gemini Lite route. The worker read both excerpts in one batch and answered correctly in two requests (1,721 input and 473 output tokens). Its cited lines showed the shape default and both raises. The parent also checked stub line 99 for the newshape default and implementation lines 309 and 312–313 for the conditions. The earlier attempt exhausted eight requests. These two observations verify one recovery and do not establish an average savings rate.

#### Which reshape spelling works across the two releases?

Run the replay in separate NumPy 2.0.2 and 2.1.3 environments with mypy 1.13.0. A sixth call uses the shape positionally. On CPython 3.12.16 for Windows, that spelling passed strict checking and returned [1] without warnings in both versions. The shape keyword failed both checks in 2.0.2 and passed both in 2.1.3. The newshape keyword ran in both, with a DeprecationWarning only in 2.1.3. On 2.0.2 the checker also rejected both calls that the runtime rejected for missing or conflicting arguments. On 2.1.3 only the runtime rejected those two.

An AST scan of the pinned 2.1.3 wheel found 42 calls spelled np.reshape across 11 Python files. This counts that exact syntax, including tests, without resolving aliases. The calls with no shape and with both keywords each occurred once: both were inside explicit TypeError assertions. The lone newshape-only call was inside a warning assertion. Counting those three as broken production callers would misclassify deliberate tests. [Upstream test contexts](https://github.com/numpy/numpy/blob/98464cc0cbc1f211482a0756ded305bed1599f18/numpy/_core/tests/test_numeric.py#L172-L192)

Run `python bench/survey-numpy-reshape.py NUMPY_WHEEL` to reproduce the inventory. The replay scans all 405 Python files in the pinned wheel and retains coordinates for the nearest enclosing literal pytest.raises or pytest.warns context within the current callable. Four of the 42 calls were inside an expected-exception block, one inside an expected-warning block, and 37 outside these recognized blocks. This is a syntactic inventory; it does not resolve aliases or infer that the other 37 are production calls.

Two Gemini 3.5 Flash Lite workers independently classified the calls at lines 177, 183 and 191 with the same question. Given only the three call expressions, the worker correctly left all expectations unknown (1,172 input and 269 output tokens, three requests). With the enclosing assertion lines added, the worker correctly identified two expected TypeErrors and one expected DeprecationWarning, citing lines 172–177, 178–183 and 190–191 (691 input and 262 output tokens, two requests). The parent verified those ranges against the source. Each condition ran once and host usage was unmeasured.

### Did a release inherit a fix under another commit ID?

Run `python bench/survey-click-patch-equivalence.py CLICK_CHECKOUT` in a complete Click history containing the two revisions pinned in the replay. Of 2,193 reachable non-merge commits, 2,192 produced a stable Git patch ID. Twenty IDs occurred twice, covering 40 commits. A repeated ID identifies a candidate counterpart for inspection. The survey uses ordinary textual patches with rename detection disabled. [Git patch-id](https://git-scm.com/docs/git-patch-id)

For the fish-completion change, c3535905 is outside the ancestry of Click 8.4.2. Another commit, b7e5fd4c, has the same stable patch ID and is in that release's ancestry. Both changed the implementation and its tests. At the release endpoint both file blob IDs differed from their versions at b7e5fd4c. Changes to those paths after the fix included typing edits and an additional test. Release behavior requires checking the relevant final code or running a release-specific test. [First commit](https://github.com/pallets/click/commit/c3535905c77a29afc84861b29d3ad366ce5451bd) · [Matching commit](https://github.com/pallets/click/commit/b7e5fd4cc7de70280eccd39f2bb956df617e5519) · [Release comparison](https://github.com/pallets/click/compare/b7e5fd4cc7de70280eccd39f2bb956df617e5519...b2e30a175449cfda909ee4fbf4a29a6a071cad53)

Gemini 3.5 Flash Lite read six evidence lines and correctly distinguished the two commit identities, but asserted that the fix was present under current behavior while acknowledging that later reverts and runtime tests were unchecked. The parent marked the answer incorrect. The worker used 732 input and 250 output tokens across two requests. This measures interpretation on one case, with no host-cost comparison.

#### Does the released shell actually return the candidates?

On Linux with Fish 3.7.0, run `python3 bench/compare-click-fish.py CLICK_CHECKOUT` (use `--fish PATH` for a specific binary). For each pinned revision, the replay launches a temporary Click command, verifies the imported source path, generates its Fish integration script and asks Fish to complete the same prefix. One candidate has a description containing a newline and a tab; the other has no description.

| Click revision | Fish exit | Completion lines | Standard error |
| --- | ---: | --- | --- |
| Parent of matching fix, 5b1aba82 | 0 | None | 215 lines, beginning with “string split: missing argument” |
| Matching fix, b7e5fd4c | 0 | alpha with escaped newline and sanitized tab in its description; alpine without a description | Empty |
| Release 8.4.2, b2e30a17 | 0 | Same two lines as the matching fix | Empty |

This verifies the two candidate values and description handling for this shell version, command and prefix at the release endpoint. In a separate trial, Gemini 3.5 Flash Lite read four summary lines, identified the distinguishing outputs and correctly explained why the shared zero exit status alone could not establish success (651 input and 195 output tokens). The parent checked its references to lines 2–4 against the probe. No host-token comparison was run.

### Reviewing JSON response dispatch

A client chose its single-document decoder with `content_type.startswith("application/json")`. We replayed that rule against 2,389 distinct media type identifiers in registration template paths in the IANA registry updated 2026-11-18. Of 186 identifiers equal to `application/json` or ending in `+json`, the rule missed 183. It also selected `application/json-seq` and `application/jsonpath`. These counts measure the rule against registry names. Traffic frequency and application-specific decoder support require separate evidence. [IANA registry XML](https://www.iana.org/assignments/media-types/media-types.xml) · [JSON structured syntax suffix](https://www.rfc-editor.org/rfc/rfc6839.html#section-3.1) · [JSON text sequences](https://www.rfc-editor.org/rfc/rfc7464.html)

Run `python bench/survey-media-types.py media-types.xml` on the downloaded registry to reproduce the classification. The measured snapshot has SHA-256 `fd830b4bf7586db2bf8791385c827d5f3b002c705b5beba9c17d0ff6d9ce27d5`. The URL tracks later releases.

In a five-line synthetic dispatch probe, line 1 sent prefix matches to the single-JSON parser and line 2 sent the rest to an opaque handler. Line 3 supplied `application/problem+json`, which fell through. Line 4 supplied `application/json-seq`, which reached the single-document parser. A Gemini 3.5 Flash Lite worker read the fixture and answered that the evidence was insufficient (611 input and 78 output tokens). We marked the answer incorrect. The branch destinations follow directly from the predicate without inspecting either handler. For a short dispatch function, trace the predicate locally. When interpreting a wider failure, give a worker the parsed media type, selected handler, framing and relevant response excerpt.

### Identifying bundled dependencies in a pip wheel

Does an installation with no declared dependencies still ship Requests? All 27 pip wheels examined had zero `Requires-Dist` fields and all 27 contained `pip/_vendor/requests/__init__.py`. Together they contained 7,595 Python file entries under `pip/_vendor/`, counting each release separately. These are inventory counts for one project with a documented vendoring policy. [pip vendoring policy](https://pip.pypa.io/en/stable/development/vendoring-policy/)

A release-history trial counted ZIP member names starting with `pip/_vendor/html5lib/` and ending in `.py` across the same 27 digest-verified wheels. The last nonzero row was pip 22.1 (33 files). The next sampled wheel, 22.2, had zero, as did all later samples. Given one count per release, OpenCode DeepSeek V4.1 Flash Free identified both boundary rows and correctly limited its claim to sampled wheels. Its answer cited rows 10 and 11, but the original compact receipt omitted row 10. That exposed a citation parser gap for bare `terminal:N` references. The worker used 8,637 input and 273 output tokens in one attempt. A local count comparison also answers this question directly. Parent usage and comparative savings were unmeasured.

To identify the exact published boundary, we checked every PyPI version from 22.1 through 22.2 inclusive and verified each wheel against its PyPI SHA-256. The original sample skipped two releases. Both 22.1.1 and 22.1.2 still shipped the same 33 Python files and declared `html5lib==1.1` in `pip/_vendor/vendor.txt`. The 22.2 wheel contained zero matching files and no matching pin. The upstream changelog independently records removal of both the vendored library and its deprecated feature flag in 22.2. It dates the default parser change to 22.0.3, a separate event. [PyPI release inventory](https://pypi.org/pypi/pip/json) · [pip changelog](https://pip.pypa.io/en/stable/news/)

For a release review, run `python bench/survey-pip-vendoring.py DIRECTORY --compare-records` on that corpus. It verified the sizes and SHA-256 hashes of 11,548 Python entries under `pip/` against their RECORD rows. Across 26 adjacent release pairs, 10,866 paths persisted and 3,448 of those changed contents. Of the changed paths, 251 kept exactly the same size. Comparing the uncompressed bytes directly reproduced those counts. Among paths removed and added in the same transition, two content hashes paired one removed path with one added path, and one hash admitted multiple pairings. Use these matches to shortlist possible moves for a worker to investigate. Identical bytes alone cannot establish a rename.

To select individual files for a worker, run `python bench/survey-pip-vendoring.py DIRECTORY --changed-python 20.0 20.1`. Only those two pinned wheels are required. The replay verifies the archive hashes and each Python member against RECORD, then lists changed, added and removed paths separately. For pip 20.0 to 20.1 it lists 107 changed shared paths, 30 additions and 38 removals. The other 226 shared paths have identical payloads. Use the lists to pick files relevant to the review question. This comparison covers Python files under `pip/`; packaging metadata and non-Python assets require separate inspection.

One of those 107 changed files, `pip/_internal/commands/__init__.py`, registered `cache` with `pip._internal.commands.cache.CacheCommand`. A Groq `openai/gpt-oss-120b` worker read only the public registration hunk, cited its four added lines, and suggested exercising `pip cache dir` offline. It used two requests, 796 input tokens and 448 output tokens. We verified the registration against both wheels and ran the suggested check against each extracted wheel on Windows with Python 3.11. In each case we set the working directory and `PYTHONPATH` to the extraction, `PIP_CONFIG_FILE` to the null device and `PIP_CACHE_DIR` to a fresh location. We used `python -S -m pip --version` to confirm which wheel was running. Version 20.0 returned exit 1 for both `cache dir` and `cache list` with an unknown-command diagnostic. Version 20.1 returned exit 0, printed the configured path for `cache dir`, and reported an empty cache for `cache list`. This verifies two read-only operations on an empty cache. Parent usage and a direct-read baseline were unmeasured.

Across the 27 pinned wheels on Windows with Python 3.11.18, all 27 printed top-level help successfully. Version 20.0 omitted the cache command and rejected `cache dir`. The other 26 sampled versions, from 20.1 through 26.2, advertised it and returned the exact scratch cache path supplied on the command line. Reproduce with `python bench/survey-pip-vendoring.py DIRECTORY --compare-cache-command`. Each release runs in its own extraction with an empty cache. This checks command discovery and directory reporting; it does not exercise cached packages or deletion.

Can the ZIP directory identify a changed Python file without reading the payload? Of 3,448 changed shared paths, 239 kept their compressed size and 168 kept both their compressed and uncompressed sizes. Among 7,418 byte-identical shared paths, zero changed compressed size in this corpus. A synthetic control storing the same source first uncompressed and then with DEFLATE did change its compressed size. The replay counts payload changes using verified RECORD digests. Size fields can narrow a review but cannot establish content equality.

Of 3,448 changes at existing Python paths, 433 became byte-identical after converting CRLF to LF on both sides: 223 entering pip 21.0 and 210 entering 21.1. A separate comparison removing at most one final LF on each side found one change entering 22.2. For a source review, label these cases before delegating the remaining diffs. For artifact identity, keep the original byte comparison. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIR --compare-newlines`.

Across the 26 adjacent wheel comparisons, 311 Python paths appeared. Seven contained bytes already present somewhere in the preceding wheel: five empty files and two nonempty files. Among paths whose contents changed in place, zero received a nonempty payload already present in the preceding wheel. For a release review, compare a candidate against the whole previous artifact and report empty matches separately. These counts use exact uncompressed contents and do not identify edited copies.

Checking all packaged Python paths on each side confirmed both one-to-one matches were unique within each inventory. The 4,086-byte source.py in pip 20.0 matched sdist.py in 20.1, and the 138-byte pep517/_compat.py in 22.3 matched pyproject_hooks/_compat.py in 23.0. The ambiguous payload was empty: it occurred at eight paths before and ten after the 20.0 to 20.1 transition. One empty path disappeared and three appeared. A direct comparison of uncompressed file bytes reproduced all three groups. When attributing a possible move, check surviving copies too: one removed path and one new path can still share their contents with an unchanged third path.

A live Groq openai/gpt-oss-120b worker reviewed two short diffs selected from the same-size changes. It correctly identified the installation report version change and the equivalent regex patterns, citing all four changed lines (852 input and 537 output worker tokens). Its explanation also called the old bytes literal a plain string and said every reader required an update. The parent marked the answer incorrect overall. Parsing the literals from pip 22.0 and 22.1 yielded identical bytes. Offline Python 3.11.18 dry runs against the pinned pip 22.3 and 23.0 wheels emitted report versions `"0"` and `"1"` respectively. Whether a particular reader needs modification depends on how it handles that field. The trial had no matched cost baseline.

To test that reader claim, run `python bench/survey-pip-vendoring.py DIRECTORY --compare-reports` with Python 3.11.18. Of the 27 pinned wheels, ten lacked the installation-report module and were skipped. Each of the other 17 ran an offline dry-run install against the same pip 20.0 wheel. Two producers (22.2 and 22.3) emitted format `"0"`. The other 15 (23.0 through 26.2 in the sample) emitted `"1"`. The same reader extracted the expected package name and version from all 17 reports. A consumer that accepts only format `"0"` would reject 15. This checks one consumer operation on a single-wheel install. Dependency resolution and other report fields need their own fixtures.

#### Which changed file replaced the most lines of source?

Does the largest file explain why a release grew? Across 26 adjacent pairs of the 27 pinned pip wheels, the total uncompressed size of files under `pip/` increased in 19 pairs. In just one of those 19 did a largest file in the later wheel also have the largest positive byte change. For 20.1 to 20.2 the package tree grew by 41,800 bytes. The largest final file was `pip/_vendor/certifi/cacert.pem` at 282,394 bytes. The largest increase belonged to `pip/_internal/resolution/resolvelib/factory.py` at 9,595 bytes.

Run `python bench/survey-pip-vendoring.py WHEEL_DIR --compare-file-growth` for both sets of leaders and their sizes on every pair. The replay matches exact member paths, treating a missing side as zero and retaining tied leaders. A rename can therefore appear as a removal and addition. The denominator excludes wheel metadata outside `pip/`; compressed download growth is a separate question. The parent independently checked the rankings against the lengths of the decompressed members.

The wheel download grew in 20 of the 26 transitions. In 18 of those 20, the largest increase in compressed member bytes under `pip/` shared a leader with the unpacked-byte ranking. In the other two the leaders differed. From pip 22.3 to 23.0, `pyproject_hooks/_impl.py` under `pip/_vendor/` gained the most unpacked bytes (11,920), while `pyproject_hooks/_in_process/_in_process.py` gained the most compressed bytes (2,850). Summing signed compressed changes under `pip/` gave 3,276 bytes. The wheel file itself grew by 4,537 bytes, which also includes metadata outside that prefix and ZIP structure. The same replay reports both rankings and the measured artifact delta.

Could a worker reconcile the bytes in a release note? Groq GPT-OSS-120B correctly selected the 2,850-byte compressed contributor and computed both remainders. It attributed part of the 426 remaining bytes within `pip/` to ZIP overhead, even though that subtotal counts only compressed member payloads. It then attributed the 1,261 bytes outside the subtotal partly to unpacked growth. The supplied evidence established only the combined residual. A separate local measurement splits it into 271 additional compressed payload bytes outside the selected files and 990 additional archive structure bytes. Together, 2,850 + 426 + 271 + 990 explains the 4,537-byte increase. We marked the answer incorrect on attribution. The trial used two requests, 846 input tokens and 694 output tokens. [Release-note evidence and answer](bench/receipts/wheel-download-release-note.json)

A reviewer with time to inspect one file may want the largest change in line content. We checked the shortcut of selecting the largest absolute change in uncompressed file size. Across 27 pinned pip wheels, 1,626 comparisons of byte-changed, same-path Python files under `pip/_internal/` qualified. In 16 of the 26 adjacent release pairs the size shortcut selected the file with the most line turnover. In the other ten it selected a different file. Both rankings had a unique leader in every pair.

From pip 21.0 to 21.1, `resolution/resolvelib/factory.py` had the largest size delta, 5,631 bytes, with turnover of 380 lines. The actual turnover leader was `cli/cmdoptions.py` at 647 lines despite a size delta of only 548 bytes. The paths here are relative to `pip/_internal/`.

The replay splits each payload into lines, counts duplicate lines separately and sums the absolute differences in their occurrence counts. A replacement of one unique line by another contributes two. Reordering the same lines contributes zero. This measure can select a file for a content review; assessing execution order, semantic impact or risk requires inspecting the diff. Added and removed files fall outside this same-path comparison.

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-line-turnover` for each release pair's two leaders, their scores, candidate count and tie counts. A second implementation matched the winning files and scores in all 26 pairs by sorting the line sequences and counting their multiset intersection.

**Can a zero-turnover edit change the output?** We ran two four-line Python script pairs. Each edit swapped two statements and preserved byte length and every line count. In A, swapping addition and multiplication changed stdout from 20 to 11. In B, swapping two additions left stdout at 9. A Groq GPT-OSS 120B worker given only the aggregate description correctly said the outputs were unknown (768 input and 285 output tokens). A fresh worker on the same route given the four ordered snippets recovered both before-and-after outputs (918 input and 390 output tokens). Each made two requests. We checked the answers against local execution. The second answer cited the four relevant ranges, but its live receipt quoted only the first line of each; verifying the arithmetic required checking the ordered snippets. For a behavior question, preserve statement order through the evidence handoff. These two synthetic cases show the information lost by counting lines. [Exact inputs, answers, citations and usage](bench/receipts/reordered-python-lines.json)

#### Can past file changes prioritize the next release review?

Suppose a maintainer has spotted one changed file and wants three other files to inspect. Across 27 pinned pip wheels, we compared two shortlists for Python files under `pip/_internal/`. The first ranked other paths by how often they changed in the same release pair as the spotted file. The baseline ranked them by how often they changed overall. Both used only the first 13 adjacent release pairs, through pip 23.1, broke ties by lexical path, and considered paths present throughout training.

We scored the frozen lists on the next 13 release pairs. A query started when a path that changed in 3 through 12 training pairs changed again. This gave 415 queries from 85 of the 91 eligible paths. Each recommendation earned a hit if the path existed in both test wheels and its verified Python payload changed.

| Three-file shortlist | Changed | Unchanged | Absent from one or both wheels |
| --- | ---: | ---: | ---: |
| Changed alongside the spotted file | 1,006 | 191 | 48 |
| Changed most often overall | 1,064 | 133 | 48 |

Historical co-change found more changed files on one query, tied on 355, and found fewer on 59. The 1,245 recommendations per method include repeated paths across queries in the same release. A hit establishes a byte change. Determining whether two changes interact still requires inspection.

For a release already on disk, check the actual changed paths before sending a worker three files based on history. This exploratory comparison used one project and did not measure review quality or host tokens. Replay with `python bench/survey-pip-vendoring.py DIRECTORY --compare-cochanges` to see the counts for each test release.

#### Reusing identical source files across releases

A release reviewer extracting facts from file contents can also reuse findings across older releases. The 27 wheels contain 11,548 occurrences of Python files under `pip/` and 3,911 distinct payloads. Of the 7,637 repeat occurrences, 7,418 matched the same path in the immediately preceding release, 202 matched that path in an older release, and 17 reused bytes previously encountered at another path. The last count includes matches within a wheel, visiting paths in lexical order. Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-review-reuse` to reproduce these counts using verified RECORD digests.

Reading each file occurrence in full would supply 133,180,889 uncompressed source bytes. One representative per distinct payload totals 52,563,186 bytes, removing 80,617,703 repeated bytes (60.5%). This baseline assumes a task that needs every file in full. A targeted symbol search can read much less.

For a repeated extraction question, group files by payload and attach each result to its original release and path. Recheck findings that depend on import resolution, callers or packaging in each release. These counts measure opportunities to avoid re-reading identical bytes. Actual worker tokens and review quality were unmeasured.

A six-line synthetic check tested the boundary between file contents and runtime context. All three builds had identical code returning an imported setting. Rows 4 and 5 identified the settings loaded at execution (15 and 70). Row 6 showed a shipped value of 95 and left the loaded setting unknown. A Groq GPT-OSS 120B worker correctly described the shared code, then answered unknown for all three builds and cited a nonexistent row 7. The parent rejected that turn (844 input and 714 output tokens). A follow-up asking for each build's verbatim row and distinguishing execution from shipment returned 15, 70 and unknown, quoting rows 4 through 6 correctly (1,839 input and 560 output tokens). Both turns used two requests each. The parent checked the quotes against the six supplied lines. This single corrective exchange tests attribution and gives no estimate of how often the error occurs.

#### How much source does a bounded review cache cover?

For a maintainer planning repeated content-only checks, the hit count can hide what the cache actually retained. We replayed the 11,548 file occurrences above in release order and lexical path order within each wheel. Each run started with an empty cache keyed by payload digest and length. On a miss at capacity, it evicted the least recently used entry.

| Capacity (results) | Cache hits | Uncompressed source bytes on hits |
| ---: | ---: | ---: |
| 64 | 226 | 0 |
| 256 | 301 | 0 |
| 512 | 7,434 | 77,723,823 |
| 1,024 | 7,636 | 80,617,262 |
| 3,911 (all distinct payloads) | 7,637 | 80,617,703 |

At 256 entries every hit was an empty file. At 1,024 entries only 441 repeated source bytes remained outside the cache hits. For a repeated full-file extraction, measure the bytes on hits before choosing a capacity. The thresholds depend on visit order and task scope. This simulation assumes the same question and extraction rules on every visit. It measures neither provider tokens nor the cost of storing answers.

Suppose the reviewer wants to cover at least 95% of the 80,617,703 reusable source bytes. Given just the five table rows, a Groq GPT-OSS 120B worker correctly picked 512 as the smallest tested capacity (96.4%), cited the 256-entry zero-byte row, and kept host-token savings unknown. The worker used two requests, 842 input tokens and 1,257 output tokens. Its suggestion that some hits could be metadata goes beyond this replay, which only includes Python source files.

The actual minimum for this visit order is **510 entries**. A 509-entry replay covers 76,276,867 bytes, below the 76,586,818-byte requirement. Adding one entry raises coverage to 77,359,729 bytes. The replay finds the boundary by binary search because every LRU hit at one capacity is also a hit at every larger capacity for the same stream. When a decision needs the exact minimum, verify both sides of the threshold locally before reporting it.

Replay with `python bench/survey-pip-vendoring.py DIRECTORY --compare-review-cache` on the pinned wheel directory.

#### Which Python files directly import a module?

For a dependency inventory, which files directly import Python's `subprocess` module? Across 27 digest-pinned pip releases from 20.0 through 26.2, Python 3.12.16 parsed all 3,911 distinct payloads. Of 11,548 release/path occurrences, 283 contained a direct absolute import. Searching for the literal `import subprocess` located 232 and missed 51. For example, pip 20.0's `pip/_vendor/pep517/check.py` imports `CalledProcessError` with `from subprocess import` on line 9. Searching for either literal matched the syntax-tree result **file for file across all 11,548 occurrences**. The corpus repeats files across releases. The result concerns static declarations, including conditional imports. It leaves dynamic loading and execution paths unmeasured.

Reproduce with `python bench/survey-pip-vendoring.py DIRECTORY --compare-subprocess-imports`. The local search answered the inventory question completely on this corpus. A narrower worker task would be to explain a particular caller after locating it.

The same two literal patterns behaved differently for three other exact module names. Across the 11,548 file occurrences they returned 297 false positives for `os`, 44 for `json`, and 14 for `sys`. They also missed two direct imports of `sys`. In pip 20.0, `pip/_internal/self_outdated_check.py:10` imports the submodule `os.path`, `pip/_vendor/pyparsing.py:926` shows `import json` inside a documentation example, and `pip/_vendor/pytoml/parser.py:1` declares `import re, sys`. Use `--compare-module-imports NAME` with the same replay to get each comparison and its example paths. For an exact inventory, specify whether submodules count and use syntax to verify candidates and recover grouped imports.

### Which release will the installer select for a Python target?

An agent reviewing a runtime upgrade can compare three pieces of evidence: the explicit minor-version classifiers in the wheel, the `Requires-Python` constraint, and the file the resolver actually selects. The replay ran pip 26.2 offline against only the 27 pinned pip wheels. It used binary-only downloads, disabled dependencies and verified the digest of every selected file.

For 13 of 14 unpinned targets, the latest release explicitly listing the minor version agreed with the download result, including Python 3.4 where both yielded no candidate. Python 3.6 selected pip 21.3, 3.7 selected 24.0, and 3.8 selected 25.0. For the synthetic target 3.16, no wheel explicitly listed the minor version, but pip selected 26.2, whose constraint is `>=3.10`. A separate test pinned pip 20.0 and targeted 3.15. The resolver accepted that wheel, although its explicit classifiers ended at 3.8.

The latest selectable release can hide discrepancies for exact pins. We compared each of the 27 wheels separately against 14 targets at patch zero (2.7.0 and 3.4.0 through 3.16.0). Of 378 pairs, 139 had both an explicit minor classifier and a matching interpreter constraint, and 110 had neither. In the remaining 129, the constraint admitted the target and the explicit minor classifier was absent. No pair had only the classifier. Run the same survey with `--compare-python-classifiers` for each release and the targets on which its declarations differ. These are metadata comparisons, including interpreter versions released after the wheel. They do not establish successful installation or execution.

Filename tags gave a different result. Four wheels carried `py2.py3-none-any` and 23 carried `py3-none-any`. All 27 agreed with the expanded tags in their internal WHEEL metadata. Taking the newest filename with the target’s major-version tag matched the offline resolver for eight of 14 unpinned targets. It selected pip 26.2 for every Python 3 target, including 3.4 through 3.9, while that wheel declares `Requires-Python: >=3.10`. For 3.4 the resolver found no eligible release, and for 3.5 through 3.9 it selected five different older releases. Pinned cases are excluded from these counts. These results apply to this corpus of pure-Python wheels with major-version tags.

Three within-major pip upgrades in the pinned corpus raised the minimum interpreter despite identical `py3-none-any` tags. The offline resolver selected 24.0 on Python 3.7, 25.0 on 3.8 and 26.0 on 3.9. On those same targets, exact pins to 24.1, 25.1 and 26.1 respectively failed the Python requirement. Their wheel metadata raised the minimum to 3.8, 3.9 and 3.10. For a proposed upgrade, give the worker the installed and proposed exact versions plus the deployment interpreter. An unpinned resolution can silently select the older compatible release and leave the upgrade question unanswered. These checks exercise resolution only.

For a named package and target, run the resolver locally first. If a worker interprets a discrepancy, give it the exact requirement, available releases, target, classifier and selected file. A successful download establishes eligibility under those inputs. Verifying that the installed application runs requires a test on the target interpreter.

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-python-targets` with Python 3.12 on the pinned corpus. [Replay script](bench/survey-pip-vendoring.py)

### Can one Python patch version block a wheel upgrade?

None of the 27 pinned pip wheels declared an exclusion for an individual Python patch release. A synthetic control held the filename tags and Python 3.11 classifier constant. Package version 1.0 declared `>=3.11`, while 1.1 declared `>=3.11,!=3.11.1`. Pip 26.2 resolved six requests offline with exactly these two wheels available.

| Target interpreter | Unpinned download | Download pinned to 1.1 |
| --- | --- | --- |
| 3.11.0 | 1.1 | 1.1 |
| 3.11.1 | 1.0 | Rejected by the Python requirement |
| 3.11.2 | 1.1 | 1.1 |

For an upgrade investigation, include the target's patch version in the worker handoff and pin the proposed package version in the local check. Both classifiers cover the same minor version. The unpinned command succeeded on every target, concealing the failed upgrade on 3.11.1. This control exercised package selection only.

<details>
<summary>Replay with Python and the pinned pip 26.2 wheel as the first argument</summary>

```python
import os, subprocess, sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

resolver = Path(sys.argv[1]).resolve()
with TemporaryDirectory() as temp:
    root = Path(temp)
    for version, constraint in [('1.0', '>=3.11'), ('1.1', '>=3.11,!=3.11.1')]:
        info = f'patchdemo-{version}.dist-info'
        with ZipFile(root / f'patchdemo-{version}-py3-none-any.whl', 'w') as wheel:
            wheel.writestr(info + '/METADATA', f'Metadata-Version: 2.1\nName: patchdemo\nVersion: {version}\nRequires-Python: {constraint}\nClassifier: Programming Language :: Python :: 3.11\n\n')
            wheel.writestr(info + '/WHEEL', 'Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
            wheel.writestr(info + '/RECORD', '')
    for target in ('3.11.0', '3.11.1', '3.11.2'):
        for requirement in ('patchdemo', 'patchdemo==1.1'):
            out = root / (target + '-' + requirement)
            run = subprocess.run([sys.executable, '-m', 'pip', '--isolated', '--disable-pip-version-check', 'download',
                                  '--no-index', '--find-links', str(root), '--only-binary=:all:', '--no-deps',
                                  '--no-cache-dir', '--dest', str(out), '--python-version', target, requirement],
                                 cwd=temp, env={**os.environ,'PYTHONPATH':str(resolver),'PIP_CONFIG_FILE':os.devnull},
                                 capture_output=True, text=True)
            chosen = [p.name for p in out.glob('*.whl')]
            expected = [] if target=='3.11.1' and requirement.endswith('1.1') else [
                'patchdemo-' + ('1.0' if target=='3.11.1' else '1.1') + '-py3-none-any.whl']
            assert chosen == expected and bool(run.returncode) == (not expected), (run.stderr, chosen)
            if not expected:
                assert 'requires a different Python' in run.stderr, run.stderr
            print(target, requirement, chosen)
```

</details>

### Why can pip print its version while the download command fails?

A live Groq GPT-OSS 120B worker interpreted a five-line summary of four offline downloads. On Python 3.9 the resolver rejected pip==26.1 and chose 26.0 unpinned. On 3.10 it downloaded the exact pin and chose 26.2 unpinned. The worker correctly reported both exact-pin verdicts and both unpinned versions, then incorrectly said the successful downloads verified startup, even though the first input line explicitly said no startup test was run. Three receipt excerpts matched the input. The failed-pin citation had whitespace inside the source name and did not resolve. This single trial used two requests, 873 input and 704 output tokens. For a compact report like this, the parent can check the four exit statuses directly. A startup claim needs the outcome of executing the selected release on the specified interpreter.

A subsequent Windows x64 check supplied the missing execution evidence. CPython 3.10.22 started all 27 digest-verified, unpacked releases through the existing `--compare-startup` replay, which checks the reported version and import path. For the proposed 26.1 upgrade specifically, a fresh 3.10.22 virtual environment installed the pinned wheel offline. Its installed pip reported version 26.1 from that environment, then downloaded pip==26.1 from the local corpus with the expected SHA-256. This establishes startup and that download operation on this target. The earlier worker had only the resolver summary when it answered.

To check a command beyond startup across all 27 wheels, run `python bench/survey-pip-vendoring.py DIRECTORY --published --compare-self-download` on the target interpreter. On Windows x64 CPython 3.10.22 all 27 unpacked releases reported their own version and import path. Each then attempted to download its own exact wheel from the local corpus with indexes, dependencies and caching disabled. Twenty-six wrote a wheel matching the pinned SHA-256. Pip 20.0 alone failed before writing a wheel: the download command could not import `SourceDistribution` from `pip._internal.distributions.source`. A repeat of 20.0 and the 26.1 control reproduced both outcomes. A green version probe therefore establishes less than a successful download on this sample.

### Does an eligible wheel actually start on the target interpreter?

All 27 sampled pip wheels had a `Requires-Python` range that admitted both tested interpreter versions. On Windows, all 27 started under Python 3.11.18. Under Python 3.12.16, 17 started and 10 failed before printing a version. Seven failures named a missing `distutils` module, two named the missing `pkgutil.ImpImporter` attribute, and one named a missing `pip._vendor.six.moves` module. These are final exception messages. Diagnosing their causes requires the relevant stack frames. All 13 releases with an explicit Python 3.12 classifier started, as did four releases without one.

We repeated the offline self-download on both Windows interpreters. On 3.12.16, only 14 of the 17 wheels that started wrote a digest-matched wheel. Pip 22.2, 22.3 and 23.0 printed their versions successfully, then exited 2 with a missing `pkgutil.ImpImporter` diagnostic and wrote no wheel. All 13 releases explicitly listing Python 3.12 completed the download, as did one of the 14 without that classifier. On 3.11.18, 26 of 27 completed the download. Pip 20.0 alone failed the command after successful startup. To reproduce, run `--published --compare-self-download` under each target interpreter. These results cover a local wheel download with dependencies and indexes disabled.

How many *previously successful* downloads regressed? Joining on release ID gives nine that now fail at startup and three that now fail during download. Pip 20.0 failed in both environments, at different stages. Given all 54 run rows, with the second interpreter in reverse release order, Gemini Flash-Lite cited both 20.0 observations correctly but included it among the regressions. It reported 11 startup regressions while listing ten releases. Given the locally joined transition counts and release IDs, the same route correctly reported both groups and the exception. The raw run used 1,739 input and 266 output tokens. The grouped run used 827 and 205 on its successful attempt, following a 503 with partial usage. The local join already answers the count question. This single pair measured worker interpretation and did not measure parent savings. [Inputs, worker answers and attempt usage](bench/receipts/pip-download-migration.json)

Save the two self-download JSON reports and run `python bench/compare-pip-downloads.py BEFORE.json AFTER.json` to reproduce the paired counts locally. Releases present on only one side appear separately. The comparator bounds the number of lost passes among releases observed passing in the baseline. Its minimum counts paired regressions. Its maximum also includes baseline passes missing from the after report. In 27 leave-one-out replays of the after report, removing a real regression gave bounds of 11 to 12 in 12 cases. Removing a continuing pass gave 12 to 13 in 14 cases. Removing the previously unsuccessful 20.0 release kept the count at exactly 12. With all 12 regressions withheld, the observed lower bound fell to zero and the upper bound remained 12. These are coverage bounds for the observed baseline cohort. Replay the single omissions with `python bench/test_pip_download_coverage.py` from the checkout.

For a decision with an inclusive allowance, add `--max-losses N`. The JSON and optional release note report whether losses among the observed baseline passes are within the allowance, exceed it, or remain unresolved. A baseline with zero passes is identified separately. With an allowance of 11, the 27 single omissions produced 15 definite exceedances and 12 unresolved decisions. At 12, they produced 13 definitely within the allowance and 14 unresolved. An unresolved report also gives the number of additional failures that would exceed the allowance and the number of additional passes that would establish compliance. Count each missing baseline release once. For example, with one confirmed loss, two missing baseline passes and an allowance of one, either one further failure or two further passes settle the decision. A team seeking the exact loss count may still need reruns after the threshold decision is settled. The option reports the decision as data and keeps the ordinary success exit code for a valid comparison.

In a [synthetic incomplete-report trial](bench/receipts/migration-coverage-bounds.json), the comparator reported one confirmed loss (A) and two missing baseline passes (B and E). The upper bound of three already included A. Groq `openai/gpt-oss-120b` found the confirmed loss but added it to the upper bound again and reported four. It also recommended rerunning D, which had already failed in the baseline, and optionally F, seen only after migration. Only B and E can settle the count for the observed baseline passes. The parent marked the release note incorrect. This single tool-backed turn used two requests, 1,027 input tokens and 1,265 output tokens.

A fresh turn on the same Groq route used the same input and question with the field-reading guidance appended. It cited the transition for A, quoted the correct inclusive range of one to three, and named exactly B and E for rerun. It correctly excluded F. Its explanation still counted D as a loss outside the uncertainty set; the cited before-only list establishes absence, while D was outside the originally passing cohort. It also framed the rerun outcomes as one or three, overlooking two if exactly one rerun fails. The parent marked the turn incorrect. The guided turn used two requests, 1,118 input tokens and 1,098 output tokens. One turn per prompt supports reporting these specific differences only.

For a worker investigating an upgrade, supply the interpreter version, the wheel version, the failing command and the traceback from the affected environment. Check a suggested fix by rerunning that command. For this inventory, local grouping by exit code and final diagnostic gives the counts directly.

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-startup` once under each interpreter. Each run unpacks verified wheels in separate temporary directories, suppresses site initialization and inherited Python settings, and invokes `python -B -S -m pip --isolated --disable-pip-version-check --version`. For successful runs it checks the exact reported package version and import location. Site-installed compatibility shims, other platforms and operations beyond startup were outside the test. [Replay script](bench/survey-pip-vendoring.py)

### Finding the license files declared by a release

When reviewing a package inventory, an empty metadata field can hide a shipped file, and a filename alone can identify several bundled notices. Across the 27 pinned pip wheels, all 27 shipped a top-level project `LICENSE.txt` in the distribution metadata tree. The first six listed no `License-File` headers. The remaining wheels declared 139 paths in total. Of those, 23 resolved directly under the wheel's `.dist-info/` directory and 116 under `.dist-info/licenses/`. All 139 resolved to a single nonempty archive member at their full relative paths. In each of the five sampled wheels from 25.2 onward, 13 declarations shared the basename `LICENSE`. For pip 26.2 those 13 members had 12 distinct SHA-256 digests.

For a large inventory, match the declared paths to archive members locally first. If a worker needs to compare specific notices, pass the wheel version and complete member path for each. The counts establish file presence in these artifacts. They do not assess license terms or determine whether a release has supplied every required notice.

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-license-files` on the pinned corpus for the per-release declarations, resolved and missing paths, member sizes and SHA-256 digests. The output lists empty members and counts distinct digests for repeated basenames. [Replay script](bench/survey-pip-vendoring.py)

### Which package notices need a fresh content review?

Across the 27 pinned pip wheels, the 139 declared members plus six earlier project notices yielded 145 release/path occurrences. Comparing complete payloads left 43 distinct texts. Sending each text once would reduce the notice bodies from 497,293 to 225,844 bytes before adding paths or prompts. These byte counts cover the unwrapped notice bodies.

A compact JSON packet with one [release, path, text] row per occurrence used 134,673 o200k_base tokens. Grouping identical text as [text, [[release, path], ...]] used 74,263 tokens (44.9% fewer), including every occurrence and its location. The replay expands the groups and checks every triple with multiplicity. Both complete packets exceed an 8,192-token input allowance. The largest grouped row used 4,379 tokens, so individual rows fit before adding instructions and tool overhead. Run `python bench/survey-pip-vendoring.py DIRECTORY --notice-packet-tokens` with js-tiktoken 1.0.21 available to Node. These are serialized input measurements. No worker was invoked or scored.

Grouping by filename would miss changes. The same relative path for the vendored idna notice had three distinct contents, and the urllib3 notice had two. Run `python bench/survey-pip-vendoring.py DIRECTORY --group-notice-reviews` to get each SHA-256 digest with every matching release and full archive path. A worker can quote a passage once per distinct text. Keep the release/path mapping when reporting where that passage occurred. The inventory covers declarations and the pip project notice.

In a synthetic attribution trial, five release/path occurrences shared two notice texts with similar markers. The same filename changed marker between releases. Groq GPT-OSS-120B received four fresh delegations in flat, grouped, grouped, flat order. Both layouts returned all three correct pairs on both attempts. All four replies wrapped the array in a Markdown fence, so zero passed the raw JSON requirement; three also appended a source citation. Across two runs each, flat used 1,723 input and 814 output tokens, grouped used 1,629 input and 768 output. Each run used two requests and read the supplied input. This checks one question on one model. [Exact packets, answer key, replies and usage](bench/receipts/notice-attribution-layouts.json)

For a known literal, the local lookup returns each matching notice with its release, archive path and first matching line. Run `python bench/survey-pip-vendoring.py DIRECTORY --find-notice-text "without limitation the rights"`. The exact phrase occurred in 65 of 145 notice occurrences across all 27 wheels. It first appears on line 6 of pip 20.0's project notice. The uppercase query returned zero. An independent scan of the archive bytes agreed on every location. A zero result applies to the case-sensitive, single-line wording in this inventory.

### Which copy of a file changed between two wheels?

Run `python bench/survey-pip-vendoring.py BEFORE.whl --compare-member AFTER.whl BASENAME` to compare each matching path. If a full path occurs multiple times on either side of a shared path, inspect the individual archive entries in the ambiguous result.

A filename alone can point a reviewer at the wrong code. Across the 27 digest-verified pip wheels, `--find-member utils.py` returned 87 file entries, three or four in every release. In pip 26.2 the three paths belong to pip networking, vendored packaging and vendored requests. Before delegating a question about a named file, run `python bench/survey-pip-vendoring.py FILE.whl --find-member utils.py` and select the path that matches the component in the question. Each match includes its zero-based archive entry index, uncompressed size and SHA-256. The index distinguishes two entries even when their full paths repeat within the same wheel.

In one tool-backed trial, Groq `openai/gpt-oss-120b` read a four-line inventory containing the wheel name and the three paths, entry indexes and sizes. Asked which member changed and which belonged to Requests, it identified the Requests copy and index 302 correctly. It also designated the networking copy at index 90 as changed. Its citation established the path and position only. The input contained one release and supplied no comparison or change record. The parent marked the turn incorrect. This single trial used two requests, 836 worker input tokens and 386 output tokens.

Across all 26 adjacent pairs of pinned pip releases, 11,268 file paths could be matched by exact name in both wheels (one observation per path per pair). Of 7,746 entries whose archive index moved, 5,392 kept identical contents and 2,354 changed. Among the 3,522 entries that stayed at the same index, 1,170 changed and 2,352 kept identical contents. For example, `pip/_internal/network/utils.py` moved from index 68 to 64 between 20.0 and 20.1 with identical bytes, then changed between 20.3 and 21.0 while remaining at index 65. Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-entry-positions` for the per-release counts. Added and removed paths fall outside this comparison.

A second tool-backed trial used the packaged two-wheel lookup on pip 20.0 and 20.1. The parent supplied four rows of paths, archive positions and full before/after digests, withholding the computed status labels. Groq `openai/gpt-oss-120b` classified all four correctly and cited the corresponding input row each time. Networking and packaging were unchanged, pytoml disappeared and Requests changed. The worker also correctly left the reason for the changes open. The turn used two requests, 1,109 worker input tokens and 740 output tokens. The local lookup already produces the classifications. This trial checks evidence interpretation. The two live trials used different releases and questions and provide no matched savings or quality estimate.

### Can a wheel's file listing hide case-only path differences?

All 27 pinned pip wheels reused basenames. Counting each repeated case-folded basename once per wheel gave 1,041 groups across 12,279 file entries. Comparing full paths and directory prefixes inside each wheel found zero distinct spellings sharing a Python Unicode case-folded key and zero duplicate exact file entries. A basename-only comparison would flag ordinary directory layouts, including modules with the same name in different packages.

For a worker reviewing a package manifest on a case-insensitive laptop, read the ZIP index before extraction and return the full spellings of any colliding paths. The replay returns the first full member path and its one-based ZIP index for each colliding spelling in `firstCaseWitnesses`. Explicit directory entries count toward the index. Check directory prefixes too: `Pkg/a` and `pkg/b` have different full keys but their parent directory names differ only in case. This check compares archive names under Python case folding. Filesystem-specific normalization and extraction behavior require a separate test. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-path-case`. To inspect one local build, pass its `.whl` file in place of the directory. Single-file mode reads the ZIP index locally and returns the same row fields. Directory mode verifies the pinned release corpus.

A release-to-release path comparison answers a different question. Across 26 adjacent pairs of the pinned pip wheels, exact file inventories recorded 535 removals and 628 additions in total. Zero pairs contained a removed path and an added path with the same case-folded spelling. The counts use original archive paths, including versioned metadata directories. They measure path churn, so a removal paired with an addition is insufficient evidence that code moved.

Comparing each wheel's own metadata directory by relative path pairs 245 of those raw removals with 245 additions. Of those pairs, 146 retained identical bytes and 99 changed contents. Five metadata-relative paths disappeared and 25 appeared across the same 26 comparisons. For an inventory question, replacing the versioned prefix before comparing paths reduces the whole-wheel totals to 290 removals and 383 additions. For a question about metadata changes, inspect the 99 modified members too. The replay lists the member names for each release pair with `--compare-metadata-paths`.

Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-path-case-changes`. For each shared folded key whose spellings changed, the report gives a candidate when exactly one file entry existed on each side. Multiple entries on either side produce an ambiguous group with both lists. To claim a byte-preserving rename, verify payload equality separately.

Two synthetic six-line ZIP listings tested worker interpretation on Groq `openai/gpt-oss-120b`. Both contained `lib/alpha/LICENSE` and `lib/beta/LICENSE`. In the first, the worker correctly cited both members of the `Pkg/a.py` and `pkg/b.py` directory-prefix collision and the `src/INFO` and `src/info` file collision. In the control we changed `pkg/b.py` to `Pkg/b.py` and `src/info` to `src/details`. The worker correctly found zero case variants and kept the two license files separate. Its final description of the control prefixes as unique was imprecise: both Python files share the same spelled prefix. Each call read the listing in two requests, using 759 input / 578 output and 769 input / 504 output tokens respectively. These short listings test classification only.

A four-member control checked what survives extraction. Python's `ZipFile.extractall` on this Windows temporary volume (Python 3.12.16) merged the two directory spellings and retained three files. The filename kept the first entry's spelling while its contents came from the last entry. Reversing ZIP order changed both the visible spelling and the surviving contents. On Ubuntu 24.04 under WSL, extracting into native `/tmp` (Python 3.12.3) retained four files in either order.

| Archive order | Windows directory listing and surviving file | Linux directory listing and surviving files |
| --- | --- | --- |
| `Pkg/a`, `pkg/b`, `src/INFO`, `src/info` | `Pkg/{a,b}`, `src/INFO` contains `lower` | `Pkg/a`, `pkg/b`, `src/INFO` contains `upper`, `src/info` contains `lower` |
| Reversed | `pkg/{a,b}`, `src/info` contains `upper` | Same four paths and contents |

The same archive members can therefore produce different evidence for workers inspecting extracted trees. For a release audit, retain the archive member order and read each candidate's payload directly from the ZIP. These observations cover the two tested volumes and ASCII names.

<details>
<summary>Reproduce on the target temporary volume with Python</summary>

```python
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import json

members = [("Pkg/a", "a"), ("pkg/b", "b"), ("src/INFO", "upper"), ("src/info", "lower")]
for order in (members, members[::-1]):
    with TemporaryDirectory() as temp:
        root = Path(temp)
        with ZipFile(root / "sample.zip", "w") as archive:
            for name, body in order:
                archive.writestr(name, body)
        dest = root / "out"
        with ZipFile(root / "sample.zip") as archive:
            archive.extractall(dest)
        files = {p.relative_to(dest).as_posix(): p.read_text() for p in sorted(dest.rglob("*")) if p.is_file()}
        print(json.dumps(files, sort_keys=True))
```

</details>

### Did the project license change or did its metadata move?

In a dependency inventory, a field disappearing between releases can trigger a false change alert. Across 27 pinned pip wheels, the 22 sampled releases through 25.1 declared `License: MIT` and the MIT license classifier. The five from 25.2 through 26.2 declared `License-Expression: MIT` and omitted both older fields. Comparing only the legacy header would report that the declaration disappeared at 25.2. Comparing only the expression would miss it in the first 22 wheels.

The replay above exports the three original fields separately for each release. A literal comparison of the MIT values settles this particular project-level question. Preserve the original values for unfamiliar text or compound expressions. For a bundled component, inspect its own notice: the pinned 26.2 wheel contains a file headed “Apache License” and “Version 2.0, January 2004” at `pip-26.2.dist-info/licenses/src/pip/_vendor/requests/LICENSE`. This audit compares declarations and file contents. It does not assess license obligations.

The project notice itself had five distinct raw SHA-256 values across the same 27 wheels. Four first lines differed in the copyright end year or the word `present`. The 20.3 and 21.0 notices had the same first-line text, but 21.0 used CRLF for all 20 line endings. After replacing CRLF with LF and removing just the first line, the remaining bytes were identical across all 27 wheels. To investigate a digest change, inspect `projectNotices` in the same replay for the archived path, raw digest, first line, newline counts and digest of the remaining text. This comparison covers pip's own notice.

### Why is a package homepage missing from wheel metadata?

A package homepage can move between fields across releases. All 16 sampled releases through 23.3 set `Home-page` to `https://pip.pypa.io/`. All 11 from 24.0 onward carry that URL under the `Homepage` label in a repeated `Project-URL` header. Picking the first such header works from 24.0 through 25.2. From 25.3 through 26.2 it returns the changelog. An inventory can preserve the legacy header and select the newer value by label. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-project-urls`.

In one live trial, Gemini 3.5 Flash Lite read a 4,256-byte projection of versions and URL headers from 108,999 bytes of uncompressed METADATA. It found both release boundaries in two requests (2,408 input and 266 output tokens). Its answer associated the changelog label with the homepage URL. The 25.3 row gives the actual changelog URL as `https://pip.pypa.io/en/stable/news/`. This trial measured input size only.

We checked whether this lookup transfers to six other projects. For each release we downloaded its sole wheel, verified its SHA-256 against PyPI, and inspected its internal METADATA. Requests 2.32.3 and Rich 13.9.4 declared a legacy homepage. Pytest 8.3.4 declared a labeled homepage as its second project URL. Flask 3.1.0, Packaging 24.2 and Click 8.1.8 supplied project URLs but no explicit homepage in either field. Using the first URL would match the declared homepage for Requests alone, select a different URL for Rich and Pytest, and invent a homepage declaration for the other three. For an inventory, preserve an unknown homepage and expose labeled documentation or source links separately. Normalize project URL labels before matching them. These six selected releases illustrate lookup behavior and provide no estimate of prevalence across PyPI. [PyPA label normalization](https://packaging.python.org/en/latest/specifications/well-known-project-urls/#label-normalization)

### Did a bundled certificate set change across a release?

Across 27 digest-verified pip wheels, the bundled `pip/_vendor/certifi/cacert.pem` changed bytes in 20 of 26 consecutive release pairs. All 20 also changed certificate membership. Comparing counts alone missed three changes: pip 20.1 to 20.2 added four certificates and removed four, 20.2 to 20.3 added three and removed three, and 24.1 to 24.2 added one and removed one. Each wheel contained distinct certificates throughout its bundle.

Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-certificates`. The first release establishes the baseline. Subsequent rows list added and removed SHA-256 fingerprints of decoded DER certificates. An independent check loaded each bundle through Python’s OpenSSL-backed certificate store and reproduced every fingerprint delta. To investigate a connection failure, verify which trust store the actual client loaded before attributing the failure to a wheel update. This study compares shipped files and includes no TLS connection tests.

Can a reviewer identify a changed certificate by its subject? Across those wheels, OpenSSL decoded 200 distinct full subjects for 206 distinct DER fingerprints. Six subjects occurred on multiple certificates over the sampled history. Seven wheels contained two certificates with the same decoded subject at the same time. Across consecutive releases, seven subject groups retained their name while their fingerprint membership changed. For example, between pip 22.1 and 22.2, each of GTS Root R1 through R4 kept its subject while one fingerprint replaced another. Compare SHA-256 fingerprints before calling certificates identical. Replay `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-certificate-subjects` for the complete decoded subjects and fingerprints. This comparison uses the ordered subject attributes returned by Python’s OpenSSL binding.

### Checking which command names a wheel installs

A user migrating a command-line tool may need to know whether a script can still invoke a particular executable. Across the 27 pinned pip wheels, ten declared only `pip` and `pip3`. The other 17 also declared a Python-minor alias such as `pip3.8`. Installing each wheel separately on Windows with Python 3.11.18, pip 24.1 as the installer and `ENSUREPIP_OPTIONS` unset produced the same three launcher names every time: `pip.exe`, `pip3.exe` and `pip3.11.exe`. Only two wheels declared exactly that set of command names. The replay also runs each generated launcher by absolute path from the temporary working directory with the target installation on `PYTHONPATH`. It checks the reported version and package location.

All 81 launchers reported the expected release from their target directory. As a control, the replay ran the same generic launcher once more for each installation, changing only `PYTHONPATH` to the pinned pip 24.1 wheel. All 27 commands still succeeded and loaded pip from that wheel. In 26 cases the version changed. For the 24.1 target, only the package location exposed the switch. When diagnosing a command that runs an unexpected release, keep the executable path, reported package version and import location together. These results exercise `--version` under two explicit import paths on one interpreter.

For an alias discrepancy, compare the wheel declarations with a fresh install using the user's installer and interpreter. A Groq openai/gpt-oss-120b worker found the right aliases and source lines (1,931 input and 1,049 output tokens), but attributed the rewrite itself to the environment variable. In pip 24.1, the rewrite runs when the unversioned pip entry point has a nonempty value. The environment flag controls which additional aliases are emitted inside that branch. We marked the explanation incorrect. The trial had no matched host-token baseline. [Installer implementation, lines 314–326](https://github.com/pypa/pip/blob/24.1/src/pip/_internal/operations/install/wheel.py#L314-L326)

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-launchers` on the verified corpus with Python 3.11.18. Each install uses a temporary target, dependencies disabled and no package index. [Replay script](bench/survey-pip-vendoring.py)

### Why can a wheel contain directories with zero ZIP directory entries?

For a directory inventory, counting ZIP entries whose names end in a slash returned zero for all 27 wheels. Reconstructing the distinct parent paths of the members yielded 49 to 77 directories per wheel, excluding the archive root. Pip 26.2 contained 75. Summed across releases the count was 1,604, independently reproduced by recursively walking each archive with Python’s `zipfile.Path.iterdir()`. Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-directories` to verify the pinned wheels and print the per-release counts.

A separate synthetic ZIP listing contained `repo/empty/`, `repo/module/lib.py`, `repo/module/data/item.txt`, `repo/module/data/extra.txt` and `LICENSE`. A Gemini Lite worker correctly identified one explicit directory entry but reported only three logical directories. It cited the empty directory’s entry as evidence for its parent and omitted the empty directory itself. The correct set contains four paths: `repo`, `repo/empty`, `repo/module`, and `repo/module/data`. Two requests used 1,012 input and 141 output tokens. For an exact inventory, take the union of explicit directories and all member ancestors. A local pass suffices.

### Measuring duplicate file contents in wheel download growth

Across the 27 pinned wheels, 21 contained no repeated nonempty file payloads. Between 25.2 and 25.3 the wheel grew by 26,065 bytes. Compressed bytes for repeated payloads grew by 25,155, from 659 to 25,814. The remaining net change was 910 bytes across other payloads and archive overhead. This accounting keeps the lexicographically first path for each distinct payload, measures later copies at their actual compressed sizes, and excludes empty files. An independent grouping by the wheel RECORD digests reproduced all 27 repeat counts and byte totals.

For pip 26.2, 22 repeated nonempty members occupied 63,167 bytes uncompressed and 25,159 bytes of compressed member data. One pair was the distlib license under the distribution metadata and the vendored library. Identical content can serve different path-based consumers. Establish which paths are required before proposing removal. Reproduce with `python bench/survey-pip-vendoring.py DIRECTORY --compare-duplicate-content`. A Gemini Lite worker given the 25.2 and 25.3 totals correctly calculated both deltas, cited both releases and left safe removal undetermined. Two requests used 1,021 input and 245 output tokens. Local arithmetic also answers this comparison.

### Can executable permissions identify wheel commands?

Across the same 27 pinned pip wheels, 23 had zero Unix executable file members. The other four (25.3 through 26.2 in this corpus) marked only `pip/_internal/__init__.py` executable. All 27 declared both `pip` and `pip3` as console scripts. For a packaging investigation, read the console-script declarations to identify advertised commands. To answer which launchers a particular installer creates, use the installation replay above.

Run `python bench/survey-pip-vendoring.py DIRECTORY --compare-executable-members` for the file counts, Unix-origin member coverage, executable paths and declared commands for each wheel. Across 26 adjacent wheel pairs, exactly one shared Unix member changed execute bits. From 25.2 to 25.3, `pip/_internal/__init__.py` went from 100644 to 100755 with identical payload SHA-256. The replay lists both modes and digests under `sharedExecuteBitChanges`. For a release review, this lets the agent identify a permissions change without reading the module body. Installed permissions depend on the extractor.

In a seven-line synthetic incident, a Gemini Flash-Lite worker correctly traced a failed command lookup to PATH omitting the directory where the installer wrote the launcher. It left runtime success unknown and proposed invoking the launcher by absolute path. All six cited lines matched the fixture. The worker used two requests and 641 input / 256 output tokens. This short trace is also suitable for direct inspection. [Input, answer and worker usage](bench/receipts/wheel-launcher-path.json)

#### Distinguishing a missing pip option from the wrong subcommand

Across the 27 digest-pinned wheels, the replay requested both `pip install --help` and `pip download --help` on the same Windows Python 3.11 interpreter. Of the 52 help pages that rendered, all advertised `--no-deps`. For the nine sampled releases from 20.1 through 22.1, neither page advertised `--dry-run` or `--report`. From 22.2 through 26.2, all 17 install pages advertised both flags. None of the 26 download pages advertised either. Both commands in 20.0 failed during import; their flag coverage is unknown.

For a CI migration, collect the executable version, exact subcommand and advertised options before asking a worker to explain a change. The first observed release boundary applies to the sampled wheels. Rendering help checks discoverability and leaves execution semantics untested. Reproduce offline with `python bench/survey-pip-vendoring.py DIRECTORY --compare-command-options` on the verified corpus. [Replay script](bench/survey-pip-vendoring.py)

#### Diagnosing same-name modules and packages in wheel contents

Across 27 digest-pinned wheels, three module files had a sibling regular package with the same import name. Pip 20.0 contained two pairs, `pip._internal.distributions.source` and `pip._internal.index`. Pip 20.1 contained the third, `pip._vendor.toml`. A filesystem import lookup after extracting each pair selected the package initializer in all three cases.

For the pip 20.0 command failure above, the 4,086-byte `source.py` defines `SourceDistribution`, while the selected `source/__init__.py` is empty. Finding a symbol by searching an archive can therefore give a misleading diagnosis. For an import failure, establish which file the interpreter selects before asking a worker to explain the missing symbol. The other two collisions identify competing paths; this study establishes no command failure from either. The replay extracts each competing pair into a temporary directory, asks the filesystem import finder to select a path, and lists top-level class definitions from each file without importing wheel code. Reproduce it with `python bench/survey-pip-vendoring.py DIRECTORY --compare-import-paths`.

In a four-row trial, a Groq openai/gpt-oss-120b worker correctly linked the reported import error to the empty package initializer. It then claimed that the other two paths had no naming conflict, although both rows showed the interpreter selecting a same-name package. Their effect on the failed command was unproven. The answer referred to row numbers in prose and returned no structured source lines. The parent marked it incorrect after checking all three path pairs. For similar reviews, check two claims independently for every candidate: whether the paths collide and whether the observed failure implicates that collision. Two requests used 847 worker input tokens and 608 output tokens. [Worker input and answer](bench/receipts/pip-import-collision-review.json)


The sample uses the PyPI wheel from each exact two-component pip release numbered 20.0 through 26.2 inclusive, including historical releases regardless of yanked status. The downloads were checked against the SHA-256 values from PyPI. Run `python bench/survey-pip-vendoring.py DIRECTORY --download` to fetch the published sample into an empty directory. To replay offline, use `--published` with the same directory. Both modes verify all 27 filenames and pinned SHA-256 digests. Omit the flags to inventory a custom sample. The replay reads ZIP members and Python syntax without installing or importing the wheels. It prints each archive digest, dependency declarations, file count, Requests pin and packaged version assignment. [PyPI release files and hashes](https://pypi.org/pypi/pip/json)

In 26 wheels the Requests pin agreed with the packaged version assignment. The pip 20.0 wheel omitted `pip/_vendor/vendor.txt`, but line 8 of its `pip/_vendor/requests/__version__.py` declared 2.22.0. The 20.1 manifest pinned 2.23.0. A Gemini 3.5 Flash Lite worker read four extracted evidence lines and correctly identified that 20.0 bundled Requests and that the 20.1 pin could not establish the earlier version. Its receipt cited lines 2 and 4 and recorded 639 input and 134 output tokens. The parent verified those lines and read the 20.0 version file independently. No parent-token comparison was run.

## Screening a public earthquake catalog for extreme events

On 2026-12-02 a USGS ComCat CSV query for 2024 returned 6,397 earthquakes at magnitude 4.5 or greater. Filtering those records locally for magnitude 7 or greater produced the same ten events by count as a second query with the higher threshold. A Groq GPT-OSS 120B worker received the ten-row CSV and used read_file. It identified all ten events by count and correctly distinguished the unique strongest event (magnitude 7.5, us6000m0xl, line 2) from the deepest qualifying event (639.503 km, us7000myfa, line 6). A numeric sort of the locally filtered records independently recovered both event IDs. The worker used 1,903 input and 613 output tokens across two requests. Parent usage was unmeasured.

For a numeric ranking, filter at the data source and compute the extrema locally. If a worker writes the research summary, it can use that shortlist and cite the rows. This single trial checks its answer on the shortlist. The catalog can be revised, so the receipt includes the exact CSV the worker read. [Snapshot and worker receipt](bench/receipts/usgs-event-extrema.json) · [USGS catalog query](https://earthquake.usgs.gov/fdsnws/event/1/query?format=csv&starttime=2024-01-01&endtime=2025-01-01&minmagnitude=4.5&eventtype=earthquake&orderby=time-asc)

Run `python bench/replay-usgs-extrema.py` to check the cited text and recompute the count, maxima and tied event IDs from the packaged snapshot. Supply `--catalog FILE.csv` to compare every qualifying event ID, magnitude and depth with a broader export for the same period.

#### Reviewing a claim about the whole year

Three independent Groq GPT-OSS 120B calls reviewed a sentence calling us7000myfa the deepest earthquake worldwide in 2024. The first accepted the sentence while correctly describing the magnitude cutoff. The second also accepted it after an explicit request to compare the sentence with the query criteria. The broader magnitude-4.5 export contained two deeper events among 6,397 rows, including us6000ngkc at 653.779 km. Given that counterexample, the third call rejected the original claim but suggested “one of the deepest” without a defined comparison group and cited the comparison query one line above the evidence. All three answers failed review. The supported claim is that us7000myfa was the deepest of the ten magnitude-7-or-greater earthquakes in the supplied export. These three trials on one model measure neither a general error rate nor host-token savings. [Prompts, answers, citations and usage](bench/receipts/usgs-claim-scope.json)

## Ordering events across a repeated local time

Two log rows can share a local date, hour and minute while describing different instants. Run `node bench/survey-repeated-timestamps.mjs` to scan 17,568 UTC instants per zone at half-hour intervals during 2024. With Node timezone data 2026b, Australia/Lord_Howe had one repeated local reading on that grid, with its two occurrences 30 minutes apart. America/New_York had two repeated readings, each 60 minutes apart. Asia/Kolkata had none. These counts describe sampled readings across three zones.

In a synthetic incident excerpt, two Lord Howe events were listed in event-ID order with the same local timestamp and different offsets. A third event lacked an offset. Groq GPT-OSS 120B correctly put B at 14:30 UTC before A at 15:00 UTC on April 6 and left C unresolved. The survey independently reproduces both instants. The answer cited rows 2 through 4; the serving harness supplied no extracted sourceLines, so the parent checked those citations against the four-line input. Replaying the same answer through the release checkout with a mocked provider returned all three verbatim rows in order (2, 3, 4). The same offline replay against the project-registered checkout returned the identical answer with no extracted rows. Both host project registrations pointed to that checkout. Running doctor from the intended installation with the project workspace identifies a launcher pointing elsewhere. Two requests used 803 input and 674 output tokens. Parent usage was unmeasured. [Worker prompt, input and answer](bench/receipts/repeated-local-timestamps.json)

## Checking the number of matches after normalizing join keys

Two synthetic catalog exports contain one row per assigned Unicode code point, excluding surrogates and private-use characters. The source ID is the code point in both exports. One display key is the original character and the other is its NFD decomposition. Run `python bench/survey-unicode-joins.py` to compute the inner join size from the number of rows on each side sharing a key.

With Unicode 15.0.0, each export contains 149,251 rows. Exact display-key equality produces 137,035 pairs. NFC equality produces 151,545 pairs, including 2,294 cross-ID matches. A total of 1,970 left rows match multiple right rows under NFC. Joining by stable source ID gives exactly 149,251 intended pairs. These counts concern a constructed catalog and depend on the Unicode version.

In a four-row extract, the angstrom sign and Latin capital A with ring above share an NFC key. A Groq GPT-OSS 120B worker enumerated all four normalized join pairs, identified the two intended pairs, and selected the stable ID specified in the contract. It used 846 input and 858 output tokens. The worker saw the extract and contract only. Parent-token savings were unmeasured. [Worker prompt, extract and answer](bench/receipts/unicode-join-fanout.json)

## Matching Natural Earth features across map scales

A join between the 1:110 million and 1:50 million admin-0 country layers has an explicit identity rule in this task: features match if their Natural Earth ADM0_A3 values agree. The layers contain 177 and 242 features respectively. Each layer has distinct administrative codes, with 177 shared across scales. An equality join on ISO_A3 returns 212 pairs. All 35 extra pairs come from the shared placeholder `-99`. Five features on one side and eight on the other share it, producing 40 pairs where only five meet the rule. Dropping the placeholder loses all five valid pairs.

Run `python bench/survey-natural-earth-joins.py` to download both GeoJSON files from the [pinned Natural Earth release](https://github.com/nvkelso/natural-earth-vector/tree/f1890d9f152c896d250a77557a5751a93d494776/geojson), verify their SHA-256 digests, and compare the actual pair sets. The identity rule is specific to this cross-layer task.

Groq GPT-OSS 120B received just the contract and two lists of codes. It gave all nine requested correct, spurious and missed counts for three join strategies. One sentence misread the scale as “ten-meter”; the labels refer to map scales in millions. Worker usage was 4,255 input and 1,876 output tokens. Host usage was unmeasured. [Input, answer and usage](bench/receipts/natural-earth-joins.json)

The 1:10 million layer adds a coverage question. Run the same replay with `--scales 50m 10m`. All 242 administrative codes from the 1:50 million layer have a match among the 258 finer-scale features. The reverse lookup leaves 16 finer-scale codes unmatched, listed in the replay output. ISO_A3 equality gives 410 pairs, including 168 spurious pairs: eight placeholders on one side join to 22 on the other. For `--scales 110m 10m`, the corresponding counts are 177 shared codes, 81 finer-scale codes without a partner, and 105 spurious pairs. Across these comparisons, choosing a unique key resolves duplicate matches; coverage still depends on which layer supplies the records that must be retained.

#### Preserving country identifiers during CSV import

A synthetic CSV export of the pinned 1:50 million layer uses ADM0_A3 as its row ID and ISO_A2 as its text field. It writes an empty field for each source placeholder. Eight of the 242 rows have an empty field; Namibia has the literal code `NA`. In pandas 2.2.3, both the default import and an import specifying string dtype lost Namibia's code. Reading with `keep_default_na=False, na_values={"code": [""]}` preserved all 242 expected values, including the eight missing entries. This policy applies to this export's two-column schema. Run `uv run --no-project --with pandas==2.2.3 python bench/survey-natural-earth-joins.py --csv-import 50m` to reproduce the comparison by row ID. [pandas read_csv documentation](https://pandas.pydata.org/pandas-docs/version/2.2/reference/api/pandas.read_csv.html)

A Groq GPT-OSS 120B worker received the contract, two example records and the observed string-dtype failure. It described the two desired results correctly but recommended the same failing call. The executable comparison rejects that fix. The worker used 787 input and 608 output tokens. Host usage was unmeasured. [Worker prompt and answer](bench/receipts/country-code-import.json)

Two follow-ups tested whether concrete failure reports helped this worker repair the import. Its first revision preserved Namibia but left all eight blank codes as empty strings. After receiving that failure count, it returned string dtype, disabled default markers, and explicitly listed the empty string as missing. That combination passed the row-by-row replay for all 242 records. Across the original turn and two follow-ups the error count was 1, then 8, then 0. The follow-ups used another 3,891 input and 1,396 output tokens. The final option applies the empty marker to all columns; the tested ID column contains no empty IDs. This single trajectory measures correction on this schema only.

## Triaging missing files in a Python wheel

A source distribution and its wheel can use different root paths. Run `python bench/survey-source-wheel-files.py` to inspect both published archives for packaging 24.2, idna 3.10, urllib3 2.3.0 and certifi 2024.12.14. The replay checks each download against the SHA-256 from the versioned PyPI release metadata and lists regular files without installing the packages. In this sample all four wheels shipped their package's py.typed marker. The source archives contained 36, 8, 40 and 0 files respectively under top-level test or tests directories; the wheels contained zero under those directories. Counts include fixtures and other files alongside tests.

In packaging 24.2 the marker moved from src/packaging/py.typed in the source layout to packaging/py.typed in the wheel. The source also contained tests/test_version.py, which the wheel omitted. Given three inventory lines, a Groq GPT-OSS 120B worker correctly identified the missing test but described the typing marker as omitted while citing its wheel path. The listings establish what shipped. An import-failure diagnosis requires separate runtime evidence. The worker used 882 input and 422 output tokens. Parent usage was unmeasured. [Worker receipt](bench/receipts/source-wheel-files.json) · [PyPI packaging 24.2 release files](https://pypi.org/project/packaging/24.2/#files)

The replay also compares the bytes of every regular file under each import package directory. It aligns the source directory containing the package's __init__.py with the corresponding directory in the wheel. All 69 package paths had identical content: 17 in packaging, 9 in idna, 38 in urllib3 and 5 in certifi. No package-relative paths appeared on only one side. This comparison excludes distribution metadata and top-level test directories. The different archive totals above therefore coexist with identical package payloads for these four releases.

#### Checking py.typed markers in vendored wheel packages

For a typing regression, check the exact import package path across releases. In the 27 pinned pip wheels, all 22 sampled releases from 21.1 onward shipped `pip/py.typed`. None of the 27 shipped a `.pyi` file. Between 23.3 and 24.0 the number of markers jumped from one to 14 while pip kept its own marker. The added paths were under `pip/_vendor/`. A stub-file count alone would miss the package's marker across all 22 releases. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-typing-markers`. The replay also lists zero-byte markers by path. Across all 27 wheels, 115 of 156 marker occurrences were empty, all under vendored packages, spanning 11 releases. In pip 26.2 alone, requiring nonempty contents would keep only four of 15 paths. For a packaging audit, check whether each expected marker path exists in the wheel, including empty members. The inventory establishes what shipped. Annotation coverage and type-checker behavior need separate tests. [Python typing distribution specification](https://typing.python.org/en/latest/spec/distributing.html#packaging-type-information)

A Groq GPT-OSS 120B worker read two inventory rows for 23.3 and 24.0. It correctly counted 13 new vendored markers but accepted the claim that pip began shipping type information in 24.0 and inferred a change in checker behavior. When asked to score the package marker, vendored paths and diagnostic outcomes separately, it correctly marked the claims contradicted, supported and untested. The two turns used 2,464 input and 1,159 output worker tokens. This was one corrected answer on the same evidence. Parent token usage was unmeasured. [Worker questions, answers and usage](bench/receipts/pip-typing-markers.json)

#### Checking dependency declarations across distribution formats

Run `python bench/survey-source-wheel-files.py --dependencies` to compare the root PKG-INFO headers in six source archives with the corresponding wheel METADATA headers. The source and wheel Requires-Dist lists matched for packaging 24.2, idna 3.10, urllib3 2.3.0 and certifi 2024.12.14. Requests 2.28.2 had zero declarations in its source metadata and six in its wheel. Click 8.1.7 had zero and two respectively. Both source archives declare metadata version 2.1. The packaging specification treats pre-2.2 source metadata fields as dynamic for this comparison. The observed differences alone establish no violation. [Core metadata specification](https://packaging.python.org/en/latest/specifications/core-metadata/#dynamic-multiple-use)

A Groq GPT-OSS 120B worker received the Requests counts, two example declarations and the version rule. It correctly located the six declarations and applied the rule. It exceeded the requested word limit and said the installed count differs, although the evidence only establishes that the installed count is unknown. The worker used 818 input and 413 output tokens. Host usage was unmeasured. [Prompt and response](bench/receipts/source-wheel-dependencies.json)

For a historical comparison run `uv run --no-project --with packaging==24.2 python bench/survey-source-wheel-files.py --requests-history`. The replay checks both archives for each of 17 consecutive stable-version numbers published from Requests 2.25.0 through 2.32.5, including yanked releases. For the first 13, source metadata contained zero dependency headers while the wheel contained six to nine. Releases 2.32.2 and 2.32.3 had six on each side. Their text differed in whitespace, quoting and identifier spelling, but multisets of parsed Requirement objects compared equal with packaging 24.2, including markers and specifiers. For 2.32.4 and 2.32.5 even the ordered header strings matched. A raw text comparison would therefore date agreement two releases later than the parsed comparison. This replay compares declarations and does not resolve or install dependencies.

## How much does the host need to read to set up a known provider?

At commit `6aeaf0b`, nine bundled providers had a `keyEnv` and were eligible for routing. In an empty profile, the CLI's `providers setup ID` and `providers inspect ID --offline` returned identical provider status, curated signup details, credential variable names and enable instructions for all nine. Both reported activation as `none`. The setup response was smaller in all nine comparisons. Across one lookup per provider it returned 7,701 UTF-8 bytes against 20,448 for the dossiers (62.3% fewer, counting pretty-printed stdout with LF endings and the final newline). For Groq the sizes were 996 and 2,236 bytes. This measures CLI output size. Host token usage and setup success were outside the comparison.

To replay, start with an empty profile and an empty Minions env file. Select entries in `providers.json` with a populated `keyEnv` and no `researchOnly` flag, run both commands once per ID, and compare the parsed `status`, `curated`, `credentialVariables` and `userActionToEnable` fields. Use the full dossier when the question concerns model selection or capabilities. Once a supported provider has been selected, the setup response supplies the private entry instructions.

## Looking up one provider across three saved catalogs

The three pinned fixtures contain 48 source rows for 28 providers after applying the catalog mappings. A lookup for one provider returned 1,867 to 8,411 bytes of formatted JSON, compared with 77,372 bytes for all three full reports. For every provider, the replay checked each source's normalized claims and listing status against the corresponding full report. This checks retrieval coverage. The source claims themselves still require verification.

For a survey covering all 28 providers, the targeted lookups totaled 111,328 bytes. Reading the three reports once and grouping them locally used less output for that workload. With the o200k_base tokenizer, a targeted report used 525 to 2,350 tokens of JSON text, versus 23,332 tokens for the three full reports. Looking up all providers individually used 31,775 tokens. The replay fixes the refresh timestamps for reproducibility. These counts cover report text only. The benchmark made no model calls and measured neither billed host usage nor answer quality.

For model-specific research, the two inventories supplied 79 distinct exact model IDs. The third catalog published counts only. The replay looked up every ID and compared the returned source/provider pairs with the raw fixture rows. Seven IDs appeared under multiple providers after applying the catalog provider mappings. The replay also checked each listing's provider-level quota wording against its source. For Groq, the hub fixture describes an organization-wide allowance and gives no separate limit for the individual model. Across 94 source/provider/model listings, two carried an explicit card-required claim, five carried a no-card claim, and 87 had an unknown requirement. The explicit values all came from the hub fixture. This counts catalog statements at the fixture dates. Current account eligibility needs a separate provider check. Sixteen of the 94 listings supplied a quota-documentation URL, with seven distinct URLs across those listings. A host can group repeated URLs before checking the terms for each provider and model. The replay checks the URLs against the raw fixtures. Each exact-model report used 1,081 to 2,766 bytes (333 to 761 o200k_base tokens). Matching is case-sensitive and preserves publisher prefixes and suffixes, so aliases can have additional listings. The seven overlaps establish research leads. The replay did not probe any route.

**Which field identifies a directory announcement?** The [pinned RSS fixture](bench/fixtures/free-llm-com.changelog.xml) has 50 distinct event IDs and four distinct item links. Grouping by link would collapse 27 model removals into one entry. Even the combination of title, link and publication timestamp gives only 49 groups: events 835 and 833 announce the same model on the same second, while their descriptions attribute the change to Zro (MoonMath) and FreeInference respectively. A host can reuse one fetch of the shared directory page while preserving both notices for first-party verification.

For an agent checking one known event, `providers announcements TYPE --id ID` returned fewer bytes in all 50 comparisons against the corresponding type list. The replay used the pinned RSS entries, a saved observation and UTC lookup time of `2026-12-03T23:59:59.000Z`, and pretty-printed JSON with a final LF. Each exact response preserved its entry and all list-level source and freshness fields. Across 50 independent lookups the exact responses totaled 30,320 bytes versus 316,974 for repeatedly returning the matching type list (90.4% fewer). For an agent reviewing the entire feed in one session, reading each of the four populated type lists once totaled only 16,369 bytes. Use the scope that matches the task. These are response bytes, before host tokenization.

**Can a worker distinguish model and provider removal notices?** A Groq worker (openai/gpt-oss-120b) read three historical directory notices. Its citations correctly attributed the Kimi K3 removal to Novita AI, the Mistral status change to an administrator who marked it after community reports, and the Arli AI notice to a reported pricing change. It declined to disable all routes in every case, but called Arli AI a model. We scored the answer incorrect on entity scope. For a routing decision, verify the named provider, model and offer against current first-party evidence. This single trial used two requests, 806 input tokens and 564 output tokens. [Input, answer and review](bench/receipts/directory-notice-scope.json)

In a follow-up using three different notices, both Groq answers correctly identified the two gateway-specific GLM-5.3 Flash removals and the Inferaft provider notice in their tables. The baseline kept its conclusion scoped to the three listed providers. The guided answer broadened its conclusion to availability under any free tier and presented paraphrases of the Zro and FreeInference notices as quotations. Both recommended changing routes on historical directory evidence alone. The guided worker explicitly claimed verification was complete, although its only tool call read the supplied text. The host should look for a current first-party source for each offer before acting on a worker’s recommendation. One run per prompt on the same input cannot establish a change in accuracy. [Prompts, verbatim answers and usage](bench/receipts/directory-notice-verification.json)

**How much context does a routine provider review need?** At commit `ababfbc`, the full and compact CLI reports were rendered offline from the same 3 December 2026 scout snapshot (83 candidate provider IDs, 130 repository hits). Counting the exact pretty-printed output including its final newline with js-tiktoken 1.0.21 and o200k_base gave 36,940 tokens for `providers scout` and 2,207 for `providers scout --summary` (94.0% fewer). The respective sizes were 128,406 and 6,896 UTF-8 bytes. The candidate IDs, source status, host search brief, repository change IDs and count, and recent feed IDs agreed. Questions about a particular offer or repository description require additional evidence. The count covers one initial report per arm; no host session, follow-on lookup or billing was measured.

For a follow-up task, we checked the catalog sources and listed offer terms of all 83 candidates against the same frozen scan. Every per-provider lookup reproduced those fields. Individual CLI responses ranged from 607 to 1,721 o200k_base tokens (median 682) and included additional model and endpoint details. Reading the summary and all 83 lookups cost 63,842 output tokens. The single `providers leads --uncatalogued` response supplied the same 83 candidate records as the full scout for 9,073 tokens. Starting with the summary, separate lookups reached the bulk-only cost on the eighth candidate in report order, the fifth with largest responses first, or the twelfth with smallest first. Against the full scout the corresponding counts were 45, 42 and 53. For one named provider use a direct lookup. For a comparison of offer terms across the candidate pool, the bulk candidate report contains the relevant fields in one read. Figures count serialized CLI outputs only and exclude host reasoning and billing.

**Can the scout find an unfamiliar provider?** Claude froze eight provider names (AgentRouter, ElectronHub, AIMLAPI, iFlow, AtlasCloud, Kluster, SambaNova and Nebius) and seven gateway software controls (Bifrost, Helicone, TensorZero, LiteLLM, One API, New API and ArchGW) before one clean-profile run at commit `807e286`. On 3 December 2026, all four catalogs refreshed and yielded 84 uncatalogued candidates. The three GitHub queries returned 8, 88 and 37 hits respectively. Manual identity checks found **0/8 providers and 0/7 controls**. The two normalized substring matches referred to “subagent router” and a project describing itself as LiteLLM-style. The gateway and router searches also limited repository creation to the preceding year. All seven software controls predated that window. The run exercised network-backed scout channels and stopped before the host web searches. These denominators describe this frozen sample; they do not estimate coverage of all providers.

A separate check of the 3 December 2026 free-llm.com snapshot grouped non-null model IDs by exact, case-sensitive string and counted each provider once per ID. Of 375 distinct IDs, 56 appeared at multiple providers. For 20 of those 56, the catalog assigned both `truly_free` and `trial_credits` across the provider listings. For example, five providers listed `qwen3.8-27b`. The exact-model lookup includes each provider's offer wording so the host can check renewal, signup and expiry with that provider. These counts describe community listings. The snapshot is recorded in `bench/fixtures/free-llm-com.catalog.json`.

In one tool-backed check, the parent selected those five listings and sent the worker one row per provider with the tier, category, signup requirement and credit terms. Gemini 3.5 Flash Lite used `read_file` and cited the Regolo AI row for the 30-day no-card trial, the Axforge row for the renewable offer requiring a card, and the Moark row for the renewable offer requiring phone verification. The parent checked all five rows and confirmed that none established a renewable offer requiring neither a card nor a phone. The worker used 793 input and 171 output tokens over two requests in 4.6 seconds. This tests interpretation after the parent selects the listings. Discovery accuracy, current account eligibility and parent token savings were outside this trial.

**Can an onboarding worker identify a current no-card signup?** A Groq `openai/gpt-oss-120b` worker received 94 rows from the pinned catalogs (source, provider, exact model ID, card claim and provider-specific verification date). It was asked for all listings for `gpt-oss-120b`, `openai/gpt-oss-120b` and `gemini-2.5-flash`, with line references, and which current no-card signup they established. The first trial ended with HTTP 429 after five successful requests. The incomplete usage receipt reported 7,181 input and 983 output tokens.

After cooldown, a fresh assignment with the same prompt and just the eight exact-match rows used 1,038 input and 1,131 output tokens in two requests. Its table placed all eight card values and source dates on the right rows, although it substituted typographic hyphens in some identifiers and dates. Its conclusion treated the hub's 2026-09-25 Google AI Studio listing as current availability. None of the supplied rows established present signup terms. The parent marked the answer incorrect. Exact lookup already supplies the rows locally. This pair had different inputs, one unfinished turn and no matched host-cost baseline.

A live triage trial supplied only the status catalog's slug, free model count, base URL and protocol text for Groq, Perch AI and Cline. The question asked which lead to investigate for a zero-cost hosted tool-calling worker, why the others were unsuitable and what remained unverified. Groq's openai/gpt-oss-120b selected Groq, identified Perch's lack of a public API and Cline's CLI/IDE-only promotional models, and cited the correct three row numbers. It also asserted that Groq could host the worker at zero cost before acknowledging that price and tool support were unverified. The parent marked the answer incorrect: the rows establish a candidate for investigation, while a usable free route needs separate evidence. The turn used one read_file tool call, 862 input and 459 output worker tokens. No inference request was sent to the candidate endpoints to verify those catalog claims. This single trial has no matched host-cost baseline.

A fresh turn on the same Groq model received the same three rows. This time the question explicitly requested separate fields for probe suitability, account cost and successful tool use, with unknown for unobserved facts. The worker again selected Groq but interpreted its count of nine listed free models as evidence of zero-cost usage and answered the successful-tool-call field with a protocol description. Neither claim supplied account or execution evidence. The parent recorded the answer as incorrect (912 input and 654 output worker tokens). Across these two trials, changing the prompt did not fix the error. The sample is too small to rank models or prompts.

The three-source study predates the fourth catalog. The current replay reads `bench/fixtures/provider-sources` and its sibling file `bench/fixtures/free-llm-com.catalog.json`. Run `node bench/survey-provider-comparisons.mjs` from the repository, or pass that fixture directory with the same layout. To measure token counts, make `js-tiktoken@1.0.21` available to Node (a temporary installation on `NODE_PATH` works) and add `--tokens`. [Replay script](bench/survey-provider-comparisons.mjs)

In the pinned free-llm.com snapshot, 74 of 85 provider rows supplied wording in both quota columns, six in the rate column alone, and five in the daily column alone after removing blanks and explicit unknown markers. Wording includes entries such as “See provider” and does not establish numeric capacity. The replay checks the named columns against raw catalog data in provider comparisons and across 456 provider/model listings. Swapping the columns in the model lookup comparison caused the replay to fail even though both strings were still present.

Does a shared chat protocol label establish Responses API support? All nine providers in the pinned free-llm-api-hub fixture list `openai-chat`. In the separate provider-wide Responses API field, the catalog lists two as true, one as partial and six as unverified. The exact-model lookup carries both source fields under `providerApi`. This narrows the official documentation to check before a tool probe. The directory replay makes no inference requests.

In a separate December 3, 2026 discovery trial at `807e286`, Claude Code searched the scout's three default queries with eight provider names held out of the queries. None appeared in the top ten titles or URLs for any query. Reading linked pages identified six of the eight. A single directory supplied four of those six leads. Ten top-ten pages went unread, so six is the observed count for this run.

The follow-up found evidence of a one-time invite credit at AgentRouter and a seven-day API key lifetime at iFlow. Neither observation established a recurring free allowance. Across all six leads the reviewer confirmed **zero renewable free API offers**. One shutdown report was available only as a first-party search snippet, with conflicting dates. The trial measures discovery and offer verification on a selected sample. It included no inference probes, and search rankings change over time. [AgentRouter status](https://agentrouter.org/api/status) · [iFlow quickstart](https://platform.iflow.cn/en/cli/quickstart)

## Tracking changes in community provider listings

To reproduce the single-provider lookup check, run `node bench/survey-provider-history.mjs REPO --provider-changes` with the mnfst clone used below. Across 39 snapshot comparisons, 658 provider lookups reproduced the relevant full-report changes: 13 provider additions, 12 removals and 124 changed-provider entries. When a listing disappeared, its previously listed model IDs remained visible in the filtered result (56 model entries across removals). This checks saved community evidence only. A disappearance from the source leaves the provider’s current service availability unresolved.

An unchanged model count can hide a changed inventory. Across the 39 adjacent accepted snapshot comparisons, 633 provider pairs listed the same provider on both sides. Of the 559 pairs with equal counts of distinct model IDs, 16 changed at least one ID. For example, Cohere stayed at six while the directory removed `command-r7b` and added `command-r7b-12-2024`. The `inventoryCounts` field in the history replay gives the two revisions and both ID lists for each case. When a worker depends on a specific model, check the exact ID and verify current access at the provider before changing its route. [Source revision](https://github.com/mnfst/awesome-free-llm-apis/commit/107293ad92501e93757b31d9bbf44dec76accda6)

How much of that turnover was visible in the same-name replacement lookup? The 16 equal-count changes removed 45 IDs and added 45 IDs. The lookup proposed 23 pairs. It paired every removed ID in six comparisons, some in three, and none in seven. For example, at revision `ea1f943`, GitHub Models exchanged ten IDs, nine of which had a same-name candidate. OpenRouter exchanged two IDs in the same revision and had zero candidates. Use the full source diff to recover unpaired removals and additions. A shared display name supplies a lead for verification. This replay has no ground truth for which models the providers considered successors.

To test what the host actually sees, add `--audit-removals` to the pinned provider-history replay. It calls the production exact-model lookup once for each distinct removed ID in each comparison and checks the returned removal reasons, current listing status and remaining provider names against the two inventories. All 243 lookups matched, covering 252 provider/model removals. Nine lookups involved removals at multiple providers in the same comparison. In 17 lookups the ID still had a current listing elsewhere in the same directory. This verifies interpretation of saved snapshots. Current API access requires separate provider evidence.

In the transition from `775b2b1d` to `56387fdf`, the directory dropped `gemini-2.5-flash-lite` from Google Gemini's list and still listed that exact ID at LLM7.io in the later snapshot. A Groq worker correctly cited both later listings but recommended automatically moving existing jobs to LLM7.io on that evidence alone. We scored the recommendation incorrect. Before sending existing work to another provider, check its current model access, free terms, data handling and user consent, then verify the route with a synthetic tool-backed probe. The single trial used two requests, 835 input tokens and 302 output tokens. [Worker prompt, citations and verdict](bench/receipts/directory-provider-handoff.json)

A second Groq run received the same question and evidence with a line explaining the host's routing policy. It correctly kept the route pending verification but said LLM7.io had begun listing the ID. The earlier snapshot already included it. We marked the answer incorrect on that historical claim. The run took two requests, 892 input tokens and 363 output tokens. On removal lookups, Minions now reports whether each remaining provider in the same source also listed the ID in the previous snapshot. One trial per prompt leaves the effect on average accuracy unknown.

The best lookup depended on the question. For a single named provider, the focused response was smaller than reading all three source reports in 134 of 149 queries with changes and 377 of 509 without changes. For a sweep of every provider, reading each source once was smaller in all 39 comparisons: 455,197 bytes versus 1,508,445 bytes for separate provider lookups. Repeated lookups repeat status and source metadata. When both the provider and mnfst were specified, the 658 responses totaled 893,215 bytes. Each matched the mnfst entry from its corresponding all-source lookup exactly. The replay counts pretty-printed UTF-8 JSON plus its trailing newline. Only mnfst had saved history, and both approaches included the two other catalogs’ empty-snapshot status. These figures measure output size, with no host token or latency measurement.

Across 42 first-parent revisions that touched the mnfst catalog through November 29, 2026, Minions parsed 40. Two early revisions lacked model IDs required by the adapter. The replay compares adjacent accepted revisions and skips gaps. Across 39 comparisons it found 13 provider additions, 12 removals from the listing, and 124 changes to existing provider entries. Three comparisons contained no provider-level changes. One provider can appear in several comparisons. [Pinned source catalog](https://github.com/mnfst/awesome-free-llm-apis/blob/96fcf4a2f93050b545eb35cca4d568cebf80d1e2/data.json)

For a failed refresh, the replay reports the field location of an invalid or duplicate named model ID. Both rejected revisions in this sample pointed to `/providers/0/models/0/id`. The corresponding Cohere model row had a name, context, output ceiling, modality and rate limit but no ID field. A separate fixture repeats an existing ID to exercise the duplicate diagnostic and checks that the last accepted snapshot remains readable.

The full reports totaled 2,691,074 bytes of formatted JSON. The compact reports totaled 422,866 bytes, an 84.3% reduction. Applying each delta reproduced the current provider membership and the normalized fields of every continuing provider, including model IDs and rate limits. The check excludes the source-wide publication date. Added providers appear by ID and require a listing lookup for their details. For each provider that disappeared, the replay also verified that the change report preserved its previously named model IDs. This lets the agent search those IDs in other saved listings. This measures report size only. Host token usage, answer quality and provider-side quota enforcement were unmeasured.

For long-input assignments, the same history contains 3,839 comparisons of a continuing provider name and model ID across adjacent accepted revisions. The published context text changed 44 times across 42 distinct pairs. Two edits included an explicit free-tier qualifier. For example, the Cerebras gpt-oss-120b listing changed from `128K (8K on free)` to `131K (65K on free)`. These are historical listing edits, including possible corrections or rounding changes. The replay does not test which input lengths a particular account can serve. Preserve the qualifier when asking a worker to investigate the change.

Across the same 3,839 comparisons, modality descriptions changed 33 times for 32 distinct provider/model pairs, and maximum output descriptions changed 32 times for 32 pairs. The ModelScope listing for `Qwen/Qwen3.5-35B-A3B` changed from `Text + Vision` to `Text`. Other modality edits merely qualified text as code or reasoning. The Cerebras listing for `gpt-oss-120b` changed its output claim from `8K` to `32K (free) / 40K (paid)`. These counts describe catalog wording. For a screenshot assignment, test image input on the selected route. For a long answer, check the output ceiling separately from the input window.

Within the 40 accepted snapshots, 25 exact model IDs appeared under multiple providers. Counting each shared ID once per revision yielded 328 comparisons. At least two providers supplied different non-placeholder wording for rate limits in 322 comparisons, modality in 100, maximum output in 61 and context in 38. Categories overlap, and an unchanged listing can recur across revisions. For example, one pinned GLM-5.3-Flash listing described text reasoning with 16K maximum output while another described text and image with 1M maximum output. Wording differences can reflect terminology as well as service differences. Treat capability and quota evidence as specific to the provider and model when considering a handoff.

Can switching models recover free capacity? In those 40 snapshots, four providers repeated identical quota text containing the word `shared` across multiple named model IDs. Grouping by revision, provider and exact trimmed quota text yielded 72 groups covering 420 model listings, with up to eight distinct IDs in a group. The same listing can recur across revisions. For example, six named Workers AI models in the pinned source fixture each say `10K neurons/day (shared)`. Summing them would report 60K without evidence of six independent pools. The wording alone does not identify every pool member, the current account balance or when access resumes.

Comparing identical provider names across adjacent raw revisions found three provider-page address replacements and three API base address replacements. Another 15 continuing providers acquired a previously unlisted API address. For example, one catalog edit changed the listed API addresses for both GitHub Models and Hugging Face. These edits identify onboarding instructions to check with the provider. They do not establish when a service moved or whether an endpoint works.

Across the 42 raw revisions, 219 model rows omitted the ID field, 231 explicitly set it to null, and none used an empty string. Of the 231 explicit nulls, 221 carried limit text after removing unpublished placeholders. In 158 cases a named model at the same provider in the same revision carried exactly the same text. The remaining 63 are useful leads when researching group quotas: reading only named models loses that wording. These are row occurrences across revisions, so a repeated listing counts again. A group description supplies neither a callable model ID nor proof that its quota applies to a particular model.

To reproduce, clone the source repository with its history and run `node bench/survey-provider-history.mjs <catalog-checkout>`. The replay reads pinned Git objects and writes snapshots to a temporary profile. [Replay script](bench/survey-provider-history.mjs)

None of the 12 removed provider IDs returned under the same ID before the pinned endpoint. The replay pairs removals and additions within contiguous accepted snapshots only. Six removals came from one editorial decision. The upstream commit says the catalog narrowed its coverage to permanent free tiers and dropped listings with trial or expiring credits. That explains the list change. Whether an individual provider continued offering a trial requires separate evidence. [Upstream change](https://github.com/mnfst/awesome-free-llm-apis/commit/674b448)

At the model level, 252 exact (provider name, model ID) pairs disappeared between adjacent accepted snapshots, counting removal events. In 17 events another provider still listed that exact ID in the same revision. Five pairs later returned under the original provider and ID, including Google Gemini's `gemini-2.5-flash-lite` and OpenRouter's `nvidia/nemotron-3-ultra-550b-a55b:free`. The gaps lasted two to five catalog revisions. Three pairs returned with unchanged quota text. Gemini Flash-Lite returned with 30 RPM and 1,500 RPD, up from 15 RPM and 1,000 RPD. OpenRouter Nemotron Ultra returned with 50 RPD, down from 200, while its 20 RPM stayed the same. A reappearing ID therefore warrants a fresh quota check before a host reuses its old batch size. The replay emits both quota strings and the removal and return revisions for each pair and drops pending comparisons across rejected snapshots. This is a record of catalog edits. It cannot establish the dates a service stopped or resumed serving requests.

A model-ID-only join can also import another provider's quota. Across the 40 accepted revisions, six model/revision groups had a published model quota at one provider and an unknown quota at another. All six involved the same pair. At revision `a2fc7bf`, exact-model lookup for `openai/gpt-oss-20b` returned Groq with 30 RPM, 1,000 RPD, 8,000 TPM and 200,000 TPD, and NVIDIA NIM with a null model quota. The two claims came from the same directory snapshot. Keep the provider in the lookup key when estimating batch capacity.

At the pinned tip, 13 of the 78 currently listed provider/model pairs had no published model-level quota. Eight of those 13 had published one earlier. A last-known-value lookup would silently fill eight unknowns. Another 246 pairs had a historical quota but were absent from the tip. Filter on current listing status before checking the current quota field, and label any prior figure with its observation date. Reproduce the counts in `tipCoverage` with `node bench/survey-provider-history.mjs PATH_TO_CLONE --quota-reversals`.

#### Checking a free model deprecation notice

Across adjacent accepted revisions, 3,839 pairs of listings kept the same provider and exact API ID and had a display name in both snapshots. Six pairs changed display name after trimming whitespace. Aion Labs changed the label for `aion-2.0` from `aion-2.0` to `Aion 2.0`. Cerebras added `(deprecated Aug 2026)` to the label for `zai-glm-4.7`. The replay records the revision and both names under `displayNameChanges`. The deprecation text is a community claim and needs provider confirmation.

In one live triage trial, we gave the six changed labels above to the OpenCode Nemotron free worker and asked which needed provider review and whether immediate migration was established. It read the rows and cited both relevant lines correctly: Cerebras `zai-glm-4.7` (line 2, deprecated Aug 2026) and Z AI `glm-4.5-flash` (line 6, retirement announced without a date). It also concluded both required immediate replacement. Neither row supplies an official shutdown date or demonstrates loss of service. We scored the answer incorrect. Filtering the six new labels locally with `deprecat|retire` (case-insensitive) returned the same two IDs. For this bounded lookup, use the local filter and verify the resulting leads with the provider. Receipt `44fcadcc-fcf7-4c08-b389-19902238eaa1` recorded 2 worker requests, 8,945 input and 337 output tokens, 10.67 seconds, and OpenCode-reported cost of $0. This single trial measured no parent-token savings.

Provider follow-up on 2026-12-02 resolved one of the two warnings. Cerebras dated its deprecation of `zai-glm-4.7` to August 17, 2026. That entry gives neither a separate shutdown date nor a replacement ID. Z AI's release notes document the August 26 launch of GLM-5.3-Flash. They give no retirement date for `glm-4.5-flash`; its deadline remains unverified in this review. Treat a newer launch, a deprecation announcement, and a confirmed endpoint shutdown as separate findings. [Cerebras deprecation log](https://inference-docs.cerebras.ai/support/deprecation) and [Z AI release notes](https://docs.z.ai/release-notes/new-released).

#### Which free model replaced a retired one?

Across the 40 accepted revisions, 18 of 306 distinct (provider name, model display name) pairs referred to multiple exact model IDs over time. For each of those 18 pairs, the IDs appeared in different snapshots. For example, Mistral AI's Codestral label appeared with `codestral-latest`, `codestral-2501` and `codestral-2508`. A repeated label gives an onboarding agent a search term when an ID disappears. Confirm the proposed replacement's exact ID, capabilities and current free terms before changing a route. The pinned listings establish neither alias equivalence nor a successful migration. Across seven revisions the compact change report identified 25 events where a removed and an added ID shared an exact display name unique within that provider in each snapshot. The replay compared all suggestions with a separate scan of the full reports. For 24 of the 25 candidate events, the old and new listings had identical published text for all four checked fields: rate limit, context, modality and maximum output. The Mistral Medium pair matched on the first three, with maximum output unknown on both sides. These are comparisons within a community listing; shared wording gives no independent evidence of executable tool support or account-specific pricing.

For a host investigating only candidate replacements, run `node bench/survey-provider-history.mjs REPO --replacements` to return the exact display name, provider, removed ID and added ID grouped by source and revision pair. Across all 39 comparisons, including 32 empty results, the candidate reports totaled 10,488 bytes versus 458,957 bytes for complete change reports with the same revision provenance. Both figures sum the individual pretty-printed JSON objects. The replay checks the projected candidates against the full inventories. This measures response size for one question; it does not measure parent tokens or cost.

The shipped CLI includes source status and observation times in both views. Running `providers leads changes` and `providers leads replacements` on the same 39 saved comparisons produced 105,445 and 7,520 o200k_base tokens of formatted JSON respectively, a 92.9% reduction for the replacement question. All 78 CLI results matched the expected data and the compact view retained all 25 candidates. The replacement view was smaller in each of the seven comparisons with candidates (2,496 versus 47,048 output tokens in total, 94.7% fewer). Across the 32 comparisons with no candidates it used 5,024 versus 58,397. These figures apply when the question is limited to finding candidate IDs; investigating changes to quotas or modalities requires the broader report. To reproduce, make js-tiktoken 1.0.21 available as in the preceding inventory study and run `node bench/survey-provider-history.mjs REPO --tokens`. The token count uses fixed-width normalized refresh timestamps. Model calls, host overhead and billing were outside this measurement.

Rechecking those 25 historical candidates in the pinned final snapshot gave three with the provider and added ID still listed, all at Cohere. Each removed Cohere ID was absent. For the other 22 events, the entire provider listing was absent: 14 GitHub Models, seven Mistral AI and one Hugging Face. The replay reports model presence as unknown when the provider row is missing. None of the 25 suggestions had an exact reverse suggestion under the same provider and display name. Before reusing a historical candidate, check its current provider listing and verify service availability separately.

A Groq openai/gpt-oss-120b worker reviewed the Mistral Medium catalog change. It identified the candidate but omitted the unknown output limit and account eligibility. A follow-up naming each field recovered the exact ID and both unknowns. It then cited its own successful file read as the observed tool call. Groq served that read; the candidate received zero requests in this trial. When checking a worker's recommendation, verify that the successful tool call and the served model in the receipt belong to the proposed route. Both answers were marked incorrect. The two turns used 2,222 input and 918 output worker tokens. [Input, answers and served models](bench/receipts/replacement-model-review.json)

A Groq GPT-OSS 120B worker read four lines containing the removal list and the upstream explanation. It identified the catalog rule correctly, then inferred that the providers were shutting down or withdrawing their offers and recommended stopping routing. We marked the answer incorrect because the cited lines establish only the catalog's inclusion rule. This single trial used 810 worker input tokens and 285 output tokens across two requests. When several listings disappear together, check the upstream change description for a common inclusion rule before investigating provider terms individually.

## Auditing Unicode identifier collisions before a migration

A migration from Python lowercase keys to default full case folding can collapse distinct identifiers. Across all 1,112,064 Unicode scalar values, Python 3.12 agreed with the Unicode 15.0 full-fold table on every scalar. For 297 scalars the folded text differed from the lowercase text, and 104 folded to multiple scalars. Among single-scalar inputs, 23 folded keys each grouped two or more distinct lowercase keys. Whole strings add other collisions. For example, Maße and MASSE have different lowercase keys and the same folded key. [Unicode 15.0 case-folding data](https://www.unicode.org/Public/15.0.0/ucd/CaseFolding.txt)

To audit real records, group their original IDs by the proposed key and count distinct old keys per group. Preserve the original spellings and escape combining characters when displaying differences. Record the runtime version, locale policy and any normalization step. A Groq GPT-OSS 120B worker received four synthetic pairs with locally computed keys. It correctly identified the two new collisions (Maße/MASSE and final sigma/sigma), explained why dotted capital I/i and the two spellings of é stayed separate, and limited its conclusion to the supplied examples. The worker used 886 input and 805 output tokens. This was one interpretation trial. Local equality checks already determine membership, and host savings were unmeasured.

Run `python bench/survey-casefold.py <CaseFolding.txt>` with Python 3.12 and the linked reference file. The replay checks the reference digest, evaluates every scalar, and prints the four whole-string comparisons. [Replay script](bench/survey-casefold.py)

### Checking multilingual place names against the migration

Across 190,892 nonblank labels in 26 language fields on 7,342 Natural Earth populated places, replacing lowercase with default full folding changed 638 label keys. It added or removed zero matches between distinct place IDs within a language. Adding NFC normalization after folding changed 1,359 label keys relative to lowercase. It added ten Bengali place-ID pairs and lost none. The number of distinct pairs across languages stayed at 754 because each new Bengali pair already matched in some other language. With the language field omitted from the index, all three policies yielded the same set of 777 place-ID pairs. These counts apply to the published labels and the specified policies. [Natural Earth v5.1.2 populated places](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)

A feature-preserving import has a different requirement: each source record needs its own key. Replaying a last-write-wins dictionary over the same 7,342 features with exact, unnormalized field values lost 242 records with `NAME`, 72 with `(ADM0_A3, NAME)`, and one with `(ADM0_A3, ADM1NAME, NAME)`. The last policy collapsed two Bandar Lampung records in Lampung, Indonesia (NE_ID 1159139819 and 1159149817). Reversing input order changed which ID survived. The replay includes all rows and retains nulls in composite keys. The two IDs establish distinct source features; resolving real-world identity would require additional evidence.

Groq GPT-OSS 120B correctly calculated the single lost feature from four supplied rows and qualified the identity claim. Its answer inserted a space inside the displayed place name, so use the source spelling for an import. It used 842 input and 356 output worker tokens. The counts and order reversal are reproducible locally with the [place-name replay](bench/survey-place-name-keys.py). No parent-token comparison was run.

A Groq GPT-OSS 120B worker correctly rejected the claim that every language retained the same matches. Its answer omitted the requested explanation for the unchanged global pair set and described the ten entries as place IDs rather than pairs of IDs. We marked the response incorrect. It used 864 input and 443 output tokens. For a migration review, retain the lookup scope in the comparison and compute set differences on stable record IDs. Equal aggregate counts can hide changes users see in a particular language.

Run `python bench/survey-place-name-keys.py <ne_10m_populated_places.geojson>` with Python 3.12. The replay checks the file digest and outputs the changed language-specific pairs with both record IDs. [Replay script](bench/survey-place-name-keys.py)

### Checking whether a retried import preserves feature identities

A SQLite upsert on `UNIQUE(country, region, name)` imported the 7,342-feature snapshot as 7,341 rows on the first pass. The Bandar Lampung collision replaced source ID 1159139819. Repeating the same import produced 7,460 rows: that ID was still missing and 119 features each had an extra copy. All 119 had a null region, so their composite keys did not conflict. The second pass added 119 rows over the first pass and left 118 more rows than the source. With a unique constraint on source ID instead, both passes preserved exactly one row for every source ID. The [SQLite replay](bench/survey-place-name-keys.py) checks each ID's multiplicity.

Groq GPT-OSS 120B correctly explained why the net excess of 118 represented 119 duplicate copies and one missing feature. It cited the correct retry row once, then cited the unique-ID control for the claim that composite keys with a null region were duplicated. We marked that evidence attribution incorrect. The worker reported 857 input and 723 output tokens. The experiment did not measure host-token savings.

### Returning evidence rows for several migration checks

We mixed six rows from the pinned place-import and time-zone replays. The worker had to return three values with the smallest sufficient set of supporting row numbers for each. The retry produced 119 excess copies. The off-grid time-zone probe differed by one hour. The dictionary lost one feature, a calculation requiring both the 7,342 input IDs and the 7,341 distinct output keys.

Groq GPT-OSS 120B and OpenCode DeepSeek V4.1 Flash Free each ran once in original order and once with the rows reversed, in fresh delegations. All four returned valid standalone JSON with all three correct numbers and all four required row references in the correct places. Across its two runs, Groq reported 1,967 input and 879 output tokens. OpenCode reported 21,044 input and 157 output tokens and zero cost. Four additional fresh delegations requested the same values and minimum evidence rows in prose. All four explicitly named the correct values and row numbers, giving 4/4 for each format by that criterion. Across both orders, output tokens fell from 1,292 in prose to 879 in JSON for Groq and from 364 to 157 for OpenCode. JSON also allowed direct machine comparison. The JSON runs preceded the prose runs; timing and provider state were uncontrolled, and this did not measure host-token savings. A local calculation also resolves these six rows directly. [Inputs, expected row sets, answers and usage](bench/receipts/migration-evidence-order.json)

Run `python bench/score-migration-evidence.py` to rescore the four JSON answers offline. The scorer derives the values and row positions from the ordered evidence, ignoring each run's stored verdict and answer key. A permutation check accepted all 720 valid row orders and rejected all 2,160 substitutions that kept a correct number but replaced its supporting rows with the unrelated control row. These are scorer checks. The workers saw only the two orders reported above. [Offline scorer](bench/score-migration-evidence.py)

## Checking a coordinate export before using it as a database key

Natural Earth v5.1.2 has 7,342 populated-place records with distinct IDs and distinct point coordinates. Decimal half-even rounding of longitude and latitude to two places preserved 7,342 distinct coordinate keys. At one decimal place, 34 pairs shared a key. At zero decimal places, 1,468 keys each contained multiple IDs, yielding 3,134 colliding ID pairs. Rounding alone retains one feature per input when the export preserves IDs. These counts measure collisions, not positional accuracy. [Source GeoJSON](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)

A Groq GPT-OSS 120B worker correctly distinguished plain export from deduplication, then predicted that a unique coordinate key would necessarily drop 34 records. The prompt specified no conflict policy. In the replay, an ordinary SQLite insert raised a uniqueness error and the enclosing transaction rolled back to zero rows. With insert-or-ignore, the transaction committed 7,308 rows. The worker used 855 input and 328 output tokens. We marked the answer incorrect for assuming one outcome. For an import review, check the conflict policy and transaction boundary before attributing data loss to rounding. Host savings were unmeasured.

Reversing the source order exposed a difference that row counts missed. Both insert-or-ignore and insert-or-replace committed 7,308 rows in each order. The coordinate keys matched exactly. At 34 keys the surviving place ID changed, giving 34 IDs unique to each order. The complete coordinate-to-ID mapping from replace in reverse order equaled the mapping from ignore in source order. These results apply to the replay's unique constraint and single transaction.

Run `python bench/survey-point-rounding.py <ne_10m_populated_places.geojson>` to check the source digest, count keys and pairs, and compare all three insert policies in source and reverse order in temporary in-memory databases. [Replay script](bench/survey-point-rounding.py)

## Reviewing a top-N report with tied values

Of 7,342 Natural Earth populated-place records, 7,332 had positive POP_MAX and entered this comparison. They had 6,835 distinct population values. Across all row positions, 497 cutoffs split equal-population groups, including 114 of the first 1,000 cutoffs. These results describe the published dataset and its positive-value filter. [Pinned population data](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)

For a top-1,000 report, exactly 1,000 places fit a row limit with stable ID tie-breaking. Keeping every place tied at the 1,000th row's population of 500,000 produced 1,007 rows. Keeping the first 1,000 distinct population values produced 1,120 rows. A Groq GPT-OSS 120B worker selected score-only RANK for the boundary-ties request. It explained that including the unique ID inside the window order breaks ties and that the ID can order the final result instead. The replay verified both selections against the exact stable IDs. For a population-sorted display, order the final result by population descending and ID. Worker usage was 842 input and 614 output tokens. This single interpretation trial did not measure host savings.

Run `python bench/survey-population-ranks.py <ne_10m_populated_places.geojson>` to verify the file digest, compare every SQLite rank with independently accumulated score-group boundaries, and reproduce the selected ID sets. [Replay script](bench/survey-population-ranks.py)

### Auditing a ranked API cursor for missing records

With a static population table sorted by descending score and ascending place ID, a cursor that resumes at a strictly lower score skips unseen places tied with the last row. Across 7,332 eligible places, it skipped 129, 79, 29, 7 and 7 IDs at page sizes 10, 50, 100, 500 and 1,000 respectively. Every returned ID still appeared in the correct order. A cursor carrying both the population and the ID returned the complete sequence at all five sizes. The replay compares ordered IDs against one unpaged query. Concurrent changes require a separate consistency test. [Population ranking replay](bench/survey-population-ranks.py)

A Groq GPT-OSS 120B worker reviewed five synthetic rows. It proposed `pop < :pop OR (pop = :pop AND id > :id)` and predicted the next two IDs, 20 and 8. Executing the predicate in SQLite confirmed both. The score-only predicate returned 8 and 2, skipping ID 20. Worker usage was 856 input and 868 output tokens. For a paginated research source, check the boundary row against tied records and compare the complete ID sequence before drawing conclusions about missing entries. Host savings were unmeasured.

### Auditing a cursor while the source changes

On the same 7,332-place corpus, a synthetic update moved two records across a 100-row page boundary. A separate SQLite connection committed the update after the reader finished page one. Both scans used the complete score-and-ID cursor. With a fresh read for each page, the scan returned **7,332 rows**, yet one place appeared twice and another disappeared. Demoting an already-read place made it eligible again. Promoting an unread place moved it behind the cursor. Deduplication would leave 7,331 IDs and could not recover the missing place. Reading every page within one SQLite transaction reproduced the original ordered list exactly while the writer committed successfully in WAL mode. [Executable replay](bench/survey-population-ranks.py)

### Checking whether the largest listed city is the flagged capital

A research agent asked for capitals can produce a plausible wrong answer by sorting city populations. In Natural Earth v5.1.2, grouping the 7,332 positive-population records by `ADM0_A3` gave 225 groups. In 165, at least one place tied for highest `POP_MAX` had `ADM0CAP=1`. In 31, the group had a flagged capital but every highest-ranked place lacked the flag. Another 29 groups contained no flagged capital among the eligible records, so the comparison was unknown. These are counts of dataset groups, including territories.

For Australia, Sydney led the table at 4,630,000 (record 1159151623), while Canberra carried the capital flag at 327,700 (record 1159151161). The replay checks every group’s winning IDs using SQLite rank and an independent Python maximum. It emits the two Australian records and group counts in two lines. A Groq `openai/gpt-oss-120b` worker read those lines and correctly distinguished the 31 disagreements from the 29 unknowns in two requests (782 input and 489 output tokens). The parent checked the figures directly against the replay. For this question the two lines also suffice for a direct parent read. The trial measured worker usage only. [Population replay](bench/survey-population-ranks.py) · [Pinned public dataset](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)


A Groq GPT-OSS 120B worker correctly judged that equal totals and deduplication did not prove completeness. It identified the repeated ID, the missing ID, and the run that reproduced the original sequence. It did not spell out how each score change crossed the cursor. The trial used 833 input and 325 output tokens. For a changing research API, record whether its pagination contract provides a fixed snapshot and check ordered stable IDs against that snapshot when available. This experiment used a controlled update, not a live upstream change.

### Why does a map of nearby places span almost the whole world?

For a map viewport, longitude wraps at 180 degrees. Across 7,342 Natural Earth v5.1.2 populated-place points grouped by 225 distinct `ADM0_A3` codes, two groups had a strictly shorter covering arc across the dateline than the ordinary maximum minus minimum longitude. The 52 New Zealand points spanned 355.944493 degrees by subtraction and 15.890788 degrees on the shortest arc. The 585 Russian points spanned 358.896646 and 169.692073 degrees respectively. These extents describe the listed points only. Country boundaries and polygons require separate geometry.

For your own GeoJSON Point FeatureCollection, run `python bench/survey-population-ranks.py FILE.geojson --viewport`. It returns the point count, linear and shortest spans, and one bounding box for the collection. An empty collection returns a null viewport. The bounds use the first two coordinate dimensions.

Run `python bench/survey-population-ranks.py ne_10m_populated_places.geojson --longitude-spans` to reproduce the counts from the digest-checked fixture. Sort the unique longitude values, include the gap from the last back to the first around the globe, and subtract the largest gap from 360 degrees. The reported `bbox` is ordered west, south, east, north. Both boxes cross the dateline, so west exceeds east. Sorting those two longitudes numerically and applying an ordinary between filter retained only two of 52 New Zealand points and two of 585 Russian points, the boundary longitudes in each case. Testing longitude at or east of west **or** at or west of east included all points in each group. A parent can use the two returned rows directly or supply them to a worker investigating a viewport calculation. [Pinned place data](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)

### Resolving ambiguous place names in a gazetteer

A country code helps with place-name lookup, but it can still leave several candidate records. Across all 7,342 places in the pinned Natural Earth v5.1.2 table, 188 exact names each matched multiple records (430 records total). Grouping by name and country code left 63 ambiguous keys covering 135 records. Adding the first-level region reduced that to one key covering two records. These counts use the stored strings, with case and accents preserved, and include places without positive population values.

For example, Springfield, USA resolves to five records, one each in Oregon, Massachusetts, Ohio, Illinois and Missouri. Even the full key Bandar Lampung / IDN / Lampung returns two record IDs, 1159139819 and 1159149817. A researcher joining observations by place name should carry both candidates forward until another source field identifies the intended record. Two IDs alone do not establish whether the rows describe different physical places. The replay cross-checks collision counts with SQLite and Python, then emits the candidate IDs for inspection. [Population replay](bench/survey-population-ranks.py)

Keeping the first row per exact name drops 242 of the 7,342 records. Keeping the last row yields the same 7,100-row output size, but changes the retained record ID for 188 names and the population value for 176. With name and country, 72 records are dropped and 58 retained population values change between policies. Adding region still leaves one dropped record whose retained population depends on input order. For a deduplication review, compare the chosen IDs and values under both policies before delegating unresolved locations. Equal output counts alone cannot establish equivalent results. Replay the comparison in archive order with `python bench/survey-population-ranks.py PATH_TO_GEOJSON --dedup-order`.

The smallest record ID happens to pick the first archive row for every key at all three scopes. To test whether that shortcut survives a change in input order, the replay also sorts by POP_MAX descending, breaking ties by ascending NE_ID. Under that order the smallest ID selects a different record for 121 name keys, 37 name-and-country keys and zero keys that also include region. For Las Vegas / USA the lower ID has POP_MAX 16,998 and the population-first record has 1,823,000. When workers process partitions of an ordered input, carry the position in that input along with the record ID so the parent can apply the requested retention policy.

A synthetic keep-first trial supplied six rows in receipt arrival order. The (key, original global position, record ID) triples were (lake,70,11), (hill,80,24), (port,43,33), (hill,12,99), (port,93,12), (lake,31,85). Groq's `openai/gpt-oss-120b` used read_file and returned lake 11, hill 24 and port 33, exactly the first arrival for each key. The required minimum-position IDs are lake 85, hill 99 and port 33 (one correct of three). The response also wrapped its JSON in a Markdown fence. This single trial used two requests, 788 input tokens and 222 output tokens. Once workers have returned the rows, the parent can perform this final selection locally.

How much data does chunk-local deduplication remove? In population-descending order with stable ID as the tie-breaker, 30 chunks of up to 250 rows returned 7,317 local first occurrences for 7,342 input records. Only 25 rows (0.34%) disappeared before the merge. The final result contained 7,100 distinct exact names. When chunks arrived in reverse order, retaining the first arrival selected the wrong ID for 169 names. Taking the minimum original position recovered every whole-file winner. At chunk sizes 100 and 1,000 the local summaries returned 7,322 and 7,286 rows respectively. These are row counts; serialized size also depends on the fields retained. For this table, a local group-by can send just ambiguous groups to a worker for interpretation. Replay with `python bench/survey-population-ranks.py PATH_TO_GEOJSON --dedup-chunks 250`.

To prepare a worker handoff, run `python bench/survey-population-ranks.py PATH_TO_GEOJSON --ambiguous-rows name` and save stdout as JSON Lines. Each matching source record appears once in archive order, with its zero-based feature index, NE_ID, name, country, region and POP_MAX. The full six-field projection takes 840,564 UTF-8 bytes including LF terminators. Filtering for repeated exact names yields 430 rows and 49,283 bytes (94.1% smaller). Choosing `country` adds country to the name key and yields 135 rows / 15,421 bytes. Choosing `region` adds both country and region and yields two rows / 238 bytes. Select the key that the downstream join actually uses. Narrowing it just to shrink the handoff can hide collisions that the join will encounter. These measurements cover the serialized inputs only.

A live scope check sent only the two region-key collision rows and the export rule. Asked how many full-table records could match Springfield / USA / Oregon, the worker answered zero or one. Both counts are compatible with a complete duplicate-only export. A separate full-table lookup finds exactly one, NE_ID 1159123667. For Bandar Lampung / IDN / Lampung the worker correctly returned 1159139819 at terminal:1 and 1159149817 at terminal:2. The parent verified the written citations against the exported rows. Groq served `openai/gpt-oss-120b` with two read_file calls over three requests (1,615 input and 724 output tokens). This checks one worker's interpretation of the stated filter. A local lookup suffices when only the actual count is wanted.

For a focused lookup, run `python bench/survey-population-ranks.py <geojson> --place Springfield --country USA --region Oregon`. The JSON response includes the exact filters, match count, and stable IDs with their source names, country codes and regions. Omit either geographic filter to retain all candidates at that scope. A zero count means the supplied strings did not match the pinned table. For multiple matches, `archiveOrder.keepFirst` and `keepLast` show the zero-based GeoJSON feature index, record ID and stored POP_MAX for the two policies. For Bandar Lampung in IDN / Lampung, they retain 881,801 and 865,000 respectively. The candidate list itself remains sorted by record ID. The stored population values alone cannot establish which record an external observation describes.

## Auditing totals after joining multilingual labels

The question was to sum POP_MAX once per place with any language label starting with the exact prefix `San `. The positive-population sample contained 7,332 places and 190,632 language labels. Filtering the joined table yielded 1,133 labels on 109 places. Summing across those rows counted some places several times and returned 370,687,971. Using SUM(DISTINCT pop) returned 55,416,631 because the 109 places had only 108 distinct population values. The place-level sum was **55,422,984**. These are sums of a published field over a prefix-selected sample. [Pinned source](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places.geojson)

A Groq GPT-OSS 120B worker correctly selected the place-level total and explained both errors. It proposed EXISTS and deduplicating the place ID and population together. Its SQL examples used an assumed schema and LIKE for an exact-case requirement. In the replay schema the label text lives in name and the language code lives in lang. The initial prompt supplied the measured counts but omitted that schema. The first response used 821 input and 1,039 output tokens. For an executable fix, give the worker the table definitions and matching policy. Verify its selected IDs against a direct scan of parent records before accepting the sum.

Run `python bench/survey-label-join.py <ne_10m_populated_places.geojson>`. The replay verifies the input digest, tests the case-sensitive prefix, checks the EXISTS result by place ID and population, and verifies the sum after deduplication by ID and population. Host savings were unmeasured. [Replay script](bench/survey-label-join.py)

### Testing the SQL repair with a distinguishing fixture

In a fresh Groq GPT-OSS 120B delegation, the worker received the SQLite schema, the exact-case prefix requirement and the empty-result rule. It received no target aggregate. Its SELECT used EXISTS and COALESCE correctly but chose LIKE. On the full 190,632-label sample that query returned the expected 55,422,984. In a five-place fixture, a lowercase `san D` contributed an extra 9, producing 29 instead of 20. The fixture also included repeated matching labels, two places with equal populations, a negative population and a name missing the required space.

A second independent call on the same route received the failing query and the counterexample. It proposed GLOB with the literal pattern `San *`. That version returned 20 on the fixture, 55,422,984 on the published corpus and zero on empty input. This was one repair trial for a fixed prefix. The initial call used 771 input and 273 output tokens. The repair used 838 input and 402 output tokens. The full-corpus scalar alone would have accepted both queries. [Replay both predicates](bench/survey-label-join.py)

## Reviewing HTML entity decoding during a parser migration

A migration that applies Python's html.unescape to raw attribute text can silently change extracted values. The replay compares all 2,231 entries in Python 3.12's HTML5 named-entity table with html5lib 1.1, using five suffixes per entry. Text-node parsing agreed with html.unescape in all 11,155 cases. Double-quoted attribute parsing differed in 318 cases: 106 legacy spellings without a semicolon for each of the suffixes x, 7 and equals. The empty suffix and exclamation mark produced no differences. This enumeration measures behavior on the generated fixtures, not prevalence in published pages. [HTML parsing rule for named character references](https://html.spec.whatwg.org/multipage/parsing.html#named-character-reference-state)

For raw `&copy=`, the parsed attribute contains `&copy=` and html.unescape returns `©=`. Adding the semicolon gives the control `&copy;=`, which produces `©=` in both cases. A Groq GPT-OSS 120B worker read three example rows. It identified the first discrepancy, then incorrectly described the equals sign as ending the quoted attribute and omitted the agreeing control. We marked the answer incorrect. It used 830 input and 826 output tokens. Ask for both a failing input and a passing control, then run both in the original parsing context. Host savings were unmeasured.

Run `uv run --no-project --python 3.12 --with html5lib==1.1 python bench/survey-html-entities.py`. [Replay script](bench/survey-html-entities.py)

### Detecting double decoding in extracted code examples

In the Python 3.12.0 HTML documentation archive, applying html.unescape to the text of an already-parsed pre element changed 5 of 5,395 blocks across 515 HTML pages. The affected pages cover Unicode, codecs, HTMLParser, SAX utilities and the Python 3.2 release notes. The scan uses lxml 5.3.0 and compares text before and after the extra decode. A textual difference alone does not establish an executable failure. [Official release ZIP](https://www.python.org/ftp/python/doc/3.12.0/python-3.12.0-docs-html.zip)

One difference changed the behavior being demonstrated. The HTMLParser example feeds three character references to a parser configured to expose reference callbacks. The replay extracts the string literal from the published command and observes one named-reference event and two numeric-reference events. After the extra decode the argument contains three greater-than signs, producing one data event and zero reference events. A Groq GPT-OSS 120B worker predicted both event sequences from the two spellings and the parser configuration. Its description called the intended value raw HTML; the checked input was the text after parsing the outer document once. The worker used 814 input and 747 output tokens. Host savings were unmeasured.

Run `uv run --no-project --python 3.12 --with lxml==5.3.0 python bench/survey-doc-example-decoding.py <release.zip>`. The replay verifies the archive digest and exercises the extracted literal locally. [Replay script](bench/survey-doc-example-decoding.py)

### Preserving code across syntax-highlighting spans

Joining HTML text nodes with a space changed all 3,763 blocks marked highlight-python3 in the Python 3.12.0 documentation archive. Of those blocks, 1,891 parsed as standalone Python before the change. After inserting spaces, 1,177 of those failed to parse, 687 produced the same abstract syntax tree, and 27 still parsed with a different tree. The other 1,872 original blocks were outside this standalone parse comparison. The replay compares tree structure and literal values with source locations excluded. [Official release ZIP](https://www.python.org/ftp/python/doc/3.12.0/python-3.12.0-docs-html.zip)

In logging cookbook block 55, inserting spaces between text nodes added an ordinary space on either side of U+FEFF inside a string literal. A Groq GPT-OSS 120B worker identified both added characters. Its proposed assertion compared the extracted value against an expected string that already included the extra spaces, so it would accept the damaged example. We marked the answer incorrect. The worker used 785 input and 802 output tokens. To verify extraction, take the expected literal from the original parsed example and compare both trees against it. Host savings were unmeasured. [Replay script](bench/survey-doc-example-decoding.py)

## Auditing fragment lookup scope in published documentation

Across 515 pages in the Python 3.12.0 HTML archive, 116,360 of 116,361 explicit relative or same-page fragment link occurrences matched an ID or named anchor in the destination document. Checking only the referring page falsely rejected 72,796 valid occurrences. The sole unmatched occurrence was from library/audit_events.html to library/_thread.html#start_new_thread. This was a static archive check, scoped to nonempty fragments and explicit HTML targets present in the ZIP. [Official release archive](https://www.python.org/ftp/python/doc/3.12.0/python-3.12.0-docs-html.zip)

The name `cpython-language-and-version` occurred on multiple target elements on each of the 515 pages. Zero of the 116,361 checked links pointed to a repeated target. Report duplicate markup separately from links affected by it. The replay counts matching IDs first and falls back to named anchors when the page has no matching ID. A synthetic page exercises duplicate IDs, duplicate legacy names and a name shadowed by an ID.

In one live triage trial, Groq openai/gpt-oss-120b received a six-line extract of these results. Its first answer cited the 116,361 checked links while omitting the row reporting zero links to repeated targets (899 input and 718 output worker tokens). A follow-up asking for the impact numerator, checked denominator and separate unmatched count returned all three correctly (1,581 input and 273 output). The parent checked both answers against the supplied rows. For a report this short, read the impact row directly. This trial tested interpretation and had no matched host-cost baseline.

No fragment spelling in this sample changed after percent decoding. A global set of anchors also agreed with the destination-specific check on all occurrences, including the unmatched one. Two small controls exposed the limitations of those observations. A destination containing café matched the decoded fragment caf%C3%A9. A link to b.html#demo failed when only c.html contained demo, although the global set accepted it. The replay checks both with the same comparison function used for the archive.

A Groq GPT-OSS 120B worker correctly proposed the three-page global-set counterexample and identified the source-page lookup errors. Its summary treated the one missing anchor as an exception to agreement, even though both checks rejected that link. We marked the response incorrect. Worker usage was 813 input and 945 output tokens. Host savings were unmeasured.

Run `uv run --no-project --python 3.12 --with lxml==5.3.0 python bench/survey-doc-fragment-scope.py <release.zip>`. [Replay script](bench/survey-doc-fragment-scope.py)


### Checking a historical date-line change

For a migration that groups events by local date, a timezone's base offset can give the wrong UTC boundary. We checked both sides of 2011-12-30 10:00:00 UTC in all 598 zone IDs from the digest-pinned tzdata 2025.2 wheel used by `bench/survey-tzdata.py`. Only Pacific/Apia advanced its offset by 24 hours at that instant. Its clock went from December 29 at 23:59:59 (-10:00) to December 31 at 00:00:00 (+14:00). Pacific/Pago_Pago advanced one second normally and stayed at -11:00. This check covers one transition instant.

A Minions worker received nine excerpt rows with original source line numbers embedded in the text. Groq served openai/gpt-oss-120b in four requests (2,626 input and 882 output tokens). It identified the skipped date and zone, but described the WS rule name as an abbreviation and cited terminal rows 799-800 in a nine-row excerpt. We scored the answer incorrect. For these questions, check adjacent UTC instants against the compiled zone, and distinguish excerpt coordinates from original source coordinates. No paired host-token baseline was measured. [IANA source release 2025b, australasia](https://github.com/eggert/tz/blob/2025b/australasia#L796-L800)

A follow-up kept the task, nine excerpt rows and Groq model fixed. One input prefixed each data row with its original source number. The other kept the same numbers in a parent-side lookup table and sent just the row text. We checked each returned receipt line against the exact input and mapped its row index back to the original. A complete citation for the jump needs both transition records (original lines 799 and 800).

| First read tool | Original numbers in worker text | Verified original lines in receipt | Worker tokens in / out |
| --- | --- | --- | --- |
| Paged | No | 799, 796, 798 | 1,063 / 856 |
| Paged | Yes | No answer after reading rows 1 through 7 individually | 5,231 / 254 (partial) |
| Whole capture | Yes | None; out-of-range citation 799 | 1,023 / 889 |
| Whole capture | No | 799, 796, 713 | 1,007 / 901 |

The table records the receipts as originally returned. Both mapped excerpts yielded traceable citations. In the whole-capture run the worker also cited excerpt rows 5 through 9 using a nonbreaking hyphen (U+2011). The receipt parser kept only the first row of that range. Replaying the same citations after the parser fix recovers both transition records, including original line 800. This replay changes the evidence available to the parent. The worker answer, usage and timings are historical. All three completed answers named the right date and zone. Each condition ran once. For small captures the initial read tool now offers the whole capture; follow-up reads retain their paging controls. Verify both sides of a transition before accepting the explanation. Host tokens and billing were not measured.

### Which component made a wheel download grow?

For a release-size investigation, compare compressed member bytes across adjacent wheels. Replay with Python 3.10+ using `python bench/survey-pip-vendoring.py WHEEL_DIR --compare-sizes` on the same digest-pinned corpus as the pip vendoring study. The replay groups each vendored library separately, groups wheel metadata together, and assigns other members to their top-level directory. It counts archive headers and other bytes outside compressed member payloads as ZIP overhead. The signed differences across all groups reconcile to the file-size change. Uncompressed member bytes measure payload size before installation.

Of 26 adjacent pairs, 20 wheels grew. The largest uncompressed group in the newer wheel also accounted for the largest positive download-size change in **5 of those 20**. From 21.3 to 22.0, distlib was the largest uncompressed group, while rich added 192,100 of the 361,251 net bytes. From 26.0 to 26.1, packaging added 25,273 compressed bytes while the wheel grew by only 25,240 bytes. The other groups together shrank by 33 bytes.

A Groq openai/gpt-oss-120b worker read a four-row extract including the header and identified both examples correctly (two requests, 811 input and 582 output tokens). It used citation markers the receipt parser did not resolve and omitted the offsetting decrease. The parent checked both component deltas directly against ZIP member records and both net changes against wheel file sizes. Use the local replay for attribution; no parent-token saving was measured.

The size replay also returns signed byte changes for each changed group in `groupDeltas`. Across 24 of the 26 release pairs, at least one group grew and another shrank. In 26.2, group increases totaled 29,941 bytes and reductions totaled 26,270 bytes, yielding only 3,671 bytes of net growth. The certifi payload shrank by 20,395 compressed bytes and idna by 5,376. These figures use library-level net changes; changes among files within one library can offset each other. A second reader of the ZIP central directories independently reproduced every group delta across all 26 pairs.

### Can a stable model list hide a quota change?

Across 39 adjacent valid comparisons in the pinned mnfst catalog, 81 provider/model observations kept the same model ID while the published per-model quota wording changed. In 19 of those observations the provider's entire set of listed model IDs stayed identical. Those 19 observations span six providers and five revision pairs. Counts are model observations; one provider-wide wording change can affect several models.

For example, the Hugging Face listing for Qwen/Qwen2.5-7B-Instruct changed from about 1,000 requests per day to credit-metered between revisions 1af1103 and ea1f943, with the same listed inventory. The replay reports the exact old and new strings in `retainedModelQuotaChanges`. Run `node bench/survey-provider-history.mjs PATH_TO_MNFST_CLONE`. The replay resets its comparison baseline after a rejected revision. A separate pass over the raw JSON reproduced all 81 changes with their inventory flags.

When checking free capacity, compare the saved per-model quota claim even when the model list matches. A change in a community catalog is grounds to check the provider's terms and account limits. It does not establish when an enforced limit changed.

Across these same comparisons, 11 included changes to labeled group limits. In two of those comparisons, every retained model kept its previous quota wording. The focused report returns the before and after group labels and quota text so the host can investigate membership. No comparison in this source changed its provider-level quota field.

For a host checking quota wording, the focused CLI report used 12,220 output tokens across the 39 comparisons. Reading the full changes report consumed 105,445 output tokens under the same tokenizer, an 88.4% reduction in report size. The focused report was smaller on every comparison.

| Saved comparison | Comparisons | Full changes output tokens | Quota lookup output tokens |
| --- | ---: | ---: | ---: |
| Contained a retained-model quota change | 11 | 69,024 | 7,638 |
| Contained none | 28 | 36,421 | 4,582 |

Replay with `--tokens` and js-tiktoken 1.0.21 using o200k_base. The replay runs the CLI on each saved comparison, checks the result against the expected quota changes, and tokenizes pretty-printed JSON with observation times normalized. The empty comparisons still carry source and comparison status. This measures text delivered to the host for this lookup; it does not measure end-to-end session usage or billing.

Can the host infer a direction from a wording change? Of 81 retained-model observations, only 31 supplied exact numeric limits with the same unit set on both sides. In 21 observations at least one limit fell and none rose. Six showed the reverse, and four moved in both directions. One mixed claim changed from 1,000 RPM and 50,000 TPM to 30 RPM and 60,000 TPM. The other 50 observations fell outside this comparison: examples include formerly approximate numbers, newly published dimensions, missing limits, credit metering and a switch from anonymous access to a free token. These observations include repeated wording across different models.

The replay emits `retainedQuotaDirections`. Its comparison accepts explicit integer RPM, RPD, TPM, TPD and requests/hour, with decimal K and M multipliers, and requires identical dimensions. A separate tally of the nine comparable before/after text pairs reproduced the counts. The categories describe the catalog's wording and cannot predict an individual account's remaining capacity.

### Has a free promotion ended or is its recheck overdue?

In a synthetic six-note history, two promotions shared a terms page. One received an extension followed by an inconclusive recheck. The other closed explicitly. Groq GPT-OSS-120B returned valid JSON and classified both promotions correctly at both requested UTC dates (4/4). It cited the extension and the inconclusive note for the overdue reminder, and the appropriate closure line for each closed offer. One tool-backed turn used two requests, 1,146 input tokens and 1,240 output tokens. [Evidence, question and raw reply](bench/receipts/provider-offer-cutoffs.json).

For a deadline lookup, the host can run `free-sidekick providers deadlines --as-of YYYY-MM-DD` directly. Replaying the six notes under the same source URL yielded only the overdue spring reminder on April 13 and no reminders on April 16. To explain a closure, check the underlying dated note: an empty reminder list alone does not establish why the reminder is absent. Run `node bench/replay-provider-offer-cutoffs.mjs` to verify the saved JSON, cited notes and deadline reports offline in a temporary profile. This single worker trial used explicit decision rules and synthetic evidence.

### Which catalog offers explicitly describe recurring credits?

In the pinned free-llm.com catalog, 25 of 85 providers supplied credit text. Three rows describe an amount per recurring period without giving a trial end date: Bytez (refresh every four weeks), SAIL Research (monthly with an attached payment method), and Vercel AI Gateway ($5/month). Regolo AI describes a daily token allowance inside a 30-day trial. These are directory claims about cadence. Account eligibility and continued availability require first-party confirmation.

In one blinded Minions trial the worker received the 25 numbered credit strings in fixture order, with provider names and tier labels omitted. Asked to list recurring credit amounts and separately identify a daily allowance inside a finite trial, Groq `openai/gpt-oss-120b` returned rows 1 and 17 and correctly separated row 15. All three cited rows supported its answer, but it missed row 23, whose entire credit text was `$5/month`. The parent checked all 25 strings and recorded the answer as incorrect for completeness. The worker used two requests, 1,348 input tokens and 783 output tokens. No parent-token or billing comparison was measured.

For a saved snapshot, run `free-sidekick providers leads credits` or open `sidekick://providers/leads/free-llm-com/credits`. The lookup pairs each credit string with the directory's listedFreeTier. For verification, listedProviderUrl comes from the saved directory entry and curatedTermsSource comes from the matching Minions dossier. The two links can cover different regions. A missing source is null. For example, the directory labels SAIL Research trial_credits while its credit text describes a monthly amount conditional on attaching a payment method. SiliconFlow is labeled truly_free but its credit string gives only an amount. Confirm renewal and billing on the official provider page before onboarding. Before the tier column was added, the CLI returned all 25 credit strings in 3,284 bytes on a fresh profile seeded with this fixture. The complete saved catalog report took 93,118 bytes. Both included the final newline. The MCP resource returned equivalent JSON. This comparison measures output bytes for a single baseline snapshot.

Reproduce the four candidate rows from the repository root with the command below. The pattern was checked on this snapshot after the trial. Read each matched row for trial expiry, payment conditions and what actually renews before counting a recurring offer.

```sh
node -e "const p=require('./bench/fixtures/free-llm-com.catalog.json').providers; console.log(p.filter(x=>x.credits).map((x,i)=>[i+1,x.slug,x.credits]).filter(row=>/\bevery\b|\/(?:day|week|month|year)\b/i.test(row[2])))"
```

### How many short research tasks fit in a minute?

At mnfst revision 96fcf4a2, only three of 78 named model listings supplied both an exact requests-per-minute limit and an exact tokens-per-minute limit. All three were Groq listings with the same 30 RPM and 8,000 TPM wording. For a synthetic task requiring exactly two requests, the request limit alone allows up to 15 tasks in a fresh minute. At 250 metered tokens per request, all 15 fit both constraints. At 1,000 tokens per request the ceiling is four tasks, and at 4,000 it is one.

Replay `node bench/survey-provider-history.mjs PATH_TO_MNFST_CLONE` and inspect `minuteBatchScenarios`. The model is per listing, starts with the full minute allowance, assumes sufficient daily allowance, and excludes retries and latency. The three listings cannot be added into a provider-wide capacity estimate from this evidence. For the other 75, the catalog lacked the pair of limits needed for this calculation. The scenarios describe historical catalog claims; live scheduling needs current account limits, remaining balances and actual request sizes.

A synthetic handoff asked whether two model listings could support 45 requests in a minute. Both repeated a provider claim of 30 RPM per organization, had null model-specific limits, and lacked bucket IDs and account counters. A Groq GPT-OSS 120B worker correctly calculated the two hypothetical fresh capacities: one shared bucket allows 30 requests, while two independent buckets allow 60 in aggregate (for example, 30 plus 15 fits the requested batch). It identified sharing as unknown but omitted the missing remaining balances and cited only the rate line. The parent marked the evidence answer incomplete. Even confirmation of separate buckets would leave current headroom unknown. The tool-backed turn used two requests, 831 input tokens and 307 output tokens.

### Did a vendored dependency arrive, or did its files move?

All 26 adjacent pip wheel pairs contained at least one vendored group in which some member paths gained compressed bytes while others lost them. There were 115 such group/release pairs. The replay pairs exact member paths within each group and reports both byte totals in `vendorOffsets`. It counts additions and removals at their full compressed size. This measures archive layout changes and makes no assumption about source-code ancestry.

The largest offset within one group occurred between pip 21.3 and 22.0. The former shipped a 64,499-byte compressed `pip/_vendor/pyparsing.py`. The latter shipped 11 files under `pip/_vendor/pyparsing/` totaling 92,411 compressed bytes, with zero exact member paths shared between the two layouts. Counting new paths alone would suggest a new dependency and 92,411 added bytes. Checking both wheels shows that pyparsing was already bundled and its net contribution grew by 27,912 bytes. Reproduce with `python bench/survey-pip-vendoring.py WHEEL_DIR --compare-sizes`.

Given the three-row inventory, a Gemini 3.5 Flash Lite worker identified the prior module, computed the net change and correctly left runtime and memory effects unknown (two requests, 661 input and 203 output tokens). It cited rows 1, 2 and 3 in prose. The parent checked the figures against the two ZIP directories. For this short input the parent can read the inventory directly. No host-token baseline was measured.

### Can the host shorten a catalog model ID for routing?

Every one of 40 accepted mnfst catalog revisions contained distinct exact model IDs sharing the text after their last slash. Grouping IDs by that final segment yielded 202 ambiguous groups across revisions and 17 distinct ambiguous names overall. The pinned tip had six ambiguous groups. The comparison preserves case and suffixes such as `:free`, and counts a repeated exact ID only once per group.

For example, `gpt-oss-120b` was itself an exact OVHcloud listing. The same final segment occurred in `openai/gpt-oss-120b` at Groq and Runcrate and in `@cf/openai/gpt-oss-120b` at Cloudflare. A shortened name loses both namespace and provider context even when it happens to be a valid ID elsewhere. Use the provider and its exact ID when checking eligibility, capacity or endpoint compatibility.

Run `node bench/survey-provider-history.mjs PATH_TO_MNFST_CLONE` and inspect `modelIdLeaves`. A separate SQLite grouping of the raw revision rows reproduced the counts. This measures published names; it does not establish that the listed backends serve identical weights or that their routes remain available.

Keeping the publisher prefix still allows two other collisions. Lowercasing the full ID merged distinct listings in 29 of 40 accepted revisions (33 groups across those revisions). Removing only the final literal `:free` suffix merged IDs in all 40 revisions (92 groups). At the pinned tip, the first rule merged `Qwen3.8-27B` with `qwen3.8-27b`. The second merged `nvidia/nemotron-3-ultra-550b-a55b` with its `:free` variant. The same group can recur across revisions. Inspect `modelIdNormalization` in the replay for the two rules measured separately. Keep the exact provider and model ID when verifying a free route. Catalog spelling alone cannot establish the price or backend.

Across the four pinned catalogs, 386 exact IDs produced 349 distinct final segments. Of those segments, 31 referred to multiple exact IDs. One collision appeared only after combining catalogs: `bge-m3` and `BAAI/bge-m3` never co-occurred in a single source. Taking the first match could silently change the ID sent to a provider. The four-source replay checks each ambiguous lookup against the raw fixtures, verifying exact claim counts and the complete set of qualified suggestions independently for each source. Run `node bench/survey-provider-comparisons.mjs` and inspect `modelNameCollisions`. These are spelling collisions in directories; the study did not test model equivalence.

In the bundled mnfst snapshot, seven distinct IDs ended in `:free`. Six had no exact unsuffixed listing in that source. For example, looking up `google/gemma-4-31b-it` can return zero exact claims alongside the listed spelling `google/gemma-4-31b-it:free`. The host can query that spelling next and verify its terms. The provider-source regression checks both the hint and the exact claim count for all seven IDs.

### Can a community listing establish tool support?

A live worker reviewed two rows from the [pinned mnfst catalog](https://github.com/mnfst/awesome-free-llm-apis/blob/00db3fa67863529601034c5ba046e4ed4e513938/data.json). Google Gemini listed `gemma-4-31b-it` with text and image input and a dash for the quota. OpenRouter listed `google/gemma-4-31b-it:free` with text, image and video and “20 RPM, 50 RPD.” Neither row included a tool-calling field or account-specific eligibility evidence.

Cerebras Qwen 3.8 27B read the two rows and transcribed both correctly. Its first answer acknowledged the missing evidence, then recommended treating tool support as unsupported. That would record a negative capability without supporting evidence. The parent marked the answer incorrect for that decision. A follow-up requested one verdict per provider from supported, unsupported and unknown, plus a separate verification step. The worker returned unknown for both, cited the corresponding rows and proposed endpoint-specific checks. The parent verified and accepted the correction.

Both turns used `read_file` on the same capture and made two model requests each. The first reported 789 input and 1,019 output tokens. The follow-up reported 1,349 input and 2,000 output tokens. This is one two-turn trial. No Gemma endpoint or account was tested. A parent with these two rows can read them directly.

On December 3, 2026, a separate public OpenRouter metadata check for the exact `google/gemma-4-31b-it:free` ID returned a Google AI Studio endpoint. Both the response ID and its endpoint-level model ID matched. The endpoint listed `tools` and `tool_choice`, zero prompt and completion prices, 262,144 context tokens and a 32,768-token maximum completion. This supplies endpoint-specific evidence of advertised tool support. A real tool-backed delegation and account eligibility still require separate checks. [OpenRouter endpoint catalog](https://openrouter.ai/api/v1/models/google/gemma-4-31b-it:free/endpoints)

### Will a long worker request fit the advertised free endpoint?

A December 3, 2026 keyless catalog scan found ten explicit OpenRouter free model IDs advertising tools and zero inference prices, with one qualifying endpoint each and zero endpoint lookup errors. All ten model-level context lengths matched the endpoint context length. All ten endpoints published a maximum completion size. Only one published a separate maximum prompt size. [Saved discovery response](bench/receipts/openrouter-endpoint-limits.json)

Consider 900,000 input tokens and 4,096 output tokens, including all input overhead in the prompt count. Five advertised windows could contain the sum. One of those five, Nemotron 3.5 Super VL, published a maximum prompt of 868,928 tokens, below the proposed input. The other four omitted a separate prompt cap. For a different request with 4,096 input and 65,536 output tokens, every window could contain the sum, but three endpoints advertised a smaller completion cap. These are metadata checks on hypothetical requests. No large prompt was sent and no successful completion is implied. [Nemotron endpoint catalog](https://openrouter.ai/api/v1/models/nvidia/nemotron-3.5-super-vl:free/endpoints)

Two synthetic summaries used the same request (32,000 input and 4,000 output tokens) and the same three totals (one fit, one overrun, one unknown). Alpha had a confirmed provider in both. Only the per-model overrun and unknown counts for beta and gamma were swapped. On the same question in fresh delegations, Gemini 3.5 Flash Lite cited the beta row and correctly identified beta's budget status and alpha's provider in both completed answers. When beta exceeded a published limit, the worker correctly said the metadata answered the question. When beta's fit was unknown, it suggested checking account access. The next metadata check is the full report for beta at the same budget, which identifies the missing limit; an account check addresses a separate question. We accepted the first answer and marked the latter incorrect. Each completed answer took two requests and 689 input tokens, with 228 output tokens for the overrun and 205 for the unknown. The initial overrun attempt encountered HTTP 503 on its second request and reported partial usage of 156 input and 18 output tokens. These are worker observations from one pair of constructed reports.

In a separate synthetic trial, a parent supplied 60,000 input tokens, reserved 4,000 output tokens, and asked a worker to classify five endpoint rows. The task specified two checks: total tokens against context and reserved output against the completion cap. The worker cited all five rows accurately. It classified three correctly and identified the limiting cap for neither overrun.

| Endpoint | Context | Max output | Computed result | Worker answer |
| --- | ---: | ---: | --- | --- |
| A | 64,000 | 4,000 | Fits | Fits |
| B | 63,999 | 10,000 | Exceeds context by 1 | Exceeds, attributed to reserved output |
| C | 90,000 | Unknown | Unknown | Unknown |
| D | Unknown | 3,999 | Exceeds output by 1 | Unknown |
| E | 64,000 | 4,001 | Fits | Exceeds, attributed to reserved output |

Gemini 3.5 Flash Lite served this single completed delegation on the Gemini Lite route. It used `read_file`, two requests, 1,087 input tokens and 253 output tokens. For endpoint selection, the parent can reproduce the two inequalities directly from the cited values. This trial measured classification on synthetic metadata.

### Does a tool-capable endpoint advertise a required tool call?

A second metadata read on December 3, 2026 inspected the same ten free model IDs. Nine endpoints included `tool_choice` in their parameter list and nine marked the `required` mode true. Eight endpoints did both. Nemotron 3 Nano Omni listed the parameter but explicitly marked all four modes false. Flint’s endpoint omitted the parameter from its list while marking all four modes true. Six of the ten marked `none` true. These are advertised settings, and this check exercised no inference calls. [Saved endpoint fields](bench/receipts/openrouter-tool-choice.json) [Nemotron endpoint](https://openrouter.ai/api/v1/models/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free/endpoints) · [Flint endpoint](https://openrouter.ai/api/v1/models/recursive/flint-v1.1:free/endpoints)

The discovery report preserves both observations in each endpoint’s `toolChoice` field. For a worker that requires a specific choice mode, inspect the parameter listing and the individual mode. Missing or nonboolean mode values appear as null. Verifying the behavior of an account and endpoint requires a tool-backed trial.

A pinned Flint trial then checked whether the connected host could complete an ordinary tool-backed read. A standalone checkout probe lacked the direct OpenRouter key and stopped before any route attempt. Through the configured host MCP, the same exact free model ID called `read_file` on a synthetic three-line capture and returned marker `P4L8` with the correct line 2. The parent verified the quoted text and accepted the answer. The single route attempt used two HTTP requests, 354 input tokens and 302 output tokens in 10.8 seconds. The receipt omitted a cost field. This verifies a read on that host. The trial did not force a particular tool-choice mode. [Input and receipt measurements](bench/receipts/flint-terminal-probe.json)

A second onboarding check tested workspace access through the active host. The parent wrote a unique temporary filename in the intended project with an independently generated random marker on line 2. It passed the relative filename and withheld the marker from the worker prompt. Cerebras Qwen 3.8 27B called `read_file`, returned the exact marker, and identified the filename and line 2. The parent checked those against the fixture, recorded an accepted review and removed the file. The serving attempt reported 756 input and 264 output tokens. This verifies the host could supply a file from that workspace. Checking the configured branch and persistent fallback policy remains a separate installation step.

### Handing a worker the failure rows of a JUnit report

Across the two pinned archives in the JUnit duplicate study, 84 reports contained 201 direct testcase failure or error elements. Their XML totaled 762,426 bytes. A UTF-8 JSON-lines projection of the diagnostics totaled 193,173 bytes (LF line endings), and was smaller for 83 of the 84 reports. A separate DOM traversal reproduced the diagnostic count.

The strict coverage check (`--report FILE --require-complete`) accepted all 169 parseable JUnit reports in the two fixture directories, excluding Check XML. Of the 85 reports with zero direct failure or error rows, 15 contained skipped testcases, five contained no testcase, and two declared a positive suite failure or error count. These categories can overlap. Both `junitparser/tests/data/no_fails.xml` and the xUnit plugin’s `types/xunitdotnet/testcase2/result.xml` illustrate the counter discrepancy. Of those 85 report files, seven marked every testcase skipped, eight marked some skipped, 65 had testcases with no skip marker, and five had no testcase. Input and converted output files count separately. For example, the xUnit plugin fixture `XUnitChecksPublisherTest/workspace/allSkipped/input.xml` produced zero rows with `--require-complete` and four with `--require-complete --skipped-only`. To answer whether any tests ran, check the testcase count and skip markers before interpreting an empty failure list. Before reporting that CI passed, check the producer’s exit status and reconcile the suite counters.

A live synthetic check asked whether a CI job passed using only a ten-line JUnit report. The Linux suite marked both cases skipped, the Mac suite declared zero tests, and the Windows suite declared one failure while its sole testcase had no diagnostic. The OpenCode Nemotron worker described all three suites accurately, then concluded that the job "did not pass cleanly". The XML contradicts the claim that all tests ran. The job outcome remains unknown without a job-status record. The parent marked the answer incorrect. The receipt contained suite header lines 2, 6 and 7, but omitted the testcase rows 3, 4 and 8. This single tool-backed turn used two requests, 8,726 worker input tokens and 234 output tokens, with zero cost reported by OpenCode. Parent tokens were unmeasured.

Two fresh delegations on the same route used identical instructions to report the job outcome, Windows failure count and Linux execution, with only a CI job conclusion allowed as evidence for the outcome. With the XML alone, the worker answered failure and cited the Windows suite counter (line 7). It also attributed that failure to the testcase whose XML had no diagnostic. Appending one line, `CI job record: conclusion=success`, changed the answer to success with the correct citation (line 11). Both answers correctly reported the Windows count of one and Linux skips. The XML-only run used 8,860 input and 85 output tokens, and the run with the job record used 8,870 and 71. Each used two requests and reported zero OpenCode cost. These are one trial per input. For CI triage, look up the job conclusion directly and give the worker the diagnostic question that still needs interpretation.

In a synthetic two-job check, both strict projections exited zero with empty stdout. Job A declared one suite failure, had zero direct testcase failures, and supplied neither a runner exit nor a job result. Job B's runner exited zero, its upload exited three, and its job result was FAILED. Groq’s `openai/gpt-oss-120b` gave the expected verdicts (unknown and failed) on both calls. The first answer described B’s process exits as XML evidence. With the skill’s job-status guidance appended to the same task, the worker cited B’s job status and process exits separately, but attributed A’s projection exit to the test runner. Its citation pointed to the correct line for the number and the wrong process for the claim. Check the executable or step name along with the exit code. The baseline used 780 input and 404 output worker tokens, the guided call 860 and 451, each over two requests. One answer per prompt on this fixture leaves the effect on accuracy unresolved.

For a local project report, use `python bench/survey-junit-duplicates.py --report PATH_TO_JUNIT_XML`. This path requires only Python and the report. Run the duplicate-study replay with the additional option `--failure-rows src/test/resources/org/jenkinsci/plugins/xunit/types/boosttest/testcase12/result.xml` to emit the three diagnostic rows for that report. Each row includes the one-based suite traversal index and testcase position within that suite, suite name, testcase attributes, diagnostic type, diagnostic attributes and descendant text. This retains separate occurrences of repeated test names. Suite logs, passing cases and XML markup are outside the projection. Use the original report when a conclusion depends on those details.

Given those three rows, Gemini 3.5 Flash Lite identified the type.read exception in suite 2, case 3, TestBERIntegerConstraintsWithValue, and cited projected row 3. Its receipt reported 1,132 input and 63 output tokens. The quoted receipt preview was truncated before the exception text, so the parent also verified the original diagnostic. This measures projection bytes and one worker answer; end-to-end host savings were not measured.

### Did the failing test recover on retry?

Four XML reports in the pinned Jenkins xUnit fixtures contained 26 retry diagnostics across six testcase occurrences. Two occurrences each had three flakyFailure entries and no direct failure. Four each had five rerunFailure entries and one direct failure. The rerun entries preceded that failure in two occurrences and followed it in two others. Input and expected-output fixtures can describe the same underlying execution, so these counts are report occurrences. The junitparser corpus contained no retry elements.

For a flaky-test investigation use `python bench/survey-junit-duplicates.py --report results.xml --include-retries`. The projection preserves the original XML kind and case position. Nested diagnostic bodies appear in ordered `parts`, so a stack frame adjacent to stdout in XML stays separate from the log line. In the pinned Jenkins junit/testcase6 input and result fixtures, eight of nine retry-inclusive rows have nested bodies. Each projection grew from 3,131 to 3,739 UTF-8 bytes to retain those boundaries. In Surefire reports, flakyFailure and flakyError record earlier failed attempts for a case that later passed; rerunFailure and rerunError describe further unsuccessful attempts on a failing case. Count outcomes by testcase and inspect diagnostic kinds before drawing conclusions from child order. [Maven Surefire rerun report format](https://maven.apache.org/components/surefire/maven-surefire-plugin/examples/rerun-failing-tests.html)

For triage across many failing cases, append `--index` to list their suite and case positions, names and diagnostic counts. Then use `--case SUITE CASE` with the same report and retry setting to retrieve the full diagnostic rows for one occurrence. Positions distinguish repeated names within a report.

Does the first-case result generalize to whichever case the investigator selects? Across the same two pinned archives, 84 reports contained 193 case occurrences with failure or error details. Reading the index and then one selected case returned fewer UTF-8 bytes than reading all diagnostic rows for 125 of the 193 possible selections. Every selection was smaller in 24 reports, the choice mattered in three, and no selection was smaller in 57. Each selection counts once, irrespective of how often a user might choose it. This compares command output bytes. Host token use, decision quality and the time spent on a second command were unmeasured. The archive replay above emits these counts under `failureProjection`.

Across the two pinned archives, 84 reports had 201 final diagnostics from 193 case occurrences. Full diagnostic JSONL occupied 193,173 UTF-8 bytes, including 122,103 bytes of unescaped diagnostic text. The indexes alone occupied 30,543 bytes. Listing each index and then opening its first diagnostic case in document order produced 144,133 bytes in total, but reduced output in only 26 of 84 reports. Use the index when choosing among cases with long diagnostics. Read short projections directly. These figures measure emitted bytes. Host token use, task accuracy and latency were unmeasured. The default two-archive replay reports these counts under `failureProjection`.

When a CI dashboard and case details disagree, run `python bench/check-junit-counters.py results.xml`. For each leaf suite, the check compares its numeric failure and error counters separately against the number of direct cases containing that diagnostic. Each discrepancy includes the suite position and diagnostic element count, so repeated failures on one case are visible. Parent suite totals and retry diagnostics are outside this comparison.

Across the same archived fixture directories, 16 of 770 comparable counter fields disagreed with the case details in 12 reports. The junitparser fixtures contributed one failure discrepancy across 18 fields. The Jenkins xUnit fixtures contributed nine failure and six error discrepancies across 752 fields. Counting individual diagnostic elements resolved zero of the 16 discrepancies. For example, junitparser's `tests/data/no_fails.xml` declares one failure and supplies zero cases with a failure child. The XML establishes the disagreement. Determining what happened during the test run requires separate evidence. Reproduce both sets of counts with `python bench/survey-junit-duplicates.py junitparser.zip xunit-plugin.zip` and inspect `suiteCounters` for each archive.

Did zero suite counters hide recorded case failures in these fixtures? Both failure and error counters were explicitly zero in 283 leaf suites (five in junitparser, 278 in the Jenkins archive). None contained a direct testcase failure or error. Across all comparable fields, none of the 16 disagreements involved a declared zero hiding affected cases of that kind. This fixture result covers direct XML diagnostics only. A CI step outside the test suite can still fail. The archive replay reports these checks under `suiteCounters`.

For a skipped-test audit, use `python bench/check-junit-counters.py --skips results.xml`. Across 386 leaf suites in the same 172 reports, 258 supplied a numeric skipped counter. Two disagreed with the direct case details: the Jenkins customTool/testcase2 input declared zero skips and contained two skipped cases, while the xunitdotnet/testcase2 result declared one and contained none. Of the other 128 suites, one contained a skipped case despite lacking a numeric skipped counter. The helper reports its declared count as null. Reproduce the counts under `skipCounters` in the two-archive replay. The local check also returns `disabledDeclarations` for leaf suites carrying that attribute. Of 23 such suites in the pinned archives, five declared one disabled test apiece, omitted the skipped counter and contained no direct skipped cases. The customTool input declared two disabled and zero skipped, with two direct skipped cases. Read all three observations independently when reconciling a dashboard. Adding the two counters or substituting one for the other needs evidence about the producer.

In a [two-turn synthetic worker trial](bench/receipts/junit-counter-audit.json), Gemini Flash Lite located both suites and correctly kept duplicate testcase occurrences separate. The first question asked for “affected case occurrences” and “diagnostic elements.” The worker counted a retry-only case among the affected cases. A follow-up specified direct final failure children and requested a separate retry count. The worker then returned both expected rows: 3 declared / 2 affected / 3 final elements / 0 retries, and 2 / 0 / 0 / 1. Both cited XML lines matched the input. The two turns used 668/411 and 1,718/163 reported worker input/output tokens. This illustrates a counting ambiguity on one fixture. Use the local helper for counts and define the unit when asking a worker to interpret them.

#### Why was this JUnit test skipped?

Run `python bench/survey-junit-duplicates.py --report results.xml --skipped-only` for the case identity, attributes and text of each direct skipped element. Use `--case SUITE CASE` to retrieve a specific occurrence. Across the two pinned archives, 32 reports contained 72 skipped elements. Fifty supplied no nonblank message, body or type. Nineteen supplied only a message, two a message and body, and one a message and type. A populated message can still be generic. One Jenkins fixture says only "This test was skipped", while another cites an unmet prerequisite. When the element supplies only the outcome, leave the cause unknown or check a separately identified log. The two-archive replay reports field combinations under `skipFields`. Counts describe these fixtures, including converted reports.

For the 32 reports containing skips, the original XML totaled 155,674 bytes and the skipped-case JSONL totaled 15,507 bytes. The projection was smaller for 31 reports. In the Jenkins allSkipped input fixture it grew from 707 to 788 bytes because the rows repeat case identity and field names. Read a short report directly when it already contains just the evidence needed. Use the projection when unrelated cases or output dominate. The archive replay exposes these measurements under `skipProjection`. An independent run of the local-report CLI on each fixture reproduced both totals. These are file and output bytes. Host tokens, latency and answer accuracy were unmeasured.

A matched worker pair used the Jenkins NUnit testcase9 result fixture. Two independent Groq GPT-OSS 120B delegations received the same request for an ordered JSON array of case names and exact skip messages. One read the full XML and the other read the skipped-case JSONL. Both recovered all six pairs, including three missing messages. The full-XML answer appended citations after the array and failed whole-response JSON parsing. The projected answer passed. Worker input/output tokens were 1,365/881 for XML and 1,111/412 for the projection, with two requests each. This single pair measured worker usage. Parent cost and repeatability remain unmeasured. Exact extraction is also possible locally from the projected rows. The original pair did not record the serving harness fingerprint. In a separate full-XML run at ec280a6, the MCP startup hash for worker.mjs matched the checkout. The worker returned the exact JSON array in two requests using 1,552 input and 433 output tokens. This repeat shows a full-XML response can also pass strict parsing. The change in outcome cannot be attributed to prompt wording from these runs. [Worker answers and scoring](bench/receipts/junit-skip-pair.json)

#### Where does a JUnit report put the failure explanation?

Across the two pinned archives, 169 recognized report roots contained 201 projected failure or error elements in total. In 52 elements the diagnostic body was populated and the message attribute was absent or blank. Another 27 had only the message. Of the 121 with both, four matched after trimming outer whitespace and 117 differed. One error had neither. The units are diagnostic elements in repository fixtures, including input and converted reports. They do not estimate how often these patterns occur in production CI. For a failing case, preserve its message and body separately before asking a worker to explain it. The default two-archive replay in `bench/survey-junit-duplicates.py` reports the counts under `diagnosticFields` for each archive.

The XML tag and the diagnostic's `type` attribute answer different questions. Of 166 failure elements, 70 supplied a nonblank type. Of 35 error elements, 12 supplied one. The same type, `java.lang.AssertionError`, occurred under both tags. Group by the tag for reported outcomes and retain the type as written for diagnosis. In the Jenkins customTool/testcase2 input, the one error with an empty message and body was the second error on its testcase. Its type was the literal text “invalid element, only first must be present”. The first error on that case had the message “IndexOutOfBound: -1”. Preserve both records and their order. The replay exposes per-tag counts under `diagnosticTypesByKind`, with an empty key for a missing or blank type.

### Does a repeated worker question report the same input usage?

Three consecutive delegations sent the same four-line synthetic build log and question to the pinned OpenCode DeepSeek V4.1 Flash Free route through one Minions MCP process. Each started a separate worker turn, made two model requests, read the log, identified the docs failure, reported 11 observed versus 14 expected anchors, and cited the exact third line. All six steps reported cache counts. [Prompts, answers and attempt receipts](bench/receipts/opencode-cache-repeat.json)

| Run | Input tokens | Cache-read tokens | Cache-write tokens | Output tokens | Worker time |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 13,754 | 0 | 0 | 98 | 5.91 s |
| 2 | 13,761 | 0 | 0 | 114 | 4.56 s |
| 3 | 6,977 | 6,784 | 0 | 103 | 5.07 s |

Run 3 reported 6,784 fewer ordinary input tokens than run 2 and exactly 6,784 cache-read tokens. Run 2 was the fastest. OpenCode reported zero cost for all three. These are worker measurements for one short task on one route. The trial had no direct-read host baseline and did not measure parent-token savings.

### Why can the host and checkout show different capture behavior at the same version?

Commit `9abf240` changed how the capture hook surfaced an earlier stderr diagnostic. Its parent and the commit both declared version 0.3.0. Comparing their Git trees finds three changed files: `bin/capture-output.mjs`, its regression test, and the manual. A fingerprint limited to the top-level runtime modules, launcher and routing catalogs would miss the executable change. [Historical change](https://github.com/seddik-degla-ai/minions/commit/9abf240)

Minions now includes the shipped bin modules in both the server’s startup fingerprint and the CLI’s checkout fingerprint. Compare the same filename’s SHA-256 in `sidekick://session/runtime` and `free-sidekick runtime`. Check the host’s hook registration separately to establish which installation launches the hook. A startup fingerprint describes the bytes observed by the server and does not identify a separately launched process.

Across 1,009 first-parent commits through `4c0ef9e`, 1,006 adjacent pairs had a package version on both sides. All 1,006 retained the same version. Applying the two file inventories from the pinned checkout to each historical pair, 382 pairs changed Git blob contents in the expanded inventory. The older inventory detected 372 of those changes. The ten additional commits touched the Codex account worker, OpenRouter consent, output capture or delegation reminders without changing any file in the older inventory. A second comparison using Git path-limited revision lists reproduced both counts and the same ten commit IDs.

Run `python bench/survey-runtime-history.py` from a Minions Git checkout containing the pinned history. The replay lists the extra commits and their affected runtime paths. These counts measure tracked content changes. They do not establish that a deployed host was stale or that every byte change altered behavior. [Replay script](bench/survey-runtime-history.py)

### Can matching runtime hashes hide a delegation instruction update?

The same first-parent replay compared the three Markdown files copied from `skills/free-sidekick/` by the installer. Among the 1,006 comparable revision pairs, 238 changed at least one of these files. In 80 pairs a fingerprinted runtime file changed too. In the remaining 158, the runtime inventory was identical. Of those 158 pairs, 142 changed `REFERENCE.md`, 21 changed `SKILL.md`, and five changed both. None changed `MODELS.md`. A path-filtered Git revision query independently reproduced the counts. [Replay script](bench/survey-runtime-history.py)

For example, commit `62b9ece` added guidance about tracing CI failures through report conversions while keeping the runtime files identical. When a host delegates differently after an update, compare the relevant installed skill text against its source in the requested checkout. An installation can preserve a locally edited skill. The history counts establish which files changed. They do not measure which instructions a host read or whether an answer changed. [Example instruction change](https://github.com/seddik-degla-ai/minions/commit/62b9ece)

### Finding the slowest timed test in a JUnit report

A request for "the slowest test" can have several answers or incomplete timing coverage. Across 158 Jenkins xUnit fixture reports, 2,807 testcase occurrences supplied valid durations and 47 omitted them. Nine reports had partial timing coverage, four had no times, and 42 had a tie for the largest reported duration. Across six junitparser reports, all 14 occurrences had valid durations and each report had a unique maximum.

Across both archives, 10 of 72 testcase occurrences carrying a direct skipped element recorded positive time. In 11 fully timed Jenkins fixture reports, a skipped case shared or held the maximum. Excluding skipped cases left seven of those reports empty. In the other four, a remaining case tied the original maximum, so the winning cases changed while the maximum duration stayed the same. For example, PHPUnit testcase8/input.xml gives the unique maximum to `testSkippingTest` at 0.000948 seconds. For a slow-test investigation, establish whether the question includes skipped cases before interpreting the ranking. A positive duration alone supplies no evidence about which part of the test ran. To rank the remaining cases, use `python bench/survey-junit-timings.py --report results.xml --exclude-skipped`. The output includes the excluded count and preserves the original suite and case indexes.

When the question asks whether a single test dominated, add `--summary` to the single-report command. In the Jenkins Boost.Test testcase25/result.xml fixture, all 291 cases recorded 0.000 seconds. The full ranking used 40,757 UTF-8 bytes. The summary reported the same maximum and tie count in 129 bytes. Across all 164 fixture reports with testcases, full rankings totaled 156,628 bytes and summaries totaled 20,811 bytes. The summary was smaller on 160 reports. All 164 preserved the recorded maximum, number of winners, ranking status and timing coverage. Use the full ranking when the question needs the case names. Check overallRanking for missing timings before applying a maximum to the whole report. These are command-output sizes.

A live two-turn trial used the Boost.Test summary and a second report with six timed cases, one missing time and one observed maximum of 2.937 seconds. Gemini Flash-Lite reached the correct overall conclusion but cited nonexistent lines and omitted the missing time. On follow-up, Groq GPT-OSS 120B transcribed every requested number correctly, then claimed a unique overall maximum despite the missing time. Both answers failed review. Read these short summaries directly: a unique maximum among timed cases can establish the overall winner only with complete timing coverage. [Trial prompts, answers and worker usage](bench/receipts/junit-partial-maximum.json)

Replay with `python bench/survey-junit-timings.py JUNITPARSER_ZIP XUNIT_PLUGIN_ZIP` using the pinned archives from the JUnit duplicate-case study. The scan covers parseable XML fixture files with unqualified JUnit roots and testcase elements. Input and expected-output fixtures each count as reports. These figures describe the fixtures. Worker accuracy and token cost were unmeasured.

For the same lookup, the compact UTF-8 JSON (including its trailing newline) used 155,110 bytes versus 1,301,184 raw XML bytes across the Jenkins fixtures. It was smaller in 146 of 158 reports. For junitparser it used 1,518 versus 5,025 bytes and was smaller in all six. Of the 42 Jenkins reports with tied timed maxima, 41 establish an overall tie. The exception is the NUnit testcase9/result.xml fixture, where all five timed cases report zero seconds and six cases omit timing. Across all 158 there were 104 unique overall winners and 13 reports with indeterminate overall rankings. Each result returns the occurrence indexes, names and original time strings for all tied winners plus timing coverage. These are output byte counts for the lookup. They do not measure end-to-end host tokens.

**Can the report tell us how long a failing test ran?** In the same Jenkins archive, 189 testcase occurrences had a direct failure or error element. Of those, 85 recorded a positive duration, 97 recorded zero and seven omitted the time attribute. All four such occurrences in junitparser recorded positive durations. For a failure triage request, quote the recorded time and distinguish zero from missing. Neither value establishes that execution was instantaneous. The counts include each occurrence once, including input and expected-result fixtures, so they describe these reports rather than production failure rates.

In one synthetic interpretation trial, cohort A had 12 positive, 8 zero, 80 missing and 0 invalid failure times. B had 15 positive, 9 zero, 1 missing and 5 invalid. We asked which cohort had the higher recorded-zero fraction among valid timings and whether the counts established which cohort had more instantaneous executions. The Groq worker (openai/gpt-oss-120b) cited both supplied rows and returned the correct fractions, 8/20 and 9/24. A therefore has the higher recorded-zero fraction (40% versus 37.5%). The worker also claimed B had more instantaneous executions because 9 exceeds 8. The fixture provides neither timer precision nor independent execution measurements, so that claim is unsupported. We marked the answer incorrect. The worker used read_file, two requests, 786 input tokens and 402 output tokens. This single trial tests interpretation only.

In a [two-turn synthetic worker trial](bench/receipts/junit-timing-coverage.json), Groq served openai/gpt-oss-120b. Given five rows, the first answer correctly identified both five-second cases and their distinct diagnostics, but attributed the uncertainty solely to their tie. A case with missing timing could be uniquely slowest. A follow-up asking explicitly about coverage recovered all four coverage counts and cited the missing case. The two turns used 869/252 and 1,338/502 reported worker input/output tokens, respectively. This single trial tests interpretation of supplied evidence. It has no direct-read cost baseline.

A [fresh first-turn comparison](bench/receipts/junit-timing-first-turn.json) gave two independent workers on the same Groq model identical synthetic evidence. Four occurrences had timings, two tied at 7.2 seconds, and a fifth had an invalid duration. Both workers mapped the tied occurrences to their correct diagnostics. The ordinary prompt produced a claim of a tie overall (819 input, 561 output tokens). An explicit coverage question elicited the possibility that the unranked case was slower, but the same answer still asserted an overall tie and omitted the zero outside-layout count (856 input, 664 output tokens). Both answers failed the overall-ranking check. This one pair motivates deriving the ranking scope locally and checking the worker's diagnostic explanation separately.

#### Can testcase durations reconstruct the suite total?

The two-archive timing replay also compares each leaf suite's reported seconds with the sum of its direct testcase times. It compares exact decimal values. Of 376 leaf suites with at least one direct testcase, 99 lacked a complete set of usable timings. Among the remaining 277, 146 suite totals matched, 112 exceeded the case sum and 19 were smaller. In junitparser's `tests/data/pytest_error.xml`, the suite reports 0.039 seconds and the cases sum to 0.001. The Jenkins googletest/testcase1 input has a suite reporting 0.001 seconds against 0.301 summed. When investigating a discrepancy, preserve both values and identify which cases had usable times. These XML values alone cannot distinguish parallel execution, setup time, rounding or a reporter defect.

### How much does shipping offline evidence add to an npm download?

At Minions commit `63818a6` on Windows with npm 11.17.0, the package contained 351 files, totaling 2,722,259 unpacked bytes and 944,827 compressed bytes. The 135 files under `bench/receipts/` occupied 564,284 unpacked bytes. Omitting that directory from a disposable copy reduced the compressed tarball to 825,897 bytes, a difference of 118,930 bytes (12.6%). The largest individual file by unpacked size was BENCHMARK.md at 583,430 bytes.

To reproduce, run `npm pack --dry-run --json --ignore-scripts` in that checkout. Copy exactly the listed files to an empty directory, preserving relative paths. Run the same command there and verify its integrity digest matches the original. Omit the selected directory in the disposable copy and repeat. Compare the two top-level `size` values for the download difference and `unpackedSize` for file contents. The measured difference applies to that particular group and compressor. Compute these figures locally before delegating an investigation of which files a feature needs. The shipped package retains the receipts for offline access.

### How many download bytes does removing two files together save from an npm tarball?

Can two individually measured removals meet a download-size target together? We extracted a Git ZIP archive of Minions commit `b20c2bd` into a temporary directory and ran npm 11.17.0 on Windows with `npm pack --offline --ignore-scripts --json --pack-destination` pointing outside the tree. We checked the package file list for each variant and measured the resulting tarball on disk. The baseline and its repeat were both 1,194,279 bytes. Omitting the SQLite foreign-key receipt alone saved 2,671 bytes. Omitting the provider handoff receipt alone saved 898. Their sum was 3,569 bytes. Omitting both produced a 1,190,709-byte tarball and saved exactly **3,570 bytes**, meeting the trial threshold by equality. The one-byte difference matters at this cutoff; its magnitude is specific to this artifact and compressor.

Run `python bench/replay-npm-joint-removal.py` in a Minions Git clone containing the pinned commit. It rebuilds all five tarballs offline in a temporary directory, checks each archive’s complete member list against the requested omissions, and reports whether the sizes match the recorded run. [Replay script](bench/replay-npm-joint-removal.py)

With the joint measurement withheld, a Groq worker correctly requested that build. It miscomputed the second saving as 896 bytes and called the sum an upper bound. The measured joint build disproves the bound. We scored the answer incorrect. The trial used two requests, 795 input tokens and 704 output tokens. [File paths, measured sizes, prompt and answer](bench/receipts/npm-joint-removal.json)

### Finding one research topic versus reusing a catalog across questions

At commit `b41350d`, the MCP benchmark index contained 325 titles and URIs in 50,594 UTF-8 bytes. For the 12 labeled questions in the benchmark discovery scorer, reading the suggest resource returned 932 to 1,124 bytes per question (12,259 total). The intended topic appeared first seven times and in the top five nine times. The full index contained every intended title.

For 12 independent sessions, a policy that reads suggestions first and fetches the full index on the three known misses returns 164,041 bytes, versus 607,128 for fetching the full index each time. For a single session able to reuse one full index across all questions, the corresponding totals are 62,853 and 50,594. This comparison assumes the host recognizes each miss perfectly. Reading candidate topics, deciding whether an answer is relevant, model tokens, caching charges and latency are outside the measurement.

To reproduce at the pinned commit, run the benchmark discovery scorer (bench/score-benchmark-discovery.mjs) for its questions and intended titles. Read `sidekick://benchmarks` once and `sidekick://benchmarks/suggest/{question}` for each percent-encoded question. Measure the UTF-8 bytes of the returned resource text, match the intended title, and charge one additional full-index read per miss for independent sessions or one shared read when reusing the index.

The separate 12-question held-out fixture also measures discovery as the catalog grows. Replaying each revision with its own catalog and ranker gave seven first-place hits at both `ac7b50a` (316 topics) and `164c2f0` (362 topics), but top-five coverage fell from 11 to 10. The Git rename-count question fell from fifth to outside the list. Two other intended topics stayed in the list at lower ranks. These are fixed-question retrieval results; they do not score the usefulness of alternative topics. Run `node bench/score-benchmark-discovery.mjs --heldout` to score the installed revision against the frozen topic URIs.

At catalog revision `59e755b` (399 topics), opening candidate bodies changed the cost of browsing. The 12 frozen held-out questions returned 13,448 UTF-8 bytes of suggestions. If the reader opened candidates in rank order, stopped at the intended topic, and opened all five on a miss, the 30 topic reads added 207,782 bytes. Nine intended topics appeared in the lists and six ranked first. For comparison, one reusable full index cost 64,190 bytes, and opening the 12 intended topics directly added 17,454 bytes, assuming perfect selection from the index. The ranked walk still missed three topics. These figures count MCP resource text, exclude response envelopes and caches, and assume no repeated-topic reuse in either set of topic reads. Check titles before opening several large candidates in succession. Run `node bench/score-benchmark-discovery.mjs --heldout --read-bytes` to measure the current catalog.

At catalog revision `ab14bdb`, opening only the smallest suggested topic reduced the total body bytes across the 12 original questions from 117,906 (first-ranked topic) to 18,269, but returned the intended URI on two questions instead of seven. On the 12 held-out questions, the respective totals were 40,913 and 17,005 bytes, with six and four intended selections. The size rule recovered two held-out topics and lost four that the first-ranked rule selected. Equal-size ties retain suggestion order. The scorer checks each fixture's intended URI and measures UTF-8 body bytes. It does not evaluate alternative answers. Use size to budget a relevant read after considering the title and question. Reproduce with `--read-bytes` on each question set.

At revision `9b3b903` (375 topics), we also submitted the same 12 held-out questions verbatim to the benchmark keyword search. It requires every query word and returned zero candidates for all 12. Question suggestions on the same catalog returned the intended topic first on seven and in the top five on ten. The guide keyword search also returned no hits for those complete sentences, although the fixture labels benchmark topics only. Use a few distinctive terms for a workflow lookup and `free-sidekick benchmarks suggest` for a question phrased in natural language. Add `--compare-keywords` to the held-out replay to see each benchmark keyword result count and intended rank alongside the suggestion rank.

At `5577b8f` we gave Groq `openai/gpt-oss-120b` just the 12 numbered questions in one synthetic capture and asked for short search queries. The worker received neither the catalog nor the expected titles. It used `read_file`, two requests, 1,131 input tokens and 889 output tokens. All 12 IDs appeared once in valid JSON. Two queries exceeded the requested eight-word limit by one whitespace-delimited word. The replay uses each returned query verbatim. [Prompt and worker answer](bench/receipts/benchmark-query-rewrites.json)

Running the same suggestion algorithm on the rewritten queries raised top-five hits from **10 to 11 of 12** and first-place hits from seven to eight. It recovered Git rename counts at rank four and translation fallback at rank one, but lost the Python runtime-import topic previously at rank four. Every intended topic occurred somewhere in the union of the two lists; that union can contain ten candidates and the host still has to select one. This single batch supports trying a reformulation when initial suggestions look irrelevant. It does not establish a net token saving or an advantage to replacing all original questions. Run `node bench/score-benchmark-discovery.mjs --heldout --worker-rewrites` for the paired ranks.

We also tested a fixed five-suggestion reading budget on the same 12 questions. The replay alternates original and rewritten hits at each rank, starts with the original, and discards duplicate URIs before applying the cutoff. This kept all ten topics found by the original search and recovered translation fallback at rank two. Git rename counts landed seventh. Both the merged and rewrite-only lists therefore hit **11 of 12 at five slots**, but missed different questions. Showing all distinct hits would expose 82 candidates across the batch, versus 60 for five per question. The scorer reports each intended topic's position in the merged list and its distinct length. This measures candidate availability only; a host still has to choose the right study.

In a separate title-selection trial at `3448a24`, a fresh Groq `openai/gpt-oss-120b` worker saw the original 12 questions and their five interleaved titles in rank order. It could choose a title or abstain. Against the fixture's single intended topic per question, it chose **9 of 11 available targets** and abstained on **0 of 1 absent target**. Picking the first suggestion every time gave 7 of 11 and 0 of 1. The worker recovered three non-first targets but lost a first-place button-accessibility hit. For Git rename counts, it picked a related study about rename thresholds; the intended release-review topic was missing. This counts as a miss under the frozen labels. We did not test whether that alternative could answer part of the question.

The selection alone took two requests, 1,796 input and 971 output tokens, in addition to the earlier rewrite batch. One batch on one model cannot establish the quality of a host agent's final answers. Check that the chosen study covers the operation before copying its findings. [Frozen choices, labels, verbatim answer and usage](bench/receipts/benchmark-interleaved-selection.json)



Can a worker recover an intended guide by proposing a title search? At `a56dd8d`, the frozen held-out questions about Git rename counts and French translation fallback still missed their intended guides in the top five. One Groq `openai/gpt-oss-120b` worker saw only those two questions in their fixture order. The task requested one query of one to three words per question, explained that every word must occur in the title as a substring, and requested a JSON array. The first answer was `["Git renamed","French build"]`. Both unchanged queries returned empty arrays from `sidekick://benchmarks/search/{query}` (0/2 intended guides retrieved). The worker read the questions with one tool call and used 813 input and 286 output tokens across two model requests. This tests one rewrite per known miss on one route. An empty title search leaves the existence of relevant evidence unresolved.

A [blind title-selection trial](bench/receipts/catalog-miss-recognition.json) at commit `b3718d4` tested the miss-recognition assumption. One Groq openai/gpt-oss-120b worker received the 12 questions and their five suggested titles, with permission to abstain. It selected the intended title in all nine lists that contained it and abstained on two of the three misses. Always choosing the first suggestion would score seven of the nine hits and zero abstentions. The worker recovered two lower-ranked titles and correctly declined two lists. For the remaining question it chose a guide to recurring jobs at clock changes. The question asks which of two logged events happened first during a repeated local hour. Accepting that adjacent topic would suppress a needed fallback. The batch used 1,720 input and 1,548 output worker tokens across two requests. These results score agreement with the existing topic labels in one run; the study did not test final answers or measure parent-token savings.

On the separate 12-question held-out fixture at `3ce7944`, a [second title-selection trial](bench/receipts/heldout-title-selection.json) gave the same Groq model the questions and five candidate titles each, in suggestion order. The worker selected all nine intended topics that were available, including three below first place. It chose an alternative on every one of the three misses despite the explicit abstention option. Under the frozen labels, worker selection scored nine of 12 and first-ranked selection six of 12. An answer about the selected topic still needs verification. The single batch used two requests, 2,025 input and 1,806 output worker tokens.

Reading the three off-label selections changed the interpretation of that score. For the Git question, [the alternative rename study](#compare-rename-thresholds-on-two-git-releases) directly addresses how much to trust a count. The same path pair scored R095 at 95% similarity and appeared as an addition and deletion at 96%. Its exact-match example also shows that identical content can admit several prior paths. For the scheduler question, [the selected clock-change study](#reviewing-recurring-jobs-at-clock-changes) explains repeated or missing local times but supplies no before/after comparison of timezone data versions. For the French-string question, [the compiler study](#checking-whether-the-compiler-can-use-a-translation) shows how to check for missing or stale runtime keys. A matching key with identical visible text still leaves the actual lookup path to verify. This retrospective reading identifies one directly useful alternative and two partial ones. The frozen exact-URI score remains nine of 12. No end-user answers were generated or graded in this check.

## Triage a cancelled CI matrix after a rerun

Three synthetic runs put the same missing-asset diagnostic immediately before a skipped packaging job. One supplied no reason, one named a release freeze, and one named a failed prerequisite. A Groq GPT-OSS-120B worker reported all three correctly in both forward and reversed run order, citing the exact skip rows each time. The two completed batches used 2,011 input and 747 output tokens in total. Two earlier OpenCode DeepSeek assignments were unavailable; one reported a rate limit after a read. The repeated displays test order sensitivity on the same cases. They do not provide six independent examples. For CI triage, look for a recorded reason or dependency condition before assigning cause to an earlier diagnostic. [Inputs, citations and worker receipts](bench/receipts/ci-skip-reasons.json).

Filter a matrix trace by run and attempt before choosing the job to investigate. In this synthetic capture, sorting by completion time puts both cancelled jobs ahead of the job with the actionable error.

```text
run=801 attempt=1 job=linux outcome=failure reason=lint
run=801 attempt=2 strategy.fail-fast=true
run=801 attempt=2 job=mac conclusion=cancelled completed=10:03:02Z
run=801 attempt=2 job=windows conclusion=cancelled completed=10:03:01Z
run=801 attempt=2 job=linux step=package event=missing_manifest file=dist/manifest.json at=10:03:00Z
run=801 attempt=2 job=linux conclusion=failure completed=10:03:04Z
run=801 attempt=2 job=docs conclusion=success completed=10:01:00Z
```

We asked a Groq `openai/gpt-oss-120b` worker to triage attempt 2 and identify whether the evidence establishes who cancelled the siblings. It called `read_file`, identified the missing manifest in the Linux package step, and left the cancellation cause unresolved. The receipt quoted rows 5 and 6 verbatim. The answer also cited rows 3 and 4, which we checked directly. Row 2 establishes the configured policy. Attributing these cancellations to it requires an event recording the cause.

The worker used 870 input and 258 output tokens across two requests. This seven-row fixture tests interpretation. A local filter suffices at this size. Parent-token savings and performance on production runs remain unmeasured.

A [public-data replay](bench/survey-ci-job-order.py) checks how this ordering appears in CPython's Tests workflow. On December 3, 2026 we took the ten latest runs returned by the workflow's failure filter and five from its cancelled filter, then pinned each run ID and attempt 1. The ten failed runs contained 409 jobs, including 25 failed jobs and zero cancelled jobs. The five cancelled runs contained 203 jobs, including 75 cancelled jobs and five failed jobs, one in every run. In all five, the first cancelled job finished before the failed job. The leads were 22, 26, 385, 30 and 7 seconds in sample order.

For triage, retrieve the attempt's jobs even when the workflow conclusion is cancelled. Filter by job conclusion before reading the failed steps. Completion timestamps alone cannot identify the event that triggered cancellation or establish whether the failed job caused it. The sample covers one workflow selected by outcome and gives no population frequency. Replay with `python bench/survey-ci-job-order.py`. It checks each attempt's returned job count and unique IDs against the API total.

Inspecting the failed job and step names changes that triage decision. In all five cancelled runs, the sole failed job was `All required checks pass`. Its failed step checked whether prerequisite jobs succeeded. In the ten failed runs, eight of the 25 failed jobs were that same summary check, leaving 17 other failed jobs. Of those 17, one macOS build-and-test job had no step marked failed. The replay prints the job ID, name and failed step numbers for all 30 failures. Use those IDs to select the next log. A summary check cannot identify the cancellation trigger, and a failed job with an empty failed-step list needs job-level evidence.

A [worker trial on all 30 failed jobs](bench/receipts/ci-job-triage.json) used the replay's job and failed-step rows in their original order. We fixed the labels before calling the worker. Thirteen rows pointed to prerequisite jobs, one needed job-level diagnostics, and 16 pointed to a named failed step. Groq `openai/gpt-oss-120b` read the capture and returned each row number exactly once, with all 30 labels correct. It used 1,699 input and 915 output tokens over two requests. The local rule used to define the labels also handles all 30: recognize this workflow's known summary job, then check whether the failed-step list is empty. Use that local rule for this workflow. The trial measures agreement on the next log to inspect; it does not diagnose the failures, test unseen summary-job names or measure host-token savings.

The [macOS job with no failed step](https://github.com/python/cpython/actions/runs/47081095402/job/144165097581) had five successful steps, one skipped step and five steps with a null conclusion. Its check run had one failure annotation reporting that the hosted runner lost communication with the server. The annotation lists possible causes. It does not establish which one occurred. The replay follows the job's check-run link and prints annotations for failed jobs with no failed step. This recovered the reported failure mode without downloading a job log.

### Counting fresh work on a successful rerun

In [CPython run 47088193191](https://github.com/python/cpython/actions/runs/47088193191), each of two attempts listed the same 45 distinct job names. All 45 second-attempt rows had new job IDs and reported attempt 2. Yet 42 had the exact start and finish times of their first-attempt counterparts and had finished before attempt 2 started. The remaining three were iOS (cancelled to success), the required-check summary (failure to success), and Docs (skipped in both). Counting attempt-2 job IDs as fresh test executions would substantially overstate what ran. Compare timestamps to the attempt start and keep skipped jobs separate. The CI job-order replay checks name uniqueness before joining. This observation covers one rerun.

A second [successful rerun](https://github.com/python/cpython/actions/runs/46939837650) assigned new IDs to all 43 matched jobs. Forty had already finished with identical timestamps in attempt 1. The Autoconf file check and required-check summary changed from failure to success, and the Windows MSI job was skipped in both attempts. A third pinned run (46909430220) exposed a separate comparison issue: its attempts had different sets of job names. The replay now lists names unique to each attempt and compares timestamps only for shared, unambiguous names. A missing name alone establishes no execution outcome.

## Choosing wheel files for a release review

A timestamp-based review of the 27 pinned pip wheels would send every shared Python file to the reviewer. Across 26 adjacent release pairs, all 10,866 same-path comparisons had different ZIP member timestamps. Only 3,448 had changed Python payloads. Hashing the contents locally removes 7,418 unchanged comparisons (68.3%) from that review queue. Seven wheels, from 25.0 through 26.2 in this sample, even had a single timestamp across all their archive members.

Use the wheel member path and verified payload digest to select same-path changes before asking a worker to interpret a diff. Check added and removed paths separately. These counts measure the number of comparisons an agent can skip; they do not measure host tokens or the correctness of a worker review. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-timestamps`. It verifies the pinned wheel hashes and checks Python payloads against their RECORD entries.

For a review focused on Python syntax, a second pass can group the 3,448 byte changes. On Python 3.12.16, parsing both revisions with type comments enabled and comparing AST dumps without position attributes gave 2,880 different trees and 568 equal trees. Every changed pair parsed. Repeating the comparison with the default parser made 21 of the 2,880 different pairs compare equal, bringing the equal-tree count to 589. After zeroing only the line-number field on type-ignore directives, eight of those 21 pairs compared equal and 13 still differed. In pip 20.2 to 20.3, three unchanged expressions carrying ignore directives in wheel_builder.py moved from lines 277, 300 and 305 to 275, 298 and 303. Check the affected statement before dismissing a location-only difference. To retrieve the six cited rows with their exact text, run `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --type-ignore-lines 20.2 20.3 pip/_internal/wheel_builder.py`. For that member pair, the two raw sources totalled 19,027 bytes. The indented JSON report with LF newlines used 1,213 bytes; a literal search for `# type: ignore` returned the same six lines in 498 bytes formatted as `version:line:original text` plus LF. Across all 11,548 Python file occurrences in the 27 wheels, that literal matched 2,691 parser-recognized directive lines, missed nine and added five. Repeated releases count separately. Run `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-type-ignore-search` to retrieve all 14 disagreements with release, path, line number and source text. For example, pip 24.2 pkg_resources/__init__.py line 3319 uses `# type:ignore[arg-type]` without the space, and pip 22.0 rich/repr.py line 73 uses a double comment marker `## type: ignore` that matches the substring. The byte measurements describe input representations only. File scope also changes the result. The 27 pinned pip wheels contained no .pyi files. In the separately pinned NumPy 2.1.3 CPython 3.12 Windows x64 wheel, Python 3.12.16 parsed all 405 .py members and all 196 .pyi members. One .py member contained eight type-ignore directives; 20 stub members contained 335. A source-only scan would therefore omit 335 of 343 recorded directives in that artifact. This inventory includes every matching member in the wheel, including typing tests. Splitting by exact directory component `tests` placed 229 implementation files and 108 stubs inside those directories, with zero directives in either group. All 343 directives occurred outside that path scope. Seven directives had an empty tag and 336 named a single code. Of those, 302 named `misc`. The replay preserves the exact tag strings, including eight `[type-var]` entries and one `[typevar]` entry. These are annotations in source; their presence does not establish that a checker would emit those errors. Replay with `python bench/replay-pip-candidates.py --typing-inventory numpy-2.1.3-cp312-cp312-win_amd64.whl`. Directory membership alone does not establish public API status. For a typing review, retain the type-comment-aware comparison and inspect the source diff: the AST also records the line number of a type-ignore directive, so a moved directive alone can change this result. An equal tree can still conceal a relevant release change: between pip 20.0 and 20.1, `pip/_internal/__init__.py` lost its interpreter shebang. Keep the equal-tree group available for packaging, launcher and tooling reviews. These results do not establish runtime equivalence. Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-syntax`.

#### Does a suppression code cover the diagnostic the checker emits?

A synthetic control used mypy 1.13.0 targeting Python 3.12 with `--warn-unused-ignores`. Given the function below, run each call on its own, first unannotated, then with `# type: ignore[type-var]`, then with `# type: ignore[typevar]`.

```python
from typing import TypeVar

T = TypeVar("T", str, bytes)

def echo(x: T) -> T:
    return x
```

| Call | No directive | `[type-var]` | `[typevar]` |
| --- | --- | --- | --- |
| `echo(1)` | type-var | passes | type-var and unused-ignore |
| `echo("ok")` | passes | unused-ignore | unused-ignore |

The failing call identifies the exact spelling that suppresses this diagnostic. The passing control shows why an unused-ignore message alone cannot diagnose a misspelling. To assess an actual wheel directive, repeat the check on its target statement with the relevant dependencies and checker settings. This control did not type-check NumPy.

A separate replay extracted the entire digest-verified NumPy Windows wheel, including its subpackages, into a temporary directory and ran `mypy --python-version 3.12 --warn-unused-ignores --no-incremental --no-error-summary numpy/__init__.pyi` there with mypy 1.13.0. The published matrix.tolist signature at line 4060 produced both type-var and unused-ignore. Removing its directive left type-var. Changing only the qualifier to [type-var] cleared both line-local errors. All three invocations exited 1; their total error counts were 992 published, 991 removed and 990 with the corrected qualifier. Judge the target line separately from the process exit code. An independent published-versus-corrected run produced 1,912 and 1,909 stdout lines respectively (220,845 and 220,555 UTF-8 bytes using LF). Comparing complete lines with occurrence counts removed exactly two errors and their explanatory note, all on line 4060, and added zero lines. The remaining 1,909 lines matched with multiplicity. This comparison ignores output ordering. With LF line endings and the o200k_base encoding (js-tiktoken 1.0.21), the two full outputs under Before and After headings took 130,841 tokens (441,413 bytes). The comparator JSON took 175 tokens (528 bytes) and verified changes across both entire logs. Filtering the original outputs to the target file and line 4060 under the same headings took 97 tokens (303 bytes) with Windows backslash paths, enough to check the local fix. An independent replay reproduced all three token counts with both js-tiktoken 1.0.21 and Python tiktoken 0.14.0. Replacing the path separators with forward slashes in the filtered text kept its size at 303 bytes and changed the count to 94 tokens. These are input text sizes. Host billing and answer quality were unmeasured. A separate location-only control kept the published qualifier intact and inserted a blank line immediately before line 4060. Both checker outputs contained 1,912 lines. Exact comparison reported three removals and three additions. Mapping only the primary location of subsequent lines in numpy/__init__.pyi back by one, as dictated by the edit, left zero additions or removals with multiplicity. Preserve file and message identity when mapping an edit; dropping line numbers globally could merge diagnostics from unrelated statements. To compare your own saved checker outputs locally, run `python bench/compare-diagnostic-lines.py before.log after.log`. It detects UTF-8 and BOM-marked UTF-16 or UTF-32, normalizes CR, LF and CRLF, and preserves spaces and duplicate counts. For a known unmarked UTF-16 input, specify its byte order with e.g. `--before-encoding utf-16-le`. Unmarked input containing NUL requires an explicit encoding; select `utf-8` to preserve intentional NUL characters. Add `--limit 5` to return the first five distinct changes on each side with complete occurrence totals and omitted distinct counts, or `--limit 0` for counts alone. For oversized lines, combine the row limit with `--max-chars 240`. A shortened entry reports its prefix, original character count and SHA-256 of the complete decoded line encoded as UTF-8. Comparison still uses the full line. For a CI gate, add `--fail-on-added`. A complete comparison exits 3 if any line gained occurrences and 0 otherwise, even with `--limit 0`. Read failures exit 1 and argument errors exit 2. The gate covers every captured line, including notes and shifted locations. The check used the unpacked artifact and these flags, without the upstream project's checker configuration.

Both copies of `pip/_internal/__init__.py` recorded Unix mode `100644` in the ZIP header. We gave a Groq `openai/gpt-oss-120b` worker the two header and first-line records plus the equal-tree result and asked whether they established a broken installed command. It identified the non-executable member, limited its conclusion to the supplied evidence and suggested running `pip --version`. Its answer cited the two rows in prose; the receipt supplied no extracted source lines. We verified the rows against the wheels. The worker used 842 input and 320 output tokens in two requests.

We ran that check independently on Windows using Python 3.11.18. For each release, create a fresh environment with `python -m venv --without-pip ENV`, install its pinned wheel with `uv pip install --offline --no-deps --python ENV/Scripts/python.exe WHEEL`, then run `ENV/Scripts/pip.exe --version`. Each installed launcher exited 0 and reported its matching version (20.0 or 20.1). This exercises the Windows launcher and version command only.

### Will a wheel fit the path budget of a staging directory?

An artifact review can miss the longest paths if it considers only Python source. Across 27 digest-pinned pip wheels, a staging process with room for 66 UTF-16 units after the root and its trailing separator would accommodate every file through pip 25.1. The next five sampled releases exceeded that budget on 4, 4, 4, 3 and 3 file paths respectively. In 25.2 the longest member used 73 units: `pip-25.2.dist-info/licenses/src/pip/_vendor/dependency_groups/LICENSE.txt`. Shortening the staging root by seven units would bring every member of that wheel within the same total budget.

Run `python bench/survey-pip-vendoring.py WHEELS --member-path-budget 66` with the [pinned pip wheel corpus](bench/survey-pip-vendoring.py). Substitute the space left under the actual staging tool's limit. The replay checks raw archive extraction paths, including metadata, and counts ties at the limit as fitting. Installer path remapping, generated files and the host's effective filesystem limits need separate verification. For a specific failing build, give a worker the failing path and the longest members only if their relationship still needs investigation.

To investigate one release, append `--release 25.2` to the path-budget command. Only that pinned wheel is required. With 66 units available, all four over-budget paths in 25.2 are vendored licenses. The dependency_groups license exceeds the limit by seven units, the cachecontrol and packaging licenses by two each, and the pyproject_hooks license by one. The report lists each full path and its excess so a build owner can compare the actual failure against the archive.

## Which Windows architectures are bundled in a platform-independent wheel?

A migration team can check for a bundled Windows launcher before reserving a target machine. Across 27 digest-pinned pip wheels with the `any` platform tag, we read the COFF machine field of all 148 members ending in `.exe`. Each of the seven wheels from 20.0 through 21.2 contained two x86 and two x64 executables. Each of the next 20 wheels, from 21.3 through 26.2, also contained two Arm64 executables. **21.3 was the first sampled wheel carrying an Arm64 executable.** Verifying which launcher an installer selects and whether it runs requires a separate target-machine test.

Replay with `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-pe-machines`. The report names each archive member and its machine type so a reviewer can check an individual release. Given four lines summarizing the inventory and test scope, a Groq GPT-OSS 120B worker correctly counted 148 executable occurrences but endorsed a claim about Arm64 execution. The parent marked that answer incorrect after checking the scope. The worker used two requests, 837 input tokens and 724 output tokens.

### Selecting a console or GUI launcher for Windows Arm64

In the pinned pip 21.3 wheel, both `pip/_vendor/distlib/t64-arm.exe` and `pip/_vendor/distlib/w64-arm.exe` target Arm64. The PE subsystem field identifies the former as the console launcher and the latter as the GUI launcher. A packaging reviewer who needs the bundled Arm64 console executable can therefore identify a single member by checking both fields. Which executable the installer actually selects still requires an installation check. [Microsoft PE subsystem definitions](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format#windows-subsystem)

Run `python bench/survey-pip-vendoring.py WHEEL_DIRECTORY --compare-pe-subsystems` to list the architecture and subsystem by member path. Across 27 pinned wheels, 74 executable occurrences declared the console subsystem and 74 declared GUI. Each group contained 27 x86, 27 x64 and 20 Arm64 occurrences. An independent check using .NET PEReader matched the Python replay on both fields for all 148 member paths across releases.

## Can a newly listed free gateway take a background coding workload?

Comparing the two free-llm.com snapshots dated December 3, 2026 (10:15:50 and 18:40:47, UTC+1), Minions found one addition, Kado, and no removals. The new listing described overflow after 200 daily requests and a hard cap of 1,000 per end user. The provider's live product documentation added two limits missing from that description. Either 400,000 effective tokens or 200 requests can trigger the daily overflow route, and either two million effective tokens or 1,000 requests can exhaust the daily allowance. For example, 50 requests consuming 8,000 effective tokens each reach the soft token threshold. A single request over 64,000 estimated input tokens also routes to overflow. [Directory listing](https://free-llm.com/provider/kado) and [provider limits](https://kado.so/docs/products/llm)

The public model inventory listed both route IDs. Kado describes its intended users as consumer apps and discourages heavy coding and offline batch jobs. The scout records Kado as research-only. To check a similar lead, verify who receives the quota, which threshold takes effect first, and whether the intended workload fits the offer before requesting a key. This case used public metadata and documentation only. [Workload guidance](https://kado.so/docs/what-not-to-use-it-for) and [model inventory](https://api.kado.so/v1/models)

### Which provider trial actually reported zero cost?

An exact-model lookup can contain both a direct API probe and a Minions harness trial. Read the reported cost on the individual observation. In the bundled Flint example, the direct tool probe reported zero and the harness receipt omitted cost. The two trials share a provider and model.

We tested this distinction on eight synthetic JSON lines on 2026-12-04. Each pair belonged to one model. The API and harness costs, in that order, were A/B (zero, null), C/D (null, zero), E/F (0.02, field omitted) and G/H (field omitted, 0.03). The worker saw the numeric values, explicit nulls and absent fields as JSON and was asked to return one of three labels for each observation ID. Groq `openai/gpt-oss-120b` called `read_file` and returned all eight labels correctly. The parent parsed the whole JSON answer and checked the exact ID set and every label against the original rows. The receipt recorded two requests, 898 input tokens and 336 output tokens. The positive costs in the fixture were invented test values.

For structured receipts, a local comparison gives the same eight answers without a worker call. Preserve the distinction between a recorded zero and unknown cost when aggregating by model. This single worker trial measured classification accuracy on those rows only. There was no matched host-token or billing comparison.

## Counting matching log lines without paging through hits

Two fresh Gemini 3.5 Flash Lite workers received the same synthetic capture through MCP. To reproduce it, number 240 rows from 1 to 240. Write each as `event=NNN` (three decimal digits), one space, then `RETRY RETRY` for multiples of six, `RETRY` for the remaining multiples of four, and `OK` otherwise. Exactly 80 rows contain the marker, with 120 literal occurrences.

| Requested method | Reported matching / scanned lines | Worker requests | Input tokens | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| Exact count with `search_text` and `countOnly: true` | 80 / 240 | 2 | 1,224 | 59 |
| Ordinary search with 30 hits per page, follow all continuations, check total lines with overview | 60 / 240 | 4 | 6,430 | 146 |

Both ran on `gemini-lite`. The first receipt recorded one search and zero partial searches. The second recorded one overview, three searches and two partial searches. It undercounted by 20. The receipt does not record its continuation arguments, so the cause of that error is unknown. These are worker tokens from one trial per method. Parent tokens, billing and performance across other models were unmeasured.

In a separate live check, we started the exact-count worker in the background and collected it with `wait_many`. The default compact response and a subsequent full read of the same turn returned identical tool evidence:

```json
{"text":"RETRY","file":"<terminal>","reverse":false,"matchingLines":80,"scannedLines":240}
```

The parent could verify the literal, scope and counts directly from this entry in `countEvidence`. The Gemini run used two requests, 1,224 input tokens and 59 output tokens.

A public-data trial exposed an exception for small captures. We took one-based rows 1,000,001 through 1,000,060 of the pinned Blue Gene/L log, joining them with LF. Local literal checks found the space-delimited INFO marker on all 60 rows and `core.22` on 11. The initial Gemini worker was offered only `read_file` on its first round. It reported 60 and 18 with no measured count receipt (7,154 input and 142 output tokens). After exposing search on the first round when the task explicitly requests `search_text` or `countOnly`, the same prompt and input produced 60 and 11. Both exact literals and totals appeared in the receipt (1,317 input and 151 output tokens). Both runs used two provider requests. This is one before-and-after pair on one excerpt.

On the same excerpt we asked “How many lines contain 'core.22' and how many lines were checked?” With only the complete read available at the start, the worker answered 14 of 60 (7,084 input and 91 output tokens). After enabling search for common line-count questions, the identical prompt returned 11 of 60, backed by a count receipt (1,213 input and 60 output tokens). Each Gemini run used two requests. The repeated excerpt tests this wording on a known fixture.

On the synthetic 240-row fixture we also asked for both the number of matching lines and the total occurrences of RETRY. Before occurrence counting, Gemini correctly answered 80 and 120 using seven requests, 12,712 input tokens and 233 output tokens. Its receipt measured lines containing RETRY and lines containing the doubled marker. With `countOccurrences: true` available, the identical question returned the same correct answer using three requests, 2,029 input tokens and 94 output tokens. The new receipt measured all 120 non-overlapping occurrences directly. This is a single pair of worker runs at equal answer quality.

#### Does counting ERROR anywhere count error-severity records?

Across the full pinned Blue Gene/L archive, 112,355 of 4,747,963 records had severity ERROR. All ERROR rows used the standard header with severity in field 9. A case-sensitive literal search found 113,122 rows, adding 767. The first extra, row 851,103, has severity SEVERE and includes `COMMUNICATION_ERROR` in its message. An ASCII case-insensitive search found 687,101 rows, adding 574,746. Row 1 alone illustrates the difference: its severity is INFO and its message says a cache parity error was corrected. Neither search missed an ERROR-severity row.

The archive also has 306 short RAS KERNEL headers, all with severity FATAL in field 8. A field-9 count misses all 306. On the first such row (885,024), field 9 is the message word `Kill`. Checking only whether field 9 exists would miss the layout change.

Searching for uppercase ERROR surrounded by literal spaces happened to match the severity predicate on every row in this archive. For another log format, verify the field before presenting a text count as a severity count. Replay with `python bench/survey-loghub-levels.py PATH_TO_BGL_ZIP --bgl-full --error-literal`. All counts represent rows.

In a live Minions delegation on archive rows 851,053 through 851,152, selected around the first extra match, the worker called `search_text` twice on the same 100 rows. Its receipt recorded 35 rows containing `ERROR` and 32 with `ERROR` in field 9, with all 100 rows supplying that field. A separate Python count reproduced both totals. The `sidekick-gemini-lite` route served Gemini 3.5 Flash Lite in three requests using 2,287 input tokens and 108 output tokens. This targeted example checks count accuracy. The full-archive replay above gives the population totals.

For a mixed-header check, we asked “How many rows in this log excerpt have FATAL severity? Give the count and evidence for it.” Archive rows 884,974 through 885,073 contain one FATAL record (excerpt line 51). Field 9 alone finds zero. Gemini 3.5 Flash Lite returned one and quoted line 51 (4 requests, 13,014 input and 160 output tokens). Its receipt supplied the row but no count covering the excerpt. The local parser independently checked all 100 rows.

For a second delegation we appended a copy of the first INFO row with the synthetic message suffix ` diagnostic search term FATAL`. The question and route stayed the same. The receipt counted two literal matches across all 101 rows and quoted both candidates, lines 51 and 101. The worker correctly classified only line 51 as FATAL (4 requests, 8,599 input and 154 output tokens). The literal count establishes coverage here because a FATAL severity necessarily contains that literal. Checking the two candidate rows establishes the severity count. Each input was tried once.

### Counting all matches and returning the first four

A synthetic 144-row log contained 36 RETRY rows. We asked for the count and the first four line numbers in six fresh Gemini Lite delegations. Three prompts requested ordinary 30-hit pages and three requested `sampleLimit: 4`. All six returned 36 and lines 4, 8, 12 and 16. All six wrapped the JSON in Markdown fences, so none passed direct JSON parsing. The sampling receipts also contained the exact numbers as structured tool evidence.

| Worker instruction | Correct content | Requests per run | Median worker input tokens | Median worker output tokens |
|---|---:|---:|---:|---:|
| Read search pages | 3/3 | 3 | 3,376 | 102 |
| Count and return four matching line numbers | 3/3 | 2 | 1,501 | 58 |

Two paging runs followed the continuation at line 124. The third combined an occurrence count with a four-hit page and used 2,403 input tokens. All three sampling runs used one tool call. These figures cover worker tokens on one synthetic input and one route. Parent usage and billing were unmeasured. [Prompts, answers and tool receipts](bench/receipts/search-page-vs-sample.json).

## Will a numeric ID filter keep the same logs after a runtime migration?

We tested every one of the 1,112,064 Unicode scalar values as a one-character string using Python 3.12.16 and Node 24.19.0. Python's default `re.fullmatch(r"\d", value)` and JavaScript's `/^\d$/u` agreed on the ten ASCII digits. Python accepted another 670 characters. Changing the JavaScript expression to `/^\p{Decimal_Number}$/u` recovered all 670, and accepted 90 further characters on this machine. Python reported Unicode 15.0.0 and Node reported 17.0. Record both runtime versions when comparing Unicode properties. If IDs are specified as ASCII, spell the range `[0-9]` in both filters.

A Gemini 3.5 Flash Lite worker on `gemini-lite` read a three-row fixture containing `42`, `٤٢` and `4x`. It identified rows one and two as passing the Python digit filter and only row one as passing in Node. We verified both row sets in the runtimes. Its parenthetical description called the second ID Eastern Arabic-Indic. Its code points are U+0664 and U+0662, Arabic-Indic digits. The worker used two requests, 631 input tokens and 103 output tokens. One correct row classification does not establish savings. Replay the exhaustive comparison with `python bench/survey-regex-digits.py` and Node on PATH.

#### Can a validated digit still break integer conversion?

For each single scalar we also ran Python's `int(character, 10)` and compared the result with three string predicates. All 680 convertible characters passed all three predicates. Among the characters that raised `ValueError`, zero passed `isdecimal()`, 128 passed `isdigit()` and 1,232 passed `isnumeric()`. For example, superscript two (U+00B2) passes the latter two guards and still fails conversion. A log importer using `isdigit()` before conversion can therefore fail on a row its validation accepted. This comparison covers one-character fields. Whole-field policies also need examples for signs, whitespace, separators and length.

## Reviewing Python identifier renames

A textual search for ASCII `K` misses an assignment spelled with the Kelvin sign (U+212A). Python parses both spellings as the same identifier. A dictionary can still hold both strings as separate keys. For a rename review, compare parsed names within the relevant scope and retain the original source spans for edits. Inspect string-based lookups separately. [Python lexical reference](https://docs.python.org/3/reference/lexical_analysis.html#non-ascii-characters-in-names)

The [offline replay](bench/survey-python-identifiers.py) checks every Unicode code point with the running Python interpreter. On CPython 3.12.16 with Unicode 15.0.0, 136,323 single-character spellings passed `isidentifier()`. Parsing them produced 133,185 distinct names. Of the original spellings, 3,532 changed during parsing, and 1,590 parsed names each had multiple source spellings. This exhaustive single-character count gives no estimate of how often a real codebase uses aliases.

In the replay's four-line example, ASCII K receives 1, the Kelvin spelling receives 2, and a dictionary stores both literal strings. The program prints `2 2 1`. In one synthetic Minions trial, Groq `openai/gpt-oss-120b` read and cited all four lines but predicted `1 2 1`, treating the assignments as separate bindings. The receipt recorded two requests, 744 input tokens and 696 output tokens. The parent executed the example and recorded the answer as incorrect. A rename review can give a worker the parser's binding evidence first. This trial did not measure whether that guidance improves accuracy.

### Does a list of parsed names improve rename proposals?

We ran three new synthetic cases on the same Groq model. Each case had one source-only run and one run with CPython's parsed identifier names, source lines and load/store roles appended. Both arms received the same request for the original stdout and the exact lines containing occurrences of the module binding to rename. We checked stdout by execution and the rename lines against the AST and the compiler's symbol tables. [Inputs and six worker replies](bench/receipts/python-identifier-renames.json)

| Case | Verified stdout | Lines to rename | Both arms returned |
|---|---|---|---|
| Fullwidth s in a second module assignment | `8 4` | 1, 2, 4 | `3 4`; lines 1, 4 |
| Cyrillic A alongside Latin A | `2 3` | 1 | `2 3`; line 1 |
| Ligature in a function-local assignment | `5 9` | 1, 5 | `5 5`; lines 1, 4, 5 |

Run `python bench/survey-python-identifiers.py --replay-renames` with CPython 3.12 to score the bundled replies offline. The replay executes three fixed fixtures and uses bytecode source positions to check which lines access the module binding.

Both arms passed **1 of 3**. The source-only arm used 2,427 input and 1,251 output tokens. The parser-evidence arm used 2,791 and 2,066. Each arm made six worker requests. The appended list still left scope resolution to the worker. For a rename, compute binding membership locally and give the worker the resolved occurrences if an explanation is needed. One run per condition per case cannot establish a general effect.

### How often did a parsed name change spelling in the installed standard library?

On a Windows CPython 3.12.16 installation, all 690 standard-library Python source files in the scan parsed successfully. Twenty contained non-ASCII text. Across 240,609 `ast.Name` occurrences, **zero** original spellings contained non-ASCII characters, and zero differed from the parsed name. The synthetic rename examples exercise real Python behavior, but this installation supplies no examples among the name occurrences measured.

Run `python bench/survey-python-identifiers.py --stdlib` to scan the local installation. The replay skips third-party package directories, reports parse failures, and identifies the input files by an aggregate path-and-content digest (this run: `940fccd8d02fc0c02c153fc1c6bf50c1317f033b58dfc6188932904486039750`). The count covers name expressions such as assignment targets and variable reads. Function declaration names, parameter declarations and attribute names occupy different AST fields and fall outside this count. Other distributions can ship different source inventories.

### Can an earlier same-name method be removed?

The standard-library replay above found 40 class/name groups with repeated method declarations among the immediate statements of one class body. In 38 groups, the first declaration had a bare `@property` and every later declaration had a same-name getter, setter or deleter decorator. The remaining two groups were the overload declarations for `PackageMetadata.get` and `get_all` in `importlib/metadata/_meta.py`. A duplicate-name search alone supplied no justified deletion in this inventory. The pattern describes decorator syntax. Runtime behavior also depends on what those names resolve to.

For example, `asyncio/futures.py` defines the Python Future implementation's `_log_traceback` getter and setter on lines 110 and 114 of this installation. Inspecting `asyncio.futures._PyFuture.__dict__["_log_traceback"]` confirmed a property with both functions attached. A synthetic control paired a similar property with an ordinary method overwritten by its next declaration. Groq `openai/gpt-oss-120b` identified both earlier bodies correctly after reading the eight source lines (two requests, 808 input tokens, 628 output tokens). The parent verified the getter, setter and replacement method by executing the control. The answer cited the setter definition on line 5 while describing its decorator, which was on line 4.

For review, group declarations locally by class and name. Give a worker the decorators and method bodies together if the remaining question needs interpretation. Definitions inside conditionals, dynamic assignments and inherited methods are outside this count.

To review one file locally, run `python bench/survey-python-identifiers.py --repeated-methods FILE`. The JSON gives each class declaration line, method name, definition spans and parsed decorator expressions. Method bodies stay in the source file. Open the listed spans when behavior matters. A parse error exits nonzero, while a successfully parsed file with no matching group returns an empty list.

On the installation above, the formatted index for `asyncio/futures.py` was 451 UTF-8 bytes against 14,340 source bytes, both with LF line endings. The `importlib/metadata/_meta.py` index was 847 bytes against 1,590. Given the first index alone, Groq `openai/gpt-oss-120b` identified the getter and setter at lines 110 and 114 and correctly withheld a runtime or deletion verdict. It completed on the first route attempt. The compact receipt omitted token counts. These are input artifact sizes; parent token savings and a full-source worker baseline were unmeasured.

### Does the method index preserve the answer with fewer worker tokens?

We sent the same exact-line inventory question to Groq `openai/gpt-oss-120b` in four fresh Minions delegations. For each CPython 3.12.16 file, one worker could read the full source and one could read its index. We reversed the arm order on the second file. A pass required the exact class/method set and all original definition lines in JSON. [Question, input digests, indexes, answers and usage](bench/receipts/python-method-index.json)

| File | Full source | Parsed index |
|---|---|---|
| `asyncio/futures.py` | Unavailable with `request_rejected`; 1,500 input and 177 output tokens reported before failure | Correct, one group; 913 input and 256 output |
| `importlib/metadata/_meta.py` | Correct, two groups; 4,061 input and 475 output | Correct, same two groups; 1,057 input and 195 output |

The one pair with two correct answers used **4,536 versus 1,252 worker tokens**, a 72.4% reduction for that pair. Full source took four requests and the index took two. The larger file has no equal-quality token comparison because the full-source route returned no answer. The receipt records a rejection without establishing its cause. These four runs did not measure parent tokens, cost, or savings on other files. For this exact inventory the local index already contains the answer, so a host can read it directly.

## Is a Python import used only for type checking?

A dependency inventory can count an import statement even when importing the enclosing module never reaches it. Across the 27 pinned pip wheels, CPython 3.12.16 parsed 11,548 Python file occurrences under `pip/`. There were 2,112 import statements directly inside 1,435 positive type-checking guards in 1,412 file occurrences. After deduplicating file contents, 541 of 3,911 distinct payloads had such guards, containing 870 statements. A statement can name several imports. For example, pip 26.2 guards an import of `InstallRequirement` at `pip/_internal/build_env/base.py:14-15`.

Run [the wheel survey](bench/survey-pip-vendoring.py) with the published wheel directory and `--compare-type-guards`. It recognizes the syntax `if TYPE_CHECKING` and `if typing.TYPE_CHECKING` and counts direct imports in their positive branch. It does not resolve aliases or shadowing, follow other branches or trace transitive imports. Python's typing constant is false at runtime. To answer a runtime dependency question, verify that the name resolves to that constant and look for another import path. [Python typing reference](https://docs.python.org/3.12/library/typing.html#typing.TYPE_CHECKING)

A synthetic Minions trial compared a module with a guarded `import decimal` to one with an additional unconditional import. Groq `openai/gpt-oss-120b` identified both cases and declined to infer absence from `sys.modules`. The parent checked the cited guard and unconditional import and reproduced the distinction in an isolated interpreter. The worker used two requests, 855 input tokens and 585 output tokens. This one question measured interpretation of the supplied excerpts.

### Combining multiple-testing results across research batches

For a study that defines one family of hypotheses, running Benjamini-Hochberg (BH) independently on each worker's batch can change which IDs pass. An offline synthetic replay at a target false discovery rate of 5% split 100,000 tests into 100 batches and concentrated small p-values in ten of them. Pooled BH selected 2,628 IDs. Combining the local selections introduced 101 IDs and missed 113 relative to the pooled result. These are disagreements with the pooled calculation. The fixture does not estimate a scientific error rate.

Workers can prepare an exact smaller input for the parent. For disjoint batches of valid p-values, return the total number tested and each hypothesis ID and raw p-value at or below the target rate. Sum the batch sizes, sort the returned rows together, and apply BH using the original total as the denominator. Every BH rank threshold is at or below the target rate, so discarding larger values preserves the rejection set. The replay forwarded 7,367 rows and recovered the identical set of IDs. Use this projection for rejection decisions at the specified rate. It does not preserve every adjusted p-value. The replay measured rows and decisions only.

A live worker check used one synthetic batch of 12 hypotheses numbered H1 through H12. Raw p-values in millionths were 50001, 15, 800000, 49000, 50000, 50002, 750001, 35000, 300000, 1, 999999 and 75000 in that order. Asked for the batch size and every candidate as an ID, raw value and original line number, Groq's `openai/gpt-oss-120b` used `read_file` and returned valid JSON. A local filter reproduced all five triples exactly, including H5 at the threshold and excluding H1 one unit above it. The completed receipt recorded two requests, 868 input tokens and 441 output tokens. This single small batch tests extraction fidelity. Use a local filter for machine-readable batches when available. Host token savings and worker accuracy on larger batches remain unmeasured.

Run the [pooled BH replay](bench/survey-pooled-fdr.py) with `python bench/survey-pooled-fdr.py` from the checkout to reproduce the comparison. [R statistics documentation for multiple-comparison adjustments](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/p.adjust.html)

### Selecting a classifier across evaluation batches

Two models scored the same 2,000 synthetic examples in two disjoint, equally sized batches. The intended metric was binary macro-F1 over all examples with both classes included. To combine confusion matrices across disjoint evaluation folds, align class labels and add corresponding cells for each model. The four cells below are sufficient to reproduce the comparison.

| Batch | Model | True negatives | False positives | False negatives | True positives |
|---|---|---:|---:|---:|---:|
| 1 | A | 900 | 0 | 100 | 0 |
| 2 | A | 0 | 100 | 0 | 900 |
| 1 | B | 700 | 200 | 0 | 100 |
| 2 | B | 100 | 0 | 200 | 700 |

Averaging the two batch scores selected B (11/16 versus A's 9/19). Weighting by batch size gives exactly the same result here. Pooling counts by model first selected A (0.90 versus B's 0.80). To reproduce the pooled result, sum each column across batches, calculate each class's F1 as twice its correct predictions divided by its actual count plus its predicted count, and average across classes. A separate check expanded the cells into actual/predicted pairs and reproduced both pooled scores.

In one live trial, Groq's `openai/gpt-oss-120b` read the four count rows and gave both winners and all four scores correctly to four decimal places or better. Its answer identified the correct input rows, which were checked directly. The receipt contained no structured `sourceLines`. Replaying the same adjacent Unicode-escaped terminal ranges against the release worker at `c58bf47` with a mocked provider recovered all four count rows. The same offline replay through the project-registered checkout returned no rows for those escaped ranges. Both checkouts returned row 2 for a plain `<terminal>:2` control. The open host returned `Unknown resource` for the startup fingerprint, so its exact loaded build could not be confirmed. The registered parser reproduces the live symptom. The trial used two requests, 819 input tokens and 2,047 output tokens. Use a local calculation when the counts are already available. This trial measured neither host savings nor performance across other datasets.

### Can a held-out activity window come from a training participant?

For an evaluation of performance on new people, compare participant IDs across the train and test manifests. Reyes-Ortiz et al. recorded activities from 30 volunteers and divided the volunteers between training and testing. Their sensor windows use 50% overlap. [UCI dataset and split protocol](https://doi.org/10.24432/C54S4K)

| Split | Training windows | Test windows | Participants on both sides | Test windows from a training participant |
|---|---:|---:|---:|---:|
| Published participant split | 7,352 | 2,947 | 0 | 0 |
| Random window split with the same sizes | 7,352 | 2,947 | 30 | 2,947 |

The published training manifest contained 21 participants and the test manifest contained nine. To reproduce the comparison, read the integers from `train/subject_train.txt` and `test/subject_test.txt` in the inner UCI HAR Dataset archive. Concatenate training then test in file order. For the second split, select test indices with Python's `random.Random(42).sample(range(10299), 2947)` and assign the remainder to training. Intersect the unique participant IDs and count test rows whose participant belongs to the training set. SHA-256 of the original subject files starts with `66e1e2fbe9b396fa` (train) and `63b8c577f4a85431` (test).

A worker reviewing only one manifest can report its participant count, but two counts alone cannot establish overlap. Compute the intersection locally before sharing a summary. Participant overlap alone leaves open whether windows share readings.

A second [sensor-window replay](bench/survey-har-overlap.py) compares all 64 consecutive readings on all three total-acceleration axes as printed in the archive. It counts a test window once if its first half matches a training window's last half or its last half matches a training window's first half for the same participant. In the random split, 1,919 test windows matched on the first half, 1,936 on the last half and 1,255 on both, giving **2,600 of 2,947** with at least one match. The published split had zero same-participant matches. Run `python bench/survey-har-overlap.py UCI_DOWNLOAD.zip` on the outer UCI archive. This checks repeated recorded values at the published half-window alignment. It does not establish sample timestamps, arbitrary-offset overlap or the effect on prediction accuracy.

A free worker received five public summary lines, including an explicit statement that accuracy was unmeasured. Groq's `openai/gpt-oss-120b` cited the four count lines correctly and calculated 1,345 test windows matching on exactly one half, 2,600 on either and 347 on neither. Its answer went on to characterize overall performance without predictions or labels. The parent marked the answer incorrect for that inference. The worker used two requests, 785 input tokens and 1,014 output tokens. When reviewing a split, check numerical agreement and performance claims separately.

#### How many activities can a shared-window lookup identify?

The optional `--label-lookup` replay indexes both ends of the training windows by participant and exact three-axis readings. For each test window it predicts only if all matching training labels agree. The held-out label enters only when scoring the prediction. On the seed-42 random split, the lookup correctly classified **2,600 of 2,600 answered windows**, with 347 unmatched windows and zero conflicting labels. Coverage was 2,600/2,947 (88.2%). On the published participant split it abstained on all 2,947 windows. Accuracy among answered windows is therefore undefined for that split. The comparison measures how many answers an exact lookup can obtain from reused readings in this dataset. It does not quantify how the split changes the accuracy of a trained activity classifier.

#### Does the overlapping split give a trained classifier a higher score?

For one fixed classifier, the observed score was lower on the random-window split. Run the [sensor-window replay](bench/survey-har-overlap.py) with `--centroid`. For each split it computes the arithmetic mean of the 561 published features for each training activity and assigns each test window to the closest mean by Euclidean distance. It uses the published feature values directly, with no tuning, participant identifiers or window lookup.

| Training and test split | Correct on its own test set | Correct on windows held out by both splits |
|---|---:|---:|
| Published | 2,491/2,947 (84.53%) | 741/877 |
| Random windows, seed 42 | 2,426/2,947 (82.32%) | 741/877 |

On the 877 shared test windows, each fit correctly classified 12 windows that the other fit missed. The overall scores use different test populations. The shared-row comparison holds the examples fixed while the training windows and represented participants still differ. Neither comparison isolates a causal effect of sensor-window overlap. When delegating interpretation, supply the test denominators and paired counts alongside the overlap measurement.

Grouping those same 877 scored windows by the nine held-out participants changes the comparison. The published fit had higher accuracy for three people, the random-window fit for five, and they tied for one. Each participant contributed 78 to 121 shared windows. Averaging the nine within-person accuracy differences with equal weight gave **-0.1508 percentage points** (published minus random), while weighting each window equally gave zero. The `--centroid` replay prints both the participant counts and the mean difference. These describe the nine observed participants; this comparison provides no population-level uncertainty estimate.

#### Can a worker report accuracy when a lookup abstains on every example?

Two fresh Groq `openai/gpt-oss-120b` delegations interpreted the same three-line public count table. The baseline cited both rows correctly but called 0/0 accuracy 0%. The second prompt specified the zero-denominator convention. That worker correctly called the published split's accuracy undefined and supplied both random-split fractions, but printed 88.3% for 2,600/2,947 (88.2253%, rounding to 88.2%). Its row numbers were correct in the answer; the live receipt had no structured source lines. The parent marked both reports incorrect. Baseline used 763 input and 529 output tokens, guided 789 and 501, with two requests each. One run per prompt establishes these failure cases only. For reports, calculate the displayed rates locally and give the worker the verified fractions and percentages for interpretation. [Inputs, prompts and verbatim answers](bench/receipts/lookup-coverage-report.json)

The installed batch scorer can return these metrics directly to the parent. With synthetic IDs W0001 through W2947, a key of all `yes`, and `abstain` as the other allowed label, detailed scoring printed 23,722 bytes when every row abstained. `--score-selective-summary` printed 113 bytes. With the first 2,600 rows correct and 347 abstaining, the corresponding outputs were 2,941 and 132 bytes. Counts are for the CLI's UTF-8 JSON stdout including its trailing newline. Both modes validated all 2,947 IDs, reported the same metrics and exited 2 for incomplete coverage. Use the detailed mode when the next step needs specific IDs. This comparison measures local output bytes; it includes no model calls or billing estimate.

### Screening abstracts when the evidence is insufficient

One worker screened six synthetic astronomy abstracts for a review requiring actual galaxy observations in at least two measured bands. The prewritten key contained two inclusions, two exclusions and two cases where the abstract lacked a required fact. The worker received the eligibility rule and abstracts. The parent retained the key. Groq's `openai/gpt-oss-120b` read the supplied records and returned six valid JSON pairs matching the key, including both cases requiring full-text review. The ordinary strict JSON scorer gave 6/6. The selective scorer correctly rejected this key because two reference answers used the configured abstention label. [Eligibility prompt, abstracts, key and exact reply](bench/receipts/abstract-screening-triage.json)

The trial used two requests, 916 input tokens and 561 output tokens. Here the question was which screening action the available text justified. An escalation to full text was a correct action on two cases. Final eligibility for those two papers remained unknown. A single synthetic batch gives no estimate of screening accuracy on real publications or of host savings.

#### Can an early abstract excerpt establish the screening decision?

Two fresh Groq workers on the same model screened parent-written paraphrases of two public abstracts. The shorter passages omitted the SDSS paper's later statement about measurements in four additional bands and the ASTRID paper's explicit description of its simulation. Both short passages warranted review under a rule requiring affirmative evidence. The worker deferred the SDSS case but excluded ASTRID prematurely (1/2). With those details restored, the second worker included SDSS and excluded ASTRID (2/2). The first exclusion happened to agree with the final classification, but the short input had established only that the catalog contained predictions calibrated against observations. It had not established how its galaxies were generated. [SDSS commissioning paper](https://arxiv.org/abs/astro-ph/0012085) and [ASTRID catalog paper](https://arxiv.org/abs/2605.13843).

Both runs used `read_file` and two requests. Short passages used 976 input and 583 output tokens; extended passages used 1,167 and 445. The [paired passages, keys and replies](bench/receipts/abstract-screening-triage.json) are under `passageTrial`. This deliberately selected pair tests evidence sufficiency on paraphrases. It does not estimate screening accuracy for complete abstracts.

### Can shortened paper titles identify worker screening records?

In the public QASPER v0.3 test corpus, all 416 paper IDs had distinct full normalized titles. Shortening the normalized title to 24 characters produced 414 keys. Four papers were ambiguous across two pairs. For example, `1808.07231` and `2004.04498` both began with `reducing gender bias in ` (including the trailing space). A one-record-per-key map would silently discard two papers. At 16 characters the same map would discard five papers across four collision groups. Twenty-eight characters was the shortest uniform prefix with no collisions in this corpus; a new corpus can require a different length or contain identical full titles.

Run the [QASPER replay](bench/survey-qasper.py) with the pinned test archive and `--title-prefix 24` to see both colliding groups and their original IDs. The replay normalizes Unicode with NFKC, case-folds, joins Unicode word runs with single spaces, and then truncates by code point. Retain the originating paper ID in the worker task and returned decision even when the display shows an abbreviated title. Different corpus IDs establish distinct records; deciding whether records describe the same underlying study needs separate evidence.

## How accurate were the answers across unequal screening batches?

An offline synthetic screening replay used the shipped `--score-selective-summary` command on two disjoint batches and again on their union. All 10,000 reference labels were yes. The first batch answered all 100 rows correctly. The second answered 900 of 9,900 rows incorrectly and abstained on 9,000. Giving each batch equal weight yields 54.55% mean coverage and 50% mean accuracy among answered rows. For a reviewer asking about all screened records, the pooled run gives **10% coverage** (1,000/10,000) and **10% accuracy among answered rows** (100/1,000).

For a parallel screening job, the parent can reconstruct both population metrics from the three integer counts in each summary once it verifies that the batches cover distinct source IDs. Repeated IDs across retries require reconciliation first. This replay measures aggregation behavior on constructed labels.

## How many log rows contain either of two markers?

A synthetic terminal capture contained 120 numbered rows. Reproduce it with the JavaScript expression below. An independent scan of the original rows found ALPHA on 11 lines, BETA on 8, both on line 1, and either on 18 distinct lines. Summing the two individual search counts gives 19 because line 1 is counted twice.

```js
Array.from({length: 120}, (_, i) =>
  (i + 1) + ' ' + (i % 11 === 0 ? 'ALPHA ' : '') +
  (i % 17 === 0 ? 'BETA ' : '') + 'end'
).join('\n')
```

The task asked for counts for ALPHA, BETA, both, and either, plus citations for overlap. Gemini 3.5 Flash Lite on `gemini-lite` returned **10 ALPHA only, 7 BETA only, 1 both, 18 either** and cited `terminal:1`, which reads `1 ALPHA BETA end`. The partition and union were correct. The worker omitted the requested inclusive marker counts, so it received an incorrect review for the full task. Its six requests reported 6,346 input and 518 output tokens. An earlier pinned Groq GPT-OSS 120B attempt ended with HTTP 400 after overview and returned no answer. Its partial usage was 427 input and 87 output tokens. This trial had one completed answer and no matched cost baseline.

After `search_text` gained `secondText`, a fresh delegation through the release checkout's MCP server used the same 120 rows. The prompt explicitly named the tool and both arguments and requested four integers in order (ALPHA inclusive, BETA inclusive, both, either). Gemini 3.5 Flash Lite on `gemini-lite` returned `[11, 8, 1, 18]`. Its full receipt recorded one `search_text` call scanning 120 rows, with `matchingLines: 11`, `secondMatchingLines: 8`, `bothMatchingLines: 1` and `eitherMatchingLines: 18`. An independent scan verified all four numbers and the parent recorded an accepted review. The worker used two provider requests, 1,543 input tokens and 38 output tokens in 7.1 seconds. This checks a guided tool call. The earlier prompt also requested citations and used a different tool schema, so the two runs do not isolate the effect on cost or model accuracy.

Would the same model choose the combined search without being told which tool to call? Three fresh delegations asked: “How many rows contain ALPHA, BETA, both, and either? Include shared rows in each individual marker count. Return only a JSON array of four integers in that order.” Each capture used the 120-row generator above with the following predicates on zero-based `i`.

| Placement | ALPHA predicate | BETA predicate | Verified receipt (ALPHA, BETA, both, either) | Input / output tokens |
| --- | --- | --- | --- | --- |
| Partial overlap | `i % 11 === 0` | `i % 17 === 0` | 11, 8, 1, 18 | 1,543 / 60 |
| Disjoint | `i % 10 === 0` | `i % 10 === 3` | 12, 12, 0, 24 | 1,552 / 52 |
| BETA contained in ALPHA | `i % 4 === 0` | `i % 12 === 0` | 30, 10, 10, 30 | 1,558 / 58 |

Gemini 3.5 Flash Lite chose the combined search in **3/3** runs. Each receipt contained one tool call scanning all 120 rows, and each row count matched an independent scan. **0/3** final messages parsed as the requested JSON array. All included a Markdown fence, and the partial-overlap answer repeated the array on an extra line prefixed with `equation:`. Each run used two provider requests. For a machine-readable downstream result, the parent can construct the array from the four verified receipt fields. This single-route trial used one run per fixture.

On the pinned Blue Gene/L archive, 708 of 4,747,963 rows contained lowercase `memory` and 427,963 contained lowercase `error`. The two markers shared 141 rows, beginning at BGL.log line 190,377. Adding the separate counts gives 428,671. Counting distinct matching rows gives **428,530**, independently reproduced by streaming the archive through ripgrep with both fixed strings. Reproduce the counts with `python bench/survey-loghub-levels.py BGL.zip --bgl-full --marker-overlap memory error`. These are literal matches anywhere on the raw row, including headers and messages. Interpreting them as severity or incident counts would require additional evidence.

For large captures with known literals, count the union directly in one local pass. With ripgrep, `rg --no-heading -F -c -e ALPHA -e BETA capture.log` counts matching lines once. Compute separate marker counts only if the question asks for them. For multiple files, preserve the per-file scope when combining counts.

# Pilot measurements · 20 November 2026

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

```powershell
./scripts/Benchmark-Claude.ps1 -Arm native -Claude <claude.exe> -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory>
./scripts/Benchmark-Claude.ps1 -Arm free -Claude <claude.exe> -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory>
```

For the build-log case, add `-Case build-log` to both commands. Score one point each for identifying the failed asset-manifest stage (line 8), the missing `assets/icons/pause.svg` (line 7) and the skipped package-web stage (line 10). The earlier cache failure recovered on line 4. The published pilot above uses the default `units` case.

To compare saved runs offline, pass their transcript paths to `node scripts/Summarize-Benchmark.mjs`. The JSON report lists each host result in order with its answer, reported token fields, duration and preceding tool calls. Compare the first substantive answers across arms and account separately for later acknowledgements. Missing usage fields appear as null. Worker tool calls include their matched receipts, served model and per-attempt token counts when present. Compact receipts leave attempt details null. When inspecting repeated waits, count a completed delegation and turn only once.

Allow the anonymous quota to reset between repeated free runs. Check each stream for the tool invocation and check the child result against the source before scoring. The runtime logs worker tokens separately. The [pilot receipt](pilot.json) includes per-request gateway counts and the measurement windows so the totals can be recomputed.

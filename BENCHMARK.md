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

Including worker attempts, the Sidekick arm used **50,118 reported tokens** against **169,836** for the native arm, a 70.5% reduction. Groq used 440 tokens before its follow-up request was rejected. NVIDIA used 1,587 tokens to finish the task. The DeepSeek and Cohere attempts recorded zero tokens. The [build-log receipt](build-log-pilot.json) includes both final answers, host usage, tool calls and usage by worker route. These totals sum the counts reported by each provider, whose tokenizers can differ. All four build-log final events explicitly reported zero cache-creation and zero cache-read input tokens. Adding those host fields leaves both the native-subagent and separate direct-read comparisons unchanged. The receipt records what the gateway reported. Its upstream cache behavior was unobserved.

The same four Claude Code result events also contain a per-model usage breakdown. In the native-child run, `modelUsage["auto:claude-free"]` reports 173,060 input and 1,161 output tokens (174,221 total), 4,385 above the final `usage` total. The two fields agree in the other three runs (48,091, 48,067 and 48,182 host tokens). Using the per-model field throughout gives a 71.2% reduction for the pilot pair, calculated as 1 − 50,118 / 174,221. The published 70.5% uses the final `usage` field throughout. Both calculations include the same 2,027 worker tokens.

To repeat both comparisons with the original local transcripts, pass the two JSONL files to `node bin/free-sidekick.mjs usage compare BASELINE.jsonl MINIONS.jsonl`. Select the November 20 sessions by start time in the table below.

| Baseline session (UTC) | Paired Minions session (UTC) | Combined tokens, baseline minus Minions | Reported percentage |
|---|---|---:|---:|
| 18:32:06 native subagent | 18:31:34 | 119,718 | +70.49% |
| 18:49:03 direct read | 18:49:29 | -1,213 | -2.52% |

The transcripts include detailed worker attempts, so these commands need no separate worker history file. Both return `initialUserTextMatch: null` because the streams omit the opening user prompt. Task identity comes from the benchmark setup. From the checkout or extracted npm package, run `node bin/free-sidekick.mjs demo --build-log-pilot` to replay both saved comparisons offline. Add `--json` for the direct-read totals and answers under `directReadComparison` and the token increase under `directReadDelta`.

### How much tool output reached the parent in the build-log and retry-delay pilots?

In the build-log comparison with a native subagent, delegating to Minions reduced total parent-visible tool output by 436 bytes. The largest individual reply grew by 1,065 bytes. In the separate direct-read comparison on that same log, the single Minions reply exceeded the direct read by 928 bytes. On the retry-delay diagnosis, the Minions reply was 1,703 bytes. The two direct file reads together returned 357 bytes.

| Task and approach | Run start (UTC, November 20) | Total parent tool-result text (UTF-8 bytes) | Largest parent tool result (UTF-8 bytes) |
|---|---|---:|---:|
| Build log, Minions paired with native | 18:31:34 | 2,139 | 2,139 |
| Build log, native subagent | 18:32:06 | 2,575 | 1,074 |
| Build log, direct read | 18:49:03 | 523 | 523 |
| Build log, Minions paired with direct | 18:49:29 | 1,451 | 1,451 |
| Retry delay, Minions | 18:52:50 | 1,703 | 1,703 |
| Retry delay, direct read | 18:53:51 | 357 | 234 |
| Retry delay, native subagent | 18:54:10 | 1,534 | 1,074 |

The native retry-delay acknowledgement contributed zero additional tool-result bytes. These measurements cover tool-result text visible to the parent. A claim about peak context usage would also require the messages retained at each model call. A claim about answer quality requires grading the answer against the fixture.

With the original local transcripts available, run this Python block from the checkout, supplying the benchmark transcript directory as the first argument. The saved pilot receipts contain the answers and usage. Rebuilding the byte counts requires the transcripts.

```python
import json, subprocess, sys
from pathlib import Path

root = Path(sys.argv[1])
for stamp in ('183134','183206','184903','184929','185250','185351','185410'):
    path, = root.glob(f'20261120T{stamp}Z-*/sidekick-controlled-*.jsonl')
    report, = json.loads(subprocess.check_output(['node','scripts/Summarize-Benchmark.mjs',path]))
    traffic = [turn['parentToolTraffic'] for turn in report['results']]
    total = sum(turn['resultTextBytes'] for turn in traffic)
    peak = max(turn['maxResultTextBytes'] for turn in traffic)
    print(stamp, total, peak)
```

## Other live checks

### UTF-8 quota repair

With `-Case utf8-limit -Arm free-guided`, the Codex benchmark supplied the current parent skill in the prompt. The parent first delegated a file listing, then asked workers to split a one-line repair into changes across two files. The receipts included a call to an undefined helper and a whitespace-only change. The run was stopped after repeated delegations without a final parent answer. This case exposed a failure to preserve the requested edit scope even with the guidance available.

The numbered inline arm returned the correct replacement on line 4 of `quota.cjs` in 12,996 host tokens and zero tool calls. On a temporary copy, the replacement correctly accepted one-, two- and four-byte inputs at their exact byte limits, rejected them one byte below, and preserved the exported code-point count. The benchmark runner now saves partial traces and defaults to a 120-second cutoff configurable with `-TimeoutSeconds`.

The interrupted guided run returned compact receipts for five worker turns. Matching those turns against the fixture's worker history recovered 10,524 input and 2,175 output tokens. One turn had incomplete attempt details and three calls lacked a recognized receipt. Parent usage is unknown. To perform this audit on a saved trace, use `node scripts/Summarize-Benchmark.mjs --allow-partial --worker-history <observations.ndjson> <trace.jsonl>`. An unfinished turn receives status `incomplete` and null parent token counts.

### Codex edit comparison

Two fresh read-only Codex sessions received the same synthetic retry fixture through the local FreeLLMAPI parent profile. The Sidekick session reported 111,078 parent input plus output tokens and 20,112 additional worker tokens. The parent first asked a worker to return file contents while requesting an edit. Groq Qwen proposed adding the contents as a comment. The parent then specified the timer repair, and NVIDIA Laguna returned the correct change on line 4. These totals include both delegations and failed routes.

The initial direct-read prompt produced a native `spawn_agent` and `wait`. That session reported 200,820 host tokens and returned the same correct change. Both final proposals passed the timer and conversion-helper checks on temporary copies. The native trace does not itemize child tokens separately. The gateway selected the underlying parent model, and the transcript identifies the configured profile only. [Codex receipts](codex-retry-edit-pilot.json)

A second direct run disabled both native and MCP delegation. It started a turn but had produced no completed shell call or final result when stopped after three minutes. Direct-read token use remains unknown. To reproduce either configuration, run `./scripts/Benchmark-Codex.ps1 -RouterScript <ClaudeRouter.ps1> -LogDirectory <results-directory> -Arm free` or use `-Arm direct` for the second configuration.

The direct run's stderr later showed repeated shell calls rejected by policy. Two parent-only baselines supplied the complete files in the prompt and recorded zero tool calls. With plain source (`-Arm inline`), Codex returned the correct replacement text but cited line 3, which fails the original-line check. With each source line numbered (`-Arm inline-numbered`), its full edit matched the verified line-4 proposal exactly. The runs used 13,042 and 13,026 host tokens respectively. One development run with truncated JSON input was excluded. Each reported configuration ran once. These inline results measure the case where the caller can supply both small files up front.

### Can the host recover a misplaced edit without another worker call?

The saved Codex inline answer names line 3 of `retry.cjs`. Its original text occurs exactly once, on line 4 of the supplied fixture. Correcting only the line number gives the same structured edit as the independently recorded inline-numbered answer. Applied to a temporary copy, the corrected edit passes 25 milliseconds to the scheduler and leaves the conversion helper returning 25,000 microseconds. This is an offline recovery of a saved proposal. The original inline answer still fails its line-number check.

To reproduce, run the following from the package root. For a current project, first confirm the target file and revision; multiple matching lines require additional context to identify the intended edit.

```sh
node - <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const runs = require('./codex-retry-edit-pilot.json');
const proposal = arm => JSON.parse(runs.find(r => r.run.startsWith('retry-edit-'+arm+'-') &&
  (arm !== 'inline' || !r.run.startsWith('retry-edit-inline-numbered-'))).results[0].answer);
const edit = proposal('inline');
assert.equal(edit.file, 'retry.cjs');
const lines = fs.readFileSync('demo/retry.cjs','utf8').split(/\r?\n/);
assert.notEqual(lines[edit.line-1],edit.before);
const locations = lines.flatMap((text,i) => text === edit.before ? [i+1] : []);
assert.deepEqual(locations,[4]);
const corrected = {...edit,line:locations[0]};
assert.deepEqual(corrected,proposal('inline-numbered'));
lines[corrected.line-1] = corrected.after;
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'minions-timer-replay-'));
try {
  fs.copyFileSync('demo/units.cjs',path.join(dir,'units.cjs'));
  fs.writeFileSync(path.join(dir,'retry.cjs'),lines.join('\n'));
  const timer = require(path.join(dir,'retry.cjs'));
  const units = require(path.join(dir,'units.cjs'));
  const observed = [];
  timer.scheduleRetry(() => {},25,(_,ms) => observed.push(ms));
  assert.deepEqual(observed,[25]);
  assert.equal(units.delayMicroseconds(25),25000);
  console.log(edit.line,corrected.line,observed[0],units.delayMicroseconds(25));
} finally {
  for (const name of ['retry.cjs','units.cjs']) fs.rmSync(path.join(dir,name),{force:true});
  fs.rmdirSync(dir);
}
JS
```

### When can the original line text verify the wrong edit location?

Across 27 pinned pip wheels, we simulated a proposal that preserved the full original line, including indentation, but cited the preceding line in the same file. We tested every nonblank line after line 1 in `pip/*.py` members. Each release contributed its own occurrences, including shared source between releases. There were 3,444,274 simulated proposals.

| Result | Line occurrences |
| --- | ---: |
| The preceding line already had identical text, so the incorrect citation passed a text check | 3,437 |
| The citation failed the text check and the intended line was unique in the file | 2,446,815 |
| The text repeated, but supplying the actual preceding line identified a unique ordered pair | 368,699 |
| The text and its preceding line still matched multiple positions | 625,323 |

In pip 20.0, lines 394 and 395 of `pip/_internal/network/session.py` both contain the indented argument `origin_host,`. Comparing the proposed original text with line 394 would accept the wrong coordinate for an edit intended for line 395. When position matters, verify which argument or statement the task addresses. The preceding-line result assumes the reviewer has that extra evidence from the intended location. These are simulated coordinate shifts; the counts do not estimate how often a worker makes this mistake.

```sh
python - "$WHEEL_DIR" <<'PY'
import hashlib, sys, zipfile
from collections import Counter
from pathlib import Path

wheels = sorted(Path(sys.argv[1]).glob("pip-*.whl"))
digest = lambda data: hashlib.sha256(data).hexdigest()
manifest = "".join(f"{p.name} {digest(p.read_bytes())}\n" for p in wheels)
assert digest(manifest.encode()) == "717287d71e0be2ac6f31fbd966d6cd889185fc801c5fac2c7f904e5e7ce9009f"
totals = Counter()
cache = {}
example = None
for path in wheels:
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if not (name.startswith("pip/") and name.endswith(".py")):
                continue
            data = archive.read(name)
            key = digest(data)
            if key not in cache:
                lines = data.replace(b"\r\n", b"\n").split(b"\n")
                counts = Counter(lines)
                pairs = Counter(zip(lines, lines[1:]))
                result = Counter()
                for i in range(1, len(lines)):
                    line = lines[i]
                    if not line.strip():
                        continue
                    prev = lines[i-1]
                    if prev == line:
                        result["wrong_line_matches"] += 1
                        if example is None:
                            example = (path.name, name, i+1, line[:80])
                    elif counts[line] == 1:
                        result["unique_line"] += 1
                    elif pairs[prev,line] == 1:
                        result["unique_with_previous"] += 1
                    else:
                        result["still_ambiguous"] += 1
                cache[key] = result
            totals.update(cache[key])
print(sum(totals.values()), dict(sorted(totals.items())))
print(example)
PY
```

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

Both answers located the missing SVG on line 7 and the skipped packaging stage on line 10. Both labeled line 7 as the first unrecovered failure. The stage-exit point in this table credits a correct mention anywhere in the answer: the direct answer identified the line 8 exit in its summary, and the delegated answer omitted it. A rubric requiring line 8 under the first-failure heading would score both 2/3. The two final answers are preserved in the [pilot receipt](build-log-pilot.json) under `directReadComparison`. The worker quoted line 10 with the timestamp 09:41:10, while the fixture reads 09:41:08. The parent relayed that error. Direct reading used 115 fewer host tokens and 1,213 fewer reported tokens overall in this pair. The earlier native-child comparison measures a different delegation decision.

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

### When all three approaches answered correctly, which used less time and fewer tokens?

The saved request-trace comparison has 18 matched fixture/repeat groups across 54 Claude Code sessions. All three approaches passed the strict answer and citation checks in 15 groups. Within each of those groups, keep an approach if no other correct approach uses both at most as many combined tokens and at most as much elapsed time, with at least one strict improvement. Several approaches can qualify in the same group.

| Fixture | Groups with three strict passes | Direct inspection qualifies | Host chooses tools qualifies | Explicit delegation qualifies |
| --- | ---: | ---: | ---: | ---: |
| Small | 5 | 3 | 4 | 0 |
| Large | 6 | 0 | 6 | 0 |
| Late evidence | 4 | 0 | 4 | 0 |

The baseline matters. On the third large-fixture repeat, explicit delegation used 115,381 tokens in 10.922 seconds. Direct inspection used 147,249 in 7.256 seconds. Comparing just those two suggests a tradeoff. The host choosing its own tools answered correctly using 68,278 tokens in 3.064 seconds. On these known-ID lookups, every forced delegation had a correct alternative that used fewer tokens and less time. The table conditions on all three answers passing and excludes three groups with a strict grading failure. It measures these saved sessions, including host cache tokens and reported worker usage.

Run from the checkout root:

```python
import json
from collections import defaultdict
from pathlib import Path

receipt = json.loads(Path("bench/receipts/matched-direct-vs-minions-2026-11-29.json").read_bytes())
groups = defaultdict(dict)
for run in receipt["runs"]:
    worker = run["worker"]
    assert worker["incompleteUsageTurns"] == 0 and worker["turns"] == run["workerCalls"]
    key = (run["size"], run["repeat"])
    assert run["arm"] not in groups[key]
    groups[key][run["arm"]] = (
        run["strict"]["passed"],
        run["tokens"]["total"] + worker["inputTokens"] + worker["outputTokens"],
        run["durationMs"],
    )

def dominates(a, b):
    return a != b and all(x <= y for x, y in zip(a, b))

arms = ["direct", "neutral", "explicit"]
assert len(groups) == 18 and all(set(group) == set(arms) for group in groups.values())
for size in ("small", "large", "late"):
    kept = 0
    frontier = dict.fromkeys(arms, 0)
    for (fixture, repeat), group in sorted(groups.items()):
        if fixture != size or not all(passed for passed, _, _ in group.values()):
            continue
        kept += 1
        for arm, (_, tokens, ms) in group.items():
            if not any(dominates(value[1:], (tokens, ms)) for value in group.values()):
                frontier[arm] += 1
    print(size, kept, frontier)
```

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

### Equal-quality comparisons by repeat

Pair each explicit delegation with the same fixture and repeat in the comparison arm. Include a pair only when **both** answers pass the strict answer and citation rubric. A win means the explicit run used fewer host tokens including cache traffic. All runs, including quality failures, remain in the table above and in the receipts.

| Fixture | Wins vs direct / qualifying pairs | Wins vs installed parent using search / qualifying pairs |
|---|---:|---:|
| Small | 0/5 | 1/5 |
| Large, evidence first | 3/6 | 0/6 |
| Large, evidence last | 4/5 | 0/5 |

In the five qualifying late-evidence pairs against direct inspection, the direct parent used 734,285 host tokens in total and delegation used 658,820 (10.3% fewer). The direct parent read and then searched. For the five qualifying pairs against a single targeted search, search used 337,012 tokens and delegation used 571,098. The excluded repeat can differ between comparisons. In the small fixture the one search-arm loss also included a parent Read. No passing single-Grep run lost to its paired delegation. Some later sessions ran after an edit to the body of the project skill. The receipts show no explicit Skill tool invocation; this study does not isolate that edit.

### Reproduce and receipts

```sh
node bench/matched-direct-vs-minions.mjs run --out DIR --sizes small,large,late --repeats 6
node bench/matched-direct-vs-minions.mjs report --out DIR --receipts receipts.json
```

The runner uses `bench/fixtures/padded-trace.mjs` for the fixtures, `scripts/Summarize-Benchmark.mjs` for token and traffic accounting, and the request-trace scorer. It needs a signed-in Claude Code, the `claude-sonnet-5-5` model and a configured free worker, and it writes its transcripts to `DIR`. Compact receipts for all 54 runs are in [`bench/receipts/matched-direct-vs-minions-2026-11-29.json`](bench/receipts/matched-direct-vs-minions-2026-11-29.json). They hold the fixture hashes, the prompts and allowed tools, each run's token, turn, duration, cost-estimate, tool-call, worker and scoring fields, and no transcripts, local paths or file contents. Compared with local search, these runs agree in direction with the single pairs earlier in this document, where delegation added host tokens: +135% on the 480-line log, +34% against native search on the 5,000-line log, and +210 tokens on Claude Code's 100-line lookup.

## Choosing a worker for flight data-quality reviews

On 4,474 February-December tickets from the 2013 NYC flights export, one airport order learned from January sent 33 assignments and used 54,056 tokens including instructions. Choosing an order for each destination saved 65 key lookups, but sent 61 assignments and used 55,794 tokens. Both found the same 229 destination-days on which every scheduled flight lacked a recorded arrival delay. These totals measure serialized requests, task instructions and evidence replies with o200k_base. They exclude API envelopes, caching, reasoning and billing.

To reproduce, save the [pinned flights CSV](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv). From a scratch directory with Node and Python 3, install the study tokenizer with `npm install --no-save js-tiktoken@1.0.21`. In that directory, run `python <checkout>/bench/replay-flight-dispatch.py <path-to-flights.csv>`. The script checks the CSV hash and verifies every month's remaining gaps against the complete airport tables.

Add `--max-exchange-tokens 4096` to count assignments above a single-exchange budget. Six of 33 global-order assignments and five of 61 destination-specific assignments exceed 4,096 tokens including their replies. The largest global assignment is Newark in June: 598 tickets, 3,516 input tokens and 2,691 reply tokens (6,207 total). The destination-specific peak is also Newark in June at 5,742. At a 6,000-token allowance every destination-specific assignment fits while the global schedule needs at least one split. The replay knows the exact evidence replies after the fact; live dispatch requires an output allowance before the worker answers.

To split work before seeing replies, add `--max-tickets 384` alongside `--max-exchange-tokens 4096`. Across the held-out months this brought both schedules below the 4,096-token exchange budget. The global schedule grew from 33 to 39 assignments and from 54,056 to 54,512 total tokens; its largest exchange fell to 4,092. Destination-specific routing grew from 61 to 66 assignments and from 55,794 to 56,174 tokens, with a peak of 4,085. A cap of 400 yielded the same assignment counts and total tokens but exceeded the budget five and four times respectively. The 384-ticket result is empirical for these serialized packets. Live replies may use more tokens.

### Can airport workers send only their busiest departure hours?

Suppose each airport worker reads its own schedule and the parent needs every busiest scheduled departure hour across New York for each day. On the pinned 336,776-flight export above, collecting **all tied local winners** gave the parent a candidate list containing every citywide winner on 335 of 365 days. Two days lost part of a citywide tie. On 28 days the list missed every citywide winner. Even complete candidate coverage leaves the parent needing pooled counts to rank the candidates.

On February 24 the local peaks were 15:00 at Newark, 08:00 at JFK and 11:00 at LaGuardia. Across the city, 16:00 won outright with 71 scheduled departures. A worker can instead return 24 ordered counts, including zeroes. The parent adds the three replies by hour and keeps every tied maximum. That recovered the full winner set on all 365 days using 72 counts per day. This measures the information needed for the answer. Runtime, model accuracy and token usage require separate measurements.

Replay with Python 3.10+ and the pinned CSV as the first argument. Each input row counts once, including a scheduled flight with a missing actual departure time.

```python
from collections import Counter, defaultdict
import csv, hashlib, json, sys
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
counts = defaultdict(lambda: defaultdict(Counter))
with path.open(encoding="utf-8", newline="") as source:
    for row in csv.DictReader(source):
        date = tuple(int(row[k]) for k in ("year", "month", "day"))
        counts[date][row["origin"]][int(row["hour"])] += 1

def leaders(histogram):
    return {h for h, n in histogram.items() if n == max(histogram.values())}

absent = partial = complete = 0
for date, airports in sorted(counts.items()):
    assert set(airports) == {"EWR", "JFK", "LGA"}
    pooled = sum(airports.values(), Counter())
    winners = leaders(pooled)
    # Each reply has counts for local scheduled hours 0 through 23 in order.
    replies = [json.dumps([hist[h] for h in range(24)]) for hist in airports.values()]
    totals = list(map(sum, zip(*(json.loads(reply) for reply in replies), strict=True)))
    assert {h for h, n in enumerate(totals) if n == max(totals)} == winners
    assert sum(totals) == sum(pooled.values())
    candidates = set.union(*(leaders(h) for h in airports.values()))
    if winners.isdisjoint(candidates):
        if absent == 0:
            print(date, sorted(winners), max(pooled.values()),
                  {k: sorted(leaders(v)) for k, v in sorted(airports.items())})
        absent += 1
    elif winners <= candidates:
        complete += 1
    else:
        partial += 1
print(len(counts), complete, partial, absent)
```

### What does an exact airport-hour reply cost in tokens?

For the same 1,095 airport-day assignments, a worker can send one scheduled-hour value per flight, a 24-count histogram, or a JSON string of 24 three-digit counts in hour order. Each representation recovered every local histogram, so all three give the same citywide peaks and ties.

| Worker reply body | Total o200k_base tokens | Tokens per airport-day |
| --- | ---: | ---: |
| Sorted hour per flight, compact JSON array | 674,647 | 616.1 on average |
| 24 counts, compact JSON array | 53,655 | 49 |
| 24 zero-padded counts, one JSON string | 28,470 | 26 |

The fixed-width reply used **46.9% fewer body tokens** than the compact count array. Both assume the parent already knows the date, airport and hour order from the assignment. The string format also requires each count to fit three digits. A count of 1,000 requires a different encoding or a wider agreed field. These totals include one final LF per reply and exclude prompts, envelopes and model reasoning. They measure offline serialization only.

Append this block to the preceding Python replay and run it from the scratch directory with `js-tiktoken@1.0.21` installed.

```python
import subprocess

packets = []
for airports in counts.values():
    for histogram in airports.values():
        vector = [histogram[h] for h in range(24)]
        assert max(vector) < 1000
        hours = [h for h, n in enumerate(vector) for _ in range(n)]
        packed = "".join(f"{n:03d}" for n in vector)
        for payload in (hours, vector, packed):
            packets.append(json.dumps(payload, separators=(",", ":")) + "\n")
        decoded_hours, decoded_counts, digits = map(json.loads, packets[-3:])
        assert len(digits) == 72 and digits.isascii() and digits.isdigit()
        recounted = Counter(decoded_hours)
        assert [recounted[h] for h in range(24)] == decoded_counts
        assert [int(digits[i:i+3]) for i in range(0, 72, 3)] == decoded_counts

tokenize = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const totals = [0, 0, 0];
JSON.parse(fs.readFileSync(0, 'utf8')).forEach((body, i) => {
  totals[i % 3] += enc.encode(body).length;
});
console.log(totals.join(' '));
"""
subprocess.run(["node", "-e", tokenize], input=json.dumps(packets), text=True, check=True)
```

### Which hourly counts should the parent request after a partial reply?

An airport worker reports its daily flight total and an upper bound on flights in any one hour, then its 24 hourly counts fail to arrive. The parent already has complete replies from the other two airports. Can it ask for just the missing counts that could affect the citywide peak?

Holding out each airport on each of 365 dates gives 1,095 interruptions. With only the daily total, **all 24 hours remained possible winners every time**. With the actual maximum hourly count supplied as a cap, the parent needed 15,608 of 26,280 hourly counts across the follow-ups, a 40.6% reduction in requested counts. Each follow-up recovered the exact citywide winner set, including ties. No cap alone settled the answer. Across 508 interruptions, choosing only the leaders among the two available airports would have missed at least one winning hour.

| Withheld airport | Possible hour/date pairs with total alone | With total and cap | Days the two-airport leaders missed a winner |
| --- | ---: | ---: | ---: |
| EWR | 8,760 | 5,620 | 181 |
| JFK | 8,760 | 5,337 | 186 |
| LGA | 8,760 | 4,651 | 141 |

The replay treats the cap as an upper bound. It allows every nonnegative integer allocation with the stated total and cap, even one whose maximum falls below the cap. To test an hour, give it as many missing flights as permitted. It can tie or win exactly when the remaining flights fit into the other hours without any overtaking it. A larger allocation to the tested hour can only help it. The count reduction excludes request IDs and message framing, so it measures follow-up scope rather than token savings.

Append this block to the first airport-hour Python replay above.

```python
from itertools import product

def possible_hours(known, missing_total, cap):
    # Maximize this hour first. Remaining flights must fit under its final score.
    take = min(missing_total, cap)
    possible = set()
    for h, observed in enumerate(known):
        target = observed + take
        others = [value for i, value in enumerate(known) if i != h]
        if target >= max(others) and sum(min(cap, target - value) for value in others) >= missing_total - take:
            possible.add(h)
    return possible

# Exhaustively check the rule against all compatible small missing histograms.
for known in product(range(3), repeat=3):
    for cap in range(3):
        truth = defaultdict(set)
        for omitted in product(range(cap + 1), repeat=3):
            scores = [a + b for a, b in zip(known, omitted)]
            truth[sum(omitted)].update(i for i, s in enumerate(scores) if s == max(scores))
        for n, expected in truth.items():
            assert possible_hours(known, n, cap) == expected

for airport in ("EWR", "JFK", "LGA"):
    total_only = capped = certified = missed = 0
    for date, parts in counts.items():
        withheld = parts[airport]
        n = sum(withheld.values())
        cap = max(withheld.values())
        known = [sum(hist[h] for k, hist in parts.items() if k != airport) for h in range(24)]
        candidates = possible_hours(known, n, cap)
        total_only += len(possible_hours(known, n, n))
        capped += len(candidates)
        certified += len(candidates) == 1
        actual = [v + withheld[h] for h, v in enumerate(known)]
        winners = {h for h, v in enumerate(actual) if v == max(actual)}
        reply = {h: withheld[h] for h in candidates}
        resolved = {h: known[h] + count for h, count in reply.items()}
        assert leaders(resolved) == winners
        missed += any(known[h] < max(known) for h in winners)
    print(airport, total_only, capped, certified, missed)
```

### Does requesting fewer airport counts also save tokens?

The partial-reply study above eliminated 40.6% of the hourly counts. Across the same 1,095 retries, spelling out the requested hours as a JSON array actually increased total request and reply tokens. Encoding that same set as a single JSON integer saved **9,626 tokens (30.3%)** against fetching all hours. Bit 0 requests midnight, bit 23 requests 23:00, and replies contain one three-digit count per requested hour in ascending order.

| Request to the airport worker | Request tokens | Reply tokens | Exchange tokens | Exchanges cheaper than fetching all |
| --- | ---: | ---: | ---: | ---: |
| JSON string `"all"` | 3,285 | 28,470 | 31,755 | baseline |
| JSON array of hour numbers | 32,311 | 17,798 | 50,109 | 28 of 1,095 |
| JSON integer encoding the hour set | 4,331 | 17,798 | 22,129 | 1,095 of 1,095 |

Every request was decoded before constructing its reply, and every decoded reply recovered all the citywide peak hours. The comparison starts after receipt of the daily total and hourly cap. The parent and worker already share the date, airport and packet rules. These are o200k_base counts for two separately tokenized JSON bodies with final line feeds. They exclude the initial summary, protocol instructions, tool envelopes, and model reasoning. Append the following to the first and third airport replay blocks, with the same tokenizer installed.

```python
import subprocess

def body(obj):
    return json.dumps(obj, separators=(",", ":")) + "\n"

exchanges = []
for date, parts in sorted(counts.items()):
    for airport, worker in sorted(parts.items()):
        known = [sum(hist[h] for k, hist in parts.items() if k != airport) for h in range(24)]
        hours = sorted(possible_hours(known, sum(worker.values()), max(worker.values())))
        mask = sum(1 << h for h in hours)
        full = {h: known[h] + worker[h] for h in range(24)}
        row = []
        for request in ["all", hours, mask]:
            wire = body(request)
            msg = json.loads(wire)
            if msg == "all":
                requested = list(range(24))
            elif isinstance(msg, list):
                requested = msg
            else:
                requested = [h for h in range(24) if msg & (1 << h)]
            reply = body("".join(f"{worker[h]:03d}" for h in requested))
            digits = json.loads(reply)
            assert len(digits) == 3 * len(requested)
            recovered = {h: known[h] + int(digits[3*i:3*i+3]) for i, h in enumerate(requested)}
            assert leaders(recovered) == leaders(full)
            row.append([wire, reply])
        exchanges.append(row)

measure = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
const stats = Array.from({length:3}, () => ({request:0, reply:0, wins:0, ties:0}));
for (const row of rows) {
  const costs = row.map(pair => pair.map(text => enc.encode(text).length));
  const baseline = costs[0][0] + costs[0][1];
  costs.forEach(([request, reply], i) => {
    stats[i].request += request;
    stats[i].reply += reply;
    stats[i].wins += Number(request + reply < baseline);
    stats[i].ties += Number(request + reply === baseline);
  });
}
console.log(stats);
"""
subprocess.run(["node", "-e", measure], input=json.dumps(exchanges), text=True, check=True)
```

### When does sending a cap before every airport reply pay off?

A worker can send its highest hourly count as a separate JSON number before sending its histogram. If the histogram is lost but the cap survives, the parent can discard any hour whose known count plus the cap falls below the current leader. Across all 1,095 single-airport holdouts, that cap-only test requested exactly the same hours as the preceding total-plus-cap test. This equivalence was observed on this archive.

Sending all three caps every day costs 2,190 body tokens across 365 days, or six per day. If exactly one histogram is lost, the selective exchange saves more than the three caps cost in 1,093 of the 1,095 date/airport cases and breaks even in the other two. If every histogram arrives, the parent still pays the six tokens and gains nothing from the caps.

Suppose each date has the same probability of losing exactly one histogram, each of its three airports is equally likely to be the one affected, and otherwise all histograms arrive. The average gross saving per interrupted day is 9,626 / 1,095 tokens. **The expected body-token saving turns positive only above a 68.25% daily interruption probability** (exact break-even 6,570 / 9,626). Under that model, occasional lost replies favor simply requesting the whole histogram on failure. This compares proactive caps with full retries. The calculation excludes tool envelopes, initial histogram traffic common to both strategies, and outages that also lose the cap.

Append to the preceding retry exchange replay:

```python
cases = []
for date, parts in sorted(counts.items()):
    for airport, hist in sorted(parts.items()):
        cap = max(hist.values())
        known = [sum(h[t] for k, h in parts.items() if k != airport) for t in range(24)]
        hours = [t for t in range(24) if known[t] + cap >= max(known)]
        mask = sum(1 << t for t in hours)
        cases.append([body(cap), body(mask), body("".join(f"{hist[t]:03d}" for t in hours))])
        reference = exchanges[len(cases)-1]
        assert reference[2] == cases[-1][1:]  # Matches the total-plus-cap rule.
        cases[-1].extend(reference[0])  # Full retry request and reply.

cost = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
let upfront = 0, saved = 0, better = 0, equal = 0, worse = 0;
for (let i = 0; i < rows.length; i += 3) {
  const day = rows.slice(i, i + 3);
  const overhead = day.reduce((n, r) => n + enc.encode(r[0]).length, 0);
  upfront += overhead;
  for (const [,request,reply,fullRequest,fullReply] of day) {
    const fullCost = enc.encode(fullRequest).length + enc.encode(fullReply).length;
    const gain = fullCost - enc.encode(request).length - enc.encode(reply).length;
    saved += gain;
    const net = gain - overhead;
    if (net > 0) better++;
    else if (net === 0) equal++;
    else worse++;
  }
}
console.log({upfront, saved, better, equal, worse, breakEven: 3 * upfront / saved});
"""
subprocess.run(["node", "-e", cost], input=json.dumps(cases), text=True, check=True)
```

### Can a free worker produce the compact hourly reply?

In one [synthetic worker trial](bench/receipts/airport-hour-mask.json), Groq's `openai/gpt-oss-120b` read six unordered hourly counts. Request 65794 selects hours 1, 8 and 16. Their counts are 7, 0 and 104, so the required JSON string is `"007000104"`. The worker returned it exactly. The receipt records one tool-backed turn, two requests, 845 input tokens and 430 output tokens. The 1,275 worker tokens cover the whole interaction. The earlier exchange tables count only the serialized request and reply bodies. This single trial measures format compliance on one mask and has no paired baseline.

From the checkout, verify the saved answer against the original rows:

```python
import csv, json
from pathlib import Path

receipt = json.loads(Path("bench/receipts/airport-hour-mask.json").read_bytes())
table = {int(row["hour"]): int(row["count"])
         for row in csv.DictReader(receipt["terminalOutput"].splitlines())}
hours = [h for h in range(24) if receipt["requestMask"] & (1 << h)]
assert hours == receipt["review"]["hours"]
assert receipt["answer"] == json.dumps("".join(f"{table.get(h, 0):03d}" for h in hours))
```

A second run on the same Groq model supplied the literal list `[1,8,16]` in place of the mask and its decoding instruction. The table and requested reply format were identical. Both workers read the table and returned the exact same nine digits. The list run used 821 input and 305 output tokens (1,126 total), compared with 845 input and 430 output tokens for the mask (1,275 total). Each run made two requests. One pair establishes that both formats worked on this example. The 149-token difference includes variation in model output usage; a repeated comparison would be needed to estimate the typical cost difference.

The [same receipt](bench/receipts/airport-hour-mask.json) stores the comparison under `hourListRun`. Append to the verification block above:

```python
listed = receipt["hourListRun"]
assert listed["requestedHours"] == hours and listed["answer"] == receipt["answer"]
assert listed["served"] == receipt["served"]
for run, total in [(receipt, 1275), (listed, 1126)]:
    u = run["usage"]
    assert u["usageComplete"] and u["requests"] == 2 and "read_file" in run["tools"]
    assert u["inputTokens"] + u["outputTokens"] == total
```

### Can airport workers return mean delays for a citywide airline ranking?

In the pinned 2013 flights export, compare two airlines in the same month by average arrival delay per flight. Give each flight with a recorded delay equal weight, including early arrivals and zero-minute delays. For this study, an airline-month qualifies with at least 100 recorded delays spread across at least two origin airports.

Giving each reporting airport equal weight reversed **54 of 513** pairwise comparisons across 117 qualifying airline-months. In January, AA flights averaged 0.982 minutes late and US flights averaged 1.431. Averaging the airport means put AA at 2.458 and US at 2.437, reversing their order. Equal airport weights answer a different question about the typical airport.

Have each worker send the signed sum of delay minutes and the number of flights with a recorded delay for each month and carrier. A worker omits groups with zero recorded delays. The parent counts the reporting airports, adds the sums and counts, and divides once. Across all qualifying groups, the reconstructed means matched a separate SQL aggregation over the raw records exactly. This offline replay measures ranking accuracy. It makes no model calls.

Run with Python 3 and the pinned flights CSV used above as the first argument.

```python
import csv, hashlib, json, sqlite3, sys
from collections import defaultdict
from fractions import Fraction
from itertools import combinations
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
db = sqlite3.connect(":memory:")
db.execute("create table flights(month integer, carrier text, airport text, delay integer)")
local = defaultdict(lambda: [0, 0])
with path.open(encoding="utf-8", newline="") as source:
    for r in csv.DictReader(source):
        month, carrier, airport = int(r["month"]), r["carrier"], r["origin"]
        delay = int(r["arr_delay"]) if r["arr_delay"] else None
        db.execute("insert into flights values(?,?,?,?)", (month, carrier, airport, delay))
        if delay is not None:
            pair = local[airport, month, carrier]
            pair[0] += delay
            pair[1] += 1

groups = defaultdict(list)
for airport in ("EWR", "JFK", "LGA"):
    packet = json.dumps([[m, c, s, n] for (a, m, c), (s, n) in sorted(local.items()) if a == airport])
    for m, c, s, n in json.loads(packet):
        groups[m, c].append((s, n))
exact, unweighted = {}, {}
for key, rows in groups.items():
    total = sum(n for s, n in rows)
    if len(rows) >= 2 and total >= 100:
        exact[key] = Fraction(sum(s for s, n in rows), total)
        unweighted[key] = sum(Fraction(s, n) for s, n in rows) / len(rows)
sql = """select month, carrier, sum(delay), count(delay) from flights
         where delay is not null group by month, carrier
         having count(distinct airport) >= 2 and count(delay) >= 100"""
assert exact == {(m, c): Fraction(s, n) for m, c, s, n in db.execute(sql)}
order = lambda a, b: (a > b) - (a < b)
comparisons = flipped = 0
for m in range(1, 13):
    keys = sorted(k for k in exact if k[0] == m)
    for a, b in combinations(keys, 2):
        comparisons += 1
        if order(exact[a], exact[b]) * order(unweighted[a], unweighted[b]) == -1:
            if flipped == 0:
                print(a, b, [round(float(v), 3) for v in (exact[a], exact[b], unweighted[a], unweighted[b])])
            flipped += 1
print(len(exact), comparisons, flipped)
```

### Can a coordinator rank carriers from rounded airport delay reports?

Suppose an airport already reports its arrival-delay mean and flight count, and the coordinator needs the citywide **order** of two carriers. For each airport, use its displayed mean and count to bound the integer sum of delay minutes. Add the lower bounds and upper bounds separately, then divide by the combined count. Disjoint intervals settle the comparison. For overlapping intervals, ask the contributing airports for the exact sums for those two carrier-months, reusing each reply across comparisons.

Across the same 117 eligible carrier-months, the required follow-up depended on the precision already available:

| Airport mean precision | Comparisons settled from displays | Comparisons needing follow-up | Distinct carrier-months queried | Exact airport sums returned |
|---|---:|---:|---:|---:|
| Whole minute | 458 | 55 | 66 | 188 |
| Tenth of a minute | 508 | 5 | 10 | 28 |
| Hundredth of a minute | 513 | 0 | 0 | 0 |

January AA versus US still needed exact sums with whole-minute displays. With tenths, the first unresolved pair in month and carrier order was February US versus WN. Hundredths settled every pair on this export; closer means in another dataset could still overlap. Counts measure follow-up when the display reports are already held. A worker creating a fresh report from raw flights can send its exact sum and count directly.

Append this block to the mean-delay ranking replay. It assumes nearest rounding with exact half steps going toward positive infinity, including for negative delays. Each endpoint uses the integer-minute precision of the underlying records.

```python
from math import ceil

followups = {}
for scale in (1, 10, 100):
    intervals = {}
    for key in exact:
        low = high = count = 0
        for minutes, n in groups[key]:
            shown = (2 * scale * minutes + n) // (2 * n)
            # The inclusive lower and exclusive upper rounding edges bound an integer sum.
            low += ceil(Fraction(n * (2 * shown - 1), 2 * scale))
            high += ceil(Fraction(n * (2 * shown + 1), 2 * scale)) - 1
            count += n
        intervals[key] = Fraction(low, count), Fraction(high, count)
        assert intervals[key][0] <= exact[key] <= intervals[key][1]
    pending = []
    for month in range(1, 13):
        for a, b in combinations(sorted(k for k in exact if k[0] == month), 2):
            al, ah = intervals[a]
            bl, bh = intervals[b]
            if ah < bl:
                assert exact[a] < exact[b]
            elif bh < al:
                assert exact[b] < exact[a]
            elif al == ah == bl == bh:
                assert exact[a] == exact[b]
            else:
                pending.append((a, b))
    requested = {key for pair in pending for key in pair}
    followups[scale] = requested
    replies = sum(len(groups[k]) for k in requested)
    refined = {k: Fraction(sum(s for s, n in groups[k]), sum(n for s, n in groups[k]))
               for k in requested}
    assert all(order(refined[a], refined[b]) == order(exact[a], exact[b]) for a, b in pending)
    print(scale, comparisons - len(pending), len(pending), len(requested), replies, pending[:1])
```

### How many tokens does the rounded ranking exchange use?

Starting without the reports changes the tradeoff. Each airport sends one body containing its full list of month, carrier, value and recorded-flight count. For exact reports the value is the signed sum of minutes. For rounded reports it is an integer in the agreed display unit (for example, 35 means 3.5 minutes at tenths precision). If follow-up is needed, the parent sends one list of one-based row positions to each affected airport. The worker returns exact sums in request order.

| First report | Initial tokens | Request tokens | Reply tokens | Total |
|---|---:|---:|---:|---:|
| Exact sums | 3,693 | 0 | 0 | 3,693 |
| Whole minutes | 3,408 | 379 | 515 | 4,302 |
| Tenths | 3,409 | 59 | 82 | 3,550 |
| Hundredths | 3,565 | 0 | 0 | 3,565 |

Whole minutes produced the smallest first report, then spent 894 tokens resolving uncertain pairs. Tenths used 143 fewer tokens than exact sums overall, but needed a second round. Hundredths settled the ranking in one round for this export. Exact sums also support later requests for the precise means. The comparison counts each compact JSON body separately with its final LF using `js-tiktoken@1.0.21` and `o200k_base`. Both sides already know the precision, report identity and row-order convention. Prompts, tool envelopes and billing are outside these counts.

Append this block to the two mean-delay replays above, with Node able to resolve the pinned tokenizer.

```python
import subprocess

def body(obj):
    return json.dumps(obj, separators=(",", ":")) + "\n"

def packets(scale):
    initial, requests, replies = [], [], []
    decoded = defaultdict(list)
    for airport in ("EWR", "JFK", "LGA"):
        roster = sorted((m, c) for a, m, c in local if a == airport)
        rows = []
        for m, c in roster:
            s, n = local[airport, m, c]
            value = s if scale == 0 else (2 * scale * s + n) // (2 * n)
            rows.append([m, c, value, n])
        initial.append(body(rows))
        received = json.loads(initial[-1])
        if scale:
            ids = [i for i, (m, c, _, _) in enumerate(received, 1)
                   if (m, c) in followups[scale]]
            if ids:
                requests.append(body(ids))
                replies.append(body([local[(airport,) + roster[i-1]][0] for i in json.loads(requests[-1])]))
                for i, s in zip(ids, json.loads(replies[-1]), strict=True):
                    received[i-1][2] = s
        for m, c, value, n in received:
            if scale == 0 or (m, c) in followups[scale]:
                decoded[m, c].append((value, n))
    for key in (followups[scale] if scale else exact):
        rows = decoded[key]
        assert Fraction(sum(s for s, n in rows), sum(n for s, n in rows)) == exact[key]
    return [initial, requests, replies]

counter = """
const {getEncoding} = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const variants = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
for (const [scale, groups] of Object.entries(variants)) {
  const sums = groups.map(bodies => bodies.reduce((n, s) => n + enc.encode(s).length, 0));
  console.log(scale, ...sums, sums.reduce((a, b) => a + b, 0));
}
"""
variants = {s: packets(s) for s in (0, 1, 10, 100)}
subprocess.run(["node", "-e", counter], input=json.dumps(variants), text=True, check=True)
```

### Can a coordinator stop asking airports once the ranking is certain?

After the rounded reports arrive, each unresolved carrier pair nominates one airport sum to fetch. Choose the sum whose allowed range contributes the most uncertainty to its carrier's citywide mean: divide its integer-sum interval width by that carrier's total recorded flights. Break ties by airport and then report row. Combine duplicate requests, send one list per affected airport, update the bounds and repeat. The parent chooses requests from the reports and replies it holds. The raw sums are used by the simulated workers to answer and by the replay to check the final order.

| Display precision | Exact sums returned per successive round | Request bodies | Request tokens | Reply tokens | Total including initial reports |
|---|---|---:|---:|---:|---:|
| Whole minutes | 38, 25, 13, 5, 3, 2 | 16 | 188 | 263 | 3,859 |
| Tenths | 5, 3, 1, 1 | 6 | 26 | 35 | 3,470 |
| Hundredths | None | 0 | 0 | 0 | 3,565 |

All 513 comparisons were certified. At tenths precision this policy fetched 10 airport sums instead of 28 and saved 80 body tokens against the one-round follow-up. It required four sequential follow-up rounds. With whole-minute displays it fetched 86 sums instead of 188, yet sending exact sums from the start was still 166 tokens cheaper. The replay measures no wall-clock latency and makes no optimality claim.

Append to the preceding token replay:

```python
def selective(scale):
    initial = variants[scale][0]
    cells = defaultdict(list)
    ordered = {}
    for airport, packet in zip(("EWR", "JFK", "LGA"), initial, strict=True):
        ordered[airport] = []
        for i, (m, c, shown, n) in enumerate(json.loads(packet), 1):
            low = ceil(Fraction(n * (2 * shown - 1), 2 * scale))
            high = ceil(Fraction(n * (2 * shown + 1), 2 * scale)) - 1
            cell = [airport, i, low, high, n]
            cells[m, c].append(cell)
            ordered[airport].append((m, c))
    requests, replies, sizes = [], [], []
    while True:
        wanted = defaultdict(set)
        settled = 0
        for m in range(1, 13):
            eligible = sorted(k for k in cells if k[0] == m and len(cells[k]) >= 2
                              and sum(row[4] for row in cells[k]) >= 100)
            for a, b in combinations(eligible, 2):
                limits, choices = [], []
                for k in (a, b):
                    rows = cells[k]
                    count = sum(row[4] for row in rows)
                    limits.append(tuple(Fraction(sum(row[j] for row in rows), count) for j in (2, 3)))
                    choices.extend((Fraction(high-low, count), airport, i)
                                   for airport, i, low, high, n in rows)
                (al, ah), (bl, bh) = limits
                if ah < bl or bh < al or al == ah == bl == bh:
                    verdict = -1 if ah < bl else 1 if bh < al else 0
                    settled += 1
                    assert verdict == order(exact[a], exact[b])
                    continue
                width, airport, i = min(choices, key=lambda v: (-v[0], v[1], v[2]))
                assert width > 0
                wanted[airport].add(i)
        if not wanted:
            assert settled == comparisons
            break
        sizes.append(sum(map(len, wanted.values())))
        for airport, ids in sorted(wanted.items()):
            requests.append(body(sorted(ids)))
            keys = [ordered[airport][i-1] for i in json.loads(requests[-1])]
            replies.append(body([local[(airport,) + k][0] for k in keys]))
            for k, s in zip(keys, json.loads(replies[-1]), strict=True):
                row = next(row for row in cells[k] if row[0] == airport)
                assert row[2] <= s <= row[3]
                row[2] = row[3] = s
    print(scale, sizes, len(requests))
    return [initial, requests, replies]

subset = {s: selective(s) for s in (1, 10, 100)}
subprocess.run(["node", "-e", counter], input=json.dumps(subset), text=True, check=True)
```

### Can workers merge airport medians the same way as means?

For the same 117 airline-months, the median of the reporting airports' median delays agreed with the median flight delay in **44 groups** and differed in **73**. For 9E in January, the airport medians were −1, −4 and 0 minutes. Their middle value was −1 minute. The median across individual flights was −4 minutes.

Even a worker's row count alongside its median can leave the answer ambiguous. Consider one airport with delays [0,10,100] and another with [20,30,40]. Their medians are 10 and 30, and each has three flights. Changing 100 to 11 preserves both workers' summaries but moves the pooled median from 25 to 15.5.

An exact alternative for integer-minute delays is to return one [delay, frequency] pair per distinct observed delay in each group. Add frequencies for equal delays across airports, then find the two central ranks in cumulative-count order and average their values. Across **320,988 recorded delays**, workers sent **44,732 frequency pairs**. The replay decoded each packet and matched all 117 medians computed directly from raw CSV rows. Those figures count observations and pairs; serialized token costs depend on their encoding.

Append this block to the preceding airline ranking replay:

```python
from collections import Counter
from statistics import median

by_airport = defaultdict(dict)
for m, c, a, d, n in db.execute("""select month,carrier,airport,delay,count(*)
    from flights where delay is not null group by month,carrier,airport,delay"""):
    if (m, c) in exact:
        by_airport[m, c].setdefault(a, Counter())[d] = n

def middle(freq):
    n = sum(freq.values())
    ranks = ((n - 1) // 2, n // 2)
    seen = result = 0
    for value, count in sorted(freq.items()):
        result += value * sum(seen <= rank < seen + count for rank in ranks)
        seen += count
    return Fraction(result, 2)

raw = defaultdict(list)
with path.open(encoding="utf-8", newline="") as source:
    for row in csv.DictReader(source):
        key = int(row["month"]), row["carrier"]
        if key in exact and row["arr_delay"]:
            raw[key].append(int(row["arr_delay"]))
first_mismatch = None
equal = bins = observations = 0
for key in sorted(exact):
    merged = Counter()
    locals_ = []
    for freq in by_airport[key].values():
        packet = json.dumps(sorted(freq.items()), separators=(",", ":"))
        decoded = Counter(dict(json.loads(packet)))
        merged.update(decoded)
        locals_.append(middle(decoded))
        bins += len(decoded)
    observations += len(raw[key])
    truth = Fraction(median(raw[key]))
    assert middle(merged) == truth
    shortcut = median(locals_)
    if shortcut == truth:
        equal += 1
    elif first_mismatch is None:
        first_mismatch = key
        print(key, locals_, shortcut, truth)
print(len(exact), equal, observations, bins)
```

### How much detail does the parent need for an exact pooled median?

Ask each airport for its two central observed delays in sorted order. An odd-sized group returns its middle value twice. The parent takes the smallest lower value and the largest upper value across the airports. Fewer than half of each airport's observations fall below that interval and fewer than half fall above it, so both central observations of the combined flights must lie inside.

In a second round each airport returns frequencies within the interval and two tail counts. The parent can put the lower tail at the lower endpoint and the upper tail at the upper endpoint without changing either central observation. For an even-sized group, preserving both observations matters: their mean can lie between two observed delays.

Across 330 airport assignments for the same 117 airline-months, this reduced the number of delay-frequency pairs in the replies from 44,732 to 2,167. Both pooled central values matched the raw rows for every group. A full-table request and response cost 194,097 tokens across the assignments. The two-round exchange cost **16,359 tokens (91.6% fewer)** including each worker's initial request, central values, follow-up interval and final reply. This trades a second worker round for shorter bodies. The offline count uses compact JSON with one final LF per body and `js-tiktoken@1.0.21` with o200k_base. Workers and parent already share the group identifiers and protocol. Tool framing, reasoning and live latency are outside the measurement.

Append this block to the preceding median replay and run from the tokenizer scratch directory.

```python
import subprocess

def wire(obj):
    return json.dumps(obj, separators=(",", ":")) + "\n"

def central_values(freq):
    ordered = sorted(freq.elements())
    return [ordered[(len(ordered)-1)//2], ordered[len(ordered)//2]]

streams = [[], []]
retained = workers = 0
for key, airports in by_airport.items():
    first = [wire(central_values(hist)) for hist in airports.values()]
    lows, highs = zip(*(json.loads(reply) for reply in first))
    window = wire([min(lows), max(highs)])
    pooled = Counter()
    for hist, initial in zip(airports.values(), first):
        streams[0].extend([wire("full"), wire(sorted(hist.items()))])
        lo, hi = json.loads(window)
        inside = sorted((v, n) for v, n in hist.items() if lo <= v <= hi)
        reply = wire([sum(n for v, n in hist.items() if v < lo), inside,
                      sum(n for v, n in hist.items() if v > hi)])
        streams[1].extend([wire("middle"), initial, window, reply])
        below, pairs, above = json.loads(reply)
        pooled.update(dict(pairs))
        pooled[lo] += below
        pooled[hi] += above
        retained += len(pairs)
        workers += 1
    assert central_values(pooled) == central_values(Counter(raw[key]))
print(workers, retained)
counter = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
for (const bodies of JSON.parse(fs.readFileSync(0, 'utf8')))
  console.log(bodies.reduce((n, s) => n + enc.encode(s).length, 0));
"""
subprocess.run(["node", "-e", counter], input=json.dumps(streams), text=True, check=True)
```

The packaged Python 3.10+ helper accepts a UTF-8 JSON array of integer [value, positive frequency] rows. Run `python bench/median-worker.py histogram.json` for the two central values. Once the parent has selected the interval, run `python bench/median-worker.py histogram.json --window LOW HIGH` for [count below, sorted in-window pairs, count above]. Use `-` as the filename to read standard input. The helper adds counts for repeated values and sorts distinct values without expanding their frequencies.

For example, `[[-9,1],[2,3],[8,3],[20,1]]` yields `[2,8]`. Asking the same worker for window 2 through 8 yields `[1,[[2,3],[8,3]],1]`.

Collect one reply per participating worker into a JSON array and run `python bench/median-worker.py replies.json --merge-window LOW HIGH` with the same endpoints used by every worker. It returns the two central values of the combined observations. If either rank falls into a tail, it exits with a request for a wider window. The parent tracks worker identity and completeness separately because these compact replies contain counts only.

### Can airport workers answer a 95th-percentile threshold with one integer each?

Suppose the parent asks whether at least 95% of an airline's recorded arrival delays in a month were **60 minutes or less**. Early arrivals count as successes, exactly 60 minutes qualifies, and a blank delay is excluded. Use the same 117 qualifying airline-months as the median study.

A local yes/no vote settles the pooled question when every participating airport agrees. That happened in 82 groups (15 unanimous passes and 67 unanimous failures). The remaining 35 split both ways citywide: 16 passed and 19 failed. In January, AA passed citywide even though two of its three airports failed. Its observed citywide nearest-rank 95th percentile was 59 minutes.

For this fixed question each airport can return a single signed integer: its number of recorded delays minus 20 times its number over 60 minutes. The parent sums these integers. A nonnegative sum means at most one flight in twenty exceeded 60 minutes, including equality at the limit. For January AA the three replies were −134 (EWR), −50 (JFK), and +268 (LGA). Their sum, +84, settles the question. This reply is specific to the chosen threshold and percentage; computing the percentile value itself requires more information.

Append to the airline median replay. The check independently sorts each group's original flight delays and looks up rank ceil(0.95 × count).

```python
from collections import Counter

outcomes = Counter()
example = None
for key, airports in sorted(by_airport.items()):
    margins = []
    for hist in airports.values():
        n = sum(hist.values())
        late = sum(count for delay, count in hist.items() if delay > 60)
        margins.append(n - 20 * late)
    local_passes = sum(m >= 0 for m in margins)
    state = ("all pass" if local_passes == len(margins) else
             "all fail" if local_passes == 0 else "mixed")
    passed = sum(json.loads(json.dumps(m)) for m in margins) >= 0
    delays = sorted(raw[key])
    rank = (95 * len(delays) + 99) // 100
    assert passed == (delays[rank - 1] <= 60)
    outcomes[state, passed] += 1
    if state == "mixed" and passed and example is None:
        example = key, sorted(zip(airports, margins)), delays[rank - 1]
print(sorted(outcomes.items()), example)
```

### Which delay verdicts survive missing arrival outcomes?

Keep the same 117 airline-months but ask a different question: could at least 95% of **all scheduled rows** satisfy the 60-minute delay limit? Treat each blank as an unknown binary outcome. This is a sensitivity analysis. A policy that treats a cancelled flight as a failure can supply that classification explicitly.

| Verdict using recorded delays | Guaranteed pass | Guaranteed fail | Unresolved |
| --- | ---: | ---: | ---: |
| Pass | 14 | 0 | 17 |
| Fail | 0 | 85 | 1 |

For January AA, the recorded delays passed the test. With all 2,794 scheduled rows included, at least 63 of the 70 unknown outcomes would need to satisfy the limit. December US shows the reverse: the recorded delays failed, yet 64 successes among 66 unknown outcomes would suffice across its 1,605 scheduled rows. The data determine **99 of 117** all-row verdicts under this policy.

Each airport sends a pair of integer margins. For N scheduled flights, L observed delays over 60 minutes and U missing delays, the worst margin is N − 20(L + U) and the best is N − 20L. Sum like endpoints across workers. A nonnegative lower endpoint guarantees a pass; a negative upper endpoint guarantees a failure. Otherwise both outcomes remain possible. The replay independently checks the bounds against the number of qualifying flights needed in the original CSV. Append it to the airline mean-ranking setup.

```python
from collections import Counter

bounds = defaultdict(lambda: [0, 0])
for m, c, a, total, late, missing in db.execute("""
    select month,carrier,airport,count(*),sum(case when delay > 60 then 1 else 0 end),
           count(*)-count(delay) from flights group by month,carrier,airport"""):
    if (m, c) in exact:
        reply = json.dumps([total - 20 * (late + missing), total - 20 * late])
        low, high = json.loads(reply)
        bounds[m, c][0] += low
        bounds[m, c][1] += high

rows = defaultdict(list)
with path.open(encoding="utf-8", newline="") as source:
    for r in csv.DictReader(source):
        key = int(r["month"]), r["carrier"]
        if key in exact:
            rows[key].append(int(r["arr_delay"]) if r["arr_delay"] else None)

verdicts = Counter()
examples = {}
for key, (low, high) in sorted(bounds.items()):
    values = rows[key]
    n = len(values)
    missing = values.count(None)
    required = (95*n + 99)//100
    known_good = sum(v is not None and v <= 60 for v in values)
    verdict = "pass" if low >= 0 else "fail" if high < 0 else "unresolved"
    check = ("pass" if known_good >= required else
             "fail" if known_good + missing < required else "unresolved")
    assert verdict == check
    observed_pass = 100 * known_good >= 95 * (n - missing)
    verdicts[observed_pass, verdict] += 1
    if verdict == "unresolved":
        examples.setdefault(observed_pass, (key, n, missing, required-known_good))
assert bounds.keys() == exact.keys()
print(sorted(verdicts.items()), examples)
```

### How precisely can workers report the 95th-percentile delay when outcomes are missing?

Across the same 117 airline-months, the records fixed the all-row nearest-rank 95th percentile exactly in **5** groups. Another **86** had two distinct finite endpoints. The remaining **26** had a finite lower endpoint and no finite upper endpoint under the study's assumption that each missing row may take any integer delay. These are bounds on hypothetical completed records, not predictions for cancelled flights.

For January AA the percentile could range from 59 to 95 minutes. For December US it could range from 59 to 147 minutes. The widest interval with two finite endpoints was March WN: 84 to 334 minutes with 49 missing outcomes. This distinction matters to the parent: a 60-minute threshold can have a definite answer even when the percentile is uncertain.

Workers can supply observed delay frequencies plus the missing count. With N total flights and U unknowns, the parent uses rank r = ceil(0.95 × N), counting from 1. Placing all unknowns before the observations gives observed rank r − U as the lower endpoint if r > U. Placing them all after the observations gives observed rank r as the upper endpoint if that many observations exist. Otherwise the corresponding endpoint is open. Moving any one missing value upward can only maintain or increase the selected rank value, so the extreme placements give sharp bounds.

Append to the preceding replay. It checks both endpoints using explicit completions beyond the observed extremes and checks the implied 60-minute verdict against every worker-margin result.

```python
def percentile_bounds(observed, missing):
    ordered = sorted(observed)
    rank = (95 * (len(ordered) + missing) + 99) // 100
    low = ordered[rank - missing - 1] if rank > missing else None
    high = ordered[rank - 1] if rank <= len(ordered) else None
    return low, high

classes = Counter()
widest = None
for key, values in sorted(rows.items()):
    observed = [v for v in values if v is not None]
    missing = len(values) - len(observed)
    low, high = percentile_bounds(observed, missing)
    assert low is not None  # All 117 cohorts have enough observations for a finite lower endpoint.
    rank = (95 * len(values) + 99) // 100
    for extreme, bound in [(min(observed)-1, low), (max(observed)+1, high)]:
        actual = sorted(observed + [extreme]*missing)[rank-1]
        assert actual == (extreme if bound is None else bound)
    label = ("open" if low is None or high is None else
             "exact" if low == high else "finite interval")
    classes[label] += 1
    if label == "finite interval":
        widest = max(widest or (-1,), (high-low, key, low, high, missing))
    lo_margin, hi_margin = bounds[key]
    assert (high is not None and high <= 60) == (lo_margin >= 0)
    assert (low is not None and low > 60) == (hi_margin < 0)
    if key in [(1, "AA"), (12, "US")]:
        print(key, low, high)
print(classes, widest)
```

For a pooled integer frequency table, run `python bench/median-worker.py histogram.json --percentile-bounds 95 MISSING`, replacing MISSING with the total number of unknown observations. It returns the one-based nearest rank and both endpoints; a JSON null denotes an open endpoint. An empty observed table with a positive missing count has two open endpoints. With zero missing, both endpoints equal the observed percentile.

### How can airport workers find the exact citywide 95th percentile?

January AA had local 95th-percentile arrival delays of 87 minutes at EWR, 66 at JFK, and 53 at LGA. The citywide answer was **59 minutes**. The coordinator can use the smallest and largest local percentiles as bounds. Below the smallest, every airport has fewer than 95% of its flights at or below that delay. At the largest, every airport has reached at least 95%. Inside those bounds the coordinator asks each worker how many delays were at or below the same integer midpoint, sums the counts, and narrows the interval. January AA took five rounds.

This replay uses all 327,346 recorded arrival delays in the pinned flights CSV. It includes every airline-month with an observation, giving 185 groups and 399 nonempty airport assignments. Each worker first returns its observed count plus either its minimum and maximum delay or its local nearest-rank 95th percentile. The counts determine the citywide target rank. Both protocols recovered every pooled answer. To produce the local percentile setup reply from integer [delay, frequency] rows, run `python bench/median-worker.py histogram.json --percentile-summary 95`. The two integers are the observed flight count and the local nearest-rank delay in minutes. Omit airports with no recorded delays for the group.

| Initial bounds | Follow-up rounds summed across groups | Integer count replies from workers |
| --- | ---: | ---: |
| Smallest and largest observed delay | 1,571 | 3,479 |
| Smallest and largest local 95th percentile | 543 | 1,547 |

All 67 single-airport groups finished in the initial percentile reply. The table counts one follow-up reply per participating airport per midpoint. It excludes setup messages and makes no estimate of elapsed time or model tokens. To reproduce it, pass the flights CSV path as the script's first argument.

```python
import csv, hashlib, sys
from bisect import bisect_right
from collections import defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
groups = defaultdict(lambda: defaultdict(list))
with path.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        if row["arr_delay"]:
            groups[int(row["month"]), row["carrier"]][row["origin"]].append(int(row["arr_delay"]))

def rank(n):
    return (95*n + 99)//100

def recover(lo, hi, target, workers):
    rounds = 0
    while lo < hi:
        threshold = (lo + hi)//2
        count = sum(bisect_right(values, threshold) for values in workers)
        if count >= target:
            hi = threshold
        else:
            lo = threshold + 1
        rounds += 1
    return lo, rounds

totals = [0, 0, 0, 0]
exact_at_setup = 0
for (month, carrier), airports in sorted(groups.items()):
    workers = [sorted(values) for values in airports.values()]
    pooled = sorted(v for values in workers for v in values)
    target = rank(len(pooled))
    truth = pooled[target-1]
    local = [values[rank(len(values))-1] for values in workers]
    exact_at_setup += min(local) == max(local)
    for i, (lo, hi) in enumerate([(min(v[0] for v in workers), max(v[-1] for v in workers)),
                                   (min(local), max(local))]):
        result, rounds = recover(lo, hi, target, workers)
        assert result == truth
        totals[2*i] += rounds
        totals[2*i+1] += rounds * len(workers)
    if (month, carrier) == (1, "AA"):
        assert truth == 59 and rounds == 5
assert (len(groups), exact_at_setup, totals) == (185, 67, [1571, 3479, 543, 1547])
print(len(groups), exact_at_setup, totals)
```

### Should an airport worker count several delay thresholds in one reply?

With one threshold per request, the longest search for a citywide 95th percentile took seven rounds. Asking up to three thresholds at once shortened that to four, and seven shortened it to three. The wider requests collected counts the coordinator sometimes had no further use for. Across the same 185 airline-months, all three searches recovered every recorded percentile.

| Thresholds per request | Rounds summed across groups | Worker replies | Counts returned | Request and reply bytes | Most rounds in one group |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 543 | 1,547 | 1,547 | 17,974 | 7 |
| 3 | 299 | 851 | 2,230 | 20,375 | 4 |
| 7 | 225 | 639 | 3,262 | 27,397 | 3 |

Each round splits the remaining integer interval into nearly equal parts. Every airport receives the same ascending cut points and returns its cumulative counts in that order. For example, `python bench/median-worker.py histogram.json --count-at-most 58 59` returns the number of observations at or below 58 and 59, respectively. The byte column charges each airport its own copy of the request and its own reply, each a compact JSON array followed by LF. It assumes the assignment and response order are already known. All widths use the same setup from the preceding replay. Round counts measure sequential dependencies within a group. Elapsed time depends on how the host schedules calls.

Append to the preceding replay.

```python
import json

def body_size(values):
    return len(json.dumps(values, separators=(',', ':')).encode()) + 1

def batched(workers, width):
    target = rank(sum(map(len, workers)))
    local = [v[rank(len(v))-1] for v in workers]
    lo, hi = min(local), max(local)
    rounds = replies = counts = wire_bytes = 0
    while lo < hi:
        size = hi - lo + 1
        parts = min(width + 1, size)
        cuts = [lo + (i * size - 1)//parts for i in range(1, parts)]
        packets = [[bisect_right(v, cut) for cut in cuts] for v in workers]
        wire_bytes += len(workers)*body_size(cuts) + sum(map(body_size, packets))
        rounds += 1
        replies += len(packets)
        counts += len(cuts) * len(packets)
        for cut, column in zip(cuts, zip(*packets)):
            if sum(column) >= target:
                hi = cut
                break
            lo = cut + 1
    return lo, rounds, replies, counts, wire_bytes

for width in (1, 3, 7):
    totals = [0, 0, 0, 0]
    longest = 0
    for airports in groups.values():
        workers = [sorted(v) for v in airports.values()]
        pooled = sorted(v for rows in workers for v in rows)
        value, rounds, replies, counts, wire_bytes = batched(workers, width)
        assert value == pooled[rank(len(pooled))-1]
        longest = max(longest, rounds)
        totals = [a+b for a,b in zip(totals, (rounds, replies, counts, wire_bytes))]
    print(width, *totals, longest)
```

### Does the precision of a worker's delay counts change the answer?

In a live synthetic handoff, a Groq worker (openai/gpt-oss-120b) read this cumulative-count table. The target was the 190th sorted observation out of 200.

| Airport | Observations | At most 58 minutes | At most 59 minutes |
| --- | ---: | ---: | ---: |
| East | 80 | 73 | 75 |
| West | 60 | 58 | 58 |
| North | 60 | 58 | 58 |

For integer minutes, the worker correctly identified 59. The cumulative count rises from 189 to 191, so ranks 190 and 191 both lie in (58, 59]. The turn used two requests, 772 input tokens and 592 output tokens.

Asked about tenth-minute measurements on the same table, the worker correctly identified all ten feasible values from 58.1 through 59.0. One of its examples nevertheless assigned rank 190 to 59.0 when the two values were 58.9 and 59.0. Sorting puts 58.9 first. Two values of 59.0 do attain the upper endpoint. This follow-up used two requests, 1,394 input tokens and 1,348 output tokens. The parent accepted the integer answer and marked the follow-up incorrect for its faulty example. Both turns used the worker's file-reading tool. The [two-turn receipt](bench/receipts/airport-percentile-precision.json) includes the table, prompts, answers and per-turn usage. These are recorded worker tokens from one conversation.

### What can a coordinator certify after losing an airport percentile worker?

Suppose an airport sends its observed flight count and local nearest-rank 95th percentile, then goes offline. The surviving airports still have their recorded delays. Across 118 multi-airport airline-months, withholding each participating airport in turn produced 332 outages. With only the missing airport's count, the coordinator could decide whether the pooled percentile exceeded 60 minutes in 129 outages. Keeping its percentile as well settled 284: 63 at or below 60 and 221 above. The other 48 could go either way. Only 15 outages fixed the exact pooled percentile.

For example, January AA's JFK worker reported 1,230 flights and a local percentile of 66 minutes. With JFK offline, the surviving data narrowed the citywide percentile to 58 through 66 minutes. The full-data value was 59. Substituting that full-data value in an outage report would overstate what the coordinator knew.

The bounds use just two facts about the missing sorted rows: the value at local rank k is q, and the rows are ordered. For the lowest possible pooled percentile, put the first k−1 missing observations below every surviving value and q, then put the rest at q. For the highest, put the first k at q and the rest above every surviving value and q. Both completions keep the reported local percentile. The replay uses infinities as ordering sentinels. Finite integers beyond the observed range give the same pooled endpoints here. The counts measure conclusions justified by the data, with complete survivor information and no assumed delay range.

Append to the exact citywide percentile replay.

```python
from collections import Counter

outcomes = Counter()
for (month, carrier), airports in groups.items():
    if len(airports) < 2:
        continue
    ordered = {a: sorted(v) for a, v in airports.items()}
    pooled = sorted(v for rows in ordered.values() for v in rows)
    target = rank(len(pooled))
    actual = pooled[target-1]
    for offline, omitted in ordered.items():
        survivors = [v for a, rows in ordered.items() if a != offline for v in rows]
        n = len(omitted)
        k = rank(n)
        q = omitted[k-1]
        low_fill = [float("-inf")]*(k-1) + [q]*(n-k+1)
        high_fill = [q]*k + [float("inf")]*(n-k)
        low = sorted(survivors + low_fill)[target-1]
        high = sorted(survivors + high_fill)[target-1]
        assert low <= actual <= high
        known = sum(v <= 60 for v in survivors)
        outcomes["count_only_decided"] += known >= target or known + n < target
        outcomes["outages"] += 1
        outcomes["exact"] += low == high
        outcomes["at_most_60"] += high <= 60
        outcomes["above_60"] += low > 60
        outcomes["undecided"] += low <= 60 < high
        if (month, carrier) == (1, "AA"):
            print(offline, n, q, low, high, actual)
print(sorted(outcomes.items()))
```

### Which airports need a follow-up to settle a delay threshold?

Suppose the coordinator already has all 399 local count and percentile summaries. These alone settled whether the citywide 95th percentile exceeded 60 minutes in 150 of 185 airline-months. For the remaining 35 groups, asking every airport in parallel would take 100 replies. Asking first for the exact count from the airport with the widest uncertainty interval and stopping as soon as the result was certain took 74 replies. The sequential policy required up to three rounds. Both policies agreed with every full-data verdict.

For an airport with n flights and local target rank k, a local percentile at or below 60 puts its count at or below 60 in the interval [k, n]. A local percentile above 60 puts the count in [0, k−1]. Add the endpoints across airports, replacing both endpoints with the exact count as each worker replies. In January AA, the widest-first order was JFK, EWR, LGA. After the first two replies the lower bound was 1,166 + 265 + 1,148 = 2,579, short of the 2,588 needed. LGA's exact count of 1,161 raised the total to 2,592 and settled the question.

With the exact replies available retrospectively, exhaustive subset search found certificates totaling 60 replies. That is a lower bound for these fixed starting summaries and exact-count follow-ups. It assumes the coordinator can pick a smallest sufficient subset for each realized outcome. The replay charges one reply per airport per airline-month and excludes the shared setup.

Append to the exact citywide percentile replay.

```python
from collections import Counter
from itertools import combinations

calls = Counter()
minimum = Counter()
all_unresolved = 0
for key, airports in sorted(groups.items()):
    bounds, actual = {}, {}
    for a, rows in airports.items():
        n = len(rows)
        k = rank(n)
        q = sorted(rows)[k-1]
        bounds[a] = (k, n) if q <= 60 else (0, k-1)
        actual[a] = sum(v <= 60 for v in rows)
    target = rank(sum(map(len, airports.values())))
    truth = sum(actual.values()) >= target

    def verdict(opened):
        low = sum(actual[a] if a in opened else pair[0] for a, pair in bounds.items())
        high = sum(actual[a] if a in opened else pair[1] for a, pair in bounds.items())
        if low >= target:
            return True
        if high < target:
            return False
        return None

    if verdict(()) is None:
        all_unresolved += len(airports)
    order = sorted(bounds, key=lambda a: (bounds[a][0] - bounds[a][1], a))
    for used in range(len(order)+1):
        answer = verdict(order[:used])
        if answer is not None:
            assert answer == truth
            calls[used] += 1
            break
    best = next(size for size in range(len(order)+1)
                if any(verdict(subset) == truth for subset in combinations(order, size)))
    minimum[best] += 1
    if key == (1, "AA"):
        print(key, order[:used], bounds, actual, target)
print(sorted(calls.items()), sorted(minimum.items()), all_unresolved)
```

### How many late departures recovered by arrival?

For a before-and-after dashboard, have each airport worker classify departure and arrival **on the same flight**. The threshold here is at least 15 minutes late, and both delays must be recorded. Of 327,346 qualifying flights, **14,543 departed late and arrived under the threshold**, while 22,223 crossed the threshold in the other direction. The net increase of 7,680 late flights hides both transitions.

In January, 5,063 departures and 6,201 arrivals were late. Those two counts alone allow anywhere from zero to 5,063 recoveries. Returning the number late at both ends (4,201) resolves the question: 862 late departures recovered and 2,000 other flights became late. If recoveries alone are needed, the worker can return its recovery count directly. If the parent also needs the two rates and both transition counts, send the paired population, the two late counts, and their overlap.

For N paired flights, D late departures and A late arrivals, between max(0, D − A) and min(D, N − A) flights could have recovered. Those endpoints are attainable by changing how the late departures pair with the late arrivals while preserving the totals. Summing the twelve monthly intervals permits 377 to 72,420 recoveries. Keeping each of the 36 airport-month sets of totals separately tightens the lower endpoint to 587. The overlap field recovers the exact count in each month.

Run with Python 3 and the pinned flights CSV as the first argument. The replay compares the decoded worker reports with a SQL count on the original paired records.

```python
import csv, hashlib, json, sqlite3, sys
from collections import Counter, defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
cells = defaultdict(Counter)
db = sqlite3.connect(":memory:")
db.execute("create table flights(month int, departed int, arrived int)")
with path.open(encoding="utf-8", newline="") as source:
    for r in csv.DictReader(source):
        m = int(r["month"])
        d, a = [int(r[k]) if r[k] else None for k in ("dep_delay", "arr_delay")]
        db.execute("insert into flights values(?,?,?)", (m, d, a))
        if d is not None and a is not None:
            cells[m, r["origin"]][d >= 15, a >= 15] += 1

def bounds(n, departed, arrived):
    return max(0, departed-arrived), min(departed, n-arrived)

truth = dict(db.execute("""select month, sum(case when departed >= 15 and arrived < 15 then 1 else 0 end)
                          from flights where departed is not null and arrived is not null group by month"""))
annual = Counter()
for m in sorted(truth):
    reports = []
    for (month, airport), t in sorted(cells.items()):
        if month == m:
            reports.append(json.dumps([sum(t.values()), t[True,False]+t[True,True],
                                       t[False,True]+t[True,True], t[True,True]]))
    rows = [json.loads(packet) for packet in reports]
    n, d, a, both = map(sum, zip(*rows))
    low, high = bounds(n, d, a)
    local_low, local_high = map(sum, zip(*(bounds(*row[:3]) for row in rows)))
    recovered = d-both
    newly_late = a-both
    assert low <= local_low <= recovered <= local_high <= high
    assert recovered == truth[m] and d-a == recovered-newly_late
    annual.update(n=n, recovered=recovered, newly_late=newly_late, low=low, high=high,
                  local_low=local_low, local_high=local_high)
    if m == 1:
        print(m, n, d, a, both, recovered, newly_late, local_low, local_high)
print(dict(annual))
```

### Can a release-audit worker reuse a finding when the source bytes repeat?

For a byte-local check such as “which LF-delimited source lines start with a tab?”, a worker can inspect each distinct payload once. The parent keeps each wheel, member path and content digest so it can attach the finding to every affected release. A path-sensitive question such as “which module does this import resolve to?” needs additional context before reuse.

Across 27 pip wheel releases, the archive contains 11,548 Python source occurrences under `pip/`. Sending every body would total 133,180,889 uncompressed bytes. Sending only new (path, SHA-256) pairs takes 3,928 bodies and 52,575,848 bytes. Sharing by content alone takes 3,911 bodies and 52,563,186 bytes. Thus most of the 60.5% reduction comes from reusing an unchanged file at the same path across releases. Sharing across paths saves a further 12,662 bytes. These figures count source bodies only. The parent still reads and hashes each archive member, and task instructions, occurrence manifests, replies and billing are outside the comparison.

To replay, place the published pip wheels for versions 20.0–25.3 (each year's .0 through .3 releases) and 26.0–26.2 in a directory. Each wheel can be obtained with `python -m pip download --no-deps --only-binary=:all: --dest WHEELS pip==VERSION`. Pass that directory as the script's first argument. The aggregate SHA-256 pins the lexically sorted filenames and individual wheel digests. The assertion in the loop independently rescans each occurrence to verify its reused line numbers.

```python
import hashlib, sys, zipfile
from pathlib import Path

wheels = sorted(Path(sys.argv[1]).glob("pip-*.whl"))
def digest(data):
    return hashlib.sha256(data).hexdigest()

manifest = "".join(f"{p.name} {digest(p.read_bytes())}\n" for p in wheels)
assert digest(manifest.encode()) == "717287d71e0be2ac6f31fbd966d6cd889185fc801c5fac2c7f904e5e7ce9009f"
seen = {}
path_seen = set()
raw_bytes = path_bytes = shared_bytes = occurrences = 0
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for member in archive.infolist():
            name = member.filename
            if not (name.startswith("pip/") and name.endswith(".py")):
                continue
            payload = archive.read(member)
            fingerprint = digest(payload)
            size = len(payload)
            occurrences += 1
            raw_bytes += size
            if (name, fingerprint) not in path_seen:
                path_seen.add((name, fingerprint))
                path_bytes += size
            if fingerprint not in seen:
                seen[fingerprint] = [i for i, line in enumerate(payload.split(b'\n'), 1) if line.startswith(b'\t')]
                shared_bytes += size
            # The coordinator can attach these line numbers to this wheel and path.
            assert seen[fingerprint] == [i for i, line in enumerate(payload.split(b'\n'), 1) if line.startswith(b'\t')]
print(occurrences, len(path_seen), len(seen))
print(raw_bytes, path_bytes, shared_bytes)
```

### Does changing the review order help a worker with a bounded finding cache?

Keep a single worker across the same 27 pip releases, processing the wheels in release order. It caches a byte-local finding by source digest and evicts the least recently used finding when all slots are occupied. Compare scanning paths alphabetically in every wheel with reversing the path order in every second wheel. The parent can still attach a cached finding to its original path and release.

| Finding slots | Alphabetical misses | Alternating misses | Alphabetical source bytes sent | Alternating source bytes sent |
| ---: | ---: | ---: | ---: | ---: |
| 64 | 11,322 | 10,549 | 133,180,889 | 127,152,325 |
| 128 | 11,269 | 9,655 | 133,180,889 | 120,107,929 |
| 256 | 11,247 | 7,773 | 133,180,889 | 95,496,401 |
| 512 | 4,114 | 4,660 | 55,457,066 | 59,284,344 |
| 3,911 | 3,911 | 3,911 | 52,563,186 | 52,563,186 |

At 256 slots, every alphabetical cache hit is on an empty file. Reversing every other wheel saves 37,684,488 source bytes at that capacity, but costs an extra 3,827,278 bytes at 512 slots. With room for every distinct finding, both orders reach the same minimum. Slots count stored findings; the byte totals charge the uncompressed source body on each miss. They exclude cache metadata, digest calculation, instructions, replies and inference costs.

Run after the wheel-manifest check above.

```python
from collections import OrderedDict

releases = []
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        rows = []
        for name in sorted(archive.namelist()):
            if name.startswith("pip/") and name.endswith(".py"):
                data = archive.read(name)
                rows.append((digest(data), len(data)))
        releases.append(rows)

def review_cost(slots, alternate):
    cache = OrderedDict()
    misses = sent = 0
    for index, rows in enumerate(releases):
        for key, size in (reversed(rows) if alternate and index % 2 else rows):
            if key in cache:
                cache.move_to_end(key)
                continue
            misses += 1
            sent += size
            cache[key] = None
            if len(cache) > slots:
                cache.popitem(last=False)
    return misses, sent

for slots in (64, 128, 256, 512, 3911):
    print(slots, review_cost(slots, False), review_cost(slots, True))
```

### Can the coordinator use cached findings before new reviews evict them?

At the start of each release the coordinator has the current wheel's ordered path-to-digest inventory and the worker's resident finding keys. Group paths with identical bytes into one review. Consume all resident findings first, then dispatch the uncached bodies in first-path order. A second policy sorts the uncached bodies by increasing length so that larger bodies tend to remain resident for the next release. Both policies use only the current inventory and cache.

| Slots | Grouped in first-path order, bytes | Cached first, bytes | Cached first and largest misses last, bytes |
| ---: | ---: | ---: | ---: |
| 64 | 133,180,889 | 121,152,681 | 100,432,617 |
| 128 | 133,180,889 | 104,978,579 | 92,517,355 |
| 256 | 133,180,889 | 85,306,871 | 84,995,436 |
| 512 | 55,457,066 | 55,033,538 | 54,858,015 |
| 3,911 | 52,563,186 | 52,563,186 | 52,563,186 |

With 64 slots, serving hits first and leaving the largest misses until last sends 20,720,064 fewer bytes than serving hits first alone, even though it requires 298 more body reviews (10,408 versus 10,110). This matters when deciding whether to optimize worker invocations or bytes transferred. Metadata exchange and review latency are outside the replay. Cache membership must describe the worker that will actually handle the release.

Replay with `releases` and `OrderedDict` from the preceding block.

```python
def grouped_cost(slots, hot_first, large_last=False, costs=None):
    cache = OrderedDict()
    misses = sent = 0
    for rows in releases:
        # Group identical digests before scheduling. One result serves all their paths.
        unique = dict(rows)
        hot = [key for key in unique if hot_first and key in cache]
        cold = [key for key in unique if not hot_first or key not in cache]
        if large_last:
            cold.sort(key=unique.get)
        for key in hot:
            cache.move_to_end(key)
        for key in cold:
            if key in cache:
                cache.move_to_end(key)
                continue
            misses += 1
            sent += unique[key] if costs is None else costs[key]
            cache[key] = None
            if len(cache) > slots:
                cache.popitem(last=False)
    return misses, sent

for slots in (64, 128, 256, 512, 3911):
    print(slots, grouped_cost(slots, False), grouped_cost(slots, True), grouped_cost(slots, True, True))
```

### When does saving source tokens justify additional reviews?

Across the 27 pinned pip wheels, both schedules serve cached findings first. Sorting the remaining reviews by increasing file size saves 7,552,482 source tokens at 64 cache slots and requires 298 additional reviews. At 256 slots the same ordering saves only 75,253 source tokens for 140 additional reviews.

| Cache slots | First-path reviews | First-path source tokens | Size-ordered reviews | Size-ordered source tokens |
| ---: | ---: | ---: | ---: | ---: |
| 64 | 10,110 | 35,020,369 | 10,408 | 27,467,887 |
| 128 | 9,042 | 29,947,666 | 9,452 | 25,539,552 |
| 256 | 7,051 | 23,862,953 | 7,191 | 23,787,700 |
| 512 | 4,072 | 14,535,679 | 4,069 | 14,496,806 |
| 3,911 | 3,911 | 13,899,836 | 3,911 | 13,899,836 |

If each review adds the same fixed overhead, total tokens equal source tokens plus reviews times overhead. At 64 slots the size ordering still wins with 25,343 overhead tokens per review and loses at 25,344. At 256 slots the crossover falls between 537 and 538. At 512 slots the size ordering saves both reviews and source tokens. Actual prompts, outputs, batching, cache discounts and billing were unmeasured.

Replay after the preceding block with Node able to resolve `js-tiktoken@1.0.21`. Each distinct UTF-8 source body is tokenized independently, preserving its original line endings. File sizes in bytes still determine dispatch order.

```python
import json
import subprocess

source = {}
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for name in archive.namelist():
            if name.startswith("pip/") and name.endswith(".py"):
                body = archive.read(name)
                key = digest(body)
                if key not in source:
                    source[key] = body.decode("utf-8")

counter = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const bodies = JSON.parse(fs.readFileSync(0, 'utf8'));
const counts = Object.entries(bodies).map(([key, body]) =>
    [key, enc.encode(body, [], []).length]);
process.stdout.write(JSON.stringify(Object.fromEntries(counts)));
"""
counts = json.loads(subprocess.run(
    ["node", "-e", counter], input=json.dumps(source).encode("utf-8"),
    stdout=subprocess.PIPE, check=True
).stdout)
for slots in (64, 128, 256, 512, 3911):
    print(slots, grouped_cost(slots, True, costs=counts),
          grouped_cost(slots, True, True, costs=counts))
```

### Should an audit worker keep large findings after their source disappears from a release?

A coordinator auditing successive wheels can use each release manifest to choose which findings the worker keeps. At 64 slots, keeping findings for the largest bodies in the current release used 86,364,347 source bytes and 10,369 reviews. That saved 14,068,270 bytes and 39 reviews compared with dispatching the largest misses last under LRU. A finding occupies one slot regardless of source size.

| Slots | Keep largest ever seen, reviews | Source bytes | Keep largest in current release, reviews | Source bytes |
| ---: | ---: | ---: | ---: | ---: |
| 64 | 11,008 | 107,735,033 | 10,369 | 86,364,347 |
| 128 | 10,773 | 98,325,357 | 9,400 | 72,585,272 |
| 256 | 10,385 | 89,121,204 | 7,300 | 60,373,296 |
| 512 | 9,627 | 78,834,906 | 4,114 | 55,457,066 |
| 3,911 | 3,911 | 52,563,186 | 4,114 | 55,457,066 |

The largest wheel contains 507 distinct source bodies. With at least 507 slots the current-release policy keeps every current finding, yet still repeats 203 reviews across gaps where a digest disappears and later returns. With 3,911 slots the historical policy can retain every digest in the study. The cap counts retained findings between releases. Transient review inputs, finding sizes, billing and runtime are outside these totals.

Replay with `releases` from the preceding cache study. Consume resident findings for the current release before admitting new results. Review each missing digest once and retain the chosen findings, breaking size ties by ascending digest. The coordinator needs only the current manifest and resident metadata.

```python
def retain_largest(slots, current_only):
    resident = {}
    reviews = sent = 0
    for rows in releases:
        current = dict(rows)
        for key, size in current.items():
            if key not in resident:
                reviews += 1
                sent += size
        candidates = current if current_only else {**resident, **current}
        ordered = sorted(candidates, key=lambda key: (-candidates[key], key))
        resident = {key: candidates[key] for key in ordered[:slots]}
    return reviews, sent

for slots in (64, 128, 256, 512, 3911):
    print(slots, retain_largest(slots, False), retain_largest(slots, True))
```

### Can a worker use spare cache slots when source files return after a gap?

Keep findings for current bodies first, ordered by decreasing source size. When slots remain, fill them with the largest older findings still resident. This uses only the current manifest and the worker's retained findings. It requires no fetch of an evicted finding. At 512 slots, this rule avoided 38 repeat reviews and 1,751,032 source bytes across the 27 pinned wheels compared with discarding every finding absent from the current release.

| Slots | Current only, reviews | With spares, reviews | Current only, source bytes | With spares, source bytes |
| ---: | ---: | ---: | ---: | ---: |
| 256 | 7,300 | 7,300 | 60,373,296 | 60,373,296 |
| 384 | 4,978 | 4,967 | 56,004,841 | 55,004,812 |
| 512 | 4,114 | 4,076 | 55,457,066 | 53,706,034 |
| 768 | 4,114 | 4,026 | 55,457,066 | 52,806,808 |
| 1,024 | 4,114 | 3,964 | 55,457,066 | 52,613,410 |
| 3,911 | 4,114 | 3,911 | 55,457,066 | 52,563,186 |

At 64 and 128 slots both rules also gave identical totals. With current findings ranked first and the same digest tie-break, retaining an older finding in a spare slot can only add a hit on the next release. This comparison charges only reviewed source bytes and assumes findings have equal slot cost.

```python
def retain_with_spares(slots):
    resident = {}
    reviews = sent = 0
    for rows in releases:
        current = dict(rows)
        missing = current.keys() - resident.keys()
        reviews += len(missing)
        sent += sum(current[key] for key in missing)
        candidates = {**resident, **current}
        order = sorted(candidates, key=lambda k: (k not in current, -candidates[k], k))
        resident = {k: candidates[k] for k in order[:slots]}
    return reviews, sent

for slots in (64, 128, 256, 384, 512, 768, 1024, 3911):
    print(slots, retain_largest(slots, True), retain_with_spares(slots))
```

### How much storage do the verified line findings occupy?

The leading-tab audit returned an empty line list for every one of the 3,911 distinct Python bodies. Its source-transfer results therefore exercise reuse of clear verdicts only. A second check on the same bodies found 19 distinct bodies with lines ending in a space or tab after CRLF normalization. Under either check, every distinct body still needs a verdict before its result can be reused.

Store each verified result as a compact JSON Lines pair containing the lowercase SHA-256 digest and its ordered list of one-based line numbers. The empty list costs 72 bytes including LF. The largest trailing-whitespace record costs 279 bytes. The following peaks are measured after each release using the preceding spare-slot policy.

| Finding slots | Leading-tab cache, peak bytes | Trailing-whitespace cache, peak bytes |
| ---: | ---: | ---: |
| 64 | 4,608 | 4,622 |
| 128 | 9,216 | 9,230 |
| 256 | 18,432 | 18,677 |
| 512 | 36,864 | 37,112 |
| 1,024 | 73,728 | 74,005 |
| 3,911 | 281,592 | 282,357 |

A 36 KiB serialized-cache allowance fits the 512-slot leading-tab run exactly. The trailing-whitespace run exceeds it by 248 bytes. Use the serialized size of the actual verdicts when a worker has a hard byte cap. These figures cover a separate store per check with the check definition held by the coordinator. They exclude manifests, indexing, filesystem overhead and process memory.

Replay with `wheels`, `digest` and `releases` from the preceding release studies.

```python
import json
tab_lines = {}
trailing_lines = {}
def record(key, lines):
    return (json.dumps([key, lines], separators=(",", ":")) + "\n").encode()

for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for name in archive.namelist():
            if name.startswith("pip/") and name.endswith(".py"):
                data = archive.read(name)
                key = digest(data)
                if key in tab_lines:
                    continue
                lines = data.replace(b"\r\n", b"\n").split(b"\n")
                tab_lines[key] = record(key, [i for i, line in enumerate(lines, 1)
                                              if line.startswith(b"\t")])
                trailing_lines[key] = record(key, [i for i, line in enumerate(lines, 1)
                                                   if line.endswith((b" ", b"\t"))])

def peak_storage(slots, records):
    resident = {}
    peak = 0
    for rows in releases:
        current = dict(rows)
        candidates = {**resident, **current}
        order = sorted(candidates, key=lambda k: (k not in current, -candidates[k], k))
        resident = {k: candidates[k] for k in order[:slots]}
        peak = max(peak, sum(len(records[k]) for k in resident))
    return peak

for records in (tab_lines, trailing_lines):
    print(sum(bool(json.loads(row)[1]) for row in records.values()),
          sum(map(len, records.values())), max(map(len, records.values())))
for slots in (64, 128, 256, 512, 1024, 3911):
    print(slots, peak_storage(slots, tab_lines), peak_storage(slots, trailing_lines))
```

### What does enforcing the cache byte limit cost in repeated reviews?

At 512 slots the trailing-whitespace cache reached 37,112 bytes. Enforcing a 36,864-byte limit still produced exactly the same set of source bodies to review on every release. At 256 slots the equivalent byte limit changed the work on 14 of the 27 releases, adding 27 reviews and 112,917 source bytes overall.

Use the same priority order as the spare-slot replay. For the byte-limited worker, admit a complete verified record only when it fits in the remaining space, then continue considering lower-priority records. The comparison worker keeps a fixed number of records. Each byte budget equals the number of slots times the 72 bytes needed for a clear verdict.

| Cache budget (bytes) | Peak retained bytes | Extra reviews | Extra source bytes | Releases with different review sets |
| ---: | ---: | ---: | ---: | ---: |
| 4,608 | 4,608 | 3 | 65,628 | 3 |
| 9,216 | 9,216 | 5 | 52,751 | 5 |
| 18,432 | 18,432 | 27 | 112,917 | 14 |
| 36,864 | 36,864 | 0 | 0 | 0 |
| 73,728 | 73,726 | 0 | 0 | 0 |
| 281,592 | 281,565 | 0 | 0 | 0 |

These budgets apply to the serialized findings retained between releases. A finding dropped after its last use has no effect on the remaining reviews in this replay. A future release could need it again.

Replay with `trailing_lines` and `releases` from above.

```python
def admit_findings(order, records, cap):
    kept = []
    remaining = cap
    for key in order:
        size = len(records[key])
        if size <= remaining:
            kept.append(key)
            remaining -= size
    return kept

def replay_retention(slots, byte_limit=None):
    resident = {}
    missing_by_release = []
    source_bytes = peak_bytes = 0
    for rows in releases:
        current = dict(rows)
        missing = current.keys() - resident.keys()
        missing_by_release.append(missing)
        source_bytes += sum(current[k] for k in missing)
        candidates = {**resident, **current}
        order = sorted(candidates, key=lambda k: (k not in current, -candidates[k], k))
        kept = order[:slots] if byte_limit is None else admit_findings(order, trailing_lines, byte_limit)
        resident = {k: candidates[k] for k in kept}
        stored = len(b"".join(trailing_lines[k] for k in kept))
        assert byte_limit is None or stored <= byte_limit
        peak_bytes = max(peak_bytes, stored)
    return missing_by_release, source_bytes, peak_bytes

for slots in (64, 128, 256, 512, 1024, 3911):
    baseline, base_bytes, _ = replay_retention(slots)
    actual, sent, peak = replay_retention(slots, 72 * slots)
    print(72 * slots, peak, sum(map(len, actual)) - sum(map(len, baseline)),
          sent - base_bytes, sum(a != b for a, b in zip(actual, baseline, strict=True)))
```

### Can two checks share an audit result for the same file?

A worker can read each distinct source body once and run both whitespace checks. The coordinator must preserve the result of each check separately. Reusing the leading-tab verdict as the trailing-whitespace verdict would silently clear every affected path in this corpus: 19 distinct bodies, appearing at 41 release/path occurrences in 19 wheels. Across those occurrences it loses 580 line citations. For example, lines 36 and 38 of `pip/_vendor/__init__.py` in pip 20.2 both end in a space and neither starts with a tab.

For a coordinator requesting both checks together, store one compact JSON Lines record per digest with the form `[digest,[leadingTabLines,trailingWhitespaceLines]]`. Across 3,911 distinct bodies, the two single-check stores take 563,949 bytes and the joint store takes 301,912 bytes. Decoding the joint store reconstructs both original stores record for record. The 262,037-byte saving assumes a shared, versioned definition of both checks and their order. An empty list records a completed check with zero hits. If a check has not run, leave it pending instead of emitting an empty list.

Replay with the two verified record maps and pinned wheels from the storage study above. Both formats include a final LF per record. The comparison measures serialized result bytes.

```python
different = {key for key in tab_lines if tab_lines[key] != trailing_lines[key]}
affected = []
wrong_citations = 0
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for name in sorted(archive.namelist()):
            if name.startswith("pip/") and name.endswith(".py"):
                key = digest(archive.read(name))
                if key in different:
                    hits = json.loads(trailing_lines[key])[1]
                    affected.append((wheel.name, name, hits))
                    wrong_citations += len(hits)

joint_bytes = separate_bytes = 0
for key in tab_lines:
    first, second = tab_lines[key], trailing_lines[key]
    line_lists = [json.loads(row)[1] for row in (first, second)]
    joint = record(key, line_lists)
    saved_key, (tab_hits, trailing_hits) = json.loads(joint)
    assert record(saved_key, tab_hits) == first
    assert record(saved_key, trailing_hits) == second
    joint_bytes += len(joint)
    separate_bytes += len(first) + len(second)
print(len(different), len(affected), len({w for w, _, _ in affected}), wrong_citations)
print(affected[0])
print(separate_bytes, joint_bytes)
```

### How should two release-audit workers divide repeated source files?

Two workers have private caches. Both check which LF-delimited lines start with a tab. The coordinator needs the line numbers for all 11,548 wheel/path occurrences. How much source data does each assignment send?

| Assignment | Digests sent to both | Total source bytes | Largest worker input (bytes) |
| --- | ---: | ---: | ---: |
| First 14 releases to one worker, remaining 13 to the other | 384 | 56,753,628 | 33,155,495 |
| Alternate releases | 1,901 | 77,246,667 | 41,608,940 |
| Parity of first digest hex digit | 0 | 52,563,186 | 27,193,958 |
| Largest distinct body first to the lighter worker | 0 | 52,563,186 | 26,281,593 |

Alternating releases sends 24,683,481 extra bytes compared with assigning by digest. Digest ownership can be decided as releases arrive. With a complete size manifest, largest-first achieves an exactly even split here. Half the total is a lower bound on the heavier input, so this assignment is optimal for source-byte load on this corpus. The comparison measures uncompressed source transfers and excludes manifest preparation, prompts, replies and execution time.

Continue the preceding replay. Each worker scans a digest on its first assignment. The coordinator checks the returned line list and coverage of all occurrences against the preceding full scan.

```python
from collections import Counter

jobs = []
size_by_digest = {}
source = {}
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for member in archive.infolist():
            if member.filename.startswith("pip/") and member.filename.endswith(".py"):
                data = archive.read(member)
                key = digest(data)
                size_by_digest[key] = len(data)
                source.setdefault(key, data)
                jobs.append((wheel.name, member.filename, key))

release_index = {wheel.name: i for i, wheel in enumerate(wheels)}
owners = {}
planned = [0, 0]
for key in sorted(size_by_digest, key=lambda k: (-size_by_digest[k], k)):
    owner = 0 if planned[0] <= planned[1] else 1
    owners[key] = owner
    planned[owner] += size_by_digest[key]

for layout in ("first14", "alternate", "digest", "largest_first"):
    caches = [{}, {}]
    delivered = Counter()
    for release, path, key in jobs:
        index = release_index[release]
        owner = int(index >= 14) if layout == "first14" else index % 2
        if layout == "digest":
            owner = int(key[0], 16) % 2
        if layout == "largest_first":
            owner = owners[key]
        if key not in caches[owner]:
            caches[owner][key] = [i for i, line in enumerate(source[key].split(b'\n'), 1)
                                  if line.startswith(b'\t')]
        assert caches[owner][key] == seen[key]
        delivered[release, path, key] += 1
    assert delivered == Counter(jobs)
    overlap = caches[0].keys() & caches[1].keys()
    loads = [sum(size_by_digest[k] for k in cache) for cache in caches]
    assert sum(loads) == sum(size_by_digest.values()) + sum(size_by_digest[k] for k in overlap)
    print(layout, len(overlap), *loads, sum(loads), max(loads))
```

**When should the host do this audit locally?** On these 27 wheels, zero of the 3,911 distinct Python payloads contain a line beginning with a literal tab. That gives zero affected files across all 11,548 occurrences. The host already has the wheel bytes and can finish this exact check locally with zero worker requests and zero source bytes sent. The 52,563,186 bytes above describe what a content-deduplicated dispatch would send. A host can reserve delegation for a follow-up that needs interpretation, such as reviewing a flagged line in context.

Append this check to the replay above. The byte boundary is the start of the payload or the byte immediately following LF. Tabs later in a line are outside this audit.

```python
positive_payloads = sum(bool(line_numbers) for line_numbers in seen.values())
assert (len(wheels), occurrences, len(seen), positive_payloads) == (27, 11548, 3911, 0)
```

### Which source bodies should a worker inspect first under a byte budget?

A release reviewer wants the largest number of fully inspected wheel/path occurrences. The coordinator has the complete occurrence-to-digest manifest and uncompressed sizes from the preceding pip study. A finding or clean result for one fully inspected body covers every occurrence of that digest. Count each occurrence once, regardless of whether the check finds a problem.

| Source-byte budget | Occurrences covered, smallest bodies first | Occurrences covered, most occurrences per byte first | Upper bound on any selection |
| ---: | ---: | ---: | ---: |
| 0 | 303 | 303 | 303 |
| 65,536 | 1,249 | 1,800 | 1,800 |
| 1,048,576 | 3,938 | 4,769 | 4,769 |
| 4,194,304 | 6,361 | 7,316 | 7,316 |

At 1 MiB the worker can cover **831 additional release/path occurrences** by accounting for reuse. It takes 1,048,050 source bytes to cover those 4,769 occurrences. The other 6,779 stay pending. The 303 occurrences covered at zero source bytes are known empty files. These budgets exclude reading the archives to construct the manifest, message overhead, and returning findings.

Both rules break ties by digest, skip a body that exceeds the remaining budget, and continue. For an upper bound, allow buying part of a body for proportional coverage. In that relaxed problem any byte assigned to a lower-ratio body can be transferred to an available higher-ratio body without reducing coverage. Fill in descending ratio order, then round the bound down because actual coverage is integral. The whole-body selection attains that bound at all four tested budgets. Other budgets or corpora may leave a gap.

Continue the two-worker assignment replay with its `jobs` and `size_by_digest` variables.

```python
from fractions import Fraction

copies = Counter(key for _, _, key in jobs)
empty = [key for key in copies if size_by_digest[key] == 0]
nonempty = [key for key in copies if size_by_digest[key]]
density = sorted(nonempty, key=lambda k: (-Fraction(copies[k], size_by_digest[k]), k))
smallest = sorted(nonempty, key=lambda k: (size_by_digest[k], k))

def scan(order, budget):
    remaining = budget
    chosen = set(empty)
    for key in order:
        if size_by_digest[key] <= remaining:
            remaining -= size_by_digest[key]
            chosen.add(key)
    covered = [(release, path) for release, path, key in jobs if key in chosen]
    assert len(set(covered)) == sum(copies[k] for k in chosen)
    return len(covered), budget - remaining

def relaxed_bound(budget):
    covered = Fraction(sum(copies[key] for key in empty))
    remaining = budget
    for key in density:
        size = size_by_digest[key]
        take = min(remaining, size)
        covered += Fraction(take * copies[key], size)
        remaining -= take
        if not remaining:
            break
    return int(covered)

for budget in (0, 65536, 1048576, 4194304):
    by_size, size_bytes = scan(smallest, budget)
    by_density, density_bytes = scan(density, budget)
    upper = relaxed_bound(budget)
    assert max(by_size, by_density) <= upper
    print(budget, by_size, size_bytes, by_density, density_bytes, upper)
```

### Can a release reviewer return exact whitespace citations once per source body?

Across the same 27 pinned pip wheels, **41 release/path occurrences have 580 lines ending in a space or tab**. Only 19 distinct source bodies contain findings, with 200 cited lines between them. For example, the pip 20.2 wheel has findings on lines 36 and 38 of `pip/_vendor/__init__.py`. The rule uses LF-delimited physical lines, handles CRLF, and includes an unterminated last line.

| One completed audit reply | UTF-8 bytes | o200k_base tokens |
| --- | ---: | ---: |
| Wheel filename, member path and lines for every affected occurrence | 5,054 | 2,174 |
| Full SHA-256 and lines once per affected body | 2,135 | 1,128 |
| Zero-based index in the shared sorted digest roster and lines | 951 | 471 |

All three replies reconstruct the same release, member and line citations. For the latter two, the coordinator already holds the full occurrence-to-digest manifest. The 471-token reply also requires agreement on the ordering of all 3,911 distinct digests. Each reply represents a finished scan of the agreed corpus. An omitted digest in a partial reply cannot establish that the corresponding file is clean. Counts include the final LF on one compact JSON body and exclude manifest exchange and model usage.

Continue the two preceding wheel replays with Node.js and `js-tiktoken@1.0.21` available. The independent check reopens each member and locates its line endings with a regular expression.

```python
import json, re, subprocess

def trailing_lines(data):
    # CR belongs to the terminator only when followed by LF.
    parts = data.split(b'\n')
    return [i for i, line in enumerate(parts, 1)
            if (line.removesuffix(b'\r') if i < len(parts) else line).endswith((b' ', b'\t'))]

assert trailing_lines(b'x \r\ny\t\nz \r') == [1, 2]
assert trailing_lines(b'x \nclean\nend\t') == [1, 3]
by_hash = {key: hits for key, data in source.items() if (hits := trailing_lines(data))}
occurrences = [[release, path, by_hash[key]] for release, path, key in jobs if key in by_hash]
digest_reply = [[key, hits] for key, hits in sorted(by_hash.items())]
def wire(rows):
    return json.dumps(rows, separators=(',', ':')) + '\n'
digest_roster = sorted(source)
indexed_reply = [[i, by_hash[key]] for i, key in enumerate(digest_roster) if key in by_hash]
bodies = [wire(occurrences), wire(digest_reply), wire(indexed_reply)]
assert {digest_roster[i]: lines for i, lines in json.loads(bodies[2])} == by_hash
received = dict(json.loads(bodies[1]))
decoded = [[release, path, received[key]] for release, path, key in jobs if key in received]
assert decoded == json.loads(bodies[0])
# Independent line-end regex over each original wheel member.
truth = []
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for info in archive.infolist():
            if info.filename.startswith('pip/') and info.filename.endswith('.py'):
                data = archive.read(info)
                hits = [data.count(b'\n', 0, m.start()) + 1 for m in
                        re.finditer(rb'[ \t]+(?=\r?\n|\Z)', data)]
                if hits:
                    truth.append([wheel.name, info.filename, hits])
assert decoded == truth
print(len(occurrences), sum(len(row[2]) for row in occurrences),
      len(digest_reply), sum(len(row[1]) for row in digest_reply))
print([len(body.encode()) for body in bodies])
print(truth[0])
js = """const e=require('js-tiktoken').getEncoding('o200k_base');
console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).map(s=>e.encode(s).length));"""
subprocess.run(['node','-e',js], input=json.dumps(bodies), text=True, check=True)
```

### How much of a release audit survives a truncated worker reply?

Give each of the 3,911 distinct Python bodies in the pinned wheels a string ID from its zero-based position in the shared sorted digest roster. Require an explicit finding or clear verdict for every ID. This lets the coordinator distinguish a clean file from an unchecked one. The 19 finding IDs come from the preceding line audit.

| Maximum verdicts per reply | Replies | Complete reply-body tokens | IDs to retry after one full-size reply is truncated | Valid verdicts retained |
| ---: | ---: | ---: | ---: | ---: |
| 3,911 | 1 | 22,468 | 3,911 | 0 |
| 256 | 16 | 22,498 | 256 | 3,655 |
| 64 | 62 | 22,590 | 64 | 3,847 |
| 16 | 245 | 22,956 | 16 | 3,895 |

At width 64, the extra message boundaries cost **122 serialized tokens** on a complete run. With one truncated full-size reply, the host can keep 3,847 verified-shape verdicts and request the other 64. This assumes all other messages arrive independently and the host knows which message was truncated. A stream that stops delivering subsequent messages can leave more outstanding. The table excludes request prompts, per-message envelopes, retry traffic and provider calls.

Continue the whitespace-citation replay in the checkout root. Each JSON body includes a final LF. The replay removes the closing bracket and LF from a middle reply, checks that the shipped validator rejects the broken input, then verifies the exact retained rows and retry IDs against the original assignment order.

```python
from tempfile import TemporaryDirectory

checker = Path('skills/free-sidekick/validate-batch.mjs').resolve()
ids = [str(i) for i in range(len(digest_roster))]
rows = [[i, 'finding' if key in by_hash else 'clear'] for i, key in zip(ids, digest_roster, strict=True)]
for width in (len(rows), 256, 64, 16):
    chunks = [rows[start:start + width] for start in range(0, len(rows), width)]
    bodies = [wire(chunk) for chunk in chunks]
    count_js = """const enc=require('js-tiktoken').getEncoding('o200k_base');
    const bodies=JSON.parse(require('fs').readFileSync(0,'utf8'));
    console.log(bodies.reduce((sum,s)=>sum+enc.encode(s).length,0));"""
    token_counts = subprocess.check_output(['node', '-e', count_js], input=json.dumps(bodies), text=True)
    with TemporaryDirectory() as directory:
        work = Path(directory)
        (work/'spec').write_text(wire({'ids': ids, 'labels': ['finding', 'clear']}), encoding='utf-8')
        files = []
        for i, body in enumerate(bodies):
            name = str(i)
            (work/name).write_bytes(body.encode())
            files.append(name)
        dropped = (len(chunks) - 1) // 2
        (work/files[dropped]).write_bytes(bodies[dropped].encode()[:-2])
        def plan(names):
            return subprocess.run(['node', str(checker), '--strict-json', '--plan-retry', 'spec', *names],
                                  cwd=work, capture_output=True, text=True)
        bad = plan(files)
        assert bad.returncode == 1 and not bad.stdout
        (work/'empty').write_text('[]', encoding='utf-8')
        good = plan(files[:dropped] + files[dropped+1:] or ['empty'])
        good.check_returncode()
        result = json.loads(good.stdout)
        assert result['retryIds'] == [i for i, _ in chunks[dropped]]
        assert result['kept'] == [row for i, chunk in enumerate(chunks) if i != dropped for row in chunk]
        print(width, len(chunks), token_counts.strip(), len(result['retryIds']), len(result['kept']))
```

### Which audit reply width is cheapest when the host pays for a retry?

Use the same 3,911 verdicts and assume exactly one first reply loses its closing bracket and final LF. The host receives and pays for that truncated text. It sends the missing string IDs as one compact JSON array. The worker returns those verdicts in full. Keep all other replies. Enumerate every choice of the damaged reply, including the short final batch.

| Maximum verdicts per reply | Clean reply tokens | One retry, minimum | One retry, mean | One retry, maximum |
| ---: | ---: | ---: | ---: | ---: |
| 3,911 | 22,468 | 55,669 | 55,669.0 | 55,669 |
| 256 | 22,498 | 23,139 | 24,574.9 | 24,804 |
| 64 | 22,590 | 22,655 | 23,127.5 | 23,168 |
| 16 | 22,956 | 23,021 | 23,093.5 | 23,102 |

Width 16 beats width 64 by only **34 message-body tokens on average** under one uniformly placed truncation. It sends 245 initial replies to width 64's 62. Even one additional token of framing per initial reply reverses their order. If instead a run has either zero truncations or one uniformly placed truncation, width 16 beats width 64 on expected body tokens only when the chance of a truncation exceeds about 91.5%. That threshold assumes the same run-level chance at both widths. Actual interruption rates, prompts and provider framing were unmeasured.

Continue the preceding replay. Each body is tokenized independently, including the damaged text exactly as received. The identity at the end checks the aggregate: across all possible failures, each original reply is replaced once by its damaged form and then returned intact once.

```python
from fractions import Fraction

def token_lengths(bodies):
    js = """const enc=require('js-tiktoken').getEncoding('o200k_base');
    const a=JSON.parse(require('fs').readFileSync(0,'utf8'));
    console.log(JSON.stringify(a.map(s=>enc.encode(s).length)));"""
    result = subprocess.check_output(['node', '-e', js], input=json.dumps(bodies), text=True)
    return json.loads(result)

for width in (3911, 256, 64, 16):
    chunks = [rows[start:start + width] for start in range(0, len(rows), width)]
    good = [wire(chunk) for chunk in chunks]
    damaged = [body[:-2] for body in good]
    requests = [wire([path_id for path_id, _ in chunk]) for chunk in chunks]
    n = len(chunks)
    lengths = token_lengths(good + damaged + requests)
    clean = sum(lengths[:n])
    # Other first replies arrive intact. Retry the damaged one with the same verdicts.
    totals = [clean - lengths[i] + lengths[n+i] + lengths[2*n+i] + lengths[i]
              for i in range(n)]
    assert sum(totals) == n * clean + sum(lengths[n:])
    print(width, n, clean, min(totals), float(Fraction(sum(totals), n)), max(totals))
```

### How many verdicts can the host keep when a single audit reply stops midstream?

Use one reply for the entire 3,911-body wheel audit. Compare a compact JSON array with one compact JSON pair per LF-terminated line. The complete array costs 22,468 tokens and the complete JSON Lines reply costs 22,466 with o200k_base. For each simulated interruption, cut immediately after the same pair's closing bracket, before its next delimiter. The host issues one request listing all outstanding IDs and receives the requested verdicts as a compact array.

| Pair at interruption | JSON Lines verdicts retained | IDs requested again with JSON Lines | Array exchange tokens | JSON Lines exchange tokens |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | 3,911 | 33,208 | 33,207 |
| 1,955 | 1,954 | 1,957 | 43,933 | 28,346 |
| 3,911 | 3,910 | 1 | 55,669 | 22,478 |

At the last cut, the host already has a complete-looking final pair. Its missing LF keeps that last ID in the retry request. The planner recovers the preceding 3,910 rows in assignment order. At the first cut neither format has a confirmed row to reuse. These totals include the received prefix, ID request and replacement reply. They assume the host receives the partial text and the retry succeeds. They exclude initial task prompts, tool envelopes and model reasoning.

Continue the preceding retry-cost replay from the checkout root.

```python
array_body = wire(rows)
lines_body = ''.join(wire(row) for row in rows)
def body_tokens(body):
    return token_lengths([body])[0]

print('complete', body_tokens(array_body), body_tokens(lines_body))
with TemporaryDirectory() as directory:
    spec = Path(directory)/'spec.json'
    spec.write_text(wire({'ids': ids, 'labels': ['clear', 'finding']}), encoding='utf-8')
    for k in (1, len(rows)//2, len(rows)):
        # The kth pair is complete but the next framing byte has not arrived.
        array_prefix = '[' + ','.join(wire(row).rstrip('\n') for row in rows[:k])
        lines_prefix = ''.join(wire(row) for row in rows[:k])[:-1]
        assert array_body.startswith(array_prefix) and lines_body.startswith(lines_prefix)
        def recover(mode, prefix):
            return subprocess.run(['node', str(checker), mode, str(spec), '-'],
                                  input=prefix.encode(), capture_output=True)
        rejected = recover('--plan-retry', array_prefix)
        assert rejected.returncode == 1 and not rejected.stdout
        planned = recover('--plan-jsonl-retry', lines_prefix)
        planned.check_returncode()
        result = json.loads(planned.stdout)
        assert result['kept'] == rows[:k-1] and result['retryIds'] == ids[k-1:]
        array_tokens = sum(token_lengths([array_prefix, wire(ids), array_body]))
        lines_tokens = sum(token_lengths([lines_prefix, wire(result['retryIds']), wire(rows[k-1:])]))
        print(k, len(result['kept']), len(result['retryIds']), array_tokens, lines_tokens)
```

### When does retrying an interrupted audit stop making progress?

Use the same ordered 3,911 verdicts. In this simulation each worker starts at the first outstanding ID and returns up to a fixed number of UTF-8 bytes. The host keeps each LF-terminated pair and discards any unfinished suffix. Stop at completion or the first reply that confirms zero rows. These byte limits model a transport cutoff. Provider output limits are generally expressed in tokens.

| Bytes per reply | Replies received | Confirmed IDs | Discarded prefix bytes across replies | First stalled ID |
| ---: | ---: | ---: | ---: | --- |
| 16 | 106 | 105 | 126 | 105 |
| 18 | 1,206 | 1,205 | 2,321 | 1205 |
| 19 | 3,911 | 3,911 | 8,892 | — |
| 256 | 258 | 3,911 | 547 | — |
| 4,096 | 17 | 3,911 | 206 | — |

At 18 bytes, the worker reaches ID 1205 and sends the complete-looking pair `["1205","finding"]`. Its required LF is byte 19. Repeating that request at the same limit returns the same unfinished record indefinitely under this model. Raising the limit by one byte is sufficient for every row in this audit. A coordinator can detect the stall by comparing the outstanding ID list before and after a retry. The table counts reply bytes only and assumes the worker reproduces each verdict in the agreed compact format.

Continue the preceding replay with its `rows` and `wire` definitions.

```python
lines = [wire(row).encode('utf-8') for row in rows]
for cap in (16, 18, 19, 256, 4096):
    start = calls = wasted = 0
    while start < len(lines):
        calls += 1
        end, used = start, 0
        while end < len(lines) and used + len(lines[end]) <= cap:
            used += len(lines[end])
            end += 1
        if end < len(lines):
            wasted += cap - used
        if end == start:
            break
        start = end
    print(cap, calls, start, wasted, rows[start] if start < len(rows) else None)
```

### Can the host assign a batch that fits before it knows the findings?

Keep the wheel audit in digest-roster order and send each worker a consecutive range of IDs. Compare two plans made before grading. Both take the longest prefix that fits the reply byte cap. One budgets each ID for the longer allowed verdict, `finding`. The other assumes every verdict is `clear`. Score each planned range using the 3,911 observed verdicts and compact UTF-8 JSON Lines with one LF per row.

| Reply byte cap | Batches allowing either verdict | Batches assuming all clear | All-clear batches exceeding cap | Largest excess in bytes |
| ---: | ---: | ---: | ---: | ---: |
| 64 | 1,303 | 1,221 | 6 | 2 |
| 128 | 628 | 541 | 6 | 2 |
| 256 | 295 | 257 | 19 | 2 |
| 512 | 148 | 129 | 6 | 2 |
| 1,024 | 73 | 65 | 5 | 2 |
| 4,096 | 18 | 17 | 2 | 4 |

At 256 bytes the optimistic plan fits IDs 101 through 116 exactly if all 16 verdicts are clear. ID 105 has a finding, so the reply needs 258 bytes. Across the corpus the optimistic plan saves 38 initial assignments at this cap and produces 19 oversized replies. At 4,096 bytes, one additional assignment covers either verdict throughout. These counts describe initial assignments only. Prompt bytes, retry requests, model tokenization and actual worker formatting are outside the measurement.

The longer-verdict plan uses the fewest contiguous batches that guarantee the cap for every legal combination of labels. Every row size is positive. After each batch, taking the longest admissible prefix reaches at least as far in the roster as any other guaranteed partition with the same number of batches. Continue the wheel replay with `ids`, `rows` and `wire`.

```python
def contiguous_batches(sizes, cap):
    start = used = 0
    for i, size in enumerate(sizes):
        if size > cap:
            raise ValueError(f'ID at position {i} needs {size} bytes')
        if used + size > cap:
            yield start, i
            start, used = i, 0
        used += size
    if start < len(sizes):
        yield start, len(sizes)

allowed = ['clear', 'finding']
sizes = [[len(wire([i, label]).encode('utf-8')) for label in allowed] for i in ids]
actual = [len(wire(row).encode('utf-8')) for row in rows]
for cap in (64, 128, 256, 512, 1024, 4096):
    safe = list(contiguous_batches([max(pair) for pair in sizes], cap))
    optimistic = list(contiguous_batches([min(pair) for pair in sizes], cap))
    over = [sum(actual[a:b]) - cap for a, b in optimistic if sum(actual[a:b]) > cap]
    assert all(sum(actual[a:b]) <= cap for a, b in safe)
    print(cap, len(safe), len(optimistic), len(over), max(over, default=0))
```

### Does the previous release help a worker choose which changed files to inspect?

Assume the previous release had a complete trailing-whitespace audit. On the next release, open one ticket for each new or changed Python path. A worker can inspect a limited number of tickets. One queue starts with the smallest current files. The other first checks paths with a finding in the previous release, then uses the same size and path ordering. Current file sizes and digests come from the new manifest. Both queues are frozen before scoring against the new release.

| Tickets allowed per upgrade | Tickets inspected over 26 upgrades | Findings with smallest first | Findings with prior findings first |
| ---: | ---: | ---: | ---: |
| 1 | 26 | 0 | 8 |
| 5 | 130 | 0 | 9 |
| 20 | 520 | 0 | 9 |

There were 3,759 new or changed path tickets, of which 19 contained trailing whitespace. At five inspections per upgrade, prior findings helped on eight upgrades and tied on the other 18. The guided queue caught all nine cases where the same path was flagged in the previous release. **All ten findings at previously unflagged or absent paths were missed**, even with 20 inspections per upgrade. The prior report supplies a useful first queue for repeat findings. A clean release verdict still requires evidence about the remaining paths.

This is a retrospective replay with a complete prior report supplied independently for each upgrade. A sequence of budget-limited audits could have less history available. The counts represent affected path tickets, so a file with several flagged lines contributes one finding.

Continue the whitespace-citation replay above.

```python
from collections import Counter, defaultdict

inventories = defaultdict(dict)
for release, path, key in jobs:
    inventories[release][path] = key

for cap in (1, 5, 20):
    counts = Counter()
    for old_wheel, new_wheel in zip(wheels, wheels[1:]):
        old = inventories[old_wheel.name]
        new = inventories[new_wheel.name]
        # The previous audit was complete. Each changed or added path is one ticket.
        tickets = [p for p in new if old.get(p) != new[p]]
        old_flagged = {p for p, key in old.items() if key in by_hash}
        def size_order(p):
            return size_by_digest[new[p]], p
        plain = sorted(tickets, key=size_order)[:cap]
        guided = sorted(tickets, key=lambda p: (p not in old_flagged, *size_order(p)))[:cap]
        # Read current verdicts only after both queues are frozen.
        actual = {p for p in tickets if new[p] in by_hash}
        base_hits = len(actual.intersection(plain))
        guide_hits = len(actual.intersection(guided))
        counts.update(tickets=len(tickets), flagged=len(actual), reviews=len(plain),
                      plain=base_hits, guided=guide_hits, better=int(guide_hits > base_hits),
                      worse=int(guide_hits < base_hits), new_findings=len(actual - old_flagged))
    print(cap, dict(counts))
```

### Can a worker distinguish review priority from the count of affected files?

In one [saved synthetic five-path trial](bench/receipts/partial-release-audit.json), Groq's openai/gpt-oss-120b classified all five files correctly. It then put the never-inspected path ahead of the changed path with a previous finding, reversing the requested priority. It gave bounds of 2 to 3 affected files. Only one file had a verified current finding, so either pending file could turn out clean and the correct bounds were 1 to 3. The host graded the answer incorrect. The worker read the supplied capture and used two requests, 864 input tokens and 1,034 output tokens. This is one trial on one model.

A second task sent the identical capture to the same Groq model and requested only a JSON array of path/verdict pairs. All five pairs matched the source. The coordinator counted one finding and two pending paths, giving bounds of 1 to 3. Sorting the pending paths by the previous verified findings put c ahead of d. This reply used two requests, 855 input tokens and 351 output tokens. Each prompt ran once. The shorter task transfers counting and prioritization to the host, so the worker's responsibilities differ between trials. Replay the saved comparison offline with `node --test --test-name-pattern "partial release audit" benchmark.test.mjs`.

A third prompt asked the same model to return one JSON pair per line, including an LF after the last pair. The returned answer contained five correct pairs and four LF separators. It ended immediately after the fifth closing bracket. Feeding the exact answer to `--plan-jsonl-retry` retained a through d and queued e for confirmation. The task was graded incorrect on the requested framing. This single live run used two Groq requests, 1,037 input tokens and 752 output tokens. The receipt captures the text returned to the host; it does not establish where the final LF was omitted. Replay with `node --test --test-name-pattern "saved JSON Lines" benchmark.test.mjs`.

### What if later release workers inherit only the checks their predecessors completed?

Start with the full pip 20.0 audit. On each of the next 26 upgrades, retain a verdict only for an unchanged path and digest. Inspect up to the ticket cap from the new or changed paths. Carry an updated verdict forward only for tickets actually inspected. This models a queue with no catch-up scan. Each sequence has the same 19 affected changed-path tickets available to discover.

With five tickets per upgrade, prioritizing previously observed findings and breaking ties by file size catches **zero of 19**. With a complete previous report at each upgrade, the same rule had caught nine. A repeat-finding queue cannot learn from a first occurrence it never inspected.

As an exploration baseline, order ties by SHA-256 of seed, wheel filename and path. For each of 100 fixed seeds, compare the same order with and without giving previously observed positive paths priority. Scores count affected changed-path tickets over a full sequence of releases.

| Tickets per upgrade | Mean found, hash alone | Mean found, history plus hash | Range with history | Seeds finding none with history | Seeds helped / hurt by history |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 0.64 | 1.08 | 0–7 | 51 | 20 / 0 |
| 20 | 2.40 | 3.83 | 0–10 | 7 | 58 / 1 |

At 20 tickets, the paired control shows a trade-off: a previously flagged path can displace another useful check. These are descriptive results for 100 orderings of one release sequence. They measure detection under a ticket cap and do not establish release-wide cleanliness.

Continue the preceding replay.

```python
def historical_run(cap, policy, seed=0, use_history=True):
    initial = inventories[wheels[0].name]
    observed = {p: key in by_hash for p, key in initial.items()}
    found = reviewed = repeats = 0
    for previous, current in zip(wheels, wheels[1:]):
        old, new = inventories[previous.name], inventories[current.name]
        changed = [p for p in new if old.get(p) != new[p]]
        def priority(path):
            if policy == 'smallest':
                tie = (size_by_digest[new[path]], path)
            else:
                material = f'{seed}/{current.name}/{path}'.encode()
                tie = (hashlib.sha256(material).digest(), path)
            return (not (use_history and observed.get(path, False)), tie)
        queue = sorted(changed, key=priority)[:cap]
        next_observed = {p: observed[p] for p in new
                         if old.get(p) == new[p] and p in observed}
        for p in queue:
            positive = new[p] in by_hash
            found += positive
            repeats += positive and observed.get(p, False)
            next_observed[p] = positive
        reviewed += len(queue)
        observed = next_observed
    return reviewed, found, repeats

for cap in (5, 20):
    print(cap, 'smallest', historical_run(cap, 'smallest'))
    runs = [historical_run(cap, 'hash', seed) for seed in range(100)]
    hits = sorted(run[1] for run in runs)
    repeat_hits = sum(run[2] for run in runs)
    controls = [historical_run(cap, 'hash', seed, False) for seed in range(100)]
    pairs = [(r[1], c[1]) for r, c in zip(runs, controls)]
    print(cap, 'hash', min(hits), sum(hits), max(hits), hits.count(0), repeat_hits)
    print('plain total, better, worse', sum(b for a, b in pairs),
          sum(a > b for a, b in pairs), sum(a < b for a, b in pairs))
```

### Does a one-line source citation fit in a worker reply?

A host reviewing a package upgrade can ask for the changed line as evidence. Even a reply containing just that line can exceed the available bytes. Across the same 27 wheels, the 11,548 Python member occurrences contain 3,955,481 physical lines. The counts below include repeated source across releases. Each line keeps its original terminator, if present. The allowance applies to the raw excerpt alone.

| Excerpt allowance | Lines over allowance | Affected file occurrences | Affected releases |
| ---: | ---: | ---: | ---: |
| 1,024 bytes | 229 | 29 | 27 |
| 4,096 bytes | 133 | 19 | 19 |
| 8,192 bytes | 57 | 19 | 19 |

For example, line 74 of `pip/_vendor/pygments/unistring.py` in pip 22.0 is 10,458 bytes. For a check about one character range on that line, the worker can return the wheel identity, path, line number, byte offset and matching excerpt. A reviewer who needs the whole declaration can request consecutive byte ranges and reassemble them against the pinned source. Reserve space separately for coordinates and serialization when the cap applies to the whole reply.

Run after the wheel-manifest check above.

```python
from collections import Counter
caps = (1024, 4096, 8192)
line_count = 0
oversized = Counter()
files = Counter()
releases = {cap: set() for cap in caps}
worst = (0, "", "", 0)
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for entry in archive.infolist():
            if not (entry.filename.startswith("pip/") and entry.filename.endswith(".py")):
                continue
            with archive.open(entry) as source:
                peak = 0
                for number, raw in enumerate(source, 1):
                    width = len(raw)
                    line_count += 1
                    peak = max(peak, width)
                    if width > worst[0]:
                        worst = (width, wheel.name, entry.filename, number)
                    for cap in caps:
                        oversized[cap] += width > cap
                for cap in caps:
                    if peak > cap:
                        files[cap] += 1
                        releases[cap].add(wheel.name)
print(line_count, worst)
for cap in caps:
    print(cap, oversized[cap], files[cap], len(releases[cap]))
assert line_count == 3955481 and worst[0] == 10458
assert [(oversized[c], files[c], len(releases[c])) for c in caps] == [
    (229, 29, 27), (133, 19, 19), (57, 19, 19)
]
```

### Which offset lets a reviewer reopen an exact source excerpt?

In pip 20.0, line 6826 of `pip/_vendor/pyparsing.py` contains the ASCII name `pyparsing_unicode` at zero-based character index 43. Its first byte is at offset 50 within the original line. Opening offset 43 as a byte position gives a different excerpt.

To exercise this case across the pinned wheels, select the first ASCII identifier-shaped run following the first non-ASCII character on each UTF-8 line that has one. This is a reproducible text selection rule covering comments and strings as well as code. It produces 18,227 citations, counting repeated lines across releases. All 18,227 byte ranges reopen the selected text. Using the character index as the byte offset returns different bytes in every case. The sample deliberately selects lines on which the coordinates diverge.

Run after the wheel-manifest check above. Offsets start at the first byte after the preceding LF, or at byte zero on the first line.

```python
import re
from collections import Counter

counts = Counter()
word_pattern = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]*")
example = None
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for entry in archive.infolist():
            if not (entry.filename.startswith("pip/") and entry.filename.endswith(".py")):
                continue
            for number, raw in enumerate(archive.read(entry).split(b"\n"), 1):
                if raw.isascii():
                    continue
                try:
                    line = raw.decode("utf-8")
                except UnicodeDecodeError:
                    counts["undecodable"] += 1
                    continue
                first = re.search(r"[^\x00-\x7f]", line)
                match = word_pattern.search(line, first.end())
                if match is None:
                    continue
                word = match[0].encode("ascii")
                column = match.start()
                offset = len(line[:column].encode("utf-8"))
                assert raw[offset:offset + len(word)] == word and column < offset
                counts["citations"] += 1
                if raw[column:column + len(word)] == word:
                    counts["same_text_at_wrong_offset"] += 1
                elif example is None and len(word) > 3:
                    example = (wheel.name, entry.filename, number, word.decode(), column, offset)
print(dict(counts), example)
assert counts == {"citations": 18227}
```

### Can a worker choose a routing hint from a short assignment?

In [one saved tool-backed trial](bench/receipts/probe-hint-selection.json), Groq GPT-OSS-120B read a synthetic capture containing the hint definitions and three assignments. It chose `unrecovered_job` for locating the build still blocking release after retries, omitted the hint for extracting the largest response size, and chose `search_coverage` for judging whether two empty search results and a timeout establish archive-wide absence. Its JSON answer matched all three expected choices. The response-size assignment deliberately mentioned retries.

The single worker turn used `read_file`, two requests, 893 input tokens and 526 output tokens. All three assignments appeared together in a single prompt. This measures explicit classification with the definitions supplied. Testing spontaneous tool use by a Claude Code or Codex host with the installed skill requires a separate session.

### Does a scheduled departure minute identify the leading carrier transition?

Suppose each worker gets one airport-day and reports the most frequent ordered change between carriers in scheduled departure order. Across all 336,776 rows in the pinned 2013 NYC flights CSV, compare two orders that both respect every scheduled minute: sort flights tied within a minute by numeric row ID ascending, then repeat with those IDs descending. Count only adjacent flights whose carrier changes. Keep every tied leader and start a fresh count each airport-day.

The two orders produce different transition counts on **all 1,095 airport-days**. The set of leading pairs changes on **831**, and on **654** the two leader sets have no pair in common. At Newark on January 2 the unique leader under ascending IDs is UA to EV (49 occurrences). Under descending IDs it is EV to UA (50). This difference arises entirely within tied minutes and their boundaries; both workers used identical rows.

For a reproducible assignment, give workers the tie rule and ask them to identify it with their result. If the question concerns actual departure order, scheduled minutes and row IDs alone cannot establish it. Agreement between these two policies also leaves other within-minute permutations untested.

Run this independent Python replay with the pinned flights CSV as its argument.

```python
import csv
import hashlib
import sys
from collections import Counter, defaultdict
from itertools import pairwise
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
days = defaultdict(list)
with path.open(encoding="utf-8-sig", newline="") as stream:
    for r in csv.DictReader(stream):
        key = r["origin"], int(r["month"]), int(r["day"])
        days[key].append((int(r["sched_dep_time"]), int(r["rownames"]), r["carrier"]))

def transitions(rows, direction):
    ordered = sorted(rows, key=lambda r: (r[0], direction * r[1]))
    return Counter((a[2], b[2]) for a, b in pairwise(ordered) if a[2] != b[2])

def leaders(counts):
    peak = max(counts.values(), default=0)
    return {pair for pair, n in counts.items() if n == peak}

changed = different_leaders = disjoint = 0
example = None
for key, rows in sorted(days.items()):
    asc, desc = (transitions(rows, direction) for direction in (1, -1))
    a, b = leaders(asc), leaders(desc)
    changed += asc != desc
    different_leaders += a != b
    disjoint += a.isdisjoint(b)
    if example is None and a.isdisjoint(b) and len(a) == len(b) == 1:
        example = key, sorted(a), max(asc.values()), sorted(b), max(desc.values())
print(sum(map(len, days.values())), len(days), changed, different_leaders, disjoint)
print(example)
assert (len(days), changed, different_leaders, disjoint) == (1095, 1095, 831, 654)
```

### Which individual departures must be consecutive across carriers?

A worker asked to cite two specific flights can distinguish a possible handoff from one forced by the schedule. Use ordered flight row IDs as the unit, count only different carriers, and stay within an airport-day. Two flights can be adjacent if they share a scheduled minute, or if their minutes are consecutive among the occupied minutes. In the second case the first flight can be placed last in its minute and the second flight first in the next. A particular ordered pair is forced only when those two occupied minutes each contain a single flight. Any tie at either endpoint allows an ordering that separates or reverses the proposed pair.

On the pinned archive this gives **866,812 possible ordered cross-carrier flight pairs**: 425,556 within tied minutes and 441,256 between successive occupied minutes. Only **59,486** are forced. The ascending-row-ID policy reports 257,483 cross-carrier adjacencies. Of those, 197,997 depend on the chosen tie order. These are counts of individual flight pairs. A carrier pair can recur under different orders with different flight IDs as its evidence.

Append this count to the airport-day replay above. The fixture then enumerates every valid within-minute order to check the possible and forced ID sets directly.

```python
from itertools import groupby

within = between = forced = chosen = 0
for rows in days.values():
    groups = [[(rid, carrier) for _, rid, carrier in group]
              for _, group in groupby(sorted(rows), key=lambda row: row[0])]
    for group in groups:
        within += sum(a != b for _, a in group for _, b in group)
    for left, right in pairwise(groups):
        between += sum(a != b for _, a in left for _, b in right)
        if len(left) == len(right) == 1 and left[0][1] != right[0][1]:
            forced += 1
    chosen += sum(transitions(rows, 1).values())
print(within, between, within + between, forced, chosen, chosen - forced)
assert (within, between, forced, chosen) == (425556, 441256, 59486, 257483)

from itertools import chain, permutations, product
fixture = [[(1,"A"), (2,"B")], [(3,"A")], [(4,"B")], [(5,"C"), (6,"C")]]
orders = product(*(permutations(group) for group in fixture))
observed = [{(a,b) for (a,x),(b,y) in pairwise(chain.from_iterable(order)) if x != y}
            for order in orders]
assert set.intersection(*observed) == {(3,4)}
assert set.union(*observed) == {(1,2), (2,1), (2,3), (3,4), (4,5), (4,6)}
```

### Which carrier transition leads on average across tied departure orders?

For a worker asked to rank transitions without privileging a row ID, define the target explicitly: independently permute the flights within each scheduled minute uniformly and rank carrier pairs by their expected counts. This is a model for sensitivity to tied timestamps. Actual departure order and the probability that a pair wins are separate questions.

The expected-count leader was unique on all 1,095 airport-days. The ascending and descending ID rules both returned that exact leader set on 252 days. Only ascending matched on 344, only descending on 296, and neither matched on 203. Even where the two ID policies agreed, 12 of their 264 shared leader sets differed from the expectation-based result. At Newark on January 2, EV to UA led with an expected 46.942 occurrences (rounded).

Compute this from the carrier counts per occupied minute. In a minute containing n flights, each particular ordered pair of distinct flights has probability 1/n of appearing consecutively in the specified order. Across two successive occupied minutes of sizes m and n, a particular pair spans their boundary with probability 1/(mn). Sum the contributions for different carriers using exact fractions before ranking. Row IDs are needed only for the comparison policies.

Append this replay to the departure-order study above. The fixture cross-checks the formula against direct averaging over permutations of distinct flights, including flights sharing a carrier.

```python
from fractions import Fraction
from itertools import groupby

def expected_changes(groups):
    scores = Counter()
    previous = Counter()
    for group in groups:
        current = Counter(group)
        n = current.total()
        for a, x in current.items():
            for b, y in current.items():
                if a != b:
                    scores[a, b] += Fraction(x * y, n)
        for a, x in previous.items():
            for b, y in current.items():
                if a != b:
                    scores[a, b] += Fraction(x * y, previous.total() * n)
        previous = current
    return scores

matches = Counter()
tied = 0
for key, rows in sorted(days.items()):
    groups = [[r[2] for r in block] for _, block in groupby(sorted(rows), key=lambda r: r[0])]
    scores = expected_changes(groups)
    e = leaders(scores)
    tied += len(e) > 1
    matches[tuple(leaders(transitions(rows, d)) == e for d in (1, -1))] += 1
    if key == ("EWR", 1, 2):
        print(key, sorted(e), round(float(max(scores.values())), 3))
print(matches, tied)
assert matches == {(True, True): 252, (True, False): 344, (False, True): 296, (False, False): 203}
assert tied == 0
from itertools import chain, permutations, product
fixture = [["A", "A", "B"], ["B", "C"], ["A"]]
total, orders = Counter(), 0
for blocks in product(*(permutations(group) for group in fixture)):
    total.update((a, b) for a, b in pairwise(chain.from_iterable(blocks)) if a != b)
    orders += 1
assert expected_changes(fixture) == {p: Fraction(n, orders) for p, n in total.items()}
```

### Can the coordinator choose a monthly carrier transition by counting daily winners?

Give one worker each airport-day and ask for the ordered carrier pair with the highest expected transition count under uniform within-minute ordering. Compare two ways to aggregate: one vote per daily winner, or sum each pair's expected counts across the days and rank those sums. Pooling across airports still counts transitions only within each airport-day. No synthetic edge connects the last flight of one assignment to the first of another.

For individual airports, voting reproduced the pooled leader set in 33 of 36 airport-months. The other three had disjoint leader sets. Citywide, voting reproduced the pooled leaders in just **three of 12 months**; the other nine were disjoint. In March, B6 to DL led the vote with 30 daily wins and 611.697 expected transitions. EV to UA won only 19 days but led the pooled count with 1,502.236 expected transitions. A one-pair worker reply answers how often a pair topped the daily ranking. To answer the monthly volume question, preserve additive pair counts or use follow-ups that establish the pooled leader.

Append this block to the expected-count calculation above. All rankings use exact fractions; only the displayed March values are rounded.

```python
votes, totals = defaultdict(Counter), defaultdict(Counter)
for (airport, month, day), rows in days.items():
    groups = [[r[2] for r in block] for _, block in groupby(sorted(rows), key=lambda r: r[0])]
    scores = expected_changes(groups)
    winner, = leaders(scores)
    for scope in ((airport, month), ("all", month)):
        votes[scope][winner] += 1
        totals[scope].update(scores)
for citywide in (False, True):
    outcomes = Counter()
    example = None
    for scope in sorted(totals):
        if (scope[0] == "all") != citywide:
            continue
        elected, pooled = leaders(votes[scope]), leaders(totals[scope])
        outcome = "same" if elected == pooled else "overlap" if elected & pooled else "disjoint"
        outcomes[outcome] += 1
        if outcome == "disjoint" and example is None:
            example = scope, sorted(elected), sorted(pooled)
    print(outcomes, example)
for p in (("B6", "DL"), ("EV", "UA")):
    print(p, votes["all", 3][p], round(float(totals["all", 3][p]), 3))
```

### How precisely must workers report counts to certify a monthly carrier leader?

Round each nonnegative expected transition count down after multiplying by a shared scale. Send the resulting integer for each carrier pair and omit zeros. Across n complete replies, a pair with summed integer L has an exact scaled count in [L, L+n), including pairs omitted by every worker. A lower-bound lead of at least n therefore proves a unique winner. This test certifies the identity of the leader; it leaves the winning expected count as an interval.

| Unit rounded by each worker | Scale | Months certified out of 12 | Nonzero pair entries sent over the year |
| --- | ---: | ---: | ---: |
| Airport-day | 1 | 0 | 51,901 |
| Airport-day | 10 | 11 | 84,448 |
| Airport-day | 100 | 12 | 85,694 |
| Airport-month | 1 | 12 | 3,251 |

With daily tenths, April still needs more precision. With daily hundredths, all 12 certified leaders agree with exact rational arithmetic. If each airport worker first sums its daily fractions for the month and rounds once, **whole counts certify all 12 with 3,251 entries**. That layout requires the worker to have all of its airport's days and preserves day boundaries when computing transitions. Entries measure carrier-pair values; their serialized token cost depends on the packet format.

Append this replay to the expected-count calculation above.

```python
daily = defaultdict(list)
by_airport = defaultdict(Counter)
for (airport, month, day), rows in days.items():
    groups = [[r[2] for r in block] for _, block in groupby(sorted(rows), key=lambda r: r[0])]
    scores = expected_changes(groups)
    daily[month].append(scores)
    by_airport[airport, month].update(scores)

for layout in ("daily", "airport-month"):
    for scale in (1, 10, 100, 1000):
        certified = []
        entries = 0
        for month, local in sorted(daily.items()):
            shards = local if layout == "daily" else [by_airport[a, month] for a in ("EWR","JFK","LGA")]
            lower = Counter()
            for shard in shards:
                packet = {p: int(score * scale) for p, score in shard.items() if score * scale >= 1}
                lower.update(packet)
                entries += len(packet)
            (pair, top), (_, second) = lower.most_common(2)
            if top >= second + len(shards):
                full = sum(shards, Counter())
                assert leaders(full) == {pair}
                certified.append(month)
        print(layout, scale, len(certified), entries, certified)
```

### What do the monthly carrier handoffs cost on the wire?

Send one compact JSON reply per assignment with its airport and month, the day for daily assignments, and its carrier-pair rows in sorted order. Round down at the shared scale and omit zero rows. For a separate exact monthly policy, send each pair's numerator and denominator. The decoder checks the received assignment IDs against the schedule before certifying a winner.

| Worker reply | Messages | UTF-8 bytes | o200k_base tokens |
| --- | ---: | ---: | ---: |
| Daily hundredths | 1,095 | 1,356,535 | 650,234 |
| Monthly whole counts | 36 | 49,272 | 24,515 |
| Monthly exact fractions | 36 | 70,967 | 35,867 |

Both rounded policies certified all 12 leaders from the decoded packets. Monthly whole counts used 96.2% fewer reply tokens than daily hundredths. Sending exact fractions from the same monthly assignments cost another 11,352 tokens and recovered the exact score of every pair. These totals count each message separately with its final LF. Assignment instructions, worker computation, host reasoning and billing are outside the comparison. The monthly layouts require the worker to have all of its airport's days.

Append this Python replay to the preceding precision calculation. Install `js-tiktoken@1.0.21` for the Node.js token counter. The Python receiver preserves integer numerators and denominators exactly.

```python
import json
import subprocess

def packet(key, scores, scale):
    rows = []
    for (a, b), score in sorted(scores.items()):
        if scale is None:
            rows.append([a, b, score.numerator, score.denominator])
        elif count := int(score * scale):
            rows.append([a, b, count])
    return json.dumps([*key, rows], separators=(",", ":")) + "\n"

measure = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const lines = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(lines.reduce((n, line) => n + enc.encode(line).length, 0));
"""
for name, scale in (("daily", 100), ("monthly", 1), ("monthly", None)):
    bodies = []
    source = days if name == "daily" else by_airport
    for key, value in sorted(source.items()):
        if name == "daily":
            blocks = [[r[2] for r in g] for _, g in groupby(sorted(value), key=lambda r:r[0])]
            scores = expected_changes(blocks)
        else:
            scores = value
        bodies.append(packet(key, scores, scale))
    received = defaultdict(Counter)
    rosters = defaultdict(set)
    for raw in bodies:
        *key, values = json.loads(raw)
        month = key[1]
        assert tuple(key) not in rosters[month]
        rosters[month].add(tuple(key))
        for a, b, *v in values:
            received[month][a, b] += Fraction(*v)
    assert set.union(*rosters.values()) == set(days if name == "daily" else by_airport)
    for month, scores in received.items():
        (p, top), (_, second) = scores.most_common(2)
        if scale is not None:
            assert top >= second + len(rosters[month])
        exact = sum(daily[month], Counter())
        assert leaders(exact) == {p}
        if scale is None:
            assert scores == exact
    tokens = int(subprocess.check_output(["node", "-e", measure], input=json.dumps(bodies).encode()))
    print(name, scale, len(bodies), sum(len(b.encode()) for b in bodies), tokens)
```

### How many days must an airport worker pool before rounding?

Give each worker one airport and at most w consecutive days of one month, starting each month's first block on day 1. The worker computes transitions separately within each day, sums the exact expected counts, and rounds down once per carrier pair. The coordinator adds those integers and uses the number of blocks in the month to bound the combined rounding error.

**Sixteen days was the smallest tested width that certified all 12 citywide monthly leaders**, using 72 worker replies over the year. Seven-day blocks used 177 replies and certified nine months, leaving March, April and September unresolved. Fifteen-day blocks used 93 replies and left March unresolved. Every width from 16 through 31 succeeded on this archive.

Increasing the width changes which days share a rounding operation. For example, both 11-day and 12-day layouts used 108 replies and certified ten months. Moving to 12 days settled September but lost the certificate for March. This is a sweep of fixed-width, month-aligned assignments; it does not establish an optimum over arbitrary partitions.

Append this replay to the exact expected-count calculation above. Each certificate is checked against unrounded counts.

```python
daily_scores = {}
for key, flights in days.items():
    groups = [[r[2] for r in g] for _, g in groupby(sorted(flights), key=lambda r: r[0])]
    daily_scores[key] = expected_changes(groups)

def score_width(width):
    blocks = defaultdict(Counter)
    for (airport, month, day), scores in daily_scores.items():
        blocks[airport, month, (day - 1) // width].update(scores)
    lower = defaultdict(Counter)
    assignments = Counter()
    for (_, month, _), counts in blocks.items():
        lower[month].update({p: int(v) for p, v in counts.items()})
        assignments[month] += 1
    undecided = []
    for month, scores in sorted(lower.items()):
        (pair, first), (_, second) = scores.most_common(2)
        if first - second < assignments[month]:
            undecided.append(month)
        else:
            assert leaders(truth[month]) == {pair}
    return len(blocks), undecided

truth = defaultdict(Counter)
for (_, month, _), scores in daily_scores.items():
    truth[month].update(scores)
for width in range(1, 32):
    jobs, undecided = score_width(width)
    print(width, jobs, undecided)
```

### Can a seven-day worker settle a close monthly ranking with one more digit?

Keep the 177 airport-week assignments from the width sweep. The first whole-count replies settle nine months. In each remaining month, only EV to UA and UA to EV can still win. Keep every pair whose strict upper bound exceeds the highest confirmed lower bound. A pair omitted from every packet has a total strictly below the number of workers, which is already below or equal to the confirmed lead in every month here.

Ask each worker for the first decimal digit discarded from its two candidate counts, in the requested order. Starting with whole reports scaled by ten, add these digits as they arrive. For n workers and r replies, a candidate's remaining error is strictly below r + 10(n-r) tenths. The coordinator may stop when the leading lower bound exceeds the runner-up's lower bound by at least that amount.

| Month | Available workers | Replies needed in airport then block order | Lead in tenths at stop | Remaining error below (tenths) |
| --- | ---: | ---: | ---: | ---: |
| March | 15 | 10 | 70 | 60 |
| April | 15 | 8 | 78 | 78 |
| September | 15 | 7 | 88 | 87 |

All three certified leaders matched the unrounded replay. This used **25 follow-up replies carrying 50 digits** across the three months. In April the values in the last two columns are equal: rounding down gives a strict upper endpoint, so the runner-up still cannot tie. The count assumes sequential requests with early stopping; sending all requests concurrently can incur all 45 replies. The digit count excludes requests, IDs and serialization.

Append this Python replay to the assignment-width calculation above.

```python
weekly = defaultdict(Counter)
for (a, m, d), scores in daily_scores.items():
    weekly[a, m, (d-1)//7].update(scores)
for month in range(1, 13):
    blocks = {k: v for k, v in weekly.items() if k[1] == month}
    n = len(blocks)
    coarse = Counter()
    for scores in blocks.values():
        coarse.update({p: int(v) for p, v in scores.items() if v >= 1})
    floor = max(coarse.values())
    assert floor >= n  # an omitted pair has total below n
    candidates = sorted(p for p, v in coarse.items() if v + n > floor)
    if len(candidates) == 1:
        continue
    lower = {p: 10 * coarse[p] for p in candidates}
    for received, key in enumerate(sorted(blocks), 1):
        scores = blocks[key]
        for p in candidates:
            lower[p] += int(10 * scores[p]) % 10
        first, second = sorted(lower, key=lower.get, reverse=True)[:2]
        uncertainty = received + 10 * (n - received)
        if lower[first] >= lower[second] + uncertainty:
            assert leaders(truth[month]) == {first}
            print(month, n, candidates, received, lower[first]-lower[second], uncertainty)
            break
    else:
        raise AssertionError("one extra digit did not resolve the month")
```

### Can a schedule roster eliminate weekly precision requests?

Knowing which carriers served an airport-week leaves 19,632 candidate (block, directed carrier pair) combinations over the year. The coordinator can rule out more combinations if it already knows the carriers present at each occupied scheduled minute. A change from X to Y is possible within a minute containing both, or across successive occupied minutes when X is in the earlier one and Y in the later one. Restart the check each airport-day.

This finer check eliminates **4,108 of 19,632 combinations**. Its remaining 15,524 combinations match the positive entries of the exact weekly expected-count tables. But it removes **zero** of the precision follow-ups for March, April and September: every one of the 15 weekly assignments in each month admits both finalist transitions, EV to UA and UA to EV. The sequential policy still needs 25 replies. Sharing minute-level rosters just to prune these finalist requests would add traffic without reducing the reply count.

Append the check to the weekly precision replay above. It uses only carrier presence and minute order to derive the feasible pairs; exact scores verify the result.

```python
from itertools import permutations
rosters = defaultdict(set)
possible = defaultdict(set)
for (a, m, d), flights in days.items():
    key = a, m, (d-1)//7
    previous = set()
    for _, block in groupby(sorted(flights), key=lambda r:r[0]):
        current = {r[2] for r in block}
        rosters[key].update(current)
        possible[key].update(permutations(current, 2))
        possible[key].update((x,y) for x in previous for y in current if x != y)
        previous = current
assert all(possible[k] == set(weekly[k]) for k in weekly)
roster_total = sum(len(v)*(len(v)-1) for v in rosters.values())
supported = sum(map(len, possible.values()))
print(roster_total, supported, roster_total-supported)
for m in (3, 4, 9):
    keys = [k for k in weekly if k[1] == m]
    assert len(keys) == 15 and all({("EV","UA"), ("UA","EV")} <= possible[k] for k in keys)
assert (roster_total, supported) == (19632, 15524)
```

### Does asking for extra precision save tokens on weekly carrier reports?

On the 2013 flights export, 177 airport-week workers each sent one report. With whole counts, nine monthly winners were already certain. For the other three months the coordinator requested just the first decimal digit for each remaining candidate pair, visiting workers in sorted assignment order until the leading pair was certain. Both policies certified the same 12 monthly winners against the exact scores.

| Policy | Initial reply tokens | Follow-up request tokens | Follow-up reply tokens | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| Tenths from every worker | 117,144 | 0 | 0 | 117,144 |
| Whole counts, then 25 targeted requests | 104,480 | 475 | 300 | 105,255 |

The targeted requests saved 11,889 serialized tokens (10.1%) and added 50 messages. This comparison counts compact JSON bodies with a final LF, tokenized separately using o200k_base. It excludes initial assignment instructions, message envelopes, model reasoning and billing. The extra round also requires workers to retain or recompute their weekly scores.

Run this after the weekly carrier calculation and the monthly handoff replay above. A follow-up request carries the airport, month, week and ordered candidate pairs. The reply echoes the assignment and sends one digit per pair in request order.

```python
def compact(value):
    return json.dumps(value, separators=(",", ":")) + "\n"

def token_sum(messages):
    return int(subprocess.check_output(["node", "-e", measure], input=json.dumps(messages).encode()))

def receive(scale):
    bodies = [packet(k, v, scale) for k, v in sorted(weekly.items())]
    reports = defaultdict(dict)
    for wire in bodies:
        a, m, b, rows = json.loads(wire)
        reports[m][a, m, b] = Counter({(x, y): n for x, y, n in rows})
    assert {k for blocks in reports.values() for k in blocks} == set(weekly)
    return token_sum(bodies), reports

whole_tokens, whole = receive(1)
tenth_tokens, tenths = receive(10)
requests, replies = [], []
for m, workers in sorted(whole.items()):
    n = len(workers)
    coarse = sum(workers.values(), Counter())
    floor = max(coarse.values())
    assert floor >= n
    candidates = sorted(p for p in coarse if coarse[p] + n > floor)
    fine = sum(tenths[m].values(), Counter())
    (lead, top), (_, second) = fine.most_common(2)
    assert top >= second + n and leaders(truth[m]) == {lead}
    lower = {p: 10 * coarse[p] for p in candidates}
    start_count = len(replies)
    for received, key in enumerate(sorted(workers)):
        if len(lower) == 1:
            break
        best, runner = sorted(lower, key=lower.get, reverse=True)[:2]
        if lower[best] - lower[runner] >= 10*n - 9*received:
            break
        request = compact([*key, candidates])
        *origin, pairs = json.loads(request)
        response = compact([*origin, [int(weekly[tuple(origin)][tuple(p)] * 10) % 10 for p in pairs]])
        *returned, digits = json.loads(response)
        assert tuple(returned) == key
        for p, digit in zip(candidates, digits, strict=True):
            lower[p] += digit
        requests.append(request)
        replies.append(response)
    received_count = len(replies) - start_count
    ranked = sorted(lower.values(), reverse=True)
    assert len(ranked) == 1 or ranked[0] - ranked[1] >= 10*n - 9*received_count
    assert leaders(lower) == {lead}
print(whole_tokens, tenth_tokens, len(requests), token_sum(requests), token_sum(replies))
```

### How many follow-up rounds does weekly precision recovery need?

A coordinator can send several requests concurrently and check the winning margin after the entire group replies. On the same 177 airport-week reports, nine months need no follow-up under any policy. For the other three months, request the same candidate digits in the same assignment order, varying only when the coordinator can stop.

| Workers contacted in parallel per month | Workers queried | Follow-up rounds summed across months | Most rounds in one month | Request and reply tokens | Total body tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| One worker | 25 | 25 | 10 | 775 | 105,255 |
| All weeks of one airport | 30 | 6 | 2 | 930 | 105,410 |
| All weeks of all airports | 45 | 3 | 1 | 1,395 | 105,875 |

Querying one airport at a time reduced the longest dependency chain from ten follow-up rounds to two for 155 extra tokens across the year. Contacting every remaining worker at once cut that chain to one round for a further 465 tokens. Each policy certified all twelve monthly winners. Round counts assume workers within a group can run concurrently. Elapsed time and provider concurrency limits were unmeasured.

Append this replay to the preceding weekly precision comparison. The coordinator checks the margin once per completed group. Each worker receives a separate request and returns a separate reply.

```python
from itertools import groupby

needed = Counter(json.loads(body)[1] for body in requests)
for policy in ("one worker", "one airport", "all airports"):
    sent, answered, round_counts = [], [], []
    for month, reports in sorted(whole.items()):
        keys = sorted(reports)
        if policy == "one worker":
            waves = [[key] for key in keys]
        elif policy == "one airport":
            waves = [list(group) for _, group in groupby(keys, key=lambda key: key[0])]
        else:
            waves = [keys]
        coarse = sum(reports.values(), Counter())
        n = len(keys)
        candidates = sorted(pair for pair in coarse if coarse[pair] + n > max(coarse.values()))
        lower = {pair: 10 * coarse[pair] for pair in candidates}
        def certain():
            ranked = sorted(lower.values(), reverse=True)
            return len(ranked) == 1 or ranked[0] - ranked[1] >= 10*n - 9*received
        received = rounds = 0
        for wave in waves:
            if certain():
                break
            rounds += 1
            for key in wave:
                query = compact([*key, candidates])
                *assignment, pairs = json.loads(query)
                digits = [int(10 * weekly[tuple(assignment)][tuple(p)]) % 10 for p in pairs]
                reply = compact([*assignment, digits])
                *identity, values = json.loads(reply)
                assert tuple(identity) == key
                for p, digit in zip(candidates, values, strict=True):
                    lower[p] += digit
                sent.append(query)
                answered.append(reply)
            received += len(wave)
        assert certain() and leaders(lower) == leaders(truth[month])
        if policy == "one worker":
            assert received == needed[month]
        round_counts.append(rounds)
    cost = token_sum(sent) + token_sum(answered)
    print(policy, len(sent), sum(round_counts), max(round_counts), cost, whole_tokens + cost)
```

### Can daily workers recover a delay streak that crosses midnight?

At LaGuardia on May 24–25, 2013, nine consecutive scheduled flights departed at least 15 minutes late. The largest streak reported within either individual day was eight. Across the pinned flights CSV, 16 within-month airport-day boundaries joined two late departures. The May example was the only one of 1,059 adjacent two-day windows where taking the larger daily maximum understated the answer. Checking only the 36 airport-month maxima would have missed this error because all 36 happened to agree.

Assign one worker per airport and date. Order flights by scheduled departure clock and break ties by numeric source row ID. A blank departure delay breaks a streak. Each worker returns four integers in order: flight count, leading late streak, trailing late streak, and longest late streak. The coordinator can join the previous trailing streak to the next leading streak. If a whole day is late, its flight count extends the streak carried to the following day. The host must already know each packet's airport, date and position. These packets answer length queries over whole consecutive days. Recovering the flight IDs requires more evidence.

Across 1,095 daily replies, compact JSON arrays of per-flight zero/one flags used 675,742 UTF-8 bytes. The four-integer replies used 13,298 bytes, including a final LF per reply in both totals. The replay checks both monthly lengths and two-day windows against a direct scan of the ordered flags.

```sh
python - "$FLIGHTS" <<'PY'
import csv, hashlib, io, itertools, json, sys
from collections import defaultdict
from pathlib import Path
raw = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(raw).hexdigest() == 'b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42'
days = defaultdict(list)
for row in csv.DictReader(io.StringIO(raw.decode())):
    key = row['origin'], int(row['month']), int(row['day'])
    delay = row['dep_delay']
    days[key].append((int(row['sched_dep_time']), int(row['rownames']), bool(delay) and int(delay) >= 15))

def longest(flags):
    return max((sum(1 for _ in run) for late, run in itertools.groupby(flags) if late), default=0)

months = defaultdict(list)
for (origin, month, day), rows in sorted(days.items()):
    flags = [late for _, _, late in sorted(rows)]
    prefix = next((i for i, late in enumerate(flags) if not late), len(flags))
    suffix = next((i for i, late in enumerate(reversed(flags)) if not late), len(flags))
    months[origin, month].append((day, flags, [len(flags), prefix, suffix, longest(flags)]))

body_bytes = lambda body: len((json.dumps(body, separators=(',', ':')) + '\n').encode())
full_bytes = summary_bytes = undercounts = bridges = 0
two_day = []
windows = 0
for key, reports in sorted(months.items()):
    for (first, left, a), (second, right, b) in zip(reports, reports[1:]):
        windows += 1
        merged = max(a[3], b[3], a[2] + b[1])
        assert merged == longest(itertools.chain(left, right))
        if merged > max(a[3], b[3]):
            two_day.append((key, first, second, max(a[3], b[3]), merged))
    carry = best = local = 0
    for day, flags, packet in reports:
        size, prefix, suffix, within = json.loads(json.dumps(packet))
        bridges += int(carry > 0 and prefix > 0)
        best = max(best, within, carry + prefix)
        carry = carry + size if prefix == size else suffix
        local = max(local, within)
        full_bytes += body_bytes([int(v) for v in flags])
        summary_bytes += body_bytes(packet)
    truth = longest(itertools.chain.from_iterable(flags for _, flags, _ in reports))
    assert best == truth
    if local < truth:
        undercounts += 1

print(len(days), len(months), bridges, undercounts, full_bytes, summary_bytes)
print(windows, two_day)
assert (len(days), len(months), bridges, undercounts, full_bytes, summary_bytes) == (1095, 36, 16, 0, 675742, 13298)
assert windows == 1059 and two_day == [(('LGA', 5), 24, 25, 8, 9)]
PY
```

### Can a complete set of worker replies still leave a flight-delay alert unresolved?

The preceding query counts consecutive **recorded** delays. A different question asks whether there could have been 20 consecutive late flights among all scheduled records when a blank delay is unknown. Keep the same schedule order and allow each blank to qualify or break the streak. A daily worker summarizes both completions: all blanks break the streak for the lower bound, and all blanks qualify for the upper bound. Merge each sequence of summaries in order. Both extremes are attainable under this missing-data assumption. The upper bound is a sensitivity calculation and supplies no evidence that a flight with a blank delay actually departed late.

The CSV has 8,255 blank departure delays across 872 of 1,095 airport-days. Only 258 daily summaries changed between the two completions. Across 36 airport-months, eight still confirmed the threshold, nine ruled it out and 19 were unresolved even with every worker reporting. Only two monthly peak lengths were exact. For May at JFK, the peak was at least 12 and at most 20. Treating blanks as breaks gives a definite answer for the recorded-delay query, but another scan of the same source cannot settle the unknown-delay query.

Append this block to the first daily flight-streak replay. It compares both merged endpoints against full monthly scans.

```python
from collections import Counter
import runpy
checker = runpy.run_path('bench/check-streak-summaries.py')
missing_ids = {int(row['rownames']) for row in csv.DictReader(io.StringIO(raw.decode())) if not row['dep_delay']}
totals = Counter()
changed = []
for key in sorted(months):
    low_packets, high_packets = [], []
    low_flags, high_flags = [], []
    for day, _, _ in months[key]:
        rows = sorted(days[(*key, day)])
        low = [late for _, _, late in rows]
        high = [late or row_id in missing_ids for _, row_id, late in rows]
        for bits, packets in [(low, low_packets), (high, high_packets)]:
            leading = sum(1 for _ in itertools.takewhile(bool, bits))
            trailing = sum(1 for _ in itertools.takewhile(bool, reversed(bits)))
            packets.append([len(bits), leading, trailing, longest(bits)])
        if high != low:
            totals['daysWithBlank'] += 1
        if high_packets[-1] != low_packets[-1]:
            totals['differentPackets'] += 1
        low_flags.extend(low)
        high_flags.extend(high)
    lower = checker['bounds'](low_packets)[0]
    upper = checker['bounds'](high_packets)[1]
    assert (lower, upper) == (longest(low_flags), longest(high_flags))
    totals['exact'] += lower == upper
    verdict = 'pass' if lower >= 20 else 'fail' if upper < 20 else 'unresolved'
    totals[verdict] += 1
    if verdict == 'unresolved':
        changed.append((key, lower, upper))
assert len(missing_ids) == 8255
assert totals == {'daysWithBlank':872, 'differentPackets':258, 'exact':2, 'fail':9, 'unresolved':19, 'pass':8}
assert (('JFK', 5), 12, 20) in changed
print(len(missing_ids), dict(totals))
```

### Which blank flight records should a host ask an outside source to resolve?

The 19 unresolved airport-months contained 5,393 blank departure delays. Only **1,328** lay in a window of 20 consecutive scheduled flights that could still all have been late. The other 4,065 blanks cannot change the alert even if their values become known. This reduces a handoff to records for which new evidence can affect the decision.

A second pass reduces the handoff from 1,328 blanks to **1,287 records whose value can change the alert**. Express each feasible window as the set of blank rows that must all come back late. There were 1,346 windows and 1,080 distinct sets. Removing sets that strictly contain another leaves 808 minimal sets across the 19 airport-months. The other 41 records appear only in redundant windows. They can affect which particular window qualifies, but the yes/no alert is identical for every completion if those records are omitted.

For example, a March Newark window required five blank records, including source row `143624`. A second window required only the other four. Wherever row `143624` appeared, a smaller witness without it already sufficed. For every retained record, the replay verifies a distinguishing completion: mark exactly one minimal set containing that record as late and the alert fires. Flip that record alone and the alert clears.

At JFK in May, only five of 108 blanks mattered. Evidence that all five were late would confirm the alert. Evidence that source row `203579` was below the 15-minute cutoff would rule it out even if every other blank qualified. Both statements are conditional. The CSV provides neither result.

Summed over the 19 months, the smallest sets that could confirm every alert required 99 missing records to come back late. The smallest sets that could clear every alert required 107 records to come back below the cutoff. To confirm, take the feasible 20-flight window with the fewest blanks. To clear, visit feasible windows by ending position and, whenever a window still needs a below-cutoff record, select its rightmost blank. Each selection corresponds to a window whose blank positions are disjoint from those of every previously selected window. Thus every clearing proof needs at least that many records, and the replay verifies that the selected records hit every feasible window. These counts describe sufficient evidence under favorable answers. A source returning a mixture of outcomes can require more lookups.

Append this block to the unknown-delay replay.

```python
totals = Counter()
reductions = Counter()
packets = []
first_example = None
for (origin, month), _, _ in changed:
    flights = [entry for day, _, _ in months[origin, month] for entry in sorted(days[origin, month, day])]
    blank = {i for i, (_, row_id, _) in enumerate(flights) if row_id in missing_ids}
    windows = []
    for stop in range(20, len(flights)+1):
        span = range(stop-20, stop)
        if all(flights[i][2] or i in blank for i in span):
            unknown = blank.intersection(span)
            assert unknown
            windows.append(unknown)
    relevant = set.union(*windows)
    distinct = set(map(frozenset, windows))
    minimal = [w for w in distinct if not any(v < w for v in distinct)]
    pivotal = set().union(*minimal)
    roster = [flights[i][1] for i in sorted(blank)]
    selected = [flights[i][1] for i in sorted(pivotal)]
    ranks = [j for j, i in enumerate(sorted(blank)) if i in pivotal]
    mask = ''.join('1' if i in pivotal else '0' for i in sorted(blank))
    packets.append([roster, selected, ranks, mask])
    # Every original window contains a minimal late witness.
    assert all(any(m <= w for m in minimal) for w in distinct)
    for i in pivotal:
        witness_set = next(m for m in minimal if i in m)
        assert not any(v <= (witness_set - {i}) for v in distinct)
    reductions.update(dict(windows=len(windows), distinct=len(distinct), minimal=len(minimal),
                           pivotal=len(pivotal), redundant=len(relevant - pivotal)))
    if relevant - pivotal and first_example is None:
        i = min(relevant - pivotal)
        w = min((v for v in distinct if i in v), key=lambda v:(len(v), sorted(v)))
        m = min((v for v in minimal if v <= w), key=lambda v:(len(v), sorted(v)))
        first_example = (origin, month, flights[i][1], [flights[j][1] for j in sorted(w)],
                         [flights[j][1] for j in sorted(m)])
    witness = min(windows, key=len)
    hits, packed = set(), set()
    for window in windows:
        if hits.isdisjoint(window):
            assert packed.isdisjoint(window)
            packed.update(window)
            hits.add(max(window))
    assert all(hits & window for window in windows)
    assert longest(flights[i][2] or i in witness for i in range(len(flights))) >= 20
    assert longest(flights[i][2] or (i in blank and i not in hits) for i in range(len(flights))) < 20
    totals.update(dict(blanks=len(blank), relevant=len(relevant), confirm=len(witness), clear=len(hits)))
    if (origin, month) == ('JFK', 5):
        print('JFK May', len(blank), len(relevant), [flights[i][1] for i in sorted(witness)],
              [flights[i][1] for i in sorted(hits)])
assert totals == dict(blanks=5393, relevant=1328, confirm=99, clear=107)
assert reductions == dict(windows=1346, distinct=1080, minimal=808, pivotal=1287, redundant=41)
assert first_example[:3] == ('EWR', 3, 143624)
print(dict(totals), dict(reductions), first_example)
```

### How should the host send flight IDs to an outside evidence worker?

For the 19 unresolved airport-months, requesting all 5,393 blank-delay IDs took 16,198 tokens. Sending just the 1,287 IDs that could change an alert took **3,880 tokens**. Both formats identify rows directly in the pinned flight export.

If the evidence worker already has the same ordered roster of blanks, the host can request exactly those 1,287 rows using 2,593 tokens of zero-based positions or 1,841 tokens of selection masks. Each mask is a JSON string with one digit per blank in schedule order. Without that shared roster, transmitting the roster and mask took **18,039 tokens** for this one lookup, exceeding even the request for all IDs. The mask therefore helps when the worker can derive or reuse the roster independently.

The replay decodes every request to the same ordered source IDs. Counts cover one compact JSON request body plus LF per airport-month, encoded separately with `o200k_base`. Both sides already know the airport-month and snapshot for each message. No provider was contacted and the cost of obtaining or returning the evidence is outside the measurement.

Append this block to the preceding evidence-selection replay with `js-tiktoken` 1.0.21 available to Node.

```python
import subprocess
counter = """
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const packets = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const totals = [0,0,0,0];
for (const packet of packets) {
  const bodies = packet.map(body => JSON.stringify(body) + '\\n');
  const [roster, selected, ranks, mask] = bodies.map(s => JSON.parse(s));
  assert.equal(mask.length, roster.length);
  assert.deepEqual(ranks.map(i => roster[i]), selected);
  assert.deepEqual(roster.filter((_, i) => mask[i] === '1'), selected);
  bodies.forEach((s,i) => totals[i] += enc.encode(s).length);
}
assert.deepEqual(totals, [16198, 3880, 2593, 1841]);
console.log(totals);
"""
subprocess.run(['node', '-e', counter], input=json.dumps(packets), text=True, check=True)
```

### Can the coordinator settle a delay alert when one day is offline?

Suppose the coordinator retains the daily schedule counts, and one airport-day worker has yet to report its delay flags. To bound the month's longest streak, fill that day's known positions first with all on-time flags and then with all late flags. Changing any flag from on-time to late can only preserve or extend the longest streak, so both endpoints are attainable. A missing report for a nonempty day must retain its place between the surviving reports.

Withhold each of the 1,095 daily reports in turn. None of the resulting intervals gives an exact monthly peak. For an alert at 20 consecutive late flights, the surviving evidence confirms 243 alerts. The other 852 cases need more evidence, and none can rule out an alert. The replay checks both bounds against full ordered flight flags and enumerates all completions of 900 small cases, including empty days and streaks spanning both edges of the missing day.

Append this block to the first delay-streak replay, which builds `months` and defines `longest`.

```python
def merged_peak(packets):
    carry = peak = 0
    for size, leading, trailing, internal in packets:
        peak = max(peak, internal, carry + leading)
        carry = carry + size if leading == size else trailing
    return peak

outages = exact = settled_yes = settled_no = 0
for reports in months.values():
    packets = [packet for _, _, packet in reports]
    observed = merged_peak(packets)
    for pos, (day, flags, packet) in enumerate(reports):
        n = len(flags)
        ends = []
        for value in [False, True]:
            substitute = [n, n, n, n] if value else [n, 0, 0, 0]
            bound = merged_peak(packets[:pos] + [substitute] + packets[pos+1:])
            truth = longest(itertools.chain.from_iterable(
                itertools.repeat(value, n) if i == pos else bits
                for i, (_, bits, _) in enumerate(reports)))
            assert bound == truth
            ends.append(bound)
        lower, upper = ends
        assert lower <= observed <= upper
        outages += 1
        exact += lower == upper
        settled_yes += lower >= 20
        settled_no += upper < 20
print(outages, exact, settled_yes, settled_no, outages - settled_yes - settled_no)
assert (outages, exact, settled_yes, settled_no) == (1095, 0, 243, 0)

def packet(bits):
    leading = sum(1 for _ in itertools.takewhile(bool, bits))
    trailing = sum(1 for _ in itertools.takewhile(bool, reversed(bits)))
    return [len(bits), leading, trailing, longest(bits)]

short = [bits for n in range(4) for bits in itertools.product([False, True], repeat=n)]
for left, right, n in itertools.product(short, short, range(4)):
    possible = [longest(left + gap + right) for gap in itertools.product([False, True], repeat=n)]
    for fill, endpoint in [(False, min(possible)), (True, max(possible))]:
        assert merged_peak([packet(left), packet((fill,) * n), packet(right)]) == endpoint
```

### Is a yes/no retry cheaper than recovering a missing day's streak summary?

For the 852 unresolved 20-flight alerts above, the coordinator can send the airport, month, day, threshold, trailing streak before the missing day and leading streak after it. The worker checks its ordered flags with those two runs attached and returns a JSON integer, 1 or 0. This works because the coordinator already ruled out a qualifying streak entirely in the surviving days. Three replies confirmed an alert and 849 cleared one. Each agreed with a full monthly scan.

| Retry protocol | Request tokens | Reply tokens | Total |
| --- | ---: | ---: | ---: |
| Airport and date, return four-integer summary | 6,816 | 7,668 | 14,484 |
| Airport, date, threshold and both boundary counts, return verdict | 11,928 | 1,704 | 13,632 |

The longer question consumed six extra tokens per retry. The verdict saved seven reply tokens, leaving a net saving of one token in each case. These counts use a pre-agreed meaning for each packet, compact JSON plus LF, and separate `o200k_base` encodings for requests and replies. Recovering the summary also lets the coordinator answer future thresholds for the same ordered flights.

Run this after the daily summary and outage blocks with `js-tiktoken` 1.0.21 available to Node.

```python
import subprocess
exchanges = []
yes = 0
for (origin, month), reports in sorted(months.items()):
    packets = [summary for _, _, summary in reports]
    flags_by_day = [flags for _, flags, _ in reports]
    truth = longest(itertools.chain.from_iterable(flags_by_day)) >= 20
    for i, (day, flags, (n, _, _, _)) in enumerate(reports):
        before = packets[:i]
        after = packets[i+1:]
        lower = merged_peak(before + [[n, 0, 0, 0]] + after)
        upper = merged_peak(before + [[n, n, n, n]] + after)
        if lower >= 20 or upper < 20:
            continue
        left = 0
        for size, leading, trailing, _ in reversed(before):
            left += trailing
            if trailing < size:
                break
        right = 0
        for size, leading, trailing, _ in after:
            right += leading
            if leading < size:
                break
        request = [origin, month, day, 20, left, right]
        airport, m, d, threshold, carry_in, carry_out = json.loads(json.dumps(request))
        local = [late for _, _, late in sorted(days[airport, m, d])]
        verdict = longest(itertools.chain(itertools.repeat(True, carry_in), local,
                                          itertools.repeat(True, carry_out))) >= threshold
        assert verdict == truth
        yes += verdict
        exchanges.append([request[:3], packet(local), request, int(verdict)])
assert (len(exchanges), yes) == (852, 3)
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const totals = [0, 0, 0, 0];
let wins = 0, ties = 0, losses = 0;
for (const row of rows) {
  const sizes = row.map(body => enc.encode(JSON.stringify(body) + '\\n').length);
  sizes.forEach((size, i) => totals[i] += size);
  const delta = sizes[2] + sizes[3] - sizes[0] - sizes[1];
  if (delta < 0) wins++; else if (delta === 0) ties++; else losses++;
}
require('node:assert/strict').deepEqual([...totals, wins, ties, losses], [6816, 7668, 11928, 1704, 852, 0, 0]);
console.log(totals, wins, ties, losses);
"""
subprocess.run(['node', '-e', counter], input=json.dumps(exchanges), text=True, check=True)
```

### Does the BGL retry rule settle flight-delay alerts on the first reply?

Withhold each pair of days within the same airport-month and check for 20 consecutive departures delayed by at least 15 minutes. Of 16,119 simulated outages, 12,551 needed more evidence. Every day in this archive contained at least 171 scheduled flights. As long as one day remained missing, its flights alone could contain the full streak. A single retry could therefore confirm a real alert but could never rule one out.

| Policy on the 12,551 unresolved pairs | Requests | Cases settled on first reply |
| --- | ---: | ---: |
| Ask both candidates in parallel | 25,102 | — |
| Ask the earlier candidate first | 25,055 | 47 |
| Ask the checker’s `--next-retry` candidate first | 25,023 | 79 |
| Choose with knowledge of both recorded replies | 25,010 | 92 |

The selector saved 79 requests compared with parallel retry. In the remaining 12,472 cases it needed a second round. Even the hindsight policy could save only 92 requests. For example, with October 3 and 11 missing at Newark, the selector picked October 3. Its longest streak was five. October 11 alone would have confirmed the alert with a streak of 25. A successful retry order in one archive does not predict the traffic or response time in another.

Append this block to the first flight delay-streak replay. It compares each first-reply verdict with a direct scan of the complete airport-month. Counts cover retry requests only.

```python
import runpy
from collections import Counter
api = runpy.run_path('bench/check-streak-summaries.py')
stats = Counter()
example = None
for (origin, month), reports in sorted(months.items()):
    packets = [p for day, flags, p in reports]
    truth = longest(itertools.chain.from_iterable(flags for day, flags, p in reports)) >= 20
    for pair in itertools.combinations(range(len(packets)), 2):
        rows = packets.copy()
        for i in pair:
            rows[i] = [packets[i][0]]
        lo, hi = api['bounds'](rows)
        stats['outages'] += 1
        if lo >= 20 or hi < 20:
            assert (lo >= 20) == truth
            continue
        stats['unresolved'] += 1
        candidates = api['candidate_retries'](rows, 20)
        settled = set()
        for i in candidates:
            restored = rows.copy()
            restored[i] = packets[i]
            low, high = api['bounds'](restored)
            if low >= 20 or high < 20:
                assert (low >= 20) == truth
                settled.add(i)
        chosen = api['next_retry'](rows, candidates)
        assert api['retry_outcomes'](rows, chosen, 20) == {'canConfirm': True, 'canClear': False}
        stats['parallel'] += len(candidates)
        stats['earlier'] += 1 if min(candidates) in settled else 2
        stats['selector'] += 1 if chosen in settled else 2
        stats['hindsight'] += 1 if settled else 2
        if chosen in settled:
            stats['confirmed' if truth else 'cleared'] += 1
        elif settled and example is None:
            example = (origin, month, [reports[i][0] for i in pair], reports[chosen][0],
                       [reports[i][0] for i in sorted(settled)], truth)
assert dict(stats) == dict(outages=16119, unresolved=12551, parallel=25102, earlier=25055,
                           selector=25023, hindsight=25010, confirmed=79)
assert example == ('EWR', 10, [3,11], 3, [11], True)
assert min(p[0] for reports in months.values() for _,_,p in reports) == 171
print(dict(stats), example)
```

### Can a worker decide a streak alert from out-of-order replies?

In a synthetic live trial, the coordinator assigned three slices in source order. The first and third replied in reverse order and the middle slice was missing. Groq's `openai/gpt-oss-120b` named the missing slice and correctly reported a peak of five once its retry arrived. Before the retry, the worker added the two surviving boundary runs and reported a peak of three. That overlooks the unknown positions between those runs. The feasible pre-retry peaks were two, three and five, so the threshold-five verdict was unresolved. The recorded grade was incorrect.

The worker cited the three capture line numbers, used `read_file`, and made two requests with 834 input and 872 output tokens. A coordinator can use the keyed checker to decide the alert and send its result to a worker if an explanation is needed. This single trial measured worker usage only. [Saved task, capture, answer and review](bench/receipts/streak-roster-retry.json)

```python
import itertools, json, runpy
from pathlib import Path
receipt = json.loads(Path('bench/receipts/streak-roster-retry.json').read_text(encoding='utf-8'))
roster, first, retry = [json.loads(line.split(' = ', 1)[1]) for line in receipt['terminalOutput'].splitlines()]
checker = runpy.run_path('bench/check-streak-summaries.py')
for name, rows in [('before', first), ('after', first + [retry])]:
    bounds = checker['bounds'](checker['order_replies'](roster, rows))
    assert list(bounds) == receipt['expected'][name]
peaks = [max(map(len, ('011' + ''.join(mid) + '10').split('0'))) for mid in itertools.product('01', repeat=2)]
assert peaks == [2, 2, 3, 5]
```

### Which flight should a coordinator reopen first when one carrier is offline?

For each airport-day in the pinned flights export, hide one scheduled carrier's delay flags and ask whether five consecutive departures in scheduled order had a recorded departure delay of at least 15 minutes. Break schedule ties by source row ID. A blank delay counts as false under this recorded-delay rule. The coordinator already holds the schedule, carrier assignments and the other carriers' flags.

Of 11,864 single-carrier outages, 2,034 needed more evidence. Asking for every initially pivotal flight would retrieve 26,483 flags. Asking for one flight at a time and recomputing after each answer took 8,772 checks when starting with the planner's first confirmation ID, or 7,585 when starting with its first clearance ID. Every final alert agreed with a full-file scan. The clearance rule saved 1,187 individual checks against confirmation-first. Each adaptive check costs a round trip, while the pivotal flags for an outage can be requested together. These figures measure retrieved flags only.

A coordinator can also request the entire current clearance set and replan once per reply. Here each request is a JSON array of source row IDs and each reply is an equally long array of 0/1 flags in request order. The worker already has the pinned CSV and both sides know the flag rule. Each compact body ends with LF and is tokenized separately with `o200k_base`.

| Request strategy | Flags retrieved | Round trips | Request tokens | Reply tokens | Total body tokens |
|---|---:|---:|---:|---:|---:|
| All initially pivotal flights | 26,483 | 2,034 | 81,388 | 55,000 | 136,388 |
| First confirmation ID | 8,772 | 8,772 | 35,058 | 26,316 | 61,374 |
| First clearance ID | 7,585 | 7,585 | 30,314 | 22,755 | 53,069 |
| Entire current clearance set | 9,556 | 2,985 | 31,617 | 22,097 | 53,714 |

Batching the clearance set costs 645 additional body tokens across the study and removes 4,600 round trips. Prompts, tool framing, inference and elapsed time are outside these counts.

A simulated order error changes the result even when the worker returns every requested flag. Across the 2,034 all-pivotal replies, reversing flag order while assigning by position changed at least one flight in 1,209 replies. It missed 96 real alerts and raised 73 false alerts. Reversing the order of `[ID, boolean]` pairs and joining by ID preserved every verdict. These are outcomes of deliberately reversing every reply. They do not estimate how often workers return replies out of order.

Encoding also matters for an ordered channel. Plain JSON boolean arrays in request order cost 30,551 reply tokens across those same outages, compared with 55,000 for numeric 0/1 arrays. Reversed `[ID, boolean]` replies cost 107,871 reply tokens and support out-of-order delivery. Each format uses the same 81,388 request tokens. The coordinator already knows which pinned export supplies the IDs.

A worker can include every ID once and group the IDs by flag. Send two lists in the agreed order `[false IDs, true IDs]`. The coordinator checks each ID against the outstanding request, requires full coverage, and restores the flags in request order. With IDs reversed within each list, this used 82,916 reply tokens and recovered all 26,483 flags. It saved 24,955 reply tokens overall versus sending one ID/boolean pair per flight. It was smaller on 1,546 replies, tied on 143 and larger on 345. Reordering IDs within a list preserves their meaning. Moving an ID to the wrong list changes its verdict even when coverage passes. This complete-reply format assumes both lists arrive together.

Set `MINIONS_FLIGHTS_CSV` to the pinned CSV path and run this block from the package root with js-tiktoken 1.0.21 available to Node.

```python
import csv, hashlib, os, runpy
from collections import defaultdict, Counter
from pathlib import Path

source = Path(os.environ['MINIONS_FLIGHTS_CSV'])
assert hashlib.sha256(source.read_bytes()).hexdigest() == 'b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42'
plan = runpy.run_path('bench/plan-streak-evidence.py')['plan']
days = defaultdict(list)
with source.open(newline='', encoding='utf-8') as stream:
    for r in csv.DictReader(stream):
        key = (r['origin'], int(r['month']), int(r['day']))
        days[key].append((int(r['sched_dep_time']), int(r['rownames']), r['carrier'],
                          bool(r['dep_delay']) and int(r['dep_delay']) >= 15))
import json, subprocess
exchanges = defaultdict(list)
counts = Counter()
for rows in days.values():
    rows.sort()
    truth = {i: flag for _, i, _, flag in rows}
    expected = 'pass' if '11111' in ''.join(str(int(f)) for f in truth.values()) else 'fail'
    for carrier in sorted({c for _, _, c, _ in rows}):
        visible = [[i, None if c == carrier else f] for _, i, c, f in rows]
        initial = plan(visible, 5)
        counts['outages'] += 1
        if initial['verdict'] != 'unresolved':
            assert initial['verdict'] == expected
            continue
        counts['unresolved'] += 1
        counts['pivotal'] += len(initial['pivotalIds'])
        positions = {i: pos for pos, (i, _) in enumerate(visible)}
        for policy, field, width in [('all pivotal', 'pivotalIds', None), ('confirm one', 'confirmIds', 1),
                                     ('clear one', 'clearIds', 1), ('clear together', 'clearIds', None)]:
            state = [r.copy() for r in visible]
            result = initial
            while result['verdict'] == 'unresolved':
                ids = result[field][:width]
                reply = [int(truth[i]) for i in ids]
                if policy == 'all pivotal':
                    keyed = list(zip(ids, map(bool, reply), strict=True))
                    assert plan(visible, 5, dict(reversed(keyed)))['verdict'] == expected
                    misplaced = dict(zip(ids, map(bool, reversed(reply)), strict=True))
                    observed = plan(visible, 5, misplaced)['verdict']
                    assert observed in ('pass', 'fail')
                    counts['assignments_changed'] += misplaced != dict(keyed)
                    if observed != expected:
                        counts['false_' + observed] += 1
                exchanges[policy].append([ids, reply])
                for i, flag in zip(ids, reply, strict=True):
                    assert state[positions[i]][1] is None
                    state[positions[i]][1] = bool(flag)
                if width == 1:
                    counts[field] += 1
                result = plan(state, 5)
            assert result['verdict'] == expected
print(dict(counts))
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const groups = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
function decodeGroups(ids, body) {
  const lists = JSON.parse(body);
  if (!Array.isArray(lists) || lists.length !== 2 || !lists.every(Array.isArray))
    throw Error('expected two ID lists');
  const [no, yes] = lists;
  const remaining = new Set(ids);
  const decoded = new Map();
  for (const [flag, list] of [[false, no], [true, yes]]) {
    for (const id of list) {
      if (!remaining.delete(id)) throw Error('unexpected or repeated ID');
      decoded.set(id, flag);
    }
  }
  if (remaining.size) throw Error('missing ID');
  return decoded;
}
const assert = require('node:assert/strict');
for (const bad of [[[10], [20], [999]], [[10, 20]], ["", [10, 20]], null])
  assert.throws(() => decodeGroups([10, 20], JSON.stringify(bad)), /expected two ID lists/);
assert.deepEqual([...decodeGroups([10, 20], '[[20,10],[]]').values()], [false, false]);
assert.throws(() => decodeGroups([10, 20], '[[10],[]]'), /missing ID/);
assert.throws(() => decodeGroups([10, 20], '[[10],[10]]'), /repeated ID/);
assert.throws(() => decodeGroups([10, 20], '[[10],[30]]'), /unexpected/);
for (const [policy, exchanges] of Object.entries(groups)) {
  let requests = 0, replies = 0, flags = 0, booleans = 0, keyed = 0;
  let grouped = 0, cheaper = 0, tied = 0;
  for (const [ids, bits] of exchanges) {
    requests += enc.encode(JSON.stringify(ids) + '\\n').length;
    replies += enc.encode(JSON.stringify(bits) + '\\n').length;
    if (policy === 'all pivotal') {
      booleans += enc.encode(JSON.stringify(bits.map(Boolean)) + '\\n').length;
      const pairs = ids.map((id, i) => [id, Boolean(bits[i])]).reverse();
      const pairTokens = enc.encode(JSON.stringify(pairs) + '\\n').length;
      keyed += pairTokens;
      const groups = [[], []];
      for (const [id, flag] of pairs) groups[Number(flag)].push(id);
      const body = JSON.stringify(groups) + '\\n';
      const decoded = decodeGroups(ids, body);
      if (!ids.every((id, i) => decoded.get(id) === Boolean(bits[i]))) throw Error('wrong flag');
      const groupTokens = enc.encode(body).length;
      grouped += groupTokens;
      if (groupTokens < pairTokens) cheaper++;
      if (groupTokens === pairTokens) tied++;
    }
    flags += bits.length;
  }
  if (policy === 'all pivotal') console.log('boolean, keyed, grouped tokens and grouped wins/ties', booleans, keyed, grouped, cheaper, tied);
  console.log(policy, flags, exchanges.length, requests, replies, requests + replies);
}
"""
subprocess.run(['node', '-e', counter], input=json.dumps(exchanges), text=True, check=True)
```

### What does it cost to reopen the nine flights behind the delay streak?

Tokenizing each of the 1,095 daily reply bodies separately with `o200k_base` gave 674,647 tokens for numeric flag arrays, 114,823 for the same flags packed into JSON strings of zeroes and ones, and 9,855 for the four-integer summaries. A host that needs to answer other questions about individual flights can still use the digit strings to recover every flag in schedule order.

For the May 24–25 LaGuardia result, the coordinator requested the last eight source row IDs from May 24 and the first ID from May 25. Both requests carried the airport and date. Together the requests cost 24 tokens and the two replies cost 29. The 53-token follow-up identifies the nine rows to reopen in the pinned CSV. These are serialized message bodies including a final LF. Prompts, transport framing and model inference are outside the measurement.

To replay, append this block to the preceding Python program before its closing `PY`. Node must be able to resolve `js-tiktoken` 1.0.21.

```python
import subprocess
bodies = {'flags': [], 'digits': [], 'summary': [], 'requests': [], 'ids': []}
for reports in months.values():
    for day, flags, packet in reports:
        bodies['flags'].append([int(flag) for flag in flags])
        bodies['digits'].append(''.join('1' if flag else '0' for flag in flags))
        bodies['summary'].append(packet)

(origin, month), first, second, _, length = two_day[0]
packets = {day: packet for day, _, packet in months[origin, month]}
for day, side, count in [(first, 'last', packets[first][2]), (second, 'first', packets[second][1])]:
    request = [origin, month, day, side, count]
    bodies['requests'].append(request)
    airport, m, d, edge, n = json.loads(json.dumps(request))
    rows = sorted(days[airport, m, d])
    selected = rows[-n:] if edge == 'last' else rows[:n]
    assert count > 0 and all(late for _, _, late in selected)
    bodies['ids'].append([row_id for _, row_id, _ in selected])
assert sum(map(len, bodies['ids'])) == length
assert bodies['ids'] == [[215784, 215849, 215835, 215858, 215854, 214915, 215819, 215851], [215926]]
print(bodies['requests'], bodies['ids'])
counter = """
const {getEncoding} = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const groups = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const expected = {flags:674647, digits:114823, summary:9855, requests:24, ids:29};
for (const [name, bodies] of Object.entries(groups)) {
  const total = bodies.reduce((sum, body) => sum + enc.encode(JSON.stringify(body) + '\\n').length, 0);
  require('node:assert/strict').equal(total, expected[name]);
  console.log(name, total);
}
"""
subprocess.run(['node', '-e', counter], input=json.dumps(bodies), text=True, check=True)
```

### Can a cached airport-day summary settle a search after a worker goes offline?

An auditor asks whether any scheduled flight for a given carrier and date has a blank arrival delay. The 2013 export has 5,432 distinct carrier-days, of which 1,935 contain a match. Assign one worker to each origin and withhold one worker's search results. A match from either responding worker settles the question immediately. If both report zero, the host can certify zero when its complete schedule roster shows that the offline airport had no flights for this carrier-day.

| Offline airport | Match found | Zero from roster | Unresolved | Would be false zeros | Cleared by cached summary | Still need carrier-specific evidence |
|---|---:|---:|---:|---:|---:|---:|
| Newark | 1,602 | 1,409 | 2,421 | 333 | 308 | 2,113 |
| JFK | 1,628 | 1,607 | 2,197 | 307 | 439 | 1,758 |
| LaGuardia | 1,375 | 1,060 | 2,997 | 560 | 276 | 2,721 |

Before the outage, each airport can send 365 bits indicating which dates had **any** blank arrival delay across all carriers. A clear bit proves zero for every carrier on that date. A set bit leaves the carrier's identity open. Across the three simulated outages, the summaries settled 1,023 of 7,615 unresolved carrier-day queries. The unit here is a query under a particular outage; the same carrier-day can appear in multiple scenarios. Each binary payload takes 46 bytes with January 1 at bit zero. The coordinator already knows the airport, year, export revision, and bit order. A missing or stale payload provides no clearance.

Run `python bench/replay-airport-outages.py flights.csv` from the checkout. The command verifies the pinned export and reports the outcome of each airport outage.

### What does complete carrier-day coverage cost before an airport outage?

A coordinator that already holds the complete schedule can cache one bit per scheduled carrier-day at each airport. A set bit means at least one flight has a blank arrival delay. During an outage the coordinator combines the cached flags with matches from the responding workers. A second encoding starts with the preceding 46-byte airport-day summary and sends carrier bits only for dates whose summary bit is set. This lets the receiver use the first message on its own or cache both for complete coverage.

| Airport | Scheduled carrier-days | Carrier-days on dates with a match | Direct bitmap bytes | Additional bytes after daily summary | Total two-part bytes |
|---|---:|---:|---:|---:|---:|
| Newark | 3,900 | 3,492 | 488 | 437 | 483 |
| JFK | 3,627 | 3,033 | 454 | 380 | 426 |
| LaGuardia | 4,337 | 3,990 | 543 | 499 | 545 |

Both encodings reproduced all 5,432 citywide carrier-day answers under each of three single-airport outages. The direct bitmaps cost 1,485 bytes in total. The two-part encoding cost 1,454 bytes. At JFK it saved 28 bytes because dates with zero matches eliminated 594 carrier-day flags. At LaGuardia it eliminated 347 flags, saving 44 packed bytes but adding the 46-byte daily summary. If the daily packet is already cached, only the additional column needs transferring. All sizes are raw binary payloads. The parent and worker must agree on the export, airport, sorted carrier/month/day roster, year and bit order. A same-length packet from a different roster can pass the length check.

The same command verifies both reconstructed flag sets against the complete table and reports each bitmap size.

### Does the smaller airport bitmap cost fewer worker tokens?

For this export, the 1,485-byte direct bitmap cost **1,079 tokens** across three labelled JSON replies. Joining the daily and residual bitmaps reduced the binary payload to 1,454 bytes but raised the cost to **1,092 tokens**. Sending the daily and residual as separate messages cost **1,131 tokens**. If all three daily messages are already cached, the additional residual replies cost 999 tokens.

| Airport | Direct | Daily only | Residual only | Joined in one reply | Daily and residual in separate replies |
|---|---:|---:|---:|---:|---:|
| EWR | 353 | 45 | 324 | 359 | 369 |
| JFK | 311 | 47 | 272 | 314 | 319 |
| LGA | 415 | 40 | 403 | 419 | 443 |
| Total | 1,079 | 132 | 999 | 1,092 | 1,131 |

Each reply is a compact JSON array containing the airport, encoding label and standard Base64 payload, followed by one LF. The joined form encodes the 46 daily bytes immediately followed by the residual bytes. The parent already holds the shared roster, export identity and decoding rules from the preceding study. Counts use js-tiktoken 1.0.21 with o200k_base on each message separately. Prompts, tool envelopes, provider usage and billing are outside this measurement.

To reproduce the token columns, install `js-tiktoken@1.0.21` in a scratch directory and run `python <checkout>/bench/replay-airport-outages.py <path-to-flights.csv> --tokens` from there.

### How much must the host cache to recover one missing airport worker?

If the host needs every airport's individual verdicts, it can keep all three direct bitmaps (1,485 bytes). Alternatively it can cache their bytewise XOR, padding shorter packets at the end with zeros. This takes 543 bytes, the size of the largest airport bitmap. After one outage, XOR the two surviving packets with the cached packet and trim to the missing airport's known roster length. Positions within each bitmap use that airport's own roster. The host can combine the restored verdicts by carrier and date after decoding.

| Offline airport | Cached parity bytes | Surviving reply bytes needed | Cache plus one recovery |
|---|---:|---:|---:|
| EWR | 543 | 997 | 1,540 |
| JFK | 543 | 1,031 | 1,574 |
| LGA | 543 | 942 | 1,485 |

The 942-byte cache saving trades storage for access to both surviving packets. If they already accompanied the workers' responses, the coordinator can reuse them. If it must fetch them during the outage, the middle column counts those payload bytes. Building the parity packet requires access to all three original packets before the outage. Each input must use the same assigned revision and roster ordering as at recovery. With two missing workers, flipping the same bit in both missing packets leaves their XOR unchanged.

For the narrower question “did any airport have a missing delay?”, a coordinator can cache one bit for each of the 5,432 citywide carrier-days. That costs 679 bytes and answers every query without a surviving worker. It discards airport attribution. Run `python bench/replay-airport-outages.py flights.csv --parity` to reproduce all three cache sizes and check each recovered airport packet byte for byte against the full scan. These figures count raw payloads and exclude packet headers, roster distribution, and model usage.

### Which citywide answers survive two airport outages?

Keep the 543-byte parity cache, the original ordered airport rosters and a single surviving airport reply. For each of the 5,432 carrier-days, ask if any airport had a flight with a missing arrival delay. The pinned export's `--parity` replay classifies each question using just those inputs, then checks every settled answer against the complete export.

With two airports offline, the compact cache also checks the tail of the surviving reply. Beyond both missing roster lengths, the cached bit must equal the surviving bit. Across the three possible survivors, this detects 437 of 11,864 single-bit reply flips: all 437 are in the LGA tail (4,337 entries versus 3,900 for EWR and 3,627 for JFK). Every earlier flipped bit admits a different assignment to a missing airport. The check assumes the cached parity and roster lengths are correct.

| Surviving airport | Definitely a match | Definitely zero | Unresolved |
|---|---:|---:|---:|
| EWR | 995 | 915 | 3,522 |
| JFK | 787 | 702 | 3,943 |
| LGA | 1,248 | 1,180 | 3,004 |

XOR the survivor's packet out of the cache. A position beyond one offline roster's end now gives the other airport's bit directly. Where both offline rosters have an entry, an odd residual bit proves a citywide match if both entries name the same carrier-day. Different carrier-days at that position can each have a match in some completion. These classifications apply to individual queries; different possible matches can require incompatible completions.

For example, with Newark online, slot zero of each missing packet belongs to a different carrier-day: JFK's is 9E on January 1, LaGuardia's is 9E on January 2. Both bits are one in the pinned export. Changing both to zero gives the same parity and Newark reply. Newark and LaGuardia have no January 1 entry for 9E, so these two completions give opposite citywide answers for January 1. A coordinator needing a definite answer for every carrier-day can use the 679-byte citywide cache described above.

### Does a common carrier-day order improve recovery?

Give each of the 5,432 citywide carrier-days its own parity bit. For each key, XOR the airport flags, using zero for any airport without scheduled service. The cache grows from 543 to **679 bytes**. Surviving airports still send their compact local replies. With one airport offline, the coordinator recovers that airport's complete flag bitmap by XORing out the two peers at their scheduled keys. The replay checks all three reconstructed bitmaps against the originals. Before that comparison, the decoder rejects any residual flag at a key outside the offline airport's schedule. With two airports offline, a key served only by the survivor must agree with its reported flag. Both checks use the existing schedules and packets. A flipped bit at a shared key can still describe a valid alternative set of airport flags.

With two airports offline, an observed match or odd citywide parity proves a match. If the survivor has no match and parity is even, the schedule settles the answer unless both missing airports served that carrier-day. In that last case both missing bits can be zero or both can be one. Run the same `--parity` replay to compare these answers with the compact parity cache above.

| Surviving airport | Confirmed match | Confirmed zero | Unresolved | Previously unresolved, now settled | Previously settled, now unresolved |
|---|---:|---:|---:|---:|---:|
| EWR | 1,788 | 2,301 | 1,343 | 2,179 | 0 |
| JFK | 1,622 | 2,036 | 1,774 | 2,174 | 5 |
| LGA | 1,865 | 2,055 | 1,512 | 1,492 | 0 |

One of the five lost answers is Southwest (WN) on September 12. EWR and LGA both had a missing arrival delay. In compact parity, the LGA bit sits at position 3,911 (one-based), beyond EWR's 3,900-entry roster. Subtracting JFK's contribution reveals that LGA bit directly. In aligned parity the two positive bits cancel, giving the same observation as two zeroes. For a coordinator interested only in the citywide yes/no answers, the 679-byte direct citywide cache answers every query. Aligned parity at the same size also supports airport-level recovery when exactly one worker is missing.

#### How small is the reply when one airport comes back?

After two outages, each unresolved carrier-day has two possible explanations. Both missing airports served it, the surviving airport reported no match (or had no service), and the aligned parity is even. The two missing flags must therefore agree. Either returning airport can settle the citywide question with its own bit. The coordinator requests unresolved keys in that airport's schedule order and reads the returned bits in the same order.

| Airport that stayed online | Unresolved carrier-days | Selective reply bytes | Full reply bytes by returning airport |
| --- | ---: | ---: | --- |
| EWR | 1,343 | 168 | JFK 454, LGA 543 |
| JFK | 1,774 | 222 | EWR 488, LGA 543 |
| LGA | 1,512 | 189 | EWR 488, JFK 454 |

The selective reply helps when the worker's output is capped. For a round-trip byte budget, the request matters too. A bitmap specifying the requested positions costs exactly as many bytes as the returning airport's full flag bitmap. With EWR online and JFK returning, the selection costs 454 bytes to send and 168 bytes to answer. A full retry returns all flags in 454 bytes when the request already identifies the roster. These are raw bitmap sizes, excluding command and transport overhead. The pinned `--parity` replay reconstructs all 5,432 citywide answers for every choice of surviving and returning airport.

A worker that already holds both missing airports' schedules can derive a shorter reply from the outage identities alone. It sends its own flags for the carrier-days served by both airports, in the agreed carrier/month/day order. This includes every unresolved key. The coordinator uses those bits only for its unresolved keys and keeps its previously settled answers.

| Airports offline initially | Shared carrier-days | Reply from either returning worker | Full reply from each worker, in listed order |
| --- | ---: | ---: | ---: |
| JFK and LGA | 2,903 | 363 bytes | 454 / 543 bytes |
| EWR and LGA | 3,248 | 406 bytes | 488 / 543 bytes |
| EWR and JFK | 3,164 | 396 bytes | 488 / 454 bytes |

On the pinned export, this saves 58 to 180 raw bytes per retry against a full reply, with exact recovery in all six scenarios. It requires the same schedule snapshot at both ends. These figures exclude distributing that schedule and sending the short command that identifies the outage.

How much does the retry cost when the request also enters model context? Add `--tokens` to the parity replay. Each cell below counts the request and reply as separate compact JSON messages, each ending in LF, using js-tiktoken 1.0.21 and o200k_base. The full request names the returning airport and asks for its flat bitmap. The shared-schedule request also names the peer that remains offline. The selective request supplies a base64 selection bitmap. Each reply includes the airport, reply type and base64 flags.

| Stayed online | Returning | Full request + reply | Shared schedule | Selective bitmap |
| --- | --- | ---: | ---: | ---: |
| EWR | JFK | 6 + 311 | 9 + 290 | 348 + 104 |
| EWR | LGA | 6 + 415 | 9 + 318 | 362 + 104 |
| JFK | EWR | 6 + 353 | 9 + 313 | 390 + 147 |
| JFK | LGA | 6 + 415 | 9 + 345 | 405 + 147 |
| LGA | EWR | 6 + 353 | 9 + 310 | 348 + 90 |
| LGA | JFK | 6 + 311 | 9 + 289 | 356 + 90 |

The shared schedule saves 18 to 94 tokens per exchange against the full retry. The selective bitmap gives the shortest reply in every case, but specifying the selection makes all six exchanges larger than a full retry. These counts cover the two message bodies. Model prompts, tool envelopes, worker reasoning and initial schedule distribution are outside the measurement.




### Which corrupted airport replies change the citywide answer?

With one airport offline, flip one meaningful bit in one surviving reply and keep the cached city-aligned parity intact. The pinned export has **23,728** such cases over the six ordered airport pairs. The schedule check catches **5,098 (21.5%)**. Among the **18,630** consistent-looking replies, **8,198** create a false citywide match, **1,060** hide a real one, and **9,372** preserve the citywide answer while assigning the wrong flag to both the responding and missing airports.

| Missing | Damaged reply | Rejected by schedule | False citywide yes | False citywide no | Citywide answer preserved |
|---|---|---:|---:|---:|---:|
| EWR | JFK | 463 | 1,442 | 70 | 1,652 |
| EWR | LGA | 1,089 | 1,461 | 313 | 1,474 |
| JFK | EWR | 736 | 1,442 | 70 | 1,652 |
| JFK | LGA | 1,434 | 1,196 | 147 | 1,560 |
| LGA | EWR | 652 | 1,461 | 313 | 1,474 |
| LGA | JFK | 724 | 1,196 | 147 | 1,560 |

On a shared key, changing a peer bit also toggles the inferred missing bit. A third airport with a real match can therefore mask damage to both airport flags. The counts weight each possible bit position once per missing airport. They measure detection coverage for this fault model and export. Estimating operational risk also requires knowing how often and where corruption occurs.

Run beside the pinned export. Each aligned coordinate decodes independently, so only the changed carrier-day needs to be evaluated for each fault.

```python
from collections import defaultdict, Counter
from itertools import permutations
from pathlib import Path
import csv, hashlib

path = Path("flights.csv")
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
scheduled, blank = defaultdict(set), defaultdict(set)
with path.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        key = row["carrier"], int(row["month"]), int(row["day"])
        scheduled[key].add(row["origin"])
        if not row["arr_delay"]:
            blank[key].add(row["origin"])
airports = {"EWR", "JFK", "LGA"}
total = Counter()
for offline, peer in permutations(sorted(airports), 2):
    other, = airports - {offline, peer}
    counts = Counter()
    for key, serving in scheduled.items():
        if peer not in serving:
            continue
        flags = blank[key]
        flipped = peer not in flags
        restored = (len(flags) % 2) ^ flipped ^ (other in flags)
        if offline not in serving:
            assert restored
            counts["caught"] += 1
            continue
        assert restored != (offline in flags)
        city = bool(restored or flipped or other in flags)
        counts["false yes"] += city and not bool(flags)
        counts["false no"] += not city and bool(flags)
        counts["same city"] += city == bool(flags)
    assert sum(counts.values()) == sum(peer in s for s in scheduled.values())
    total.update(counts)
    print(offline, peer, *(counts[k] for k in ("caught", "false yes", "false no", "same city")))
print(dict(total), sum(total.values()))
```

### Can a coordinator repair one damaged airport reply without fetching it again?

For the preceding bitmap study, **five extra bytes** of trusted cache suffice to locate and fix one flipped payload bit per responding airport. At cache creation, XOR the one-based positions of all set bits in each airport's packet and save one additional bit for its overall parity. EWR and JFK each need 12 position bits plus one parity bit. LGA needs 13 plus one. Packing all three checks together uses exactly 40 bits. The city-aligned cache therefore grows from 679 to **684 bytes**, assuming the coordinator already has the schedules and roster order.

On receipt, the XOR difference gives the damaged position, and a change in overall parity indicates an odd number of flips. The replay restored the original packet for all **11,864 distinct one-bit faults** across the three airport packets. Each packet can serve in either of two single-airport outages, covering the 23,728 cases above. No additional worker reply is needed under this fault model.

Apply the usual packet length and zero-padding checks first. Two distinct flipped bits always preserve overall parity and give a nonzero position difference, so the decoder rejects them. Three flips can mimic one: flipping positions 1, 2 and 4 makes the decoder flip position 7 as well. A host that must handle arbitrary corruption or roster changes needs an independent integrity check before accepting the repaired result.

Continue the preceding replay. The decoder reads its trusted check for each airport back from the serialized five-byte cache. The original packet is used to create test faults and grade each result.

```python
def checkword(packet, width):
    positions = packet
    parity = xor_index = 0
    while positions:
        low = positions & -positions
        xor_index ^= low.bit_length()  # one-based bit position
        parity ^= 1
        positions ^= low
    return (parity << width) | xor_index

def repair(packet, size, trusted):
    width = size.bit_length()
    difference = checkword(packet, width) ^ trusted
    if difference == 0:
        return packet
    position = difference & ((1 << width) - 1)
    if difference >> width != 1 or not 1 <= position <= size:
        raise ValueError("Inconsistent with a single flipped payload bit")
    return packet ^ (1 << (position-1))

sizes, packets = {}, {}
cache = offset = 0
for airport in sorted(airports):
    roster = sorted(k for k, serving in scheduled.items() if airport in serving)
    size = sizes[airport] = len(roster)
    packet = packets[airport] = sum(1 << i for i,k in enumerate(roster) if airport in blank[k])
    width = size.bit_length() + 1
    cache |= checkword(packet, width-1) << offset
    offset += width
header = cache.to_bytes((offset+7)//8, "little")
assert len(header) == 5

offset = checked = 0
for airport, size in sizes.items():
    width = size.bit_length() + 1
    trusted = (int.from_bytes(header, "little") >> offset) & ((1 << width)-1)
    offset += width
    original = packets[airport]
    assert repair(original, size, trusted) == original
    for i in range(size):
        assert repair(original ^ (1 << i), size, trusted) == original
    checked += size
    try:
        repair(original ^ 3, size, trusted)
    except ValueError:
        pass
    else:
        raise AssertionError("Two-bit corruption was accepted")
    triple = original ^ 0b1011  # positions 1, 2 and 4 have XOR 7
    result = repair(triple, size, trusted)
    assert result == (triple ^ (1 << 6)) and result != original
print(offset, len(header), checked)
```

### How can three airport workers return one reproducible sample for review?

Suppose a reviewer wants 20 flight records with missing arrival delay, selected before reading individual records. Split the pinned 2013 flights export by origin. Give each worker the same eligibility rule and rank each eligible row by SHA-256 of a fixed seed prefix plus its decimal source row ID, breaking digest ties by numeric ID. Each worker sends its 20 lowest-ranked IDs (or all if it has fewer). The parent repeats the ranking on the replies. A row omitted by its worker already has 20 rows ahead of it in that shard, so it cannot enter the global first 20. This assumes each eligible record belongs to exactly one shard and the workers scan their complete inputs.

On the 336,776-row export, 9,430 rows qualify. The three workers returned 60 candidate IDs. The merged sample matched a full scan in membership and order, starting with IDs 126051, 286606 and 96061. It contains 6 Newark, 7 JFK and 7 LaGuardia flights. Allocating 7, 7 and 6 slots respectively would miss one selected flight. That allocation answers a different sampling question where each airport has a fixed quota.

The three ID-array replies occupy **414 bytes** combined, versus **63,770 bytes** for all eligible IDs in source order. Both sizes include one LF per compact JSON array. The worker assignments, seed, pinned export, message framing and any subsequent retrieval of the 20 rows are outside those totals. This selects examples for inspection. Estimating an airport-specific rate would require an appropriate sampling design.

To apply the method to your own CSV, use the packaged Python 3 utility. For the pinned export:

```sh
python bench/sample-csv-ids.py flights.csv --id rownames --where-blank arr_delay --seed minions-flight-audit-v1 --count 20
```

For a distributed audit, have each worker add its assigned label (for example `--shard-id EWR`). When merging the packets, add `--expect-shard EWR --expect-shard JFK --expect-shard LGA` to the same sampling options and `--merge`. The merge requires one packet per named airport, including a labelled empty packet when an airport has no eligible rows. These labels establish roster coverage; workers remain responsible for scanning their entire assigned input. When assignments span several exports, pass the same `--source-revision REV` to each worker and the merge. For example, a worker that returns yesterday's EWR packet has the right airport label, but its revision differs. Use a shared revision from the assignment manifest, such as the SHA-256 of the complete export. The sampler compares the supplied labels; it cannot verify how the coordinator partitioned the export.

Each worker can run the same command on its disjoint shard and save stdout as JSON. On the host, replace the CSV path with the packet filenames and add `--merge`, keeping all settings identical. Eligible IDs must be unique across the input and are preserved as text, including leading zeroes. Duplicate validation holds the seen IDs in memory. The host checks packet settings and duplicate returned IDs. It relies on the caller to assign every shard exactly once and on each worker to scan its complete input. Packet metadata adds bytes beyond the ID-only figures above.

Pass the path to the same digest-pinned flights CSV used above:

```python
import csv, hashlib, heapq, json, sys
from collections import Counter, defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
def rank(flight):
    seed = ("minions-flight-audit-v1/" + str(flight)).encode("ascii")
    return hashlib.sha256(seed).digest(), flight

by_origin = defaultdict(list)
with path.open(encoding="utf-8", newline="") as source:
    for row in csv.DictReader(source):
        if row["arr_delay"] == "":
            by_origin[row["origin"]].append(int(row["rownames"]))
eligible = [flight for flights in by_origin.values() for flight in flights]
assert len(set(eligible)) == len(eligible)
truth = sorted(eligible, key=rank)[:20]
packets = {origin: heapq.nsmallest(20, flights, key=rank)
           for origin, flights in by_origin.items()}
merged = heapq.nsmallest(20, (f for packet in packets.values() for f in packet), key=rank)
assert merged == truth
owners = {f: origin for origin, flights in by_origin.items() for f in flights}
print(len(eligible), Counter(owners[f] for f in merged), merged[:3])
fixed = set(packets["EWR"][:7] + packets["JFK"][:7] + packets["LGA"][:6])
print(len(set(truth) - fixed))
def reply_bytes(replies):
    return sum(len((json.dumps(ids, separators=(",", ":")) + "\n").encode("ascii"))
               for ids in replies.values())
print(reply_bytes(by_origin), reply_bytes(packets))
assert len(eligible) == 9430 and merged[:3] == [126051, 286606, 96061]
assert len(set(truth) - fixed) == 1
assert (reply_bytes(by_origin), reply_bytes(packets)) == (63770, 414)
```

### Can the host certify the same audit sample with smaller first replies?

Give each airport the same seed and request its first seven IDs in rank order. With 20 or more candidates in hand, send the current twentieth ID to each full seven-ID shard whose last ID ranks strictly ahead of that cutoff. Ask for up to 13 additional IDs ahead of the cutoff. Later IDs from the other shards cannot enter the sample. Even in a one-airport sweep, its top 20 suffice. If the initial replies contain fewer than 20 candidates, send a JSON null threshold to every shard that filled its first reply. A short reply means the worker exhausted the shard.

On the full year, 21 initial candidates already contained the global top 20, but the host needed **two empty follow-up replies** to establish that. The initial arrays, two cutoff requests and two empty arrays totaled 170 bytes, versus 414 for three one-round replies. The extra round used four additional messages. If each additional message costs 61 bytes of framing, the 244-byte advantage disappears. This compares serialized bodies with the initial assignments supplied in advance. Wall-clock latency and model usage were unmeasured.

Applying the same policy independently to each month reproduced **all 12 ordered samples**. Monthly two-round bodies ranged from 159 to 304 bytes versus 356 to 426 bytes with one round. August needed 19 additional candidate IDs. May needed one follow-up and received an empty list. The receiver must distinguish an empty reply from a missing reply before declaring the sample complete.

Append to the preceding replay. Each message body ends with LF. The connection identifies the airport. The coordinator derives every follow-up from the initial replies alone.

```python
def adaptive(shards):
    initial = {name: heapq.nsmallest(7, rows, key=rank) for name, rows in shards.items()}
    seen = [item for ids in initial.values() for item in ids]
    first = heapq.nsmallest(20, seen, key=rank)
    cutoff = first[-1] if len(first) == 20 else None
    requests = {name: cutoff for name, ids in initial.items()
                if len(ids) == 7 and (cutoff is None or rank(ids[-1]) < rank(cutoff))}
    replies = {}
    for name, threshold in requests.items():
        known = set(initial[name])
        remaining = (item for item in shards[name] if item not in known and
                     (threshold is None or rank(item) < rank(threshold)))
        replies[name] = heapq.nsmallest(13, remaining, key=rank)
    candidates = seen + [item for ids in replies.values() for item in ids]
    return heapq.nsmallest(20, candidates, key=rank), initial, requests, replies

monthly = defaultdict(lambda: defaultdict(list))
with path.open(encoding="utf-8", newline="") as source:
    for row in csv.DictReader(source):
        if row["arr_delay"] == "":
            monthly[int(row["month"])][row["origin"]].append(int(row["rownames"]))
for label, shards in [("annual", by_origin), *sorted(monthly.items())]:
    answer, first, requests, replies = adaptive(shards)
    reference = sorted((f for ids in shards.values() for f in ids), key=rank)[:20]
    assert answer == reference
    cost = reply_bytes(first) + reply_bytes(requests) + reply_bytes(replies)
    one_round = reply_bytes({k: heapq.nsmallest(20, v, key=rank) for k, v in shards.items()})
    print(label, len(requests), sum(map(len, replies.values())), cost, one_round)
```

### When do the first airport replies prove the sample is complete?

Have each worker send its first *d* IDs in agreed rank order. Once the host has 20 candidates, compare the twentieth rank with the last ID in each full reply. If every such reply ends at or beyond the cutoff, all unseen IDs rank later. Short replies establish that their shards are exhausted. At depth 20 the per-shard top-20 rule from the original study also applies.

On the annual export, depth seven returned the right 20 but required two confirmations. **Depth eight certified the same 20 immediately.** Sending 24 IDs in three replies took 170 body bytes, exactly the same as the seven-ID strategy including its follow-up messages. Depth eight avoided the second round. This is an observed property of the annual sample: across the 12 monthly partitions, only May certified at eight. The first certifying depths from January to December were **10, 9, 12, 10, 8, 11, 9, 10, 11, 10, 11, 10**. Twelve therefore sufficed for every observed month. A host using that depth on another export still needs to check the reply bounds and request more evidence when they do not settle the sample.

Append to the preceding replay. The host's check reads only the packets, their agreed depth and the ranking rule. The full scan independently checks the certified result.

```python
def certified_prefix(packets, depth):
    candidates = heapq.nsmallest(20, (f for ids in packets.values() for f in ids), key=rank)
    if depth >= 20 or all(len(ids) < depth for ids in packets.values()):
        return candidates
    if len(candidates) < 20:
        return None
    cutoff = rank(candidates[-1])
    if any(len(ids) == depth and rank(ids[-1]) < cutoff for ids in packets.values()):
        return None
    return candidates

for label, shards in [("annual", by_origin), *sorted(monthly.items())]:
    reference = sorted((f for ids in shards.values() for f in ids), key=rank)[:20]
    for depth in range(1, 21):
        packets = {o: heapq.nsmallest(depth, ids, key=rank) for o, ids in shards.items()}
        answer = certified_prefix(packets, depth)
        if answer is not None:
            assert answer == reference
            print(label, depth, reply_bytes(packets))
            break
```

### What can the reviewer use if one airport follow-up times out?

Suppose every airport has sent its first seven IDs, the host has issued its cutoff requests, and one requested reply is missing. Keep the last rank the missing worker actually reported. Its remaining IDs must rank strictly later. Merge the available replies and take the first 20. Every ID in that provisional sample ranked at or before the missing worker's last reported rank is safe to hand to a reviewer immediately, in order. The other workers' completed replies already cover every ID that could enter the original top 20.

For the annual sample, losing JFK's confirmation leaves the first **16** flights certain. Losing LaGuardia's leaves **19** certain. The full scan shows that both provisional lists happened to contain all 20 correct IDs. A host with only the replies has less evidence. In March, losing Newark's reply leaves **11** certain and the provisional list actually misses four selected flights. Losing LaGuardia's reply in the same month still certifies all 20 once Newark responds. Recompute the cutoff after each received reply before retrying a timed-out worker.

If a timeout leaves a partial JSON array, discard the entire follow-up and keep the boundary from that airport's intact first reply. For example, the bytes `[2` could be the start of `[23361,...]`. Treating the fragment as flight ID 2 can certify the wrong sample. On retry, replace the missing follow-up with one complete, validated reply for the same assignment.

This replay withholds each requested second-round reply in turn. It assumes intact first replies, a common ranking rule and a complete input scan at each worker. The final column uses the full data for evaluation.

```python
outages = Counter()
for label, shards in [("annual", by_origin), *sorted(monthly.items())]:
    reference, first, requests, replies = adaptive(shards)
    exact = sorted((item for ids in shards.values() for item in ids), key=rank)[:20]
    assert reference == exact
    for missing in sorted(requests):
        available = [item for ids in first.values() for item in ids]
        available.extend(item for origin, ids in replies.items() if origin != missing for item in ids)
        provisional = heapq.nsmallest(20, available, key=rank)
        boundary = rank(first[missing][-1])
        certain = [item for item in provisional if rank(item) <= boundary]
        assert certain == exact[:len(certain)]
        outages["tested"] += 1
        outages["certified"] += len(certain) == 20
        outages["provisional_correct"] += provisional == exact
        print(label, missing, len(certain), len(set(exact) - set(provisional)))
print(outages)
```

### How much of an interrupted airport reply can the reviewer keep?

For these compact arrays of positive integer flight IDs, a comma or closing bracket terminates the preceding ID. A transport timeout after `[2` could be the beginning of `[23361,`. Keep the last confirmed rank until the delimiter arrives. An empty fragment gives no evidence that the worker exhausted its shard. A receiver that only accepts complete messages can discard the fragment and use the preceding timeout rule.

Across 24 follow-up replies from the annual and monthly samples, all 614 byte boundaries preserved a correct ordered prefix. At 440 boundaries the coordinator could certify more positions than it could with the whole reply withheld. A full retry restored all 20 IDs exactly once in every case.

Append this replay to the airport study. It cuts each second-round body at every byte boundary, including the complete body. It assumes the transport delivers an exact prefix of the assigned worker's rank-ordered reply. The receiver extracts complete IDs from that prefix and merges a retry by ID. The full scan checks the result independently.

```python
import re

cuts = improved = 0
for shards in [by_origin, *monthly.values()]:
    _, first, requests, replies = adaptive(shards)
    exact = sorted((f for ids in shards.values() for f in ids), key=rank)[:20]
    for missing in requests:
        known = {f for ids in first.values() for f in ids}
        known.update(f for origin, ids in replies.items() if origin != missing for f in ids)
        old_boundary = rank(first[missing][-1])
        old_count = sum(rank(f) <= old_boundary for f in heapq.nsmallest(20, known, key=rank))
        wire = (json.dumps(replies[missing], separators=(",", ":")) + "\n").encode("ascii")
        for end in range(len(wire) + 1):
            prefix = wire[:end]
            received = [int(m[1]) for m in re.finditer(rb"(?:\[|,)([0-9]+)(?=,|\])", prefix)]
            boundary = rank(received[-1]) if received else old_boundary
            available = known.union(received)
            sample = heapq.nsmallest(20, available, key=rank)
            certain = sample if prefix.endswith((b"]", b"]\n")) else [
                f for f in sample if rank(f) <= boundary
            ]
            assert certain == exact[:len(certain)]
            assert heapq.nsmallest(20, available.union(replies[missing]), key=rank) == exact
            cuts += 1
            improved += len(certain) > old_count
print("byte boundaries checked", cuts, "longer certified prefix", improved)
```


### How many global candidates cover an audit of twelve flights per month?

On the pinned 336,776-row flights export there are 9,430 rows with missing arrival delay. For a 144-record audit with **12 per calendar month**, taking the first 144 records in the seeded global hash order produced only **121** of the required records. February had 22 entries and November had five. The shortest global prefix containing every monthly selection ended at position **335**, when November supplied its twelfth record.

The assignment matters when workers hold disjoint airports. Each of three workers can send up to 12 candidates per month. In this export the resulting 36 packets contain **432 IDs**; taking the first 12 per month across their replies exactly reproduces the monthly audits. Across 100 additional seeds the shortest prefix of an already merged global stream ranged from **265 to 780 IDs**, median **480**. It exceeded 432 IDs in 64 draws. These are different communication setups: streaming the global prefix presupposes that someone has already merged the airport rankings. The counts exclude IDs or messages spent establishing that merge. They measure neither model tokens nor billing.

Use `python bench/sample-csv-ids.py flights.csv --id rownames --where-blank arr_delay --where-equals month 11 --seed minions-flight-audit-v1 --count 12` for the November audit. Run the same selection on each disjoint airport file to produce worker packets. Repeated `--where-equals COLUMN VALUE` conditions all have to match the original CSV strings. A merge checks those conditions against each worker's recorded settings.

Run this replay with `FLIGHTS_CSV` pointing at the pinned export.

```python
import csv, hashlib, os
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

path = Path(os.environ["FLIGHTS_CSV"])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
eligible = []
with path.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        if row["arr_delay"] == "":
            eligible.append((row["rownames"], int(row["month"]), row["origin"]))
assert len(eligible) == 9430

def audit(seed):
    def rank(row):
        return hashlib.sha256((seed + "/" + row[0]).encode()).digest(), row[0]
    ordered = sorted(eligible, key=rank)
    direct = defaultdict(list)
    for row in ordered:
        if len(direct[row[1]]) < 12:
            direct[row[1]].append(row)
    selected = {row for sample in direct.values() for row in sample}
    assert len(selected) == 144 and len(direct) == 12
    last = max(i for i, row in enumerate(ordered) if row in selected)
    prefix = ordered[:last + 1]
    # Airport workers each keep just the first 12 IDs per month.
    local = defaultdict(list)
    for row in eligible:
        local[row[1], row[2]].append(row)
    packets = {group: sorted(rows, key=rank)[:12] for group, rows in local.items()}
    for month in direct:
        merged = sorted((row for (m, _), rows in packets.items() if m == month for row in rows), key=rank)
        assert merged[:12] == direct[month]
    sent = sum(map(len, packets.values()))
    assert sent == 432
    overlap = len(selected.intersection(ordered[:144]))
    return len(prefix), prefix[-1][1], overlap, Counter(row[1] for row in ordered[:144])

baseline = audit("minions-flight-audit-v1")
assert baseline[:3] == (335, 11, 121)
print("reference", baseline[:3], sorted(baseline[3].items()))
runs = [audit(f"minions-flight-audit-v1/{s}") for s in range(100)]
depths = [r[0] for r in runs]
overlaps = [r[2] for r in runs]
print("prefix min median max", min(depths), median(depths), max(depths))
print("last month", sorted(Counter(r[1] for r in runs).items()))
print("overlap min median max", min(overlaps), median(overlaps), max(overlaps))
assert (min(depths), median(depths), max(depths)) == (265, 480, 780)
assert (min(overlaps), median(overlaps), max(overlaps)) == (102, 114, 127)
assert sum(n > 432 for n in depths) == 64
```

### Can the coordinator reuse samples from workers assigned different depths?

Suppose a reviewer asks for the first 12 missing-delay flights each month. The saved Newark, JFK and LaGuardia packets contain their first 4, 8 and 20 eligible IDs respectively, ranked with the same seed. On the pinned flights export, the coordinator can certify May, September and October directly. In December the tentative 12 happen to equal the full scan, but Newark's packet leaves open the possibility of an earlier omitted ID. In the eight other months the tentative list misses one to three flights.

Use `--merge --reuse-samples --count 12` with the expected shard roster and shared source revision. A short packet (fewer IDs than its assigned depth) exhausts that shard. For a full packet shallower than 12, its last-ranked ID bounds every omitted ID. If the combined twelfth ID ranks at or before every such boundary, the selection is exact. Unresolved boundaries make the command exit 1 with each affected packet path on stderr and empty stdout. This relies on each worker returning its true local sample. Default merges continue to require matching counts.

Replay from the checkout root with `FLIGHTS_CSV` pointing to the pinned CSV. Each worker input below contains one airport's prefiltered eligible IDs.

```python
import csv, hashlib, json, os, subprocess, sys, tempfile
from collections import defaultdict
from pathlib import Path

source = Path(os.environ["FLIGHTS_CSV"])
revision = hashlib.sha256(source.read_bytes()).hexdigest()
assert revision == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
groups = defaultdict(lambda: defaultdict(list))
with source.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        if row["arr_delay"] == "":
            groups[int(row["month"])][row["origin"]].append(row["rownames"])
seed = "minions-flight-audit-v1"
def key(value):
    return hashlib.sha256((seed + "/" + value).encode()).digest(), value

cmd = [sys.executable, "bench/sample-csv-ids.py", "--id", "rownames", "--seed", seed,
       "--source-revision", revision]
with tempfile.TemporaryDirectory() as tmp:
    for month, shards in sorted(groups.items()):
        merge = cmd + ["--merge", "--reuse-samples", "--count", "12"]
        candidates = []
        paths = []
        for airport, depth in [("EWR", 4), ("JFK", 8), ("LGA", 20)]:
            path = Path(tmp, airport + ".csv")
            path.write_text("rownames\n" + "\n".join(shards[airport]), encoding="utf-8")
            packet = path.with_suffix(".json")
            packet.write_bytes(subprocess.check_output(cmd + [str(path), "--count", str(depth),
                                                               "--shard-id", airport]))
            candidates.extend(json.loads(packet.read_bytes())["ids"])
            merge.extend(["--expect-shard", airport])
            paths.append(str(packet))
        truth = sorted((v for values in shards.values() for v in values), key=key)[:12]
        result = subprocess.run(merge + paths, capture_output=True)
        if month in (5, 9, 10):
            result.check_returncode()
            assert json.loads(result.stdout)["ids"] == truth
        else:
            assert result.returncode == 1 and not result.stdout
            assert b"cannot certify" in result.stderr
        print(month, result.returncode, len(set(truth) - set(sorted(candidates, key=key)[:12])))
```

### Can a worker certify a sample from shard positions alone?

Once the coordinator has sorted the returned IDs, it can send a reviewer the last **visible position** for each shard. A full depth-four reply ending at position 12 is sufficient for a global sample of 12: any later ID from that shard must rank after the cutoff. A full reply ending at position seven leaves room for an omitted ID. Positions refer to the merged replies, so a gap between two positions says nothing about how many unreturned records rank between them.

On the pinned export, Newark's last reply entry fell at position 13 in May, 12 in September and seven in December. JFK and LaGuardia ended beyond the cutoff in all three months. Only December required a Newark follow-up, even though all three provisional samples agreed with the full scan. The worker input contains nine short rows and no individual flight IDs.

Two tool-backed attempts to interpret the same table produced no scoreable answer. Groq GPT-OSS-120B made two requests and read the capture; the delegate reported no tool-backed answer. NVIDIA Nemotron timed out and reported incomplete usage. These runs provide availability evidence only. [Inspect the task, table, expected decisions and attempts](bench/receipts/monthly-sample-certification.json).

Append to the preceding mixed-depth replay to reconstruct the exact worker input and grading key from the CSV.

```python
receipt = json.loads(Path("bench/receipts/monthly-sample-certification.json").read_text(encoding="utf-8"))
lines = ["month airport requested returned last_position"]
expected = {}
for month in (5, 9, 12):
    shards = groups[month]
    depths = {"EWR": 4, "JFK": 8, "LGA": 20}
    packets = {a: sorted(shards[a], key=key)[:n] for a, n in depths.items()}
    visible = sorted((v for packet in packets.values() for v in packet), key=key)
    retry = []
    for airport, packet in packets.items():
        position = visible.index(packet[-1]) + 1
        lines.append(f"{month} {airport} {depths[airport]} {len(packet)} {position}")
        if len(packet) == depths[airport] and position < 12:
            retry.append(airport)
    expected[str(month)] = retry
    truth = sorted((v for values in shards.values() for v in values), key=key)[:12]
    assert visible[:12] == truth
assert "\n".join(lines) == receipt["terminalOutput"]
assert expected == receipt["expected"] == {"5": [], "9": [], "12": ["EWR"]}
```

### Should the coordinator retry all shallow samples at once?

For the same 12-flight monthly audit, start with depths **3 at EWR, 4 at JFK and 20 at LGA**. The merge diagnostic lists every packet whose remaining IDs could change the answer. EWR appeared in all 12 monthly diagnostics, JFK in seven, and LGA in none. Refreshing every listed packet at depth 12 took **19 worker replies in 12 follow-up rounds**. Refreshing EWR first and checking the cutoff again took **15 replies in 15 rounds**. The EWR reply settled JFK's boundary in January, March, June and November. May, July and December still needed JFK. Both policies reproduced the ordered full-scan sample in all 12 months. Rounds count dependent requests within each month, summed across months. Worker latency and token usage were unmeasured.

Use `--merge --retry-plan` to consume the decision in code. Exit 0 includes certified IDs and an empty retry list. Exit 3 includes the packet paths to refresh at the requested count, earliest boundary first, and omits tentative IDs. Invalid packets or a missing expected shard exit 1 with empty stdout. Supply `--expect-shard` for each worker to verify roster completeness; otherwise certification covers the supplied packets only.

Append this block to the mixed-depth replay above. Each retry replaces that airport's entire saved packet. The coordinator chooses retries from the current JSON plan. Only the final assertion uses the full-data answer.

```python
totals = {}
for policy in ("parallel", "EWR first"):
    replies = rounds = 0
    with tempfile.TemporaryDirectory() as tmp:
        for month, shards in sorted(groups.items()):
            merge = cmd + ["--merge", "--retry-plan", "--count", "12"]
            paths = {}
            def refresh(airport, depth):
                packet = paths[airport]
                packet.write_bytes(subprocess.check_output(cmd + [str(packet.with_suffix(".csv")),
                    "--count", str(depth), "--shard-id", airport]))
            for airport, depth in [("EWR", 3), ("JFK", 4), ("LGA", 20)]:
                paths[airport] = Path(tmp, airport + ".json")
                paths[airport].with_suffix(".csv").write_text(
                    "rownames\n" + "\n".join(shards[airport]), encoding="utf-8")
                refresh(airport, depth)
                merge.extend(["--expect-shard", airport])
            refreshed = set()
            while True:
                result = subprocess.run(merge + list(map(str, paths.values())), capture_output=True, text=True)
                if result.returncode == 0:
                    truth = sorted((v for values in shards.values() for v in values), key=key)[:12]
                    assert json.loads(result.stdout)["ids"] == truth
                    break
                assert result.returncode == 3 and not result.stderr
                plan = json.loads(result.stdout)
                assert plan["rosterVerified"] and not plan["certified"] and "ids" not in plan
                need = [a for a, path in paths.items() if str(path) in plan["retryPackets"]]
                assert need and len(need) == len(plan["retryPackets"])
                batch = need if policy == "parallel" else need[:1]
                assert refreshed.isdisjoint(batch)
                for airport in batch:
                    refresh(airport, 12)
                refreshed.update(batch)
                rounds += 1
                replies += len(batch)
    totals[policy] = (replies, rounds)
assert totals == {"parallel": (19, 12), "EWR first": (15, 15)}
print(totals)
```

### Which worker should get the first serial retry?

For a coordinator that can retry one shard at a time, `--merge --reuse-samples` lists unresolved packets by the rank of their last returned ID, earliest first. Retry that first packet at the target depth and recompute the cutoff. This choice uses only the saved replies.

Why does the earliest boundary matter? Suppose the target is 12 and the first unresolved packet ends at ID B. Fewer than 12 known IDs rank at or before B. Every other unresolved worker's unseen IDs rank after its own boundary, hence after B. Exhausted workers have already sent every ID. Workers that already sent 12 or more cannot contribute an unseen ID to the global first 12. Even after every other reply arrives, the coordinator will still need evidence from the worker at B. Repeating this argument gives a minimum number of full-depth retries when shards are disjoint, local samples are correct, and the only follow-up available is a full-depth refresh from a single shard.

On the pinned flights export, vary the seed across 100 values for each of the 12 months. Retrying the earliest boundary first took **1,311 replies** across 1,200 audits. Fixed Newark-first took **1,323** and fixed JFK-first took **1,468**. Earliest-first matched the cheaper of the two fixed orders in every audit. It saved one reply against Newark-first in 12 audits and one against JFK-first in 157. All three policies recovered the exact ordered sample every time. These counts measure worker replies for this assignment; they do not measure elapsed time or model tokens.

Replay with `FLIGHTS_CSV` set to the pinned export:

```python
import csv, hashlib, os
from collections import Counter, defaultdict
from pathlib import Path

source = Path(os.environ["FLIGHTS_CSV"])
assert hashlib.sha256(source.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
groups = defaultdict(lambda: defaultdict(list))
with source.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        if row["arr_delay"] == "":
            groups[int(row["month"])][row["origin"]].append(row["rownames"])

def run(parts, order):
    packets = {a: ids[:depth] for a, (ids, depth) in parts.items()}
    depths = {a: depth for a, (_, depth) in parts.items()}
    retries = []
    while True:
        chosen = sorted(x for packet in packets.values() for x in packet)[:12]
        need = [a for a, depth in depths.items()
                if len(packets[a]) == depth < 12 and
                (len(chosen) < 12 or packets[a][-1] < chosen[-1])]
        if not need:
            return chosen, retries
        if order == "boundary":
            first = min(need, key=lambda a: packets[a][-1])
        else:
            first = min(need, key=order.index)
        packets[first] = parts[first][0][:12]
        # A completed retry can exhaust a shard at exactly its former depth.
        depths[first] = 12
        retries.append(first)

totals = Counter()
difference = Counter()
for trial in range(100):
    seed = f"minions-flight-audit-v1/{trial}"
    for month, shards in groups.items():
        parts = {}
        for airport, depth in [("EWR", 3), ("JFK", 4), ("LGA", 20)]:
            ranks = sorted((hashlib.sha256(f"{seed}/{v}".encode()).digest(), v)
                           for v in shards[airport])
            parts[airport] = ranks, depth
        truth = sorted(x for ranks, _ in parts.values() for x in ranks)[:12]
        costs = []
        for order in [("EWR", "JFK", "LGA"), ("JFK", "EWR", "LGA"), "boundary"]:
            chosen, retries = run(parts, order)
            assert chosen == truth
            costs.append(len(retries))
        assert costs[2] == min(costs[:2])
        for label, cost in zip(("EWR first", "JFK first", "boundary first"), costs):
            totals[label] += cost
        difference[costs[0] - costs[2], costs[1] - costs[2]] += 1
assert list(totals.values()) == [1323, 1468, 1311]
assert difference == {(0, 0): 1031, (0, 1): 157, (1, 0): 12}
print(totals, difference)
```

### Does receiving 20 sampled IDs prove every airport replied?

Run the CSV sampler on the annual selection and each of its 12 monthly subsets. Withhold one entire airport packet per run, keeping the other two. Across **39 omissions**, every merge returned 20 distinct IDs and every sample differed from the complete export. Each omitted packet displaced **2 to 11** of the correct IDs. On the annual export, omitting Newark displaced six, omitting JFK displaced seven and omitting LaGuardia displaced seven. In this experiment the missing worker sent no first reply, so the host has no rank boundary for that partition.

For a scheduled job, keep the expected packet paths with the worker assignments. Pass all three named paths to `--merge` from a fresh run directory. A missing path produces an error before the merger prints a result. Discovering inputs by listing whichever files arrived silently changes the population. A worker that scanned its full partition and found zero eligible IDs can return a valid packet with an empty ID array. File presence alone cannot establish that the worker read the correct export.

Append this replay to the annual and monthly setup above and run it from the checkout root. Each worker CSV here contains only the prefiltered eligible IDs.

```python
import subprocess, tempfile
from itertools import combinations

sampler = Path("bench/sample-csv-ids.py").resolve()
settings = ["--id", "rownames", "--seed", "minions-flight-audit-v1", "--count", "20"]
losses = Counter()
with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    for label, shards in [("annual", by_origin), *sorted(monthly.items())]:
        reference = sorted((f for ids in shards.values() for f in ids), key=rank)[:20]
        packets = {}
        for airport, ids in shards.items():
            csv_path = folder / (airport + ".csv")
            csv_path.write_text("rownames\n" + "".join(f"{f}\n" for f in ids), encoding="ascii")
            packet = folder / (airport + ".json")
            packet.write_bytes(subprocess.check_output([sys.executable, sampler, csv_path, *settings]))
            packets[airport] = packet
        for keep in combinations(sorted(packets), 2):
            output = subprocess.check_output([sys.executable, sampler, "--merge", *settings,
                                              *(packets[o] for o in keep)])
            selected = list(map(int, json.loads(output)["ids"]))
            missing, = shards.keys() - set(keep)
            lost = len(set(reference) - set(selected))
            assert len(selected) == 20 and lost == len(set(reference) & set(shards[missing]))
            losses[lost] += 1
            if label == "annual":
                print(missing, lost)
print(sorted(losses.items()))
assert sum(losses.values()) == 39 and (min(losses), max(losses)) == (2, 11)
```

### Can a worker distinguish a missing airport from an empty sample?

One live Groq GPT-OSS-120B trial used a seven-line synthetic capture. Run B expected three airports. JFK and LaGuardia completed, with LaGuardia returning an empty array. Newark had a completion in run A but only a start in run B. The coordinator had already printed a merged list.

The worker correctly withheld publication, selected Newark for a retry, and identified LaGuardia as complete. Its three cited excerpts matched the capture. The task required `terminal:N` citations and the answer used prose line references, so it failed that formatting requirement. One tool-backed attempt made two requests and used 815 input and 388 output tokens. This measures one worker answer. The trial had no paired host baseline. [Inspect the prompt, capture, answer, excerpts and receipt](bench/receipts/airport-missing-worker-review.json).

A second fresh Groq GPT-OSS-120B delegation used the identical capture and asked for six named JSON fields. The reply parsed as raw JSON and correctly supplied the publish decision, both airports and the two airport-specific citations. The roster citation was an empty string; the expected roster is on line 1. A schema check that only requires a string would accept the empty value. Checking each citation against its expected source line catches the omission. The receipt carried no extracted source lines, so the two literal citations were checked directly against the capture. This attempt used three requests, 1,855 input tokens and 623 output tokens. Each prompt was tried once. [Inspect the structured reply and expected fields](bench/receipts/airport-structured-worker-review.json).

### How much probe evidence does a coordinator need to choose a model?

Two workers received the same search-coverage fixture with seed 7. Both mentioned the expected request ID. Groq enclosed it in quotation marks and received an incorrect verdict under the exact-answer rule. NVIDIA returned the bare ID and passed. A coordinator choosing on this fixture can distinguish the outcomes from six fields per worker. A coordinator checking the grading independently also needs the original answers and fixture.

| Reply body for both workers | UTF-8 bytes | o200k_base tokens |
|---|---:|---:|
| Both complete run objects | 2,136 | 799 |
| One shared fixture plus both remaining run objects | 1,881 | 683 |
| Provider, model, verdict, expected ID mentioned, requests and tokens | 265 | 80 |

The middle packet reconstructs every original field. The six-field summary carries the saved verdict and usage, and drops the quotation evidence. These are serialized coordinator-input sizes for one saved pair. Worker inference consumed 1,624 and 2,232 tokens respectively. Request framing and host reasoning are outside the table.

Run the following CommonJS block from the checkout with `js-tiktoken@1.0.21` available.

```js
const assert = require('node:assert/strict');
const {runs} = require('./bench/receipts/matched-coverage-probe-seed-7.json');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const shared = {
  checkInput: runs[0].checkInput,
  runs: runs.map(({checkInput, ...rest}) => rest)
};
assert.deepEqual(shared.runs.map(run => ({...run, checkInput: shared.checkInput})), runs);
const summary = runs.map(({served, review, attempts, coverageAnswer}) => ({
  provider: served.provider,
  model: served.model,
  verdict: review.verdict,
  mentionedExpected: coverageAnswer.mentionedIds.includes(coverageAnswer.expectedId),
  requests: attempts.reduce((n, a) => n + a.requests, 0),
  tokens: attempts.every(a => a.usageComplete)
    ? attempts.reduce((n, a) => n + a.inputTokens + a.outputTokens, 0) : null
}));
for (const [i, run] of runs.entries()) {
  const bareId = run.answer === run.coverageAnswer.expectedId;
  assert.equal(summary[i].verdict, bareId ? 'accepted' : 'incorrect');
}
for (const body of [runs, shared, summary]) {
  const text = JSON.stringify(body) + '\n';
  console.log(Buffer.byteLength(text), enc.encode(text).length);
}
```

### Can 30 random flight reviews find missing arrival delays at every airport?

A coordinator assigns 30 distinct flight rows to reviewers. Each reviewer can report whether its row has a blank arrival delay. Finding one example anywhere and finding one at each airport lead to different assignments. In this retrospective replay the coordinator can use the full export's rates to evaluate the assignments. A new export would need its own evidence about those rates.

| Assignment | Chance of a blank anywhere | Chance of a blank at all three airports |
|---|---:|---:|
| Uniform sample of 30 across the export | 57.35% | 1.26% |
| Uniform sample of 10 per airport | 57.42% | 1.41% |
| Uniform sample of 30 at LGA | 64.19% | 0% |

Among all 496 fixed airport allocations totaling 30, ten reviews per airport maximized the chance of covering all three. Its chance still fell below 2%. For an equal-quota plan, 161 reviews per airport gave 94.9764% coverage and 162 gave 95.0872% (486 reviews total). This calculation assumes sampling without replacement and accurate inspection of every sampled row. For this CSV the blank is machine-readable, so a coordinator with the complete export can count it exactly. Sampling is relevant when the review budget limits access to individual records.

Run beside the pinned nycflights13 export saved as `flights.csv`. The replay checks the pooled three-airport probability by two exact calculations, inclusion-exclusion and conditioning on the allocation of the 30 reviews.

```python
from collections import Counter
from fractions import Fraction
from itertools import combinations
from math import comb, prod
from pathlib import Path
import csv, hashlib

path = Path("flights.csv")
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
rows, blanks = Counter(), Counter()
with path.open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        origin = row["origin"]
        rows[origin] += 1
        blanks[origin] += row["arr_delay"] == ""
airports = sorted(rows)
assert airports == ["EWR", "JFK", "LGA"]
budget = 30
def miss(n, positives, k):
    return Fraction(comb(n - positives, k), comb(n, k))

# In a pooled draw, exclude unions of the events "airport a has no sampled blank".
n = sum(rows.values())
pooled_all = sum((-1)**size * miss(n, sum(blanks[a] for a in group), budget)
                 for size in range(4) for group in combinations(airports, size))
pooled_any = 1 - miss(n, sum(blanks.values()), budget)
rates = {a: [miss(rows[a], blanks[a], k) for k in range(budget+1)] for a in airports}
def fixed(counts):
    misses = [rates[a][k] for a, k in zip(airports, counts)]
    return 1 - prod(misses), prod(1 - m for m in misses)
allocations = [(i, j, budget-i-j) for i in range(budget+1) for j in range(budget-i+1)]
best = max(allocations, key=lambda counts: fixed(counts)[1])
best_any = max(allocations, key=lambda counts: fixed(counts)[0])
# Independently condition on how many pooled draws landed at each airport.
weighted = sum(prod(comb(rows[a], k) for a, k in zip(airports, counts)) * fixed(counts)[1]
               for counts in allocations)
assert weighted / comb(n, budget) == pooled_all
assert best == (10, 10, 10)
print([(a, rows[a], blanks[a]) for a in airports])
for label, values in [("pooled", (pooled_any, pooled_all)),

                      (best, fixed(best)), (best_any, fixed(best_any))]:
    print(label, *(round(float(p)*100, 4) for p in values))

# Use the same quota at all three airports and find the first 95% coverage point.
def all_equal(k):
    return prod(1 - miss(rows[a], blanks[a], k) for a in airports)
k = 1
while all_equal(k) < Fraction(95, 100):
    k += 1
print(k, *(round(float(all_equal(i))*100, 4) for i in (k-1, k)))
```

### What if a reviewer stops at the first blank in each airport?

Give each airport an independent, uniformly shuffled roster. Inspect flights one at a time. As soon as one airport produces a blank arrival delay, move its unused review budget to the next airport. Stop after finding a blank at all three or exhausting the shared budget. A worker with its roster locally can scan until the first hit or its remaining allowance, then reply with the witness row and number inspected.

On the same 336,776 flights, 30 inspections cover all three airports with probability **4.7319%**, compared with **1.4051%** for the best fixed split of 30. A shared budget of **239 inspections** first reaches 95% (94.9383% at 238, 95.0309% at 239). The equal-quota benchmark above needs 486 allocated inspections for that coverage. With no cap, the expected number inspected to obtain all three witnesses is **112.85**. The calculation measures inspected records. Parallel workers may finish sooner in elapsed time even if they inspect more rows.

Continue the preceding Python replay. For each airport, the probability of a first hit on draw `k` is the probability of reaching that draw without a hit times the fraction of remaining rows that are blank. The sum of the three independent first-hit positions gives the number of inspections required. The replay checks the distribution against every arrangement of blanks in a small fixture and repeats the export calculation at two decimal precisions.

```python
from decimal import Decimal, localcontext
from itertools import accumulate, combinations, product

def coverage_cdf(populations, limit):
    total = [Decimal(1)] + [Decimal(0)] * limit
    for n, b in populations:
        waiting = [Decimal(0)] * (limit + 1)
        unseen = Decimal(1)
        for k in range(1, min(limit, n - b + 1) + 1):
            waiting[k] = unseen * b / (n - k + 1)
            unseen -= waiting[k]
        total = [sum((total[t-k] * waiting[k] for k in range(1, t+1)), Decimal(0))
                 for t in range(limit+1)]
    return list(accumulate(total))

# Enumerate the actual blank positions in three small independently shuffled rosters.
toy = [(4, 2), (3, 1), (5, 2)]
positions = [list(combinations(range(1, n+1), b)) for n, b in toy]
finish = [sum(min(group) for group in draw) for draw in product(*positions)]
toy_cdf = coverage_cdf(toy, max(finish))
assert all(abs(p - Decimal(sum(t <= k for t in finish))/len(finish)) < Decimal("1e-24")
           for k, p in enumerate(toy_cdf))

populations = [(rows[a], blanks[a]) for a in airports]
for precision in (32, 60):
    with localcontext() as ctx:
        ctx.prec = precision
        cdf = coverage_cdf(populations, 486)
        cutoff = next(k for k, p in enumerate(cdf) if p >= Decimal("0.95"))
        print(cutoff, *(round(100*cdf[k], 4) for k in (30, cutoff-1, cutoff)))
print(round(sum((n+1)/(b+1) for n,b in populations), 2))
```

### How many reviews does the best fixed airport split need?

A coordinator that must dispatch all three quotas up front can use a larger JFK quota because blanks are rarer there. Using the pinned export's known rates, the best fixed plan reaches 95% three-airport coverage with **451 inspections**, saving 35 slots against the equal-quota plan. At the adaptive plan's budget of 239, even the best fixed split reaches only 69.58%. Reassigning unused capacity reduces the budget needed for 95% by 212 inspections (47.0%) relative to the optimized fixed plan. The earlier adaptive policy can use the observed hits to decide when to move on, while the fixed policy can dispatch all three workers simultaneously.

| Total inspection budget | EWR | JFK | LGA | Probability of finding a blank at every airport |
|---:|---:|---:|---:|---:|
| 239 | 74 | 95 | 70 | 69.58157% |
| 450 | 135 | 189 | 126 | 94.97477% |
| 451 | 135 | 190 | 126 | 95.01883% |

Continue the fixed-quota replay above. For each budget examined, the code enumerates every split, checks that the winner's lower probability bound exceeds every competitor's upper bound, and evaluates the winner as an exact fraction. Increasing a quota can only increase coverage, so the adjacent 450 and 451 results establish the minimum budget.

```python
scale = 10**15
def hit_table(a, cap):
    # Each integer brackets a hit probability in [v/scale, (v+1)/scale].
    n, b = rows[a], blanks[a]
    unseen = Fraction(1)
    table = [0]
    for k in range(1, cap+1):
        unseen *= Fraction(n-b-k+1, n-k+1)
        table.append(int(scale * (1-unseen)))
    return table

a, b, c = [hit_table(airport, 486) for airport in airports]
def best_split(total):
    top = max((a[i]*b[j]*c[total-i-j], (i, j, total-i-j))
              for i in range(total+1) for j in range(total-i+1))
    lower, split = top
    upper_other = max((a[i]+1)*(b[j]+1)*(c[total-i-j]+1)
                      for i in range(total+1) for j in range(total-i+1)
                      if (i, j, total-i-j) != split)
    assert lower > upper_other
    return split, prod(1-miss(rows[o], blanks[o], k) for o,k in zip(airports, split))

lo, hi = 30, 486
while hi-lo > 1:
    mid = (lo+hi)//2
    if best_split(mid)[1] >= Fraction(95, 100):
        hi = mid
    else:
        lo = mid
for total in (239, lo, hi):
    split, probability = best_split(total)
    print(total, split, round(100*float(probability), 5))
assert hi == lo+1 and best_split(lo)[1] < Fraction(95,100) <= best_split(hi)[1]
```

### Does a review budget calibrated on earlier flights still cover the next six months?

Fit the 95% fixed-quota plan using January through June 2013, freeze the three quotas, then evaluate them against July through December. The coordinator would issue **377 reviews** (113 EWR, 153 JFK, 111 LGA). Its modeled chance of finding at least one blank arrival delay at every airport falls from **95.04%** on the calibration period to **81.69%** on the held-out period.

| Airport | January–June blank / scheduled | July–December blank / scheduled |
|---|---:|---:|
| EWR | 2,242 / 60,718 | 1,466 / 60,117 |
| JFK | 1,366 / 55,366 | 834 / 55,913 |
| LGA | 1,872 / 50,074 | 1,650 / 54,588 |

All three blank rates fell. Using the later counts in hindsight, the smallest fixed budget meeting 95% becomes **562 reviews** (170 EWR, 248 JFK, 144 LGA). That budget uses information available only after inspecting the held-out export. A host estimating future coverage from worker history should label the calibration period alongside the estimate. These probabilities apply to uniform draws without replacement inside each airport. They describe the recorded halves of one year.

Continue the fixed-quota replay with the following block. It fits the early quotas before reading the later counts. The final assertion checks the allocation rule against the full-year enumeration above.

```python
def period_counts(first, last):
    n, b = Counter(), Counter()
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            if first <= int(row["month"]) <= last:
                o = row["origin"]
                n[o] += 1
                b[o] += row["arr_delay"] == ""
    return n, b

def minimum_plan(n, b):
    # Assign one draw to each airport, then maximize the gain in log coverage.
    # The first-hit probability mass decreases with k, while cumulative hits increase,
    # so each airport's successive multiplicative gains decrease.
    ks = [1] * len(airports)
    hits = [1 - miss(n[o], b[o], 1) for o in airports]
    next_hits = [1 - miss(n[o], b[o], 2) for o in airports]
    while prod(hits) < Fraction(95, 100):
        i = max(range(len(ks)), key=lambda j: next_hits[j]/hits[j])
        ks[i] += 1
        hits[i] = next_hits[i]
        o = airports[i]
        next_hits[i] = 1 - miss(n[o], b[o], ks[i]+1)
    return tuple(ks), prod(hits)

early_n, early_b = period_counts(1, 6)
quota, fitted = minimum_plan(early_n, early_b)
late_n, late_b = period_counts(7, 12)
held_out = prod(1-miss(late_n[o], late_b[o], k) for o,k in zip(airports, quota))
hindsight, ceiling = minimum_plan(late_n, late_b)
for o in airports:
    print(o, early_b[o], early_n[o], late_b[o], late_n[o])
print(quota, sum(quota), round(float(fitted)*100, 5), round(float(held_out)*100, 5))
print(hindsight, sum(hindsight), round(float(ceiling)*100, 5))
assert minimum_plan(rows, blanks)[0] == (135, 190, 126)
```

### How large is the MCP tool list before the first delegation?

At revision `f778f115`, the default lean surface advertised four tools. With a synthetic Groq key, its compact JSON `tools/list` result cost **872 o200k_base tokens**, compared with **2,987** for the thirteen-tool full surface. Choosing lean reduced this particular body by 2,115 tokens (70.8%). With no configured worker the difference was 2,062 tokens. A host deciding whether to expose the full tool set can measure this fixed setup cost separately from the cost of running a worker.

| Profile | Surface | Tools | UTF-8 bytes | o200k_base tokens |
|---|---|---:|---:|---:|
| Empty | Lean | 4 | 3,763 | 853 |
| Empty | Full | 13 | 13,314 | 2,915 |
| Synthetic Groq key | Lean | 4 | 3,820 | 872 |
| Synthetic Groq key | Full | 13 | 13,522 | 2,987 |

The synthetic key only changes the advertised roster. The replay starts a fresh server per case, disables provider fetches and sends a single local JSON-RPC request. Counts cover the complete JSON result object without a final newline. Host adapters can reformat tool schemas, cache them or expose a subset. Measuring billed input or savings across turns requires a host trace.

Run as CommonJS from the checkout with `js-tiktoken@1.0.21` available.

```js
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {mkdtempSync, rmdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const server = path.resolve('server.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'minions-list-'));
const rpc = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})+'\n';
const offline = 'data:text/javascript,'+encodeURIComponent("globalThis.fetch=()=>{throw Error('offline')}");
try {
  for (const keyed of [false,true]) {
    const names = [];
    for (const surface of ['lean','full']) {
      const env = {HOME:dir, USERPROFILE:dir, APPDATA:dir, LOCALAPPDATA:dir, XDG_CONFIG_HOME:dir,
        SIDEKICK_ROOT:dir, SIDEKICK_MEMORY:path.join(dir,'absent.ndjson'),
        SIDEKICK_OPENCODE_CLI:'0', SIDEKICK_ROUTES:'groq', SIDEKICK_TOOLS:surface};
      for (const key of ['SystemRoot','WINDIR','TEMP','TMP','PATH'])
        if (process.env[key]) env[key]=process.env[key];
      if (keyed) env.SIDEKICK_GROQ_FREE_KEY = 'fixture';
      const out = execFileSync(process.execPath,['--import',offline,server],
        {cwd:dir,env,input:rpc,encoding:'utf8'});
      const {result} = JSON.parse(out);
      const delegate = result.tools.find(tool=>tool.name==='delegate');
      assert.equal(delegate.description.includes(surface==='lean' ? 'groq(fast,terminal)' : 'groq = GPT-OSS'), keyed);
      names.push(result.tools.map(tool=>tool.name));
      const body = JSON.stringify(result);
      console.log(keyed, surface, result.tools.length, Buffer.byteLength(body), enc.encode(body).length);
    }
    assert.ok(names[0].every(name=>names[1].includes(name)));
  }
} finally { rmdirSync(dir); }
```

### Can a coordinator reuse a transit ID copied from a worker's prose?

In a synthetic log trial, a Groq worker (openai/gpt-oss-120b) identified the correct failed job and cited the correct row. Its prose used U+2011 NON-BREAKING HYPHEN where the source used U+002D HYPHEN-MINUS. To measure the effect of that specific substitution on exact lookups, replace every ASCII hyphen in each distinct ID of the pinned MBTA GTFS feed with U+2011. The table counts distinct IDs within each table. The mutated IDs are simulated worker output.

| Identifier | Distinct IDs | Changed by substitution | Changed IDs resolving verbatim | Changed IDs resolving after NFKC |
| --- | ---: | ---: | ---: | ---: |
| Route | 402 | 244 | 0 | 0 |
| Stop | 10,332 | 3,131 | 0 | 0 |
| Trip | 97,969 | 7,243 | 0 | 0 |

All source IDs in these columns are ASCII. NFKC maps U+2011 to U+2010 HYPHEN, so the exact lookup still misses. Within this snapshot, deleting ASCII hyphens from the source keys produced zero collisions in each table. That result depends on the roster. For a handoff that triggers another lookup, retrieve the ID from the cited source row and keep its original characters. This simulation measures exposure to a substitution; the single trial supplies no estimate of how often a model makes it.

Save this block as `audit_ids.py` and pass the pinned feed ZIP as its only argument.

```python
import csv, hashlib, io, unicodedata, zipfile
from collections import Counter
from pathlib import Path

def audit(archive):
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == "b863aa41c93c3c3ac7ebf6058c4410bc0001424dda3b93c4f75881ce070332af"
    with zipfile.ZipFile(archive) as feed:
        for table, field in (("routes", "route_id"), ("stops", "stop_id"), ("trips", "trip_id")):
            with feed.open(table + ".txt") as raw:
                ids = {row[field] for row in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))}
            changed = {key: key.replace("-", "\u2011") for key in ids if "-" in key}
            assert all(key.isascii() for key in ids)
            exact = sum(value in ids for value in changed.values())
            nfkc = sum(unicodedata.normalize("NFKC", value) in ids for value in changed.values())
            folded = Counter(key.replace("-", "") for key in ids)
            print(table, len(ids), len(changed), exact, nfkc, sum(n > 1 for n in folded.values()))
            for flat, n in sorted(folded.items()):
                if n > 1:
                    print(flat, sorted(key for key in ids if key.replace("-", "") == flat))
                    break

if __name__ == "__main__":
    import sys
    audit(Path(sys.argv[1]))
```

### Can a shortened worker reply silently open the wrong stop?

Suppose a worker sends the first eight characters of each ID. Shorter IDs travel in full. The coordinator knows the table, width and feed revision. To decode, it groups the roster by that same rule and accepts a label only when the group contains one ID.

| Table | IDs with ambiguous 4-character labels | At 8 characters | At 12 characters | First width that resolves every ID |
| --- | ---: | ---: | ---: | ---: |
| Routes (402 IDs) | 238 | 218 | 192 | 38 |
| Stops (10,332 IDs) | 5,331 | 2,888 | 1,472 | 44 |
| Trips (97,969 IDs) | 97,969 | 7,323 | 7,185 | 67 |

A direct lookup of the label has a different failure mode. At width four, 990 longer stop IDs become another valid stop ID. For example, `10413` serves Columbus Ave @ Weld Ave - Egleston Sq, while its label `1041` opens Market St @ Centola St. At width eight, 108 longer IDs alias an existing stop. Both `BNT-0000-01` and its eight-character label `BNT-0000` display “North Station”, so checking the name would accept that substitution. No route or trip truncated at widths four or eight lands on a different valid ID in its own table. The counts describe the pinned roster. Recompute the groups before reusing a width on another release.

To reproduce, insert the following inside the preceding `audit_ids.py` table loop, immediately after the assignment to `ids`.

```python
            for width in (4, 8, 12):
                groups = Counter(key[:width] for key in ids)
                ambiguous = sum(n for n in groups.values() if n > 1)
                aliases = sorted(key for key in ids if key[:width] != key and key[:width] in ids)
                print(table, width, ambiguous, len(aliases), aliases[:1])
            width = next(w for w in range(1, max(map(len, ids)) + 1)
                         if len({key[:w] for key in ids}) == len(ids))
            index = {key[:width]: key for key in ids}
            assert all(index[key[:width]] == key for key in ids)
            print(table, "first lossless width", width)
```

### What if the coordinator opens a trip number on yesterday's roster?

A worker and a coordinator can share a feed ZIP yet build different trip lists by selecting different service dates. For each of the 19 dates in the pinned MBTA release, apply the weekly calendar and its dated exceptions, then sort active trip IDs in ascending string order. The worker returns a one-based position on today's list. Open that position on the previous service date's list and compare the two exact trip IDs.

Across 18 adjacent date pairs there were 272,693 current-day positions. Of these, **98,537** reopened the intended trip, **154,382** silently opened a different valid trip, and **19,774** exceeded the stale roster length. These are occurrences across dates; a recurring trip can contribute more than once. Three adjacent pairs had identical rosters.

Checking the row count still misses one changed roster. November 24 and 25 both have 16,629 trips. The first mismatch comes at position 15,851: the November 25 worker means `Boat-F1-0600-Hingham-F1-A-AM-Weekday-ThanksgivingEve-Fall-26`, but the previous roster opens `Boat-F1-0600-Hingham-F1-A-AM-Weekday-Fall-26`. Seventy-nine positions changed on that date. A positional handoff needs agreement on the service date and ordering as well as the feed snapshot. A digest of the ordered ID list can verify the resulting roster directly.

Pass the pinned feed ZIP to this Python 3.11+ replay. Each output row gives the current date, the previous and current roster sizes, and the counts of correct, wrong and out-of-range lookups.

```python
import csv
import hashlib
import io
import sys
import zipfile
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

archive = Path(sys.argv[1])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == "b863aa41c93c3c3ac7ebf6058c4410bc0001424dda3b93c4f75881ce070332af"
with zipfile.ZipFile(archive) as feed:
    def rows(name):
        with feed.open(name + ".txt") as raw:
            yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
    calendar, exceptions = list(rows("calendar")), list(rows("calendar_dates"))
    trips = sorted((r["trip_id"], r["service_id"]) for r in rows("trips"))
    info, = rows("feed_info")

weekdays = "monday tuesday wednesday thursday friday saturday sunday".split()
day = date.fromisoformat(info["feed_start_date"])
end = date.fromisoformat(info["feed_end_date"])
previous = None
total = Counter()
while day <= end:
    key = day.strftime("%Y%m%d")
    services = {r["service_id"] for r in calendar if r["start_date"] <= key <= r["end_date"]
                and r[weekdays[day.weekday()]] == "1"}
    for r in exceptions:
        if r["date"] == key:
            if r["exception_type"] == "1":
                services.add(r["service_id"])
            elif r["exception_type"] == "2":
                services.discard(r["service_id"])
            else:
                raise ValueError(r)
    current = [trip for trip, service in trips if service in services]
    if previous is not None:
        same = sum(a == b for a, b in zip(previous, current))
        wrong = min(len(previous), len(current)) - same
        outside = max(0, len(current) - len(previous))
        assert same + wrong + outside == len(current)
        total.update(same=same, wrong=wrong, outside=outside, dates=1,
                     identical=int(previous == current), equal_size_changed=int(len(previous) == len(current) and wrong > 0))
        if key == "20261125":
            i = next(i for i, (a, b) in enumerate(zip(previous, current)) if a != b)
            print("first mismatch", i + 1, previous[i], current[i])
        print(key, len(previous), len(current), same, wrong, outside)
    previous = current
    day += timedelta(days=1)
print(dict(total))
```

### What does a date-independent trip reference cost?

Number the 97,969 distinct trip IDs once in ascending string order across the pinned feed. A worker can then send the same integer for a trip on every date it runs. Both sides need the same feed and ordering. Resolving the integer identifies the trip; a service-date question still requires the calendar check.

For each of the 289,322 active trip occurrences over all 19 dates, serialize three alternative one-reference replies: the one-based daily position, the one-based feed-wide position, and the exact trip ID as a JSON string. Count each scalar with its final LF separately using js-tiktoken 1.0.21 and o200k_base. The feed-wide position decoded to the intended trip for every occurrence.

| Reply | Total body tokens |
| --- | ---: |
| Daily position | 848,985 |
| Feed-wide position | 866,033 |
| Literal trip ID | 1,650,430 |

Date-independent numbering cost one extra token on 17,048 replies and tied on the other 272,274. Across this workload it cost 2.0% more than daily positions and 47.5% less than literal IDs. These are single-reference body totals with the shared feed already available. Batching references changes the serialization.

To reproduce in a scratch directory, add the following before the preceding replay's date loop:

```python
import json
master = [trip for trip, service in trips]
position = {trip: i for i, trip in enumerate(master, 1)}
assert len(position) == len(master)
Path("trip-refs.jsonl").write_bytes(b"")
```

After building `current` inside the loop, emit the alternatives:

```python
    with open("trip-refs.jsonl", "a", encoding="utf-8") as replies:
        for i, trip in enumerate(current, 1):
            j = position[trip]
            assert master[j - 1] == current[i - 1] == trip
            print(json.dumps([i, j, trip]), file=replies)
```

Then run this Node script in that directory with the tokenizer installed:

```javascript
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const cache = new Map();
function cost(x) {
  const body = JSON.stringify(x) + '\n';
  if (!cache.has(body)) cache.set(body, enc.encode(body).length);
  return cache.get(body);
}
let rows = 0, daily = 0, global = 0, literal = 0, more = 0, equal = 0, fewer = 0;
for (const line of fs.readFileSync('trip-refs.jsonl', 'utf8').trimEnd().split(/\r?\n/)) {
  const [d, g, id] = JSON.parse(line);
  const a = cost(d), b = cost(g);
  rows++; daily += a; global += b; literal += cost(id);
  if (b > a) more++; else if (b === a) equal++; else fewer++;
}
console.log({rows, daily, global, literal, more, equal, fewer});
```

### How should a worker return a whole day's active trips?

The coordinator wants the complete set of active trip IDs for one service date. Both sides already hold the same feed-wide roster. Send one compact JSON value per day. Compare ascending one-based positions, positive differences from the previous position (starting at zero), inclusive consecutive ranges, and a base64 bitmap with one bit per roster entry. Position one uses the low bit of the first byte.

| Reply format | o200k_base tokens across 19 daily replies | Days with lowest token count |
| --- | ---: | ---: |
| Positions | 866,052 | 0 |
| Differences | 578,962 | 0 |
| Inclusive ranges | 15,704 | 19 |
| Base64 bitmap | 35,963 | 0 |

Ranges used 56.3% fewer body tokens than the bitmap across these dates. Long stretches of adjacent positions share a service date in this roster order. Every reply decoded to the exact ordered list for that date, covering 289,322 trip occurrences in total. The comparison assumes the date, roster and encoding are already agreed. It measures the serialized bodies plus their final LF.

Run this Node replay beside the preceding study's `trip-refs.jsonl` using js-tiktoken 1.0.21.

```javascript
const fs = require('node:fs');
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const days = [];
for (const row of fs.readFileSync('trip-refs.jsonl', 'utf8').trimEnd().split(/\r?\n/)) {
  const [daily, global] = JSON.parse(row);
  if (daily === 1) days.push([]);
  const day = days.at(-1);
  assert.equal(daily, day.length + 1);
  assert(global > (day.at(-1) ?? 0) && global <= 97969);
  day.push(global);
}
const totals = [0, 0, 0, 0], wins = [0, 0, 0, 0];
for (const day of days) {
  const ranges = [], bitmap = Buffer.alloc(Math.ceil(97969 / 8));
  for (const id of day) {
    const last = ranges.at(-1);
    if (last && last[1] + 1 === id) last[1] = id;
    else ranges.push([id, id]);
    bitmap[(id - 1) >> 3] |= 1 << ((id - 1) % 8);
  }
  const deltas = day.map((id, i) => id - (day[i - 1] ?? 0));
  const bodies = [day, deltas, ranges, bitmap.toString('base64')].map(x => JSON.stringify(x) + '\n');
  const [absolute, gaps, intervals, base64] = bodies.map(s => JSON.parse(s));
  let cursor = 0;
  assert.deepEqual(absolute, day);
  assert.deepEqual(gaps.map(gap => cursor += gap), day);
  assert.deepEqual(intervals.flatMap(([a,b]) => Array.from({length:b-a+1}, (_,i) => a+i)), day);
  const bytes = Buffer.from(base64, 'base64'), decoded = [];
  for (let i = 0; i < bytes.length * 8; i++) if (bytes[i >> 3] & (1 << (i % 8))) decoded.push(i+1);
  assert.deepEqual(decoded, day);
  const costs = bodies.map(s => enc.encode(s).length);
  costs.forEach((n,i) => { totals[i] += n; if (n === Math.min(...costs)) wins[i]++; });
}
console.log(days.length, days.reduce((n,day) => n+day.length, 0), totals, wins);
```

### Which cached day should a returning worker update?

A coordinator asks for the active trips on each of the 19 service dates in order. Both sides hold the same feed-wide trip numbering. For this replay they also agree on the service date at each day number. The worker sends `[baseDay, ranges]` as one compact JSON body with LF. Day zero means start empty. For any other base, recover a copy of that exact cached roster, then toggle membership of every position in the listed inclusive ranges. An empty list of changes reproduces the base.

| Bases available to the worker and coordinator | Total reply tokens |
| --- | ---: |
| Empty roster | 15,780 |
| Empty roster or yesterday | 7,254 |
| Empty roster or any of the preceding seven dates | 3,651 |

The first row includes the base field even for a full reply. Every policy starts from an empty cache. For each date the worker chooses the smallest encoded reply among the available bases. Day seven illustrates the cost of keeping only yesterday: the November 30 roster took 995 tokens with the empty or previous-day policy, but only 17 tokens using the November 24 roster. Across the 19 dates, the seven-day policy used 49.7% fewer reply tokens than the previous-day policy. The replay decodes every candidate and compares the full ordered positions with that date's roster. This assumes each base was delivered intact and is still available at both ends. Token counts exclude the cost of storing and searching the cache.

Use the preceding Node replay's imports, tokenizer and `days` input loop, then replace the code starting at `const totals` with:

```javascript
const cache = [new Set()]; // Index zero is the empty roster.
const policies = {full: 0, yesterday: 0, week: 0};
for (const [offset, day] of days.entries()) {
  const current = new Set(day), today = offset + 1;
  const costs = [];
  for (const base of new Set([0, ...Array.from({length:Math.min(offset,7)}, (_,i) => today-1-i)])) {
    const previous = cache[base];
    const toggles = [...new Set([...previous, ...current])]
      .filter(id => previous.has(id) !== current.has(id)).sort((a,b) => a-b);
    const ranges = [];
    for (const id of toggles) {
      const last = ranges.at(-1);
      if (last && last[1]+1 === id) last[1] = id;
      else ranges.push([id,id]);
    }
    const body = JSON.stringify([base,ranges]) + '\n';
    const [index, spans] = JSON.parse(body), restored = new Set(cache[index]);
    for (const [a,b] of spans) {
      for (let id = a; id <= b; id++) {
        if (restored.has(id)) restored.delete(id);
        else restored.add(id);
      }
    }
    assert.deepEqual([...restored].sort((a,b) => a-b), day);
    costs.push({base, tokens:enc.encode(body).length});
  }
  const full = costs[0].tokens;
  const yesterday = Math.min(...costs.filter(c => c.base === 0 || c.base === offset).map(c => c.tokens));
  const best = Math.min(...costs.map(c => c.tokens));
  policies.full += full; policies.yesterday += yesterday; policies.week += best;
  console.log(today, full, yesterday, best, costs.find(c => c.tokens === best).base);
  cache.push(current);
}
console.log(policies);
```

### Can a coordinator detect a stale base after applying the update?

Keep the seven-day policy's chosen base and ranges. Append a SHA-256 hex digest of the target roster to each reply. Hash the compact JSON array of ascending feed-wide positions, including one final LF. For each reply that uses a cached day, substitute every *other* day available in that window under the chosen cache entry and apply the received ranges. This exercises a cache containing the wrong roster under an expected day label.

Of 79 substitutions, **71 produced the wrong trip set**. Checking the expected count would catch 70. On day seven (November 30), replacing the day-one base with day two still produces 16,623 positions, but the membership differs. The other eight substitutions give the correct set because those days share the same roster. Checking the target digest agreed with exact set equality in all 79 cases.

Including the digest raised total reply bodies from 3,651 to **4,365 tokens** over 19 dates, with the original base choices held fixed. The check assumes the sender's digest is intact and both sides use the same position-to-trip mapping. A separate feed revision or roster identity is needed to detect disagreement about what each number means.

To replay the substitutions, retain `ranges` alongside `base` and `tokens` in each preceding `costs.push` entry. Initialize `checkedTokens`, `identical`, `wrongSameSize` and `wrongOtherSize` to zero before the date loop. Insert the following before appending the current day to the cache, then print those four totals after the loop.

```javascript
  const chosen = costs.find(c => c.tokens === best);
  const toggle = (set, id) => { if (!set.delete(id)) set.add(id); };
  const hash = values => require('node:crypto').createHash('sha256')
    .update(JSON.stringify([...values].sort((a,b) => a-b)) + '\n').digest('hex');
  const expected = hash(current);
  const body = JSON.stringify([chosen.base,chosen.ranges,expected]) + '\n';
  const [, receivedRanges, receivedHash] = JSON.parse(body);
  checkedTokens += enc.encode(body).length;
  if (chosen.base !== 0) {
    for (let alt = Math.max(1,today-7); alt < today; alt++) {
      if (alt === chosen.base) continue;
      const result = new Set(cache[alt]);
      for (const [a,b] of receivedRanges) for (let id = a; id <= b; id++) toggle(result,id);
      const correct = result.size === current.size && [...result].every(id => current.has(id));
      assert.equal(hash(result) === receivedHash,correct);
      if (correct) identical++;
      else if (result.size === current.size) {
        wrongSameSize++;
        console.log('wrong at equal size',today,chosen.base,alt,result.size);
      }
      else wrongOtherSize++;
    }
  }
```

### Can last month's flight counts balance whole-aircraft worker assignments?

Each month, assign every nonblank tail number to one worker so that worker can review all flights for the aircraft. Assume the coordinator has this month's distinct tail roster and last month's counts. Measure the largest number of flight rows assigned to any worker. For each worker count, the table sums that monthly maximum over February through December 2013.

| Workers | Alphabetical round-robin | Prior-month weights | Current-count benchmark | Months prior weights improved on round-robin |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 155,450 | 154,531 | 153,710 | 5 of 11 |
| 4 | 79,386 | 78,778 | 76,857 | 7 of 11 |
| 8 | 40,609 | 40,309 | 38,432 | 6 of 11 |
| 16 | 21,449 | 20,763 | 19,219 | 9 of 11 |

Round-robin gives workers nearly equal numbers of distinct aircraft. The weighted planner assigns heavier aircraft first to the worker with the smallest predicted load, assigning weight one to aircraft absent the previous month. For eight workers in February, 276 of 3,071 tails had no January count. Prior weights reduced the largest assignment from 3,290 to 3,182 rows. In May the same rule increased it from 3,759 to 3,841. Access to exact current counts produced an optimal largest load in every tested month and worker count: the resulting plan met the lower bound from total rows and the heaviest single aircraft. This comparison measures row counts. It does not measure model tokens, processing time or the cost of obtaining weights.

Pass the pinned flights CSV to this replay:

```python
import csv
import hashlib
import sys
from collections import Counter
from pathlib import Path

source = Path(sys.argv[1])
assert hashlib.sha256(source.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
months = [Counter() for _ in range(12)]
with source.open(encoding="utf-8-sig", newline="") as f:
    for row in csv.DictReader(f):
        if row["tailnum"]:
            months[int(row["month"]) - 1][row["tailnum"]] += 1

def weighted(roster, weights, workers):
    loads = [0] * workers
    owners = {}
    for tail in sorted(roster, key=lambda t: (-weights.get(t, 1), t)):
        worker = min(range(workers), key=loads.__getitem__)
        owners[tail] = worker
        loads[worker] += weights.get(tail, 1)
    return owners

def peak(rows, owners, workers):
    assert rows.keys() == owners.keys()
    totals = [0] * workers
    for tail, weight in rows.items():
        totals[owners[tail]] += weight
    assert sum(totals) == sum(rows.values())
    return max(totals)

for workers in (2, 4, 8, 16):
    totals = [0, 0, 0, 0]
    wins = ties = 0
    for month in range(1, 12):
        rows, prior = months[month], months[month-1]
        roster = sorted(rows)
        equal = {tail:i % workers for i, tail in enumerate(roster)}
        bound = max(max(rows.values()), (sum(rows.values()) + workers - 1) // workers)
        loads = [peak(rows, equal, workers), peak(rows, weighted(roster, prior, workers), workers),
                 peak(rows, weighted(roster, rows, workers), workers), bound]
        wins += loads[1] < loads[0]
        ties += loads[1] == loads[0]
        totals = [a+b for a,b in zip(totals, loads)]
        if workers == 8:
            print(month+1, len(roster), len(rows.keys() - prior.keys()), *loads)
    print("workers", workers, totals, "prior wins/ties", wins, ties)
```

### Does equal aircraft ownership cost worker capacity?

Suppose every worker has two duties: opening one case per aircraft and reading its flight rows. Keep the numbers of aircraft per worker within one, then ask how small the largest row assignment can be. Sort aircraft by decreasing weight. In each round, give at most one aircraft to each worker, assigning the heaviest remaining aircraft to the currently lightest worker. A final partial round goes to the lightest workers.

On the pinned export, the exact-count round planner met the row-load lower bound in all 44 month/team combinations. The unconstrained exact-count planner from the preceding replay already met the aircraft-count constraint in all 44 as well. With prior-month estimates, enforcing even ownership changed the aggregate busiest-worker load only in the 16-worker case: 20,817 rows across the monthly peaks, up from 20,763. It still improved on alphabetical round-robin in nine of those eleven months.

The two constraints can conflict on another workload. With five aircraft carrying 4, 1, 1, 1 and 1 rows and two workers, the smallest peak is four rows if one worker takes the heavy aircraft alone. Even ownership requires that worker to take at least one other aircraft, giving a minimum peak of five. Thus this feed's simultaneous optimum is an empirical result.

Reuse the preceding replay through the definition of `peak`, then run:

```python
def rounds(rows, weights, workers):
    order = sorted(rows, key=lambda tail: (-weights.get(tail, 1), tail))
    owners, loads = {}, [0] * workers
    for start in range(0, len(order), workers):
        available = sorted(range(workers), key=loads.__getitem__)
        for tail, worker in zip(order[start:start+workers], available):
            owners[tail] = worker
            loads[worker] += weights.get(tail, 1)
    counts = Counter(owners.values())
    assert max(counts.values()) - min(counts[w] for w in range(workers)) <= 1
    return owners

for workers in (2, 4, 8, 16):
    exact = plain_balanced = prior_wins = 0
    predicted_sum = bound_sum = actual_sum = 0
    for month in range(1, 12):
        rows, prior = months[month], months[month-1]
        simple = weighted(rows, rows, workers)
        counts = Counter(simple.values())
        plain_balanced += max(counts.values()) - min(counts.values()) <= 1
        base = {tail:i % workers for i, tail in enumerate(sorted(rows))}
        predicted = peak(rows, rounds(rows, prior, workers), workers)
        actual = peak(rows, rounds(rows, rows, workers), workers)
        bound = max(max(rows.values()), (sum(rows.values())+workers-1)//workers)
        prior_wins += predicted < peak(rows, base, workers)
        predicted_sum += predicted
        actual_sum += actual
        bound_sum += bound
        exact += actual == bound
        if actual != bound:
            print("above bound", month+1, workers, actual, bound)
    print(workers, plain_balanced, exact, predicted_sum, actual_sum, bound_sum, prior_wins)

from itertools import combinations
fixture = dict(zip("abcde", (4, 1, 1, 1, 1)))
choices = [(max(sum(fixture[k] for k in team), 8-sum(fixture[k] for k in team)), len(team))
           for size in range(6) for team in combinations(fixture, size)]
assert min(value for value, size in choices) == 4
assert min(value for value, size in choices if size in (2, 3)) == 5
```

### How often would a monthly rebalance hand an aircraft to a different worker?

Consider a continuing review where each worker retains case notes for its aircraft. Initialize both policies in January from the same sorted tail roster with unit weights. From February onward, the first policy recomputes owners from last month's flight counts. The second keeps every previously assigned tail with its owner, including aircraft returning after an absence. It estimates the load already held by each worker using last month's counts (one row for a returning tail absent last month), then assigns each never-seen tail to the currently lightest worker. Neither policy uses current-month row counts to assign work. Both know the current list of tail numbers.

| Workers | Reassigned aircraft-months under monthly rebalance | Current rows belonging to those reassignments | Sum of monthly peak rows, rebalance | Sum of monthly peak rows, keep owners |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 16,952 | 152,783 | 154,531 | 155,511 |
| 4 | 25,438 | 228,920 | 78,778 | 79,612 |
| 8 | 29,712 | 267,306 | 40,309 | 41,118 |
| 16 | 31,795 | 285,155 | 20,763 | 22,003 |

All four comparisons have 33,933 aircraft-months with a previously known owner. With eight workers, the monthly rebalance moved 87.6% of them. Keeping owners avoided those transfers and increased the sum of monthly peaks by 809 rows (2.0%). The 267,306 rows measure the work attached to reassigned cases. They are neither a count of messages nor a measurement of the cost of transferring case notes. This result assumes the same workers remain available throughout the year.

Reuse `months`, `weighted` and `peak` from the flight-count replay above:

```python
for workers in (2, 4, 8, 16):
    initial = weighted(months[0], {}, workers)
    permanent, last_owner = initial.copy(), initial.copy()
    common = moved = moved_rows = peak_fresh = peak_kept = 0
    for m in range(1, 12):
        rows, prior = months[m], months[m-1]
        fresh = weighted(rows, prior, workers)
        loads = [0] * workers
        for tail in rows.keys() & permanent.keys():
            loads[permanent[tail]] += prior.get(tail, 1)
        for tail in sorted(rows.keys() - permanent.keys()):
            worker = min(range(workers), key=loads.__getitem__)
            permanent[tail] = worker
            loads[worker] += 1
        kept = {tail:permanent[tail] for tail in rows}
        returning = rows.keys() & last_owner.keys()
        transfers = {tail for tail in returning if fresh[tail] != last_owner[tail]}
        common += len(returning)
        moved += len(transfers)
        moved_rows += sum(rows[tail] for tail in transfers)
        peak_fresh += peak(rows, fresh, workers)
        peak_kept += peak(rows, kept, workers)
        last_owner.update(fresh)
    print(workers, common, moved, moved_rows, peak_fresh, peak_kept)
```

### Which aircraft cases move when a worker goes offline?

Use the annual roster of 4,043 nonblank tail numbers (334,264 flight rows) and eight workers numbered 0 through 7. Compare two stateless rules. Modulo hashing treats the hash of the tail number as an index modulo the current worker count, in ascending worker order. Rendezvous hashing scores each (tail, worker ID) pair separately and selects the highest score. Each rule starts from its own eight-worker assignment. Remove each worker in turn and recompute from the same public roster.

| Across the eight single-worker outages | Modulo hashing | Rendezvous hashing |
| --- | ---: | ---: |
| Aircraft changing owner | 3,538–3,571 | 451–532 |
| Aircraft moving away from a worker still available | 3,031–3,058 | 0 |
| Flight rows belonging to moved aircraft | 289,092–294,778 | 38,282–45,142 |
| Largest surviving worker load in flight rows | 51,454 | 50,438–52,314 |

Rendezvous hashing preserves the order of the surviving workers' scores for each aircraft. Only cases owned by the missing worker need a handoff. For example, when worker 1 disappears, 517 cases move under rendezvous hashing and 3,571 under modulo hashing. In that outage the largest surviving worker has 52,314 rows with rendezvous hashing versus 51,454 with modulo hashing. The modulo peak is constant because each seven-worker partition has the same seven buckets with different worker names. The row counts measure assigned records; case-note sizes and transfer time are unmeasured.

### Can the coordinator keep surviving assignments and still balance recovery work?

Start from the eight-worker rendezvous assignment above. Freeze every aircraft case whose worker is available. If the coordinator knows each aircraft's row count, it can assign the displaced aircraft from heaviest to lightest, each time choosing the survivor with the smallest accumulated row count. Ties go to the lowest worker ID.

In all eight single-worker outages, this procedure moved exactly the 451–532 aircraft owned by the missing worker and gave **each survivor exactly 47,752 rows**. That attains the lower bound of 334,264 / 7 while preserving every surviving assignment. For worker 1's outage, the usual next-highest hash score gave one survivor 52,314 rows. Assigning the same 517 displaced cases by row count lowered that peak by 4,562 rows. The deterministic hash fallback can operate with the aircraft ID and live roster alone. The load-aware result assumes synchronized row counts and a coordinator that can issue the replacement assignments. The replay establishes optimality for these eight outages.

Replay both tables with `python bench/replay-aircraft-recovery.py flights.csv`. The command verifies the pinned CSV digest and reports moved aircraft, moved rows and each surviving worker's row count for every policy and outage. The load-aware lower bound includes the rows already committed to each surviving worker.

### Can last month's row counts guide a worker handoff?

A coordinator may know this month's aircraft IDs before it knows how many flight records belong to each. Run `python bench/replay-aircraft-recovery.py flights.csv --prior-month` to simulate each of eight workers going offline in each month from February through December. The coordinator estimates each current aircraft's work from its previous calendar month's rows and assigns a weight of one to each aircraft absent that month. It uses those estimates for both the work staying with survivors and the displaced cases. The replay scores the finished assignments using actual current-month rows.

The previous month's counts reduced the busiest survivor's load in **85 of 88 outages** compared with taking the next rendezvous hash score. They increased it in three. Both policies moved exactly the aircraft owned by the missing worker. In July, losing worker 7 displaced 405 aircraft and the peak fell from 4,668 to 4,279 rows. In September, losing worker 2 displaced 383 aircraft and the peak rose from 4,062 to 4,084. With current counts available, the coordinator attained the lower bound in every scenario, including 4,164 rows for the July case and 3,919 for September. These comparisons measure assigned flight rows under simulated outages.

### How much does the coordinator gain from keeping workload history?

The same `--prior-month` report includes `rosterOnlyPeakRows`. This coordinator knows which aircraft are active and where their cases live. It visits displaced aircraft in tail-number order, assigning each to the survivor holding the fewest aircraft, with ties going to the lowest worker ID. Every aircraft carries unit weight during planning. The comparison scores each plan by the actual number of flight rows on its busiest survivor.

| Recovery rule | Comparison rule | Lower peak | Equal peak | Higher peak |
| --- | --- | ---: | ---: | ---: |
| Count aircraft | Next rendezvous hash score | 49 | 1 | 38 |
| Use previous month's rows | Count aircraft | 82 | 0 | 6 |

In September, losing worker 3 displaced 398 aircraft. Counting aircraft produced a peak of 4,450 rows, and using August's counts brought it down to 4,068. The largest reversal occurred in October when worker 5 went offline. Counting aircraft gave a peak of 4,261 rows and using September's counts raised it to 4,334. The 88 comparisons reuse the same eleven monthly rosters across eight outages each.

### How well do four bits of workload history per aircraft guide recovery?

Suppose the coordinator and the sender already hold the same current-month aircraft roster in ascending tail-number order. A sender can transmit two previous-month workload estimates per byte by capping each count at 15. An aircraft absent last month gets weight one. The first aircraft occupies the low four bits and an odd final aircraft leaves the high four bits clear. For example, weights 1, 17 and 3 produce the two bytes `f1 03` and decode to 1, 15 and 3.

The eleven February–December rosters required **17,417 payload bytes** in total. One byte per exact estimate required 34,828 bytes and held the largest observed estimate of 80. These totals count one packet per monthly roster shared across its eight outage scenarios. They exclude the roster, its version and message framing.

The `--prior-month` replay decodes the packet before making assignments and reports `cappedHistoryPeakRows`. Across 88 outages, four-bit estimates gave a lower actual peak than counting aircraft alone in 80 cases and a higher peak in eight. Against the exact previous-month counts, the capped estimates gave a lower peak in 45, the same peak in three and a higher peak in 40. In May, losing worker 6 raised the peak from 4,392 with exact history to 4,614 with capped history. In June, losing the same worker lowered it from 4,352 to 4,202. Last month's exact counts are themselves estimates of the coming workload.

### What does an exact workload history cost in a worker message?

When the recipient already has the ordered monthly roster, the sender can preserve large counts by extending the capped packet. Write one four-bit value per aircraft, then append one byte containing `count - 15` for each nibble equal to 15, in roster order. An exact count of 15 gets an overflow byte of zero. The receiver knows where the overflow bytes start from the roster length. Across the eleven monthly packets, 6,460 of the 34,828 estimates needed an overflow byte. Decoding the packets recovered every original estimate, so a coordinator can use the same exact-history assignments.

| One JSON value per monthly reply | UTF-8 bytes over 11 replies | o200k_base tokens |
| --- | ---: | ---: |
| Exact counts as a decimal array | 80,706 | 69,667 |
| Exact counts as base64, one byte per aircraft | 46,485 | 27,735 |
| Capped counts as base64, four bits per aircraft | 23,269 | 15,859 |
| Exact counts as base64, four bits plus overflow | 31,885 | 20,976 |

The overflow encoding saved 6,759 tokens (24.4%) against the exact one-byte base64 encoding. Keeping counts above 15 cost 5,117 tokens across the eleven replies compared with the capped encoding. The measurement includes the JSON quotes or array punctuation and a final LF per body. It assumes a shared roster and excludes prompts, tool framing and model output beyond those bodies.

With `js-tiktoken@1.0.21` installed, save the counter below as `count-history.cjs` and run `python bench/replay-aircraft-recovery.py flights.csv --history-packets | node count-history.cjs`. The export groups all four alternatives for inspection. The counter serializes and measures each alternative independently.

```js
const {getEncoding} = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const {months} = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const kinds = ['exactList','exactBase64','cappedBase64','exactOverflowBase64'];
const totals = Object.fromEntries(kinds.map(k => [k, [0,0]]));
for (const m of months) {
  for (const k of kinds) {
    const body = JSON.stringify(m[k]) + '\n';
    totals[k][0] += Buffer.byteLength(body);
    totals[k][1] += enc.encode(body).length;
  }
}
console.log(totals);
```

### How much does a smaller retry cost for a compressed workload handoff?

A coordinator can request a replacement block when a worker reply is lost. To identify blocks that arrive out of order, each compact JSON reply carries the month, the zero-based start index in the shared sorted roster and a base64 string. The worker compresses each block of exact one-byte estimates separately using raw DEFLATE at level 9. Each reply ends in LF. The comparison packs the same block with the exact four-bit-plus-overflow rule and uses the same three-field envelope.

| Maximum aircraft per block | Replies | Compressed reply bytes | Compressed reply tokens | Largest compressed reply (tokens) | Overflow reply tokens |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4,096 (one block per month) | 11 | 27,142 | 18,351 | 1,717 | 21,028 |
| 1,024 | 43 | 28,227 | 19,111 | 609 | 21,258 |
| 256 | 142 | 31,941 | 21,336 | 181 | 22,080 |
| 64 | 549 | 46,919 | 30,368 | 72 | 25,282 |

At 1,024 aircraft per block, the initial handoff used 760 additional tokens across eleven months and the largest single replacement reply fell from 1,717 to 609 tokens. For a 200-token reply allowance, 256 was the largest tested block width that fit every compressed reply. At width 64, the overflow format used 5,086 fewer tokens in total. Message framing, retry requests and roster synchronization would add costs. The replay sends every initial block once and verifies all 34,828 recovered estimates after reversing the reply order within each month.

Run `python bench/replay-aircraft-recovery.py flights.csv --history-packets | node bench/count-history-blocks.cjs` with `js-tiktoken@1.0.21`. Counts use `o200k_base`, Node 24.19.0 and its bundled zlib `1.3.2.1-motley-3246f1b`. Other compressor versions can emit a different byte stream. At width 256, two of the 142 overflow-format bodies exceeded 200 tokens. The maximum DEFLATE body at that width was October's block starting at offset 1,536.

### Does selecting a decoder per reply still fit the worker budget?

Append `--select-codec` to `node bench/count-history-blocks.cjs` in the preceding pipeline. For each block the sender measures two complete JSON bodies, `[month,start,"deflate",base64]` and `[month,start,"overflow",base64]`, each followed by LF. It sends whichever has fewer tokens and uses DEFLATE on a tie. The receiver reads the label, reconstructs the block at its supplied offset, and checks the result in reverse delivery order against the original monthly estimates.

| Maximum aircraft per block | DEFLATE chosen | Overflow chosen | Total body tokens | Largest body | Bodies above 200 tokens |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4,096 | 11 | 0 | 18,384 | 1,720 | 11 |
| 1,024 | 33 | 10 | 19,132 | 612 | 33 |
| 256 | 80 | 62 | 21,311 | 184 | 0 |
| 64 | 17 | 532 | 26,348 | 66 | 0 |

At width 256, including a decoder label still kept all 142 replies under 200 tokens. The sender used 21,311 tokens, only 25 fewer than agreeing on DEFLATE in advance (21,336). At width 64, agreeing on overflow in advance was cheaper by 1,066 tokens, even though 17 individual labeled bodies favored DEFLATE. The fixed-format comparison assumes the coordinator and all workers already agree on the decoder.

### Does previous-month balancing carry over to supercomputer logs?

Run `python bench/replay-bgl-recovery.py BGL.zip` with the Blue Gene/L archive from [Zenodo record 8196385](https://zenodo.org/records/8196385). The replay checks SHA-256 `d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8`. Each exact node ID is a case. The work is either all rows with that node ID or just its tagged rows (first field other than a dash). Both workloads exclude missing node IDs marked `-` or `NULL`. August through December 2005 each have a complete preceding calendar month within the archive. For each workload and month the coordinator knows the current roster, estimates a newly appearing node at one row, and keeps all surviving owners fixed.

| Workload across five scored months | Observed rows | Prior counts beat next hash choice | Prior counts beat counting nodes |
| --- | ---: | ---: | ---: |
| All known-node rows | 1,746,812 | 21/40 | 16/40 |
| Tagged known-node rows | 115,933 | 40/40 | 29/40 |

Each comparison scores the actual busiest survivor after one of eight workers goes offline. There were no ties. For example, when worker 1 went offline in October, 715 node cases moved in the all-row workload. The busiest survivor got 38,799 rows using September's counts, 35,379 using the next hash choice and 34,588 by counting nodes. On September's tagged workload, losing worker 6 moved 294 cases and the corresponding peaks were 5,135, 5,849 and 5,347. A host assigning alert triage and a host assigning full-log inspection can therefore reach different policy choices from the same source file. Each month's eight outages share its roster; the counts describe these scenarios.

### Should a coordinator reuse the recovery rule that won last month?

Run `python bench/replay-bgl-recovery.py BGL.zip --previous-winner`. For each workload and missing worker, use the previous month's actual peak loads to select among the next hash choice, balancing node counts and balancing previous-month row estimates. A tie favors those rules in that order. August supplies the first decision evidence. September through December supply 32 scored outages per workload. Every policy keeps surviving owners fixed.

| Workload | Last month's winner attains current minimum | Sum of peaks using last month's winner | Always use hash | Always count nodes | Always use prior row estimates |
| --- | ---: | ---: | ---: | ---: | ---: |
| All known-node rows | 3/32 | 2,030,396 | 2,034,905 | 2,001,104 | 1,997,656 |
| Tagged known-node rows | 17/32 | 105,765 | 114,008 | 107,644 | 105,143 |

A peak is the current number of log rows assigned to the busiest survivor. The table sums peaks across separate outages. In the all-row workload, following the previous winner added 32,740 rows to that sum compared with always using prior row estimates. In November, for example, October's result for missing worker 1 selected counting nodes. Its peak reached 102,196 rows. Prior row estimates gave 96,496 rows for the same failure. These are four month-to-month transitions for each of eight possible failures, so the 32 observations share months and node rosters.

### When does the existing work on surviving workers set a hard capacity limit?

Run `python bench/replay-bgl-recovery.py BGL.zip --recovery-limits`. The coordinator keeps every surviving assignment and moves each displaced node as a single case. The report gives three lower bounds on the busiest worker's final load:

- `averageLowerBound` divides the total current rows by seven and rounds up.
- `recoveryLowerBound` also accounts for the busiest survivor's existing rows. That survivor must finish at least its current work.
- `displacedCaseLowerBound` adds the largest displaced node to the lightest survivor's existing load. Even the lightest possible destination must absorb that entire case.

The maximum of these bounds is a certificate whenever a feasible assignment reaches it. The replay constructs an assignment using actual row counts in descending order and reports its peak as `knownCountsPeakRows`. This is a retrospective check on the scheduler.

| Workload | Existing survivor load exceeds average | Known-count plan reaches first two bounds combined | Known-count plan reaches all three combined |
| --- | ---: | ---: | ---: |
| All known-node rows | 28/40 | 37/40 | 40/40 |
| Tagged known-node rows | 14/40 | 36/40 | 36/40 |

For December's full log, losing worker 0 left one survivor already holding 81,235 rows, well above the 60,217-row average bound. Losing worker 6 in the same month left a different bottleneck: the first two bounds gave 60,217, but placing the largest displaced node required at least 80,302 rows on one worker. The scheduler achieved exactly 80,302. The least-loaded placement leaves four tagged-row scenarios uncertified: October's losses of workers 3, 4 and 7 missed the combined bound by one row each, and December's loss of worker 2 missed by four. Those gaps bound any possible improvement over the observed assignment.

### Can the four remaining tagged workloads fit at the lower bound?

Run `python bench/replay-bgl-recovery.py BGL.zip --capacity-witnesses`. For each outage where the least-loaded placement missed the bound, take displaced nodes from largest to smallest (node ID breaks ties). Assign each to the lowest-numbered survivor with enough remaining room under the cap. The JSON lists each displaced node and its replacement worker, together with the final row counts. A null witness means this placement failed to find a fit. It does not prove infeasibility.

| Tagged workload | Missing worker | Nodes moved | Least-loaded placement peak | First-fit peak at the lower bound |
| --- | ---: | ---: | ---: | ---: |
| October | 3 | 259 | 1,199 | 1,198 |
| October | 4 | 255 | 1,199 | 1,198 |
| October | 7 | 287 | 1,199 | 1,198 |
| December | 2 | 157 | 2,545 | 2,541 |

For all four, the peak equals the total rows divided by seven and rounded up. Together with the previous 76 certificates, this establishes the optimum peak for all 80 simulated outages under the rule that surviving owners keep their nodes. The four new plans use actual monthly node sizes. A coordinator choosing a plan before those sizes are known still faces the forecast errors measured above.

### Should every recovering worker receive the whole assignment plan?

The four capacity witnesses above each assign displaced nodes to seven survivors. Suppose each survivor already knows the same displaced-node roster in ascending ID order. One message can give every roster position a three-bit destination worker ID. Alternatively, the coordinator can send each worker only its own positions, as a JSON list of zero-based indices or a one-bit-per-node base64 mask. Each targeted message carries its month, missing worker, recipient and format. Every survivor receives one reply, including workers assigned zero additional nodes.

| Missing worker | Whole plan once | Whole plan delivered seven times | Targeted literal node IDs | Targeted index lists | Targeted masks | Lower-token format per recipient |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| October 3 | 92 | 644 | 3,204 | 602 | 197 | 193 |
| October 4 | 89 | 623 | 3,158 | 594 | 205 | 201 |
| October 7 | 107 | 749 | 3,542 | 658 | 193 | 190 |
| December 2 | 61 | 427 | 1,982 | 398 | 184 | 184 |

All entries count `o200k_base` tokens. Sending the full plans once cost 349 tokens at the sender. Feeding a copy into each of seven independent worker contexts cost 2,443 tokens across the four outages. Choosing the shorter targeted reply for each recipient used 768 tokens across those same 28 deliveries. The index list won or tied for three recipients. These totals include the JSON envelope and one LF per delivered body. Roster setup, prompts and provider cache behavior are outside the measurement. A worker given literal node IDs can act without the displaced roster.

With `js-tiktoken@1.0.21` available to Node, run `python bench/replay-bgl-recovery.py BGL.zip --capacity-witnesses | node bench/count-recovery-deliveries.cjs`. Each output row gives the month, missing worker, the six table columns and the number of recipients assigned the list format. The counter verifies the packed owner vector and decodes every targeted list and mask back to node IDs.

### When does it pay to give each recovering worker the displaced roster?

A cold worker can receive its assigned node IDs directly, either as a literal JSON list or as raw-DEFLATE level 9 bytes encoded in base64. Measure both and choose the cheaper body for each recipient. The indexed alternative sends each worker the entire ordered roster once, using the cheaper of those same two representations, then sends the targeted index list or mask. All seven workers start cold. The previous section's warm-worker comparison starts after this setup.

| Missing worker | Roster setup per recipient | Standalone IDs, all recipients | First indexed delivery including setup | Each further indexed delivery | First cheaper team round |
| --- | ---: | ---: | ---: | ---: | ---: |
| October 3 | 757 | 1,149 | 5,492 | 193 | 6 |
| October 4 | 768 | 1,178 | 5,577 | 201 | 6 |
| October 7 | 822 | 1,207 | 5,944 | 190 | 6 |
| December 2 | 476 | 879 | 3,516 | 184 | 5 |

For one delivery, standalone IDs cost less for every one of the 28 recipients. For reuse, assume the roster stays fixed in each worker's context and subsequent deliveries have the same token costs as the measured assignment. In the October worker-7 outage the team recovers setup cost on round six, but survivor 2 needs 26 rounds because its small assignment saves only 32 tokens per round against 822 setup tokens. A host that knows which workers already have the roster can make the choice per recipient.

Append `--roster-setup` to the Node counter in the preceding pipeline. It reports both setup encodings, the worker-specific body sizes and the first integer round with strictly lower indexed cost. A null threshold means indexing cannot recover setup at those sizes. The repeated rounds are a cost projection. No repeated worker sessions or provider cache discounts were measured.

### Which alert-tag changes disappear when workers count their log slices separately?

A triage analyst wants the ordered pairs of different alert tags seen consecutively in the archive. Take the first field of every tagged record, skip untagged records, and preserve file order. This counts changes in the global tagged stream across all nodes.

Split the 4,747,963 BGL records into consecutive slices of 100,000 physical lines. Of 48 slices, 39 contain at least one of the 348,460 tagged records. The workers' local pair counts sum to 1,610 changes. The full scan finds 1,636. The 26 missed changes span 20 ordered tag pairs, **six of which appear only across slice boundaries**. For example, both occurrences of `APPALLOC` followed by `KERNMC` vanish from the local counts.

Each nonempty worker can return its first and last tag alongside its local pair counts. In slice order, compare the last tag of each nonempty slice to the first tag of the next nonempty slice. Increment that pair only when the tags differ. This restores every ordered-pair count on the pinned archive. A coordinator needs the slice order and must distinguish a confirmed empty slice from a missing reply.

Run this Python replay with the pinned BGL ZIP as its first argument.

```python
import hashlib
import sys
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
width = 100_000
direct, local, bridge = Counter(), Counter(), Counter()
first_last = {}
tagged = 0
previous = None
with ZipFile(path) as archive, archive.open("BGL.log") as log:
    for n, line in enumerate(log, 1):
        tag = line.split(None, 1)[0]
        if tag == b"-":
            continue
        shard = (n - 1) // width
        tagged += 1
        if previous is not None and previous != tag:
            direct[previous, tag] += 1
        previous = tag
        if shard in first_last:
            first, last = first_last[shard]
            if last != tag:
                local[last, tag] += 1
        else:
            first = tag
        first_last[shard] = first, tag

edges = list(first_last.values())
for (_, left), (right, _) in zip(edges, edges[1:]):
    if left != right:
        bridge[left, right] += 1
assert local + bridge == direct
print(n, tagged, (n + width - 1) // width, len(edges))
print(sum(local.values()), sum(bridge.values()), sum(direct.values()), len(bridge))
print(bridge.most_common(3))
print("only in bridges", sorted(set(bridge) - set(local)))
assert (sum(local.values()), sum(bridge.values()), len(set(bridge) - set(local))) == (1610, 26, 6)
```

### Should a log worker send its tag runs or count the transitions itself?

For the same 48 slices, a worker can send the sequence of tags with consecutive duplicates removed, or count ordered tag pairs locally and include its first and last tag. Both formats let the coordinator recover all 1,636 changes. Each reply includes the slice number, including the nine empty replies. The coordinator can distinguish formats by the number of fields.

With one compact JSON reply and final LF per slice, sending runs throughout costs 7,369 o200k_base tokens. Sending pair counts throughout costs 5,458. Counts win on just 10 slices, but those slices save enough tokens to outweigh the other 38. Choosing the cheaper format per slice costs **4,595 tokens**. Choosing the shorter UTF-8 reply also reaches 4,595 on these slices and requires no tokenizer at dispatch. These totals cover reply bodies. They exclude task instructions, calls, and the coordinator's own processing.

Append this replay to the preceding transition scan. It needs Python 3.10+ and Node.js with `js-tiktoken@1.0.21` available.

```python
import json
import subprocess
from itertools import pairwise

runs = [[] for _ in range((n + width - 1) // width)]
with ZipFile(path) as archive, archive.open("BGL.log") as log:
    for i, line in enumerate(log):
        tag = line.split(None, 1)[0]
        shard_runs = runs[i // width]
        if tag != b"-" and (not shard_runs or tag != shard_runs[-1]):
            shard_runs.append(tag)

def body(value):
    return json.dumps(value, separators=(",", ":")) + "\n"

choices = []
decoded = [Counter(), Counter()]
previous = [None, None]
for shard, tags in enumerate(runs):
    names = [t.decode("ascii") for t in tags]
    counts = Counter(pairwise(names))
    rows = [[a, b, count] for (a, b), count in sorted(counts.items())]
    bounds = [names[0], names[-1]] if names else []
    packets = [body([shard, names]), body([shard, bounds, rows])]
    choices.append(packets)
    for mode, packet in enumerate(packets):
        worker, *data = json.loads(packet)
        assert worker == shard
        if mode == 0:
            sequence, = data
            decoded[mode].update(pairwise(sequence))
            ends = [sequence[0], sequence[-1]] if sequence else []
        else:
            ends, triples = data
            decoded[mode].update({(a, b): count for a, b, count in triples})
        if ends:
            if previous[mode] is not None and previous[mode] != ends[0]:
                decoded[mode][previous[mode], ends[0]] += 1
            previous[mode] = ends[-1]

truth = {(a.decode(), b.decode()): count for (a, b), count in direct.items()}
assert all(counter == truth for counter in decoded)
tokenizer = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify(rows.map(row => row.map(s => enc.encode(s).length))));
"""
costs = json.loads(subprocess.check_output(["node", "-e", tokenizer],
                   input=json.dumps(choices).encode()))
print("runs, counts, smaller:", sum(a for a,b in costs), sum(b for a,b in costs),
      sum(min(a,b) for a,b in costs))
print("counts cheaper, runs cheaper, ties:", sum(b<a for a,b in costs),
      sum(a<b for a,b in costs), sum(a==b for a,b in costs))
byte_cost = sum(row[int(len(pair[1].encode()) < len(pair[0].encode()))]
                for row, pair in zip(costs, choices, strict=True))
print("choose by bytes:", byte_cost)
```

On each worker, pipe its assigned physical lines into `python bench/summarize-log-transitions.py --slice 0`, substituting the assigned zero-based slice number. The worker reads the first whitespace-delimited field as a UTF-8 tag, skips blank lines and the untagged marker `-`, and emits the smaller UTF-8 packet including its final LF. An empty slice still produces a reply.

To merge saved replies, put one complete packet on each JSONL line and run `python bench/merge-log-transitions.py replies.jsonl --slices 48`. Slice IDs start at zero and replies may arrive in any order. The output reports sorted transition counts, missing slice IDs and whether the counts are exact or lower bounds.

### Can a timed-out log worker create a false alert sequence?

Withhold one of the 48 slice replies in turn. If the coordinator treats the timeout as an empty slice and joins the surviving neighbors, **19 of 48 outages overcount at least one ordered tag pair**. Six invent a pair that never occurs anywhere in the 4,747,963-record archive. For example, withholding slice 4 (physical lines 300,001 through 400,000) makes `KERNDTLB` appear to lead directly into `KERNSTOR`.

For a partial result, count the transitions inside each responding slice and across uninterrupted sequences of replies. A confirmed empty reply preserves the preceding tag. A missing reply clears it. This gave a valid lower bound for every pair in every outage. The lower bounds matched the entire archive in only two outages. Treating timeouts as empty happened to give the exact result in 11 outages, but a coordinator cannot identify those successes from the replies alone.

Append this Python check to the two preceding replays. It scores each policy against the full scan after constructing its counts from the surviving slices.

```python
def surviving_counts(missing, bridge_timeout):
    pairs = Counter()
    last = None
    for shard, tags in enumerate(runs):
        if shard == missing:
            if not bridge_timeout:
                last = None
            continue
        if not tags:
            continue
        pairs.update(pairwise(tags))
        if last is not None and last != tags[0]:
            pairs[last, tags[0]] += 1
        last = tags[-1]
    return pairs

exact_safe = exact_splice = over = invented = 0
examples = []
for missing in range(len(runs)):
    safe = surviving_counts(missing, False)
    splice = surviving_counts(missing, True)
    assert not (safe - direct)
    exact_safe += safe == direct
    exact_splice += splice == direct
    excess = splice - direct
    if excess:
        over += 1
        invented += any(pair not in direct for pair in excess)
        examples.append((missing + 1, excess))
print(exact_safe, exact_splice, over, invented)
print(examples[:3])
assert (exact_safe, exact_splice, over, invented) == (2, 11, 19, 6)
```

### Which of two timed-out log slices is worth retrying?

Suppose the coordinator has an advance count from each slice, both detail replies time out, and one retry will succeed. The objective is to maximize the number of confirmed transition occurrences across the log. On the same BGL archive, consider all 741 pairs of the 39 nonempty slices. For each pair, score both possible retries by merging the recovered slice with the surviving replies and leaving a gap at the other timeout.

| Advance count used to choose a retry | Choices below the best of two | Total confirmed transitions forgone across scenarios | Largest shortfall |
| --- | ---: | ---: | ---: |
| Tagged records in the slice | 194 | 7,309 | 348 |
| Changes between successive tagged records inside the slice | 11 | 13 | 2 |

Both rules retry the higher count and break ties by earlier slice. For slices 5 and 43, volume selects slice 5 (34,480 tagged records versus 20,021). Retrying it confirms 1,288 transitions across the archive. Retrying slice 43 confirms all 1,636, as verified against the full scan. The coordinator can report its verified lower bound in either case. An advance change count measures the local transitions a retry can recover directly. The retry can also confirm a transition at either boundary, which the advance count alone does not settle.

This replay assumes the relevant count was already available before the detailed reply went missing. It models a successful retry of either slice and measures occurrences recovered. Append it to the preceding timeout replay.

```python
from itertools import combinations

volume = [0] * len(runs)
with ZipFile(path) as archive, archive.open("BGL.log") as log:
    for i, line in enumerate(log):
        volume[i // width] += line.split(None, 1)[0] != b"-"

# Both policies have the same receipt header and can skip confirmed empty slices.
eligible = [i for i, count in enumerate(volume) if count]
known_if_missing = {i: sum(surviving_counts(i, False).values()) for i in eligible}
stats = [[0, 0, 0], [0, 0, 0]]
worst = None
for a, b in combinations(eligible, 2):
    # Retrying a leaves only b missing; reversing the choice leaves only a missing.
    scores = {a: known_if_missing[b], b: known_if_missing[a]}
    optimum = max(scores.values())
    for j, choice in enumerate((max((a, b), key=volume.__getitem__),
                                max((a, b), key=lambda i: len(runs[i])))):
        loss = optimum - scores[choice]
        stats[j][0] += loss > 0
        stats[j][1] += loss
        stats[j][2] = max(stats[j][2], loss)
        if j == 0 and (worst is None or loss > worst[0]):
            worst = loss, a + 1, b + 1, volume[a], volume[b], scores[a], scores[b]
print(len(eligible), len(eligible) * (len(eligible) - 1) // 2, stats, worst)
assert stats == [[194, 7309, 348], [11, 13, 2]]
```

### When is a log retry already guaranteed to be optimal?

Before spending the single retry, use the advertised internal change count as a lower bound on how many transition occurrences its detail reply will confirm. Each responding neighbor adds at most one boundary change. Skip confirmed empty slices when identifying neighbors and stop at the other timeout. One case improves the lower bound: when the missing slice has zero internal changes, it has one tag throughout. If its two responding neighbors have different bordering tags, at least one boundary must change.

Choose a slice if its lower bound reaches the other's upper bound. On the 741 two-timeout cases above, this certifies a best retry **680 times**, including 641 where it guarantees a strict advantage. The other 61 need additional evidence to resolve with this rule. All 11 losses from choosing the higher internal count occurred among those 61. This uses an advance change count for each missing slice and endpoint tags from surviving replies. The full scan is used to grade the choices.

Append this check to the retry replay above.

```python
change_count = {i: len(runs[i]) - 1 for i in eligible}

def retry_bounds(i, other):
    pos = eligible.index(i)
    neighbors = []
    if pos and eligible[pos - 1] != other:
        neighbors.append(runs[eligible[pos - 1]][-1])
    if pos + 1 < len(eligible) and eligible[pos + 1] != other:
        neighbors.append(runs[eligible[pos + 1]][0])
    local_count = change_count[i]
    # With no internal change, one tag must meet both neighboring endpoints.
    forced = local_count == 0 and len(set(neighbors)) == 2
    return local_count + int(forced), local_count + len(neighbors)

certified = strict = unresolved_loss = 0
for a, b in combinations(eligible, 2):
    bounds = {a: retry_bounds(a, b), b: retry_bounds(b, a)}
    # Independent score of the surviving evidence before either retry.
    base = sum(len(tags) - 1 for i, tags in enumerate(runs) if tags and i not in (a, b))
    base += sum(runs[i][-1] != runs[j][0] for i, j in pairwise(eligible)
                if i not in (a, b) and j not in (a, b))
    gains = {a: known_if_missing[b] - base, b: known_if_missing[a] - base}
    assert all(lo <= gains[i] <= hi for i, (lo, hi) in bounds.items())
    for i, other in ((a, b), (b, a)):
        if bounds[i][0] >= bounds[other][1]:
            assert gains[i] >= gains[other]
            certified += 1
            strict += bounds[i][0] > bounds[other][1]
            break
    else:
        picked = max((a, b), key=change_count.__getitem__)
        unresolved_loss += gains[picked] < max(gains.values())
print(certified, strict, 741 - certified, unresolved_loss)
assert (certified, strict, unresolved_loss) == (680, 641, 11)
```

### Can the coordinator name the most frequent alert transition before a retry?

Suppose every worker sends an advance header with its first tag, last tag and internal change count, or confirms that its slice is empty. One detailed reply then goes missing. The headers still identify every cross-slice transition. The full archive has a one-occurrence margin: `APPRES → APPSEV` occurs 194 times and its reverse occurs 193 times.

Across 48 single-reply outages, giving any challenger the entire missing change count certifies the winner in 13 cases. An ordered change from A to B cannot repeat on consecutive steps, so a missing slice with k changes contributes at most ceil(k/2) copies of a given pair. That tighter allowance certifies the same 13. **When k is one, the header identifies the missing transition exactly**: it goes from the first tag to the last. Applying that rule settles two more outages (slices 11 and 45), for **15 of 48**, including the nine confirmed empty slices. The remaining 33 stay unresolved under these checks.

Append this replay after constructing `runs` and `direct` above. The winner test uses only the advance headers and surviving details. It awards a strict win only when the leading count exceeds the runner-up plus the missing allowance. The final assertion compares each certified result to the complete archive.

```python
headers = [(tags[0], tags[-1], len(tags) - 1) if tags else None for tags in runs]
nonempty = [h for h in headers if h is not None]
boundaries = Counter((a[1], b[0]) for a, b in pairwise(nonempty) if a[1] != b[0])
winner, runner = direct.most_common(2)
certified = [0, 0, 0]
extra = []
pending = []
for missing, header in enumerate(headers):
    known = boundaries.copy()
    for i, tags in enumerate(runs):
        if i != missing:
            known.update(pairwise(tags))
    (lead, count), (_, second) = known.most_common(2)
    changes = header[2] if header else 0
    decisions = [count > second + budget for budget in (changes, (changes + 1) // 2)]
    initial_lead = lead
    if changes == 1:
        known[header[0], header[1]] += 1
    (lead, count), (_, second) = known.most_common(2)
    decisions.append(count > second + (0 if changes == 1 else (changes + 1) // 2))
    for j, ok in enumerate(decisions):
        if ok:
            assert (lead if j == 2 else initial_lead) == winner[0] and winner[1] > runner[1]
            certified[j] += 1
    if decisions[2] and not decisions[1]:
        extra.append(missing + 1)
    if not decisions[2]:
        pending.append(missing + 1)
print(winner, runner, certified, extra, pending)
assert certified == [13, 13, 15] and extra == [11, 45]
```

### How much does it cost to resolve the remaining alert leaders?

For the 33 single-slice outages still unresolved, ask the replacement worker for the local count of every ordered pair that could reach the current leader's confirmed count. Include ties at the cutoff. A pair absent from all surviving counts can contribute at most ceil(k/2) occurrences from a slice with k internal changes. If that could reach the current lead, this policy requests the full slice summary.

Run `python bench/merge-log-transitions.py replies.jsonl --slices 48 --plan-leader` to generate `leaderPlan`. It asks for headers from absent slices first. With all boundaries known, it reports exact leaders, a certified leader with a minimum count, or per-slice requests for full or selected counts. Use the tagged header form `["header",[slice,fields]]` for header input.

For a selective request, save `[slice,[[fromTag,toTag],...]]` as UTF-8 JSON. Pipe that slice into `python bench/summarize-log-transitions.py --slice ID --count-request request.json`. The reply is `[slice,[count,...]]` in request order. Collect the replies in JSONL and rerun the merger on the same original slice packets with `--count-replies counts.jsonl`. The resulting `leaderPlan` gives the exact maximum and all ties. Other transition counts may still be lower bounds. The positional count vectors must come from the requests generated for this input.

Of the 33 follow-ups, 24 needed two pair counts, six needed three, one needed five, one needed six, and one used the full summary. All 32 selective replies recovered the winning pair and its exact count of 194. Including the full fallback, the requests cost 777 tokens and replies cost 766, for **1,543 tokens**. Always asking for the full summary cost 165 request tokens and 4,483 reply tokens, or **4,648 tokens**. The selective policy used fewer tokens in 29 of the 33 individual exchanges.

The comparison charges one compact JSON request and one reply per outage, including the slice ID, zero counts and final LFs. Full retries use the shorter-by-bytes format tested above. Both policies start from the same advance headers and surviving replies. Each outage is a separate scenario; the measurement covers follow-up message bodies only.

Append this Python block to the preceding leader replay, using the packet choices and tokenizer from the tag-run comparison.

```python
messages = []
shortlists = Counter()
for number in pending:
    i = number - 1
    known = boundaries.copy()
    for j, tags in enumerate(runs):
        if j != i:
            known.update(pairwise(tags))
    floor = max(known.values())
    allowance = (headers[i][2] + 1) // 2
    full_request = body([i, "full"])
    full_reply = min(choices[i], key=lambda s: len(s.encode()))
    if allowance >= floor:
        # Even a pair absent from the surviving details could reach the lead.
        shortlists["full"] += 1
        messages.append([full_request, full_reply, full_request, full_reply])
        continue
    candidates = sorted(pair for pair, count in known.items() if count + allowance >= floor)
    request = body([i, [[a.decode(), b.decode()] for a, b in candidates]])
    worker_id, ordered = json.loads(request)
    local = Counter(pairwise(runs[worker_id]))
    reply = body([i, [local[a.encode(), b.encode()] for a, b in ordered]])
    returned_id, counts = json.loads(reply)
    assert returned_id == i
    scored = {p: known[p] + n for p, n in zip(candidates, counts, strict=True)}
    leaders = {p for p in scored if scored[p] == max(scored.values())}
    assert leaders == {winner[0]} and max(scored.values()) == winner[1]
    shortlists[len(candidates)] += 1
    messages.append([request, reply, full_request, full_reply])
tokens = json.loads(subprocess.check_output(["node", "-e", tokenizer],
                   input=json.dumps(messages).encode()))
print(shortlists, [sum(column) for column in zip(*tokens)])
print(sum(a+b < c+d for a,b,c,d in tokens), "focused exchanges cheaper")
assert [sum(column) for column in zip(*tokens)] == [777, 766, 165, 4483]
```

### Does the smaller log follow-up repay the advance headers?

For a coordinator deciding whether to collect headers solely for one transition-leader query, charge all 48 header messages once per job. Encode each as `[slice,[firstTag,lastTag,internalChanges]]` or `[slice,[]]` for an empty slice. The headers cost **617 tokens** before any outage occurs. Compare against requesting the full summary of whichever slice times out. Both policies receive identical surviving detail replies, so those cancel from the comparison.

In the most favorable single outage (slice 34, numbered from one), the header-based policy saved 499 follow-up tokens. It still spent **118 more tokens** after the header cost. None of the 48 single outages repaid the headers. Under a uniformly selected missing slice, a full retry averaged 100.73 tokens, versus 32.15 for selective follow-ups including the 15 zero-request decisions. The average follow-up saving was 68.58 tokens per outage. Even if every job suffers one timeout, that leaves the header-based approach 548.42 tokens more expensive per job on average. With no timeout it incurs the full 617-token overhead.

The earlier 66.8% follow-up reduction applies when the headers already exist. A worker protocol that collects headers for another purpose, or sends different healthy detail bodies, needs its own accounting. This comparison counts serialized bodies and assumes every header arrives before the detail timeout.

Append this block to the selective follow-up replay.

```python
header_bodies = []
for i, header in enumerate(headers):
    fields = [] if header is None else [header[0].decode(), header[1].decode(), header[2]]
    header_bodies.append([body([i, fields])])
full_retries = [[body([i, "full"]), min(pair, key=lambda s: len(s.encode()))]
                for i, pair in enumerate(choices)]
def token_rows(rows):
    return json.loads(subprocess.check_output(["node", "-e", tokenizer],
                      input=json.dumps(rows).encode()))
upfront = sum(row[0] for row in token_rows(header_bodies))
full_cost = [sum(row) for row in token_rows(full_retries)]
target_cost = dict(zip(pending, [a + b for a,b,_,_ in tokens], strict=True))
saved = [cost - target_cost.get(i + 1, 0) for i, cost in enumerate(full_cost)]
print(upfront, sum(full_cost), sum(saved), max(saved), saved.index(max(saved)) + 1)
print(sum(x > upfront for x in saved), len(saved), sum(saved)/len(saved))
assert (upfront, sum(full_cost), sum(saved), max(saved)) == (617, 4835, 3292, 499)
```

### What if only the replacement log worker sends a header?

Wait until a detail reply goes missing. Ask its replacement for the header of that one slice. Run `python bench/summarize-log-transitions.py --slice ID --header` on the same slice input. This streams the header using only the endpoints and a counter. Keep it separate from the full replies passed to the merger. All other slices' headers can be reconstructed from their surviving run lists or count tables. If the header settles the leader, stop. Otherwise request the shortlisted counts or full summary using the preceding policy. The replacement needs access to the original slice for both requests.

Across the same 48 single-outage scenarios, the on-demand header requests and replies cost 857 tokens, followed by 1,543 tokens of detail exchanges. That totals **2,400 tokens versus 4,835 for immediate full retries**. The aggregate conceals a tradeoff: the header-first policy was cheaper in 18 outages, tied in nine and cost more in 21. Its largest loss was 24 tokens on slice 8.

Header-first took 81 sequential request/reply exchanges summed across scenarios, versus 48 for immediate full retries. Fifteen scenarios finished in one exchange and 33 needed two. If each additional exchange costs the same fixed overhead, the 2,435-token aggregate saving survives at 73 overhead tokens per exchange and disappears at 74. This sensitivity calculation assumes identical overhead on exchanges shared by both policies. Latency and provider billing were unmeasured.

Append this check to the advance-header cost replay.

```python
for i, pair in enumerate(choices):
    worker, *data = json.loads(min(pair, key=lambda s: len(s.encode())))
    assert worker == i
    if len(data) == 1:
        seq, = data
        fields = [seq[0], seq[-1], len(seq)-1] if seq else []
    else:
        ends, triples = data
        fields = [*ends, sum(n for _, _, n in triples)] if ends else []
    assert body([i, fields]) == header_bodies[i][0]
header_queries = [[body([i, "header"]), row[0]] for i, row in enumerate(header_bodies)]
header_costs = [sum(row) for row in token_rows(header_queries)]
on_demand = [cost + target_cost.get(i + 1, 0) for i, cost in enumerate(header_costs)]
rounds = [1 + (i + 1 in target_cost) for i in range(len(headers))]
print(sum(header_costs), sum(on_demand), sum(full_cost))
print(sum(x < y for x, y in zip(on_demand, full_cost)), sum(rounds))
print("equal", sum(x == y for x, y in zip(on_demand, full_cost)))
delta = [x - y for x, y in zip(on_demand, full_cost)]
print("largest loss and slice", max(delta), delta.index(max(delta)) + 1)
assert (sum(on_demand), sum(full_cost), sum(rounds)) == (2400, 4835, 81)
```

### Can a small full reply save a second recovery exchange?

On the first retry request, let the worker return its complete summary if that reply fits a specified number of UTF-8 bytes. Otherwise it returns the header and the coordinator applies the preceding leader check. Both first-reply formats carry a type label and slice ID. The threshold includes the label and final LF of the full reply. Run `python bench/summarize-log-transitions.py --slice ID --full-if-fits 128` with the assigned lines on stdin. Pass the tagged reply directly to the merger. Header endpoints still resolve the boundaries. For headers with more than one internal change, `unresolvedSliceChanges` lists the slice ID and the number of changes whose pairs remain unknown. The header and any later detail reply are budgeted separately.

| Full-reply threshold (bytes) | Full first replies | Second exchanges needed | Total recovery body tokens |
| ---: | ---: | ---: | ---: |
| 32 | 13 | 33 | 2,747 |
| 64 | 20 | 28 | 2,630 |
| 128 | 31 | 17 | 2,574 |
| 256 | 38 | 10 | 2,893 |
| 512 | 41 | 7 | 3,272 |

Each row covers the same 48 single-outage scenarios. The plain header-first policy used 2,400 tokens across 81 exchanges. At 128 bytes the worker sent enough information to finish in the first exchange in 31 cases. This policy used 2,574 tokens across 65 exchanges: **174 additional body tokens bought 16 fewer exchanges**. At a uniform overhead of 11 tokens per exchange, the 128-byte policy edges ahead by two tokens. This is a break-even calculation; timings and provider overhead were unmeasured.

Append the replay to the on-demand header calculation. The request names the threshold in every scenario and the tokenizer charges both first-exchange messages.

```python
for cap in (32, 64, 128, 256, 512):
    first_exchanges = []
    follow_tokens = full_first = followups = 0
    for i in range(len(choices)):
        request = body([i, "full-if-fits", cap])
        worker, _, limit = json.loads(request)
        complete = min(choices[worker], key=lambda s: len(s.encode()))
        wrapped = body(["full", json.loads(complete)])
        if len(wrapped.encode()) <= limit:
            response = wrapped
            full_first += 1
        else:
            response = body(["header", json.loads(header_bodies[worker][0])])
        kind, payload = json.loads(response)
        assert payload[0] == i
        if kind == "full":
            assert body(payload) == complete
        else:
            assert body(payload) == header_bodies[i][0]
            followups += i + 1 in target_cost
            follow_tokens += target_cost.get(i + 1, 0)
        first_exchanges.append([request, response])
    total = sum(map(sum, token_rows(first_exchanges))) + follow_tokens
    print(cap, full_first, followups, total)
```

### Can two replacement workers finish one transition-leader query?

Withhold two detailed replies, retain their tagged headers and merge the other 46 complete replies. Across all 1,128 pairs of slices, the coordinator determined the exact leaders and maximum from the first exchange in 105 scenarios. In 971 it requested targeted counts, and in 52 it requested full detail from the still-unresolved slices. These are scenario counts; either header can already settle its own slice. After the requested follow-ups, all 1,128 scenarios recovered the unique `APPRES` to `APPSEV` leader at 194 occurrences.

The replay sends the targeted replies back in reverse request order. Slice IDs locate the requests and positions within each count vector locate the ordered transitions. Run from the checkout root using `runs` from the preceding tag-run replay.

```python
from runpy import run_path
from itertools import combinations
merger = run_path("bench/merge-log-transitions.py")
worker = run_path("bench/summarize-log-transitions.py")
full = [worker["summarize"](tags, i) for i, tags in enumerate(runs)]
headers = [json.dumps(["header", json.loads(worker["summarize"](tags, i, True))])
           for i, tags in enumerate(runs)]
statuses = Counter()
for a, b in combinations(range(len(runs)), 2):
    replies = full.copy()
    for i in (a, b):
        replies[i] = headers[i]
    result = merger["merge"](reversed(replies), len(runs))
    plan = merger["leader_plan"](result)
    statuses[plan["status"]] += 1
    if plan["status"] == "need_counts":
        followups = [worker["count_requested"](runs[i], i, [i, pairs])
                     for i, pairs in reversed(plan["requests"])]
        plan = merger["resolve_leader"](result, plan, followups)
    elif plan["status"] == "need_full":
        for i, _ in plan["requests"]:
            replies[i] = full[i]
        plan = merger["leader_plan"](merger["merge"](replies, len(runs)))
    assert plan["leaders"] == [["APPRES", "APPSEV"]]
    if plan["status"] == "exact":
        assert plan["count"] == 194
print(statuses)
assert statuses == {"exact": 105, "need_counts": 971, "need_full": 52}
```

### Can a host confirm a sustained BGL alert when an hourly summary is missing for a day?

Assign one worker per UTC day to report a streak summary over its 24 hours. An hour qualifies when the archive records at least one tagged log row during that hour. An hour with no recorded tag contributes zero, including hours without log rows. An offline worker leaves all 24 positions unknown. This rule describes evidence in the archive and makes no inference about unobserved machine health.

For July through December 2005, the full monthly peaks were 5, 6, 5, 4, 6 and 4 consecutive qualifying hours. Taking only the best daily peak missed November's six-hour run: November 21 ended with five qualifying hours and November 22 started with one.

Withholding each of the 184 daily replies in turn gives different retry decisions for different alert policies. At six hours, surviving reports already confirmed the alert in 59 outages. At 24 hours, the missing day could by itself meet the threshold in every case. At 30 hours, a missing day would also need enough adjacent qualifying hours, so the coordinator could rule the alert out in 181 cases.

| Threshold | Confirmed | Ruled out | Needs evidence |
| --- | ---: | ---: | ---: |
| 6 hours | 59 | 0 | 125 |
| 24 hours | 0 | 0 | 184 |
| 30 hours | 0 | 181 | 3 |

The replay uses the packaged streak checker and independently scans the full hourly sequence at both possible extremes for every missing day.

```sh
python - "$BGL_ZIP" <<'PY'
import calendar, hashlib, itertools, runpy, sys, zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

archive = Path(sys.argv[1])
digest = hashlib.sha256()
with archive.open('rb') as source:
    for block in iter(lambda: source.read(1 << 20), b''):
        digest.update(block)
assert digest.hexdigest() == 'd67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8'
bounds = runpy.run_path('bench/check-streak-summaries.py')['bounds']
counts = Counter()
with zipfile.ZipFile(archive) as z, z.open('BGL.log') as log:
    for line in log:
        if line.startswith(b'- '):
            continue
        epoch = int(line.split(None, 2)[1])
        counts[epoch // 3600] += 1

def peak(bits):
    return max((sum(1 for _ in group) for yes, group in itertools.groupby(bits) if yes), default=0)

def summary(bits):
    return [len(bits), sum(1 for _ in itertools.takewhile(bool, bits)),
            sum(1 for _ in itertools.takewhile(bool, reversed(bits))), peak(bits)]

outcomes = Counter()
for month in range(7, 13):
    first = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
    n = calendar.monthrange(2005, month)[1]
    daily = [[counts[first + 24*d + h] > 0 for h in range(24)] for d in range(n)]
    replies = [summary(day) for day in daily]
    actual = peak(itertools.chain.from_iterable(daily))
    assert bounds(replies) == (actual, actual)
    print(month, max(row[3] for row in replies), actual)
    if month == 11:
        print('November boundary', [(d, replies[d-1][2], replies[d][1]) for d in range(1,n)
                                    if replies[d-1][2] + replies[d][1] == actual])
    for d in range(n):
        lo, hi = bounds(replies[:d] + [[24]] + replies[d+1:])
        for fill, endpoint in [(False, lo), (True, hi)]:
            assert peak(itertools.chain.from_iterable(daily[:d] + [[fill]*24] + daily[d+1:])) == endpoint
        assert lo <= actual <= hi
        outcomes['exact'] += lo == hi
        for threshold in [6, 24, 30]:
            verdict = 'pass' if lo >= threshold else 'fail' if hi < threshold else 'unresolved'
            outcomes[threshold, verdict] += 1
assert outcomes == Counter({(6,'pass'):59, (6,'unresolved'):125, (24,'unresolved'):184,
                            (30,'fail'):181, (30,'unresolved'):3})
print(outcomes)
PY
```

### Can a coordinator recover a BGL alert by looking up individual missing hours?

Suppose the host retains the hourly flags for the rest of the month and a separate evidence source can look up any hour from the missing day. Withhold each of 184 UTC days in turn. Run the packaged evidence planner, reveal only the requested hour IDs from the archive, and replan after each batch. Every final verdict agreed with a full monthly scan.

| Alert threshold | Hours requested per batch | Hours looked up across outages | Batch requests | Most rounds in one outage |
| --- | --- | ---: | ---: | ---: |
| 6 hours | All hours that can affect the verdict | 3,000 | 125 | 1 |
| 6 hours | Smallest set that could confirm | 2,869 | 497 | 5 |
| 6 hours | Smallest set that could clear | 670 | 216 | 6 |
| 24 hours | All hours that can affect the verdict | 4,365 | 184 | 1 |
| 24 hours | Smallest set that could confirm | 4,345 | 184 | 1 |
| 24 hours | Smallest set that could clear | 235 | 235 | 6 |

At 24 hours, the archive contained no qualifying monthly streak. Looking for a break first required 235 individual hour checks, compared with 4,365 for requesting every pivotal hour up front. It also required 51 more batch requests. At six hours, 59 outages were already settled before a lookup and the policies retried the same remaining 125. These are counts of retrieved facts and batches under simulated withholding. A reader with only daily summaries would need an additional source for the known hourly flags.

Append this block to the first sustained-alert replay.

```python
import json
from collections import defaultdict
traffic = defaultdict(list)

def exchange(body, truth, month, day):
    m, d, *wanted = json.loads(json.dumps(body))
    assert m == month and d == day
    hours = [24*(d-1)+off for off in (wanted or range(24))]
    return hours, ''.join('1' if truth[h] else '0' for h in hours)

plan = runpy.run_path('bench/plan-streak-evidence.py')['plan']
for threshold in (6, 24):
    costs = {field: Counter() for field in ('pivotalIds', 'confirmIds', 'clearIds')}
    for month in range(7, 13):
        first = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
        n = calendar.monthrange(2005, month)[1] * 24
        truth = [counts[first+h] > 0 for h in range(n)]
        verdict = 'pass' if peak(truth) >= threshold else 'fail'
        for start in range(0, n, 24):
            for field, cost in costs.items():
                rows = [[h, None if start <= h < start+24 else flag] for h,flag in enumerate(truth)]
                rounds = 0
                while True:
                    result = plan(rows, threshold)
                    if result['verdict'] != 'unresolved':
                        assert result['verdict'] == verdict
                        break
                    requested = result[field]
                    assert requested and all(rows[h][1] is None for h in requested)
                    day = start // 24 + 1
                    offsets = [h-start for h in requested]
                    head = [month, day]
                    request = head if offsets == list(range(24)) else head + offsets
                    hours, reply = exchange(request, truth, month, day)
                    assert hours == requested
                    traffic[threshold, field].append([request, reply])
                    if field == 'pivotalIds' and rounds == 0:
                        _, full = exchange(head, truth, month, day)
                        traffic[threshold, 'wholeDay'].append([head, full])
                    for h, bit in zip(hours, reply, strict=True):
                        rows[h][1] = bit == '1'
                    rounds += 1
                    cost['hours'] += len(requested)
                cost['outagesRetried'] += rounds > 0
                cost['rounds'] += rounds
                cost['maxRounds'] = max(cost['maxRounds'], rounds)
    actual = [(c['hours'], c['rounds'], c['maxRounds']) for c in costs.values()]
    expected = {6:[(3000,125,1),(2869,497,5),(670,216,6)],
                24:[(4365,184,1),(4345,184,1),(235,235,6)]}
    assert actual == expected[threshold]
    print(threshold, actual)
```

### Do fewer BGL evidence lookups also cost fewer handoff tokens?

Compare adaptive requests with a compact request for the whole missing day. Both sides know the year, archive and UTC ordering. A JSON array containing month and day requests all 24 hours. Appending hour offsets requests just those positions, in order. The worker returns a JSON string of zeroes and ones. Each request and reply is separately tokenized with a final LF.

| Threshold | Requested hours | Request tokens | Reply tokens | Total |
| --- | --- | ---: | ---: | ---: |
| 6 | Whole day or all pivotal hours | 625 | 1,250 | 1,875 |
| 6 | Smallest set that could confirm | 8,223 | 1,978 | 10,201 |
| 6 | Smallest set that could clear | 2,420 | 777 | 3,197 |
| 24 | Whole day | 920 | 1,840 | 2,760 |
| 24 | All pivotal hours | 2,690 | 1,837 | 4,527 |
| 24 | Smallest set that could confirm | 3,034 | 1,834 | 4,868 |
| 24 | Smallest set that could clear | 1,645 | 705 | 2,350 |

At six hours, checking for a break first read 670 flags instead of 3,000 but cost 1,322 more tokens than whole-day requests. At 24 hours it saved 410 tokens versus the whole-day exchange. Its 51 extra request/reply pairs would consume that saving at an average of just over eight additional framing tokens per pair. This replay measures serialized bodies. Actual provider framing and billing were unmeasured.

Append this block to the hourly recovery replay with `js-tiktoken` 1.0.21 available to Node.

```python
import subprocess
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const groups = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const expected = {6:{wholeDay:1875,pivotalIds:1875,confirmIds:10201,clearIds:3197},
                  24:{wholeDay:2760,pivotalIds:4527,confirmIds:4868,clearIds:2350}};
for (const [label, exchanges] of groups) {
  const totals = [0,0];
  for (const pair of exchanges) pair.forEach((body,i) => totals[i] += enc.encode(JSON.stringify(body) + '\\n').length);
  require('node:assert/strict').equal(totals[0]+totals[1], expected[label[0]][label[1]]);
  console.log(label, ...totals, totals[0]+totals[1]);
}
"""
subprocess.run(['node','-e',counter], input=json.dumps(list(traffic.items())), text=True, check=True)
```

### When should the host stop asking for individual BGL hours?

Limit the number of selective batches per missing day. After each batch, run the planner again. If the verdict is still unresolved when the limit is reached, request the entire day. The full-day reply includes already checked hours. Both the repeat data and the extra request are charged.

| Alert threshold | Whole day first | One selective batch, then whole day if needed | Always selective |
| --- | ---: | ---: | ---: |
| 6 hours | 1,875 tokens / 125 requests | 2,881 / 175 | 3,197 / 216 |
| 24 hours | 2,760 tokens / 184 requests | 2,275 / 213 | 2,350 / 235 |

At 24 hours, 155 of 184 outages settled on the first selective reply. The remaining 29 needed one whole-day reply. This was the smallest body-token total among all fixed limits from zero through six and required at most two rounds. Compared with requesting the whole day first, the 485-token saving would disappear above an average of 16.7 extra framing tokens per additional request/reply pair. At six hours the cheapest tested limit was zero. These limits were evaluated retrospectively on the same six months.

Append the following block to the hourly recovery replay. It uses the recorded order of each day's requests. Where a whole-day reply replaces the remaining rounds, it also checks its flags against the earlier selective replies.

```python
import subprocess
counter = """
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const traffic = new Map(JSON.parse(require('node:fs').readFileSync(0, 'utf8')).map(
  ([[threshold, field], pairs]) => [threshold + '/' + field, pairs]));
const tokens = pair => pair.reduce((sum, body) => sum + enc.encode(JSON.stringify(body) + '\\n').length, 0);
for (const threshold of [6,24]) {
  const byDay = new Map();
  for (const pair of traffic.get(threshold + '/clearIds')) {
    const key = pair[0].slice(0,2).join('/');
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(pair);
  }
  for (const limit of [0,1,2,3,4,5,6]) {
    let total = 0, rounds = 0, worst = 0, fallbacks = 0;
    for (const whole of traffic.get(threshold + '/wholeDay')) {
      const selected = byDay.get(whole[0].join('/'));
      const used = selected.slice(0, limit);
      if (selected.length > limit) {
        for (const [request, reply] of used) {
          const offsets = request.slice(2);
          assert.equal(offsets.length ? offsets.map(i => whole[1][i]).join('') : whole[1], reply);
        }
        used.push(whole);
        fallbacks++;
      }
      total += used.reduce((n,pair) => n + tokens(pair), 0);
      rounds += used.length;
      worst = Math.max(worst, used.length);
    }
    const expected = threshold === 6 ? [1875,2881,3068,3150,3191,3212,3197] : [2760,2275,2310,2325,2345,2360,2350];
    assert.equal(total, expected[limit]);
    if (threshold === 24 && limit === 1) assert.deepEqual([rounds,worst,fallbacks], [213,2,29]);
    console.log(threshold, limit, total, rounds, worst, fallbacks);
  }
}
"""
subprocess.run(['node','-e',counter], input=json.dumps(list(traffic.items())), text=True, check=True)
```

### Which of two offline daily workers can affect a 30-hour BGL alert?

Across 2,730 within-month pairs of missing days, the surviving summaries ruled out the alert in 2,470 cases. Of the 260 unresolved pairs, only one missing day could contribute to a 30-hour streak in 82 cases. Both could contribute in the other 178. Requesting all candidate replies at once would take 438 requests across those 260 cases, compared with 520 requests to both workers. These are counts of requests in a replay.

For these 260 unresolved outages, retry order also mattered. Sending all candidates in parallel used 438 requests in one round per outage. Requesting the earlier candidate first and rechecking used 263 requests, with three outages needing a second round. Later-first also used 263. In 172 outages either worker alone settled the verdict. In the remaining 88, exactly one candidate could settle it alone, including the 82 with only one candidate.

A host can prioritize retries without reading either missing report. Temporarily replace each candidate in turn with an all-clear summary of its known length, recompute the upper bound, and ask the candidate that produces the smallest upper bound. Break ties in source order. On this archive the first actual reply settled all 260 cases. This attained the hindsight minimum of 260 requests and saved 178 requests relative to parallel retry, with the same one-round depth. The all-clear substitution is used only to choose whom to ask. A verdict still requires the genuine reply. The experiment counts rounds and requests, with no elapsed-time measurement.

For July 1 and 19 missing together, the monthly peak could range from five to 30 hours. Restoring July 19 alone lowered the upper bound to 24, so July 1 could stay offline. Run the keyed streak checker with `--retry-ids` to reproduce candidate selection from summaries. This replay checks its choices against a separate scan that temporarily treats each missing hour as qualifying and inspects which unknown days touch a long enough streak. Append it to the first sustained-alert replay.

```python
from collections import Counter
from itertools import combinations
checker = runpy.run_path('bench/check-streak-summaries.py')
candidate_retries = checker['candidate_retries']
choose_next = checker['next_retry']
threshold = 30
cases = Counter()
retry_costs = Counter()
first_success = Counter()
example = None
for month in range(7, 13):
    first = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
    hours = calendar.monthrange(2005, month)[1] * 24
    bits = [counts[first+h] > 0 for h in range(hours)]
    replies = [summary(bits[h:h+24]) for h in range(0,hours,24)]
    for pair in combinations(range(len(replies)), 2):
        rows = [([24] if i in pair else packet) for i, packet in enumerate(replies)]
        lo, hi = bounds(rows)
        if not lo < threshold <= hi:
            cases['settled'] += 1
            continue
        maximum = bits.copy()
        for i in pair:
            maximum[24*i:24*i+24] = [True]*24
        touched = set()
        for value, group in itertools.groupby(enumerate(maximum), key=lambda item:item[1]):
            positions = [index for index, flag in group]
            if value and len(positions) >= threshold:
                touched.update(i for i in pair if positions[0] < 24*(i+1) and positions[-1] >= 24*i)
        assert touched == set(candidate_retries(rows, threshold)) and touched
        def after_one(i, reply):
            trial = rows.copy()
            trial[i] = reply
            return bounds(trial)

        # Estimate priority from public slice sizes and received summaries only.
        def priority(i):
            size = rows[i][0]
            return after_one(i, [size, 0, 0, 0])[1], i

        settles = set()
        for i in touched:
            new_lo, new_hi = after_one(i, replies[i])
            if new_hi < threshold or new_lo >= threshold:
                settles.add(i)
        first_choices = {'earlier': min(touched), 'later': max(touched),
                         'smallestUpper': min(touched, key=priority)}
        assert choose_next(rows, touched) == first_choices['smallestUpper']
        for policy, chosen in first_choices.items():
            retry_costs[policy] += 1 if chosen in settles else 2
        retry_costs['hindsight'] += 1 if settles else 2
        first_success[len(settles)] += 1
        cases[len(touched)] += 1
        for i in touched:
            rows[i] = replies[i]
        low, high = bounds(rows)
        assert high < threshold or low >= threshold
        if len(touched) == 1 and example is None:
            example = (month, [i+1 for i in pair], [i+1 for i in touched], (lo,hi), (low,high))
assert cases == Counter(settled=2470) + Counter({1:82, 2:178})
assert first_success == {1:88, 2:172}
assert retry_costs == {'earlier':263, 'later':263, 'smallestUpper':260, 'hindsight':260}
print(cases, example, retry_costs)
```

### How long should a BGL alert worker's assignment be?

Consider the same 4,416 UTC hours from July through December. Pick an hour, withhold the worker assignment covering it, and ask whether the month's longest streak reaches the threshold. Every width faces the same 4,416 choices. This weights a short final assignment by the hours it actually covers. Assignments start at each month's first hour and never cross the month boundary.

| Hours per assignment | Healthy replies | Healthy reply tokens | Unresolved at 6 hours | Unresolved at 24 hours | Unresolved at 30 hours |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 6 | 736 | 6,624 | 2,964 | 0 | 0 |
| 12 | 368 | 3,312 | 2,976 | 0 | 0 |
| 24 | 184 | 1,656 | 3,000 | 4,416 | 72 |
| 48 | 94 | 846 | 3,000 | 4,416 | 4,320 |

For a 24-hour alert, moving from daily to half-day assignments cost 1,656 additional healthy reply tokens and eliminated all 4,416 unresolved hour choices in this archive. Moving from half-day to six-hour assignments bought no further decisions at that threshold. For a six-hour alert, the same second change settled only 12 more hour choices. These are simulated losses of a single assignment. They do not estimate real outage frequency or retry cost.

Append this block to the previous BGL replay. The token count uses compact four-integer JSON bodies with LF, each encoded separately using `js-tiktoken` 1.0.21. The check independently fills each withheld interval both ways and verifies that every unresolved finer-width case remains unresolved when its containing assignment is withheld.

```python
import json, subprocess
unresolved = {}
for width in [6, 12, 24, 48]:
    bodies = []
    pending = {k: set() for k in (6, 24, 30)}
    for month in range(7, 13):
        start = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
        hours = 24 * calendar.monthrange(2005, month)[1]
        bits = [counts[start+i] > 0 for i in range(hours)]
        packets = [list(summary(bits[i:i+width])) for i in range(0, hours, width)]
        bodies.extend(packets)
        for i, packet in enumerate(packets):
            offset, n = i * width, packet[0]
            lo, hi = bounds(packets[:i] + [[n]] + packets[i+1:])
            for value, endpoint in [(False, lo), (True, hi)]:
                assert peak(bits[:offset] + [value]*n + bits[offset+n:]) == endpoint
            for k, slots in pending.items():
                if lo < k <= hi:
                    slots.update(range(start+offset, start+offset+n))
    for k, slots in pending.items():
        if width > 6:
            assert unresolved[width//2, k] <= slots
        unresolved[width, k] = slots
    counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const packets = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(packets.reduce((n,p) => n + enc.encode(JSON.stringify(p) + '\\n').length, 0));
"""
    tokens = int(subprocess.check_output(['node','-e',counter], input=json.dumps(bodies), text=True))
    result = (len(bodies), tokens, *(len(pending[k]) for k in (6, 24, 30)))
    expected = {6:(736,6624,2964,0,0), 12:(368,3312,2976,0,0),
                24:(184,1656,3000,4416,72), 48:(94,846,3000,4416,4320)}
    assert result == expected[width]
    print(width, *result)
```

### How many BGL assignments suffice to rule out a 24-hour streak after one lost reply?

Across July–December, a fixed 19-hour width starting at each month's first hour used 236 replies and kept the monthly verdict decidable after every single loss. This is the smallest reply count among all passing fixed widths. In contrast, the 12-hour schedule in the preceding table used 368 replies.

With access to the archived hourly flags, a planner can choose unequal contiguous assignments and achieve the same guarantee in **196 replies**. That count is optimal for these six months. A missing assignment covering 24 hours could contain a qualifying streak by itself, so each assignment can cover at most 23 hours. Rounding each month's length up to whole 23-hour assignments gives a lower bound of 196. The planner attained that bound with 33, 33, 32, 33, 32 and 33 assignments respectively.

For this archive, the intact monthly peak is below 24. Filling a missing interval entirely with qualifying hours creates a new streak of its length plus the immediately adjacent qualifying hours on each side. The planner admits a cut only when that sum is below 24. It then finds a minimum-count path through the month's legal cuts. The replay independently withholds every chosen packet and checks the upper bound with the packaged checker. Both schedules were selected on historical data. An assignment for a future month would need its own evidence, and communicating variable cut positions has a cost outside these reply counts.

Append this block to the first sustained-alert replay.

```python
threshold = 24
fixed = Counter()
ruled_out = set()
plans = []
minimum = 0
for month in range(7, 13):
    first = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
    n = calendar.monthrange(2005, month)[1] * 24
    bits = [counts[first+i] > 0 for i in range(n)]
    minimum += (n + 22) // 23
    assert peak(bits) < threshold
    left, right = [0]*(n+1), [0]*(n+1)
    for i in range(n):
        left[i+1] = left[i] + 1 if bits[i] else 0
    for i in reversed(range(n)):
        right[i] = right[i+1] + 1 if bits[i] else 0
    def safe(a, b):
        return left[a] + b-a + right[b] < threshold

    for width in range(1, threshold):
        spans = [(i, min(i+width,n)) for i in range(0,n,width)]
        fixed[width] += len(spans)
        if any(not safe(a,b) for a,b in spans):
            ruled_out.add(width)

    distance = [0] + [n+1]*n
    previous = [None]*(n+1)
    for b in range(1,n+1):
        for a in range(max(0,b-threshold+1), b):
            if safe(a,b) and distance[a]+1 < distance[b]:
                distance[b], previous[b] = distance[a]+1, a
    packets = []
    b = n
    while b:
        a = previous[b]
        assert a is not None
        packets.append(summary(bits[a:b]))
        b = a
    packets.reverse()
    for i, row in enumerate(packets):
        assert bounds(packets[:i] + [[row[0]]] + packets[i+1:])[1] < threshold
    plans.append(packets)
best = min((num,width) for width,num in fixed.items() if width not in ruled_out)
assert best == (236, 19)
assert minimum == sum(map(len, plans)) == 196
print(best, [len(plan) for plan in plans], sum(map(len,plans)))
```

### Do fewer BGL worker replies still save tokens after the coordinator receives the boundaries?

The 196-assignment plan saved 360 reply tokens compared with the 236 fixed assignments. Sending six full lists of variable widths used up that saving and cost 26 tokens more overall. Sending only exceptions to a default width of 23 hours preserved a saving of 174 tokens.

| Plan sent to coordinator | Six monthly plan bodies | Worker reply bodies | Combined tokens |
| --- | ---: | ---: | ---: |
| Fixed width 19, truncate at month end | 12 | 2,124 | 2,136 |
| Variable widths, send each width | 398 | 1,764 | 2,162 |
| Same variable widths, send exceptions to 23 | 198 | 1,764 | 1,962 |

Each monthly plan goes once from planner to coordinator. The receiver already knows the UTC month, month length, assignment order and encoding. The exception packet contains the number of assignments and zero-based index/width pairs for every width that differs from 23. The replay decodes all six plans and reproduces the worker summaries in order. It counts compact JSON plus LF separately for every plan and reply using `o200k_base`. Per-worker dispatch, model prompts and computing the historical plan are outside these totals.

Append this block to the minimum-assignment replay with `js-tiktoken` 1.0.21 available to Node.

```python
import json, subprocess
messages = {name: [] for name in ('fixedRoster','literalRoster','exceptionRoster','fixedReplies','variableReplies')}
for month, plan in enumerate(plans, 7):
    first = int(datetime(2005, month, 1, tzinfo=timezone.utc).timestamp()) // 3600
    hours = calendar.monthrange(2005, month)[1] * 24
    bits = [counts[first+i] > 0 for i in range(hours)]
    widths = [packet[0] for packet in plan]
    exceptions = [len(widths), [[i,w] for i,w in enumerate(widths) if w != 23]]
    for tag, body in [('fixedRoster', 19), ('literalRoster', widths), ('exceptionRoster', exceptions)]:
        messages[tag].append(body)
        decoded = json.loads(json.dumps(body))
        if tag == 'fixedRoster':
            sizes = [min(decoded, hours-start) for start in range(0,hours,decoded)]
        elif tag == 'literalRoster':
            sizes = decoded
        else:
            size, changes = decoded
            sizes = [23] * size
            for i,w in changes:
                sizes[i] = w
        assert sum(sizes) == hours
        offset = 0
        replies = []
        for width in sizes:
            replies.append(summary(bits[offset:offset+width]))
            offset += width
        if tag == 'fixedRoster':
            messages['fixedReplies'].extend(replies)
        else:
            assert replies == plan
    messages['variableReplies'].extend(plan)
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const groups = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const totals = Object.fromEntries(Object.entries(groups).map(([key, bodies]) =>
  [key, bodies.reduce((n, body) => n + enc.encode(JSON.stringify(body) + '\\n').length, 0)]));
require('node:assert/strict').deepEqual(totals,
  {fixedRoster:12,literalRoster:398,exceptionRoster:198,fixedReplies:2124,variableReplies:1764});
console.log(totals);
"""
subprocess.run(['node','-e',counter], input=json.dumps(messages), text=True, check=True)
```

### Can daily workers identify the most frequent monthly alert tag?

A triage coordinator wants the tag on the largest number of alert rows. Give each calendar date one worker. Its first reply contains the tag with the highest count that day, that count, and the maximum count among omitted tags (zero for an exhaustive reply). A day with no tagged rows returns an empty list and zero. Daily ties use ascending tag names. Include every tagged record, including records with missing node IDs, because this question is about tags alone.

| Month in 2005 | Tagged rows | Monthly leader | Leader rows | Winner(s) by daily votes |
| --- | ---: | --- | ---: | --- |
| July | 6,729 | KERNTERM | 4,751 | KERNMC and KERNTERM |
| August | 27,113 | KERNTERM | 11,349 | APPSEV |
| September | 34,742 | KERNMNTF | 23,641 | KERNMNTF |
| October | 8,434 | APPSEV | 4,511 | KERNMC |
| November | 28,019 | APPSEV | 12,996 | APPSEV |
| December | 17,797 | APPSEV | 14,952 | APPSEV |

**One counted tag per nonempty day plus the daily omission cap certified the leader in all six months.** Across 184 calendar dates this sent 166 named tag counts and 184 caps. Full daily histograms held 522 named counts. These are entry counts. Message sizes depend on serialization. Daily plurality voting gave two different winners and one extra tied winner. The exact leader-row totals in the table come from the full archive. The short replies certify membership and may leave the leader's exact count open.

For each observed tag, sum its reported counts for a lower bound. On each day it was omitted, add that day's cap to form the upper bound. A tag absent from every reply can reach at most the sum of the caps. Certify a single leader when its lower bound exceeds every rival ceiling. Certify tied leaders when their counts are exact, equal and above every other ceiling. An unresolved result can prompt workers for deeper lists. The replay checks increasing uniform depths against the full histograms and prints the first depth that settles each month.

Run the following with Python 3.11 or newer and the pinned BGL ZIP as its first argument.

```python
import hashlib, sys, zipfile
from collections import Counter
from calendar import monthrange

pin = "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
with open(sys.argv[1], "rb") as source:
    if hashlib.file_digest(source, "sha256").hexdigest() != pin:
        raise SystemExit("BGL archive differs from the pinned SHA-256")
    source.seek(0)
    daily = {}
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, _ = line.split(None, 3)
            if tag != b"-" and b"2005.07" <= date[:7] <= b"2005.12":
                daily.setdefault(date.decode(), Counter())[tag.decode()] += 1

def certify(packets):
    seen = set().union(*(counts for counts, cap in packets))
    lower = {tag: sum(counts.get(tag, 0) for counts, cap in packets) for tag in seen}
    upper = {tag: sum(counts.get(tag, cap) for counts, cap in packets) for tag in seen}
    unseen = sum(cap for counts, cap in packets)
    if not seen:
        return []
    best = max(lower.values())
    leaders = sorted(t for t in seen if lower[t] == best)
    rival_ceiling = max([unseen] + [upper[t] for t in seen if lower[t] < best])
    if best <= rival_ceiling or (len(leaders) > 1 and any(upper[t] != best for t in leaders)):
        return []
    return leaders

assert certify([({"A": 4}, 0), ({"B": 4}, 0)]) == ["A", "B"]
assert certify([({"A": 5}, 4), ({"B": 5}, 4)]) == []
assert certify([({"A": 4}, 4)]) == []
assert certify([({}, 0)]) == []

for month in range(7, 13):
    dates = [f"2005.{month:02}.{d:02}" for d in range(1, monthrange(2005, month)[1] + 1)]
    days = [daily.get(date, Counter()) for date in dates]
    ordered = [sorted(day.items(), key=lambda item: (-item[1], item[0])) for day in days]
    actual = sum(days, Counter())
    truth = sorted(tag for tag in actual if actual[tag] == max(actual.values()))
    votes = Counter(items[0][0] for items in ordered if items)
    vote_leaders = sorted(tag for tag in votes if votes[tag] == max(votes.values()))
    for depth in range(1, 1 + max(map(len, ordered))):
        packets = [(dict(items[:depth]), items[depth][1] if len(items) > depth else 0)
                   for items in ordered]
        winners = certify(packets)
        if winners:
            assert winners == truth
            print(month, sum(actual.values()), truth, actual[truth[0]], vote_leaders,
                  depth, sum(len(counts) for counts, cap in packets), sum(map(len, days)))
            break
    else:
        raise AssertionError((month, "full counts failed to certify", truth))
```

### Does requesting the exact monthly alert count erase the token saving?

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --tokens` with Python 3.11+ and `js-tiktoken@1.0.21` available to Node. Each daily reply includes the date and a tag-count object. The short version keeps one entry and adds the daily omission cap. After certifying the leader, the coordinator knows its exact daily count wherever the tag was reported or the cap was zero. For each remaining date it sends `[date,tag]` and receives `[date,count]`, including zero counts. Each compact JSON body includes a final LF and is measured separately with `o200k_base`.

| Month | Full daily replies | Short daily replies | Daily follow-ups | Request tokens | Answer tokens | Short replies plus exact-count exchange |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| July | 732 | 507 | 15 | 180 | 150 | 837 |
| August | 971 | 535 | 22 | 264 | 220 | 1,019 |
| September | 927 | 541 | 17 | 238 | 170 | 949 |
| October | 740 | 520 | 15 | 180 | 150 | 850 |
| November | 901 | 515 | 16 | 192 | 161 | 868 |
| December | 778 | 498 | 5 | 60 | 50 | 608 |

For the tag name alone, the short replies used 3,116 tokens against 5,049 for full daily histograms, a 38.3% reduction. Asking for the exact winning count added 90 requests and 90 answers, bringing the total to 5,131. The full histograms cost 82 fewer tokens over the six months and also carry every other tag count. November and December still favored the two-round exchange. This accounting assumes the initial daily assignments are already in place and excludes prompts, tool framing and billing.

### Should workers with small daily histograms send everything?

The worker can count its distinct alert tags before sending the first reply. With `--full-through N`, a worker with at most N tags sends the full date and count object. Other workers send their top tag, its count and the daily omission cap. The coordinator can distinguish the two-field complete reply from the three-field capped reply. It certifies the monthly leader, then requests any missing counts needed for that leader's exact total.

| Full through this many daily tags | Complete replies out of 184 | Follow-ups | First-reply tokens | Request and answer tokens | Total |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 40 | 90 | 3,054 | 2,015 | 5,069 |
| 2 | 84 | 52 | 3,259 | 1,169 | 4,428 |
| 3 | 123 | 36 | 3,684 | 811 | 4,495 |
| 4 | 151 | 17 | 4,162 | 387 | 4,549 |
| 5 | 172 | 5 | 4,649 | 112 | 4,761 |
| 6 | 181 | 1 | 4,919 | 22 | 4,941 |

On these six months, sending complete histograms through two tags used the fewest total tokens among the six tested cutoffs. Raising the cutoff from one to two spent 205 extra tokens up front and saved 846 follow-up tokens. Raising it again to three avoided 16 more follow-ups but increased the total by 67 tokens. This matters when the coordinator needs the exact winning count and the additional round of worker calls has its own latency or request limit.

Reproduce a row with `python bench/replay-bgl-tag-leaders.py BGL.zip --full-through 2 --tokens`. The thresholds were compared on the same pinned archive. They establish a trade-off for this workload. A different distribution of daily tags can change which cutoff is cheapest.

### Can the monthly alert leader survive a missing daily reply?

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --missing-day` to withhold each calendar date in turn. Assume the coordinator independently knows the missing day's total tagged rows. That total bounds what any one tag can contribute on the missing day. The replay uses an empty count map and that bound in place of the withheld reply. It first evaluates the surviving initial summaries, then repeats the check with full histograms from every surviving day. An empty leader list means the supplied bounds leave the result unresolved.

| Month | Missing-day cases | Certified with top-one survivors | Certified with full survivors |
| --- | ---: | ---: | ---: |
| July | 31 | 31 | 31 |
| August | 31 | 27 | 28 |
| September | 30 | 30 | 30 |
| October | 31 | 29 | 31 |
| November | 30 | 28 | 30 |
| December | 31 | 31 | 31 |

The top-one replies certified 176 of 184 outages. Fetching complete surviving histograms settled five more. Starting with `--full-through 2` settled one additional November case immediately (177 of 184) and reached the same 181 with complete survivors. For August 15, 17 and 23, recovering more detail from the surviving dates cannot identify a unique leader. On August 17, the surviving counts were APPSEV 7,808, KERNTERM 7,382 and KERNMNTF 3,783. Assigning all 4,063 missing rows to any one of those three makes that tag the unique winner. The same surviving histograms and known missing row count support all three completions.

Without an independent upper bound on the missing day's volume, even a tag absent from every surviving reply can overtake the leader. Thus the 176 certificates rely on the daily volume manifest as well as the short replies. The archive supplies the manifest for this simulation.

### How precise must a coordinator's daily volume bound be?

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --missing-day --round-volume`. Store zero for an empty day and round each positive daily total upward to the next power of two, keeping exact powers unchanged. The coordinator receives only this upper bound for the missing day. The output includes the actual volume for auditing. With dates already shared in calendar order, the largest actual total (5,301) needs 13 bits in a fixed-width exact ledger. Rounding reaches at most 8,192, so four bits can store zero or one plus the base-two exponent. Over 184 dates these two binary representations take 299 and 92 bytes, before any message framing.

| Surviving replies | Outages certified using exact daily volume | Outages certified using rounded upper bound |
| --- | ---: | ---: |
| One tag plus omission cap per nonempty day | 176 | 170 |
| Full daily histograms | 181 | 176 |

Rounding retains safe certificates because it only enlarges the set of possible missing counts. Its effect depends on the margin between competing tags. With November 25 missing, the surviving short replies give APPSEV at least 9,542 rows. At the exact missing volume of 2,045, the strongest rival can reach 9,541. Rounding just three rows upward to 2,048 raises that ceiling to 9,544 and loses the certificate. This ledger comparison measures binary storage. It assumes the coordinator has received and retained the ledger before the outage.

### Can a worker apply the missing-day bound at a tie?

In one synthetic tool-backed trial, the worker saw four cases with complete surviving counts of 119 red and 112 blue. The missing day's cap varied. At six rows, blue could reach only 118, so red was guaranteed to win outright. At seven a tie was possible, at eight blue could win, and with unknown volume even an unseen tag could win.

Groq's `openai/gpt-oss-120b` returned all four verdicts in order as raw JSON. Its four `terminal:N` references pointed to the correct input rows. The receipt records one worker turn using `read_file`, two provider requests, 950 input tokens and 862 output tokens. The citation check resolves the references against the saved table. This single trial tests the boundary rule on supplied counts. Measuring end-to-end token savings would require a comparable host-only run. [Saved task, table and answer](bench/receipts/alert-outage-boundaries.json)

### How many dates should one alert worker own?

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --days-per-worker 7 --tokens` for the healthy case and replace `--tokens` with `--missing-worker` for the outage case. Assign consecutive dates starting on the first of each month and shorten the final block at month end. Each reply identifies the block by its first date. The coordinator already knows the assignment width and calendar. A worker sends its block's leading tag, count and highest omitted count. If the coordinator needs the exact winning count, it follows up with the blocks where that tag was omitted and the cap was positive.

| Maximum days per worker | Initial replies | Exact-count follow-ups | Healthy message tokens | One missing block: certified from short survivors | Certified from full survivors |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 184 | 90 | 5,131 | 176/184 | 181/184 |
| 2 | 94 | 48 | 2,737 | 87/94 | 89/94 |
| 7 | 30 | 12 | 817 | 20/30 | 22/30 |
| 14 | 18 | 7 | 491 | 8/18 | 9/18 |
| 31 (whole month) | 6 | 0 | 116 | 0/6 | 0/6 |

All five widths recovered the six exact monthly leaders and counts with every worker available. Seven-day blocks used 817 message-body tokens compared with 5,131 for daily assignments. One missing seven-day assignment left ten of 30 scenarios unresolved from the initial replies. The outage calculation assumes an independently known total alert volume for the missing block. Each denominator counts possible missing assignments for that width, and the longer assignments lose more source data per failure. These counts describe the cost and coverage of the tested layouts. They do not estimate failure probabilities, worker runtime or provider billing.

### Does changing which dates each worker reads affect the monthly result?

Five workers each receive six or seven dates per month from July through December 2005. Consecutive assignments give the extra date to the first worker in a 31-day month. Round-robin assignments deal the dates in calendar order across the same five workers. Each coordinator knows the layout and uses the first assigned date as the worker ID.

| Layout | Healthy months with exact leader and count | Follow-ups | Initial + request + answer tokens | Single outages certified initially | Certified with complete surviving counts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Consecutive | 5/6 | 10 | 549 + 126 + 102 = 777 | 18/30 | 22/30 |
| Round-robin | 5/6 | 7 | 560 + 88 + 73 = 721 | 15/30 | 22/30 |

August remained unresolved under both layouts even with all five initial replies. The token totals include August's initial replies and cover the five exact answers each layout delivered. Round-robin saved 56 serialized message-body tokens while leaving three more single outages unresolved at the initial stage. With complete surviving counts both layouts certified 22 outages. These scenarios assume the coordinator knows how many alert rows the missing worker held. Equal date counts can still give workers different numbers of alert rows.

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --workers-per-month 5 --tokens` for consecutive dates and add `--round-robin` for cyclic assignments. Replace `--tokens` with `--missing-worker` to inspect every missing worker's dates and certified leaders.

### What does it cost to finish the unresolved month?

Add `--resolve-ambiguous` to either five-worker token replay above. If the initial replies leave the winner unresolved, the coordinator requests the remaining tag counts from each worker with a positive omission bound. Each request contains only the assignment's first date in a JSON array. The reply contains that date and the omitted counts. The coordinator adds these to the counts already received.

August needed all five follow-ups in both layouts. Both recovered KERNTERM with 11,349 alerts. Requests cost 40 tokens in each layout. Including initial replies and answers, August cost 491 tokens for consecutive assignments and 520 for round-robin. Sending full counts immediately cost 393 and 422 respectively, saving 98 tokens in August either way.

Across all six months, following up as needed recovered all six exact counts in 1,173 tokens for consecutive assignments and 1,146 for round-robin. Always sending complete counts cost 1,837 and 2,004 tokens respectively for the same answers. Totals count each serialized message body separately with o200k_base.

### Can a second tag settle August without requesting the whole histogram?

Use five workers per month and vary `--top-tags K`. Each initial reply sends up to K tag counts in descending count order (alphabetical tag order breaks ties), followed by the highest omitted count, or zero when complete. The coordinator can certify a winner before it knows its exact count. It requests that single count from workers that omitted the winner whenever their omission bound is positive.

| Tags per worker | Consecutive: August tokens | Consecutive: six-month tokens | Round-robin: August tokens | Round-robin: six-month tokens |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 491 | 1,173 | 520 | 1,146 |
| 2 | 171 | 974 | 148 | 872 |
| 3 | 203 | 1,144 | 181 | 996 |

Two tags established August's leader from the initial replies in both layouts. Recovering its exact count of 11,349 KERNTERM alerts took two single-count requests with consecutive dates and one with round-robin dates. The third tag reduced total round-robin follow-ups from five to two across six months, yet increased the serialized traffic by 124 tokens. All six configurations delivered the same six winners and counts. These results apply to the pinned BGL log and include each request and response body.

Run `python bench/replay-bgl-tag-leaders.py BGL.zip --workers-per-month 5 --resolve-ambiguous --tokens --top-tags 2` and add `--round-robin` for the second layout.


### Which carrier accounts for the most missing arrival delays across three airports?

A coordinator reviewing the 2013 NYC flights export asks one worker per origin for its most frequent carriers among rows with a blank `arr_delay`. A row counts once regardless of its other fields. EV led the citywide count in all twelve months. Giving each airport one vote for its local winner identified a unique winner in only three months. In the other nine each airport voted for a different carrier.

| Carriers reported per airport | Months with a proven citywide winner | Single-carrier follow-ups for exact totals in those months |
| ---: | ---: | ---: |
| 1 | 10/12 | 17 |
| 2 | 11/12 | 15 |
| 3 | 12/12 | 14 |

Each worker reports exact counts plus the largest omitted count. February shows why the bound matters. With two carriers per airport, EV had at least 264 missing delays and a rival could still have had 267. With three carriers the rival ceiling fell to 237. EV's identity was then certain even though the coordinator still saw only 264 of its 288 rows. September was the other month left unresolved by one carrier per airport.

Save the following as `carrier_leaders.py` and run `python carrier_leaders.py flights.csv` on the pinned export. The follow-up column counts individual airport replies only for certified months. Measuring token savings would also require serializing the initial replies and requests.

```python
import csv, hashlib, sys
from collections import Counter, defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
by_month = defaultdict(lambda: defaultdict(Counter))
with path.open(newline="", encoding="utf-8-sig") as src:
    for row in csv.DictReader(src):
        airport = by_month[int(row["month"])][row["origin"]]
        if row["arr_delay"] == "":
            airport[row["carrier"]] += 1

for k in (1, 2, 3):
    certified, needs_count, vote_disagrees = [], [], []
    for month, airports in sorted(by_month.items()):
        assert set(airports) == {"EWR", "JFK", "LGA"}
        truth = sum(airports.values(), Counter())
        winners = {t for t in truth if truth[t] == max(truth.values())}
        votes, lower, packets = Counter(), Counter(), []
        for counts in airports.values():
            items = sorted(counts.items(), key=lambda x: (-x[1], x[0]))
            votes[items[0][0]] += 1
            shown = dict(items[:k])
            cap = items[k][1] if len(items) > k else 0
            packets.append((shown, cap))
            lower.update(shown)
        if {t for t in votes if votes[t] == max(votes.values())} != winners:
            vote_disagrees.append(month)
        lead = max(lower, key=lower.get)
        ceilings = [sum(cap for _, cap in packets)]
        for rival in lower:
            if rival != lead:
                ceilings.append(sum(shown.get(rival, cap) for shown, cap in packets))
        if month == 2:
            print("February", k, lead, lower[lead], max(ceilings), truth[lead])
        if lower[lead] > max(ceilings):
            certified.append(month)
            replies = [a for a, (shown, cap) in zip(airports, packets) if lead not in shown and cap]
            needs_count.extend((month, a) for a in replies)
            assert winners == {lead}
            assert lower[lead] + sum(airports[a][lead] for a in replies) == truth[lead]
    print(k, certified, len(needs_count), vote_disagrees)
```


### Does sending more local carrier counts save tokens across the year?

All four strategies below return the same citywide winner and its exact count in every month. If the initial counts establish the winner, the coordinator asks only for that carrier's missing counts. Otherwise it asks each airport with a positive omission bound for its remaining counts. The full-count baseline sends one histogram per airport and month.

| Carriers per airport | Follow-up exchanges | Initial reply tokens | Request tokens | Answer tokens | Total body tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| All | 0 | 1,691 | 0 | 0 | 1,691 |
| 1 | 23 | 479 | 184 | 458 | 1,121 |
| 2 | 18 | 630 | 144 | 292 | 1,066 |
| 3 | 14 | 776 | 112 | 154 | 1,042 |

Reporting three carriers saved 649 body tokens (38.4%) against full counts, but required 64 messages compared with 36. If every message incurred an equal integer overhead, 23 extra tokens per message would preserve a five-token saving and 24 would erase it. This calculation covers the replies and follow-ups shown. Host reasoning, initial task prompts, runtime and billing were unmeasured.

Append this block to `carrier_leaders.py` above and run it with Node able to resolve `js-tiktoken` 1.0.21. Each compact JSON message includes the month, airport and final LF. A null request target means to return the omitted counts. The coordinator checks every winner and winning total against the decoded full-count baseline.

```python
import json, subprocess

def send(bucket, *fields):
    message = json.dumps(fields, separators=(",", ":")) + "\n"
    bucket.append(message)
    return json.loads(message)

for k in (1, 2, 3):
    full, initial, requests, answers = [], [], [], []
    for month, airports in sorted(by_month.items()):
        packets, ordered = {}, {}
        total, baseline = Counter(), Counter()
        for airport, counts in airports.items():
            items = sorted(counts.items(), key=lambda x: (-x[1], x[0]))
            ordered[airport] = items
            _, _, histogram = send(full, month, airport, dict(items))
            baseline.update(histogram)
            cap = items[k][1] if len(items) > k else 0
            _, origin, shown, cap = send(initial, month, airport, dict(items[:k]), cap)
            packets[origin] = (shown, cap)
            total.update(shown)
        lead = max(total, key=total.get)
        ceilings = [sum(cap for _, cap in packets.values())]
        for rival in total.keys() - {lead}:
            ceilings.append(sum(shown.get(rival, cap) for shown, cap in packets.values()))
        certified = total[lead] > max(ceilings)
        for airport, (shown, cap) in packets.items():
            if not cap or (certified and lead in shown):
                continue
            _, origin, target = send(requests, month, airport, lead if certified else None)
            if target is None:
                payload = dict(ordered[origin][k:])
            else:
                payload = {target: airports[origin][target]}
            _, _, counts = send(answers, month, origin, payload)
            total.update(counts)
        if not certified:
            assert total == baseline
        winners = {t for t in total if total[t] == max(total.values())}
        assert winners == {t for t in baseline if baseline[t] == max(baseline.values())}
        assert max(total.values()) == max(baseline.values())
    script = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const groups = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(groups.map(g => g.reduce((n, s) => n + enc.encode(s).length, 0)).join(' '));
"""
    groups = [full, initial, requests, answers]
    costs = subprocess.check_output(["node", "-e", script], input=json.dumps(groups), text=True)
    print(k, len(requests), costs.strip())
```


### How does a year-end review change the cost of airport follow-ups?

When all twelve months are available together, each airport can send one annual reply. Keep the month on each row and the origin on each message. After reading the three summaries, the coordinator groups the missing counts it needs by airport and sends one request to each affected worker. On this export, the fourteen individual count requests went to JFK and LGA. EWR needed no follow-up.

| Annual strategy | Initial replies | Requests and answers | Initial tokens | Request tokens | Answer tokens | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Full counts | 3 | 0 | 1,601 | 0 | 0 | 1,601 |
| Top three | 3 | 2 + 2 | 650 | 80 | 124 | 854 |

Both recover the same twelve winners and exact totals. The top-three protocol saves 747 body tokens with four extra messages. Under a flat overhead per message it still saves three tokens at 186 tokens of overhead and costs one extra token at 187. For separate monthly reviews, the corresponding crossover was between 23 and 24. Annual batching assumes the coordinator can wait for all twelve months and that each annual body fits its worker's message limit.

Append this block after the token replay above. Its last iteration retains the top-three messages in `groups`. The check decodes every annual body with airports and rows visited in reverse order, then compares the payload for each month and airport to the verified monthly exchange.

```python
def pack_year(messages):
    airports = defaultdict(list)
    for message in messages:
        month, airport, *payload = json.loads(message)
        airports[airport].append([month, *payload])
    return [json.dumps([airport, sorted(rows)], separators=(",", ":")) + "\n"
            for airport, rows in sorted(airports.items())]

def unpack_year(messages):
    restored = {}
    for message in reversed(messages):
        airport, rows = json.loads(message)
        for month, *payload in reversed(rows):
            key = (month, airport)
            assert key not in restored
            restored[key] = payload
    return restored

annual = []
for messages in groups:
    bodies = pack_year(messages)
    original = [json.loads(message) for message in messages]
    decoded = unpack_year(bodies)
    assert len(decoded) == len(original)
    assert all(decoded[month, airport] == payload for month, airport, *payload in original)
    annual.append(bodies)
print([len(bodies) for bodies in annual])
print(subprocess.check_output(["node", "-e", script], input=json.dumps(annual), text=True).strip())
```


### What if the year-end airport replies exceed a worker's message limit?

Split each airport's annual messages between monthly rows. Keep initial replies, follow-up requests and follow-up answers separate so that the coordinator can issue its requests after it receives the initial counts. The table counts every body needed to reproduce the twelve exact monthly answers.

| Maximum tokens per body | Full-count messages | Full-count tokens | Top-three messages | Top-three tokens |
| ---: | ---: | ---: | ---: | ---: |
| 64 | 36 | 1,799 | 17 | 914 |
| 128 | 16 | 1,679 | 10 | 872 |
| 256 | 8 | 1,631 | 7 | 854 |
| 512 | 5 | 1,613 | 7 | 854 |

At 64 tokens the top-three protocol saved 885 body tokens and 19 messages, even after including the follow-ups. At 512 tokens it saved 759 body tokens but required two extra messages. The top-three totals at 256 already match the uncapped annual exchange. These are body limits with the same annual JSON envelope at every size. Allow additional space for the actual tool framing.

Append the following to the annual replay. It tokenizes every contiguous slice, enumerates partitions by increasing message count and chooses the smallest total token count among equally short plans. Enumeration is practical here because each stream has at most twelve monthly rows. The decoder compares all month and airport payloads against the unpartitioned exchange.

```python
from itertools import combinations

def cuts(message):
    airport, rows = json.loads(message)
    n = len(rows)
    bodies = {(i, j): json.dumps([airport, rows[i:j]], separators=(",", ":")) + "\n"
              for i in range(n) for j in range(i + 1, n + 1)}
    return airport, n, bodies

streams = [[cuts(message) for message in phase] for phase in annual]
all_bodies = sorted({b for phase in streams for _, _, bodies in phase for b in bodies.values()})
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const bodies = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(bodies.map(body => enc.encode(body).length)));
"""
sizes = dict(zip(all_bodies, json.loads(subprocess.check_output(
    ["node", "-e", counter], input=json.dumps(all_bodies), text=True)), strict=True))

for cap in (64, 128, 256, 512):
    results = []
    for phase, originals in zip(streams, annual, strict=True):
        packets = []
        for airport, n, bodies in phase:
            best = None
            for count in range(1, n + 1):
                for split in combinations(range(1, n), count - 1):
                    edges = (0, *split, n)
                    chunks = [bodies[i, j] for i, j in zip(edges, edges[1:])]
                    lengths = [sizes[b] for b in chunks]
                    if max(lengths) <= cap:
                        candidate = (sum(lengths), split, chunks)
                        if best is None or candidate < best:
                            best = candidate
                if best is not None:
                    break
            if best is None:
                raise ValueError(f"{airport}: no feasible partition at {cap} tokens")
            packets.extend(best[2])
        assert unpack_year(packets) == unpack_year(originals)
        results.append((len(packets), sum(sizes[b] for b in packets)))
    print(cap, results[0], tuple(map(sum, zip(*results[1:]))))
```

For other ordered rows, run `node bench/pack-json-rows.cjs rows.jsonl JFK 128` with `js-tiktoken` 1.0.21 available to Node. Supply one UTF-8 JSON value per line for a single source and phase. The tool keeps each row's JSON text, adds the source ID and measures the complete packet including its final LF. It closes the current packet when appending the next row would exceed the limit. A malformed row or one too large for its own packet fails the command before it writes any packets. Consume the output lines in order, or use stable identifiers inside the rows when delivering them out of order.

At 128 tokens this sequential rule reproduced the exhaustive study's totals on the airport rows: 16 full-count packets (1,679 tokens), or six initial summaries, two requests and two answers (872 tokens combined). Other datasets may admit a cheaper partition.

For independently delivered packets, add `--row-offset` after the token limit. Each body then carries `[sourceId, firstRowOffset, rows]`. Offsets start at zero in the supplied JSONL file and count rows. For a given source and phase, place each row at its offset plus its index within the packet. Use the independently known input row count to check that the received intervals cover the whole file exactly once, including its tail. If several phases use the same source ID, keep their streams separate.

At the same 128-token limit, tagging the starting row gave 16 full-count packets at 1,711 tokens, or ten packets at 892 tokens for the top-three exchange (680 initial, 84 request, 128 answer). Reversing delivery within each phase restored all rows. The extra 32 and 20 tokens respectively paid for the offsets without increasing packet counts on this export. This layout also works when multiple input rows have identical values.

To plan retries, run `node bench/pack-json-rows.cjs received.jsonl JFK 12 --coverage` on offset packets from one source and phase. Supply the expected row count from the original assignment. The command sorts packet intervals and returns missing ranges as zero-based pairs with an exclusive end. For example, receiving offsets 0 through 3 and 7 through 9 of a twelve-row assignment returns `"missing":[[4,7],[10,12]]`. This includes the missing tail even when no later reply reveals it. A complete stream exits 0. A valid partial stream prints its report and exits 3. Overlapping ranges, foreign source IDs and out-of-range packets exit 1 before any report is printed. This checks coverage only; validating row content requires separate evidence. The coverage command runs without a tokenizer.

### Can workers prevent follow-up requests whose answer would be zero?

In the daily Blue Gene/L replay, 81 of the 90 requests for the monthly winner's count returned zero. Add `--presence-bits 32` to `python bench/replay-bgl-tag-leaders.py BGL.zip --tokens` to let each daily worker append a presence mask when its first reply omits tags. For each omitted tag, take the first byte of its UTF-8 SHA-256 digest modulo the agreed width, and set that bit. Send the mask as a lowercase hexadecimal string without leading zeros. The coordinator still establishes the winner using count bounds. When a particular day's initial reply omits the winning tag, a clear bit establishes its count as zero. A set bit triggers a lookup because two tags can hash to the same position.

| Bits | Follow-ups | Zero answers | Initial tokens | Request tokens | Answer tokens | Total |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| No filter | 90 | 81 | 3,116 | 1,114 | 901 | 5,131 |
| 8 | 31 | 22 | 3,437 | 372 | 311 | 4,120 |
| 16 | 31 | 22 | 3,500 | 372 | 311 | 4,183 |
| 32 | 9 | 0 | 3,614 | 108 | 91 | 3,813 |
| 64 | 9 | 0 | 3,937 | 108 | 91 | 4,136 |

All six monthly leaders and totals matched the full log scan at every width. On these dates 32 bits eliminated every zero answer, saving 1,318 serialized tokens overall. The wider mask saved no additional requests. With `--full-through 2 --presence-bits 32`, sending complete counts on days with at most two tags reduced the total to 3,805 tokens and seven follow-ups. Other tag sets can collide at any of these widths. The totals cover serialized bodies, including the masks and zero answers.


### Does the preceding month's cheapest tag filter work the following month?

Assume a coordinator retains enough daily history to replay all five widths at month end. For each month from August through December, select the width that cost the fewest serialized tokens in the preceding month. Use July only to choose August's width. A tie goes to the narrower width, with zero meaning no filter. The current month's worker counts first enter the calculation when scoring the chosen width.

| Review month | Width chosen from prior month | Actual tokens | Cheapest width in hindsight | Hindsight tokens |
| --- | ---: | ---: | ---: | ---: |
| August | 8 | 663 | 8 | 663 |
| September | 8 | 604 | 8 | 604 |
| October | 8 | 787 | 32 | 589 |
| November | 32 | 646 | 32 | 646 |
| December | 32 | 659 | 0 | 608 |

The prior-month rule picked a cheapest width in three of five reviews. It used 3,359 tokens versus 4,294 with no filter throughout. Keeping the width fixed at 8, 16, 32 or 64 bits used 3,542, 3,597, 3,211 or 3,486 tokens respectively on those same five months. The 148-token disadvantage against fixed 32 bits matters when interpreting adaptive results. Reporting 3,110 tokens would assume the coordinator knew each month's costs before sending the replies. Historical replay and retention costs are outside these message totals.

From the package root, save this as `prior_filter.py` and run `python prior_filter.py BGL.zip` with the preceding replay's tokenizer available to Node.

```python
import json, subprocess, sys

widths = (0, 8, 16, 32, 64)
cost = {}
truth = None
for width in widths:
    cmd = [sys.executable, "bench/replay-bgl-tag-leaders.py", sys.argv[1], "--tokens"]
    if width:
        cmd.extend(["--presence-bits", str(width)])
    reports = json.loads(subprocess.check_output(cmd))
    answers = [(r["month"], r["leader"], r["count"]) for r in reports]
    if truth is None:
        truth = answers
    assert answers == truth and all(leader is not None for _, leader, _ in answers)
    for r in reports:
        cost[r["month"], width] = sum(r["tokens"][key] for key in ("short", "requests", "answers"))

months = range(8, 13)
previous_total = hindsight = 0
for month in months:
    chosen = min(widths, key=lambda w: (cost[month-1, w], w))
    best = min(widths, key=lambda w: (cost[month, w], w))
    previous_total += cost[month, chosen]
    hindsight += cost[month, best]
    print(month, chosen, cost[month, chosen], best, cost[month, best])
print("previous month", previous_total, "monthly hindsight", hindsight)
print("fixed widths", [sum(cost[m, w] for m in months) for w in widths])
```


### Which alert tag reached the most distinct nodes during the month?

A daily worker can count distinct nodes for each alert tag. Summing those replies counts a node once for every day it reported the tag. For the monthly distinct-node ranking, the highest daily count is a lower bound and the sum is an upper bound. Keep every tag whose upper bound reaches the largest lower bound, including equality. Workers can then return the daily node IDs for those candidates so the coordinator can deduplicate across dates.

| Month in 2005 | Leader by summed daily counts | Monthly distinct-node leader(s) | Distinct nodes per leader | Candidate tags / observed tags |
| --- | --- | --- | ---: | ---: |
| July | KERNTERM | KERNTERM | 2,418 | 1 / 17 |
| August | KERNTERM | KERNTERM | 2,666 | 3 / 16 |
| September | KERNMNTF | KERNTERM | 1,087 | 3 / 16 |
| October | APPSEV | KERNTERM | 1,025 | 4 / 17 |
| November | APPSEV | KERNREC and KERNTERM | 3,584 each | 3 / 21 |
| December | APPSEV | APPSEV | 1,024 | 2 / 12 |

The summed ranking missed the winning set in three months. Even where it picked the right tag, its count could be far off: December's 11,166 APPSEV node-days came from 1,024 distinct nodes. Shortlisting preserved every exact winner while reducing the number of month-tag groups needing node IDs from 99 to 16. The payload reduction was smaller: in September the three candidates accounted for 16,793 of 17,168 daily node IDs. Counts of IDs alone do not measure serialized token cost.

Save as `bgl_distinct_leaders.py` and run `python bgl_distinct_leaders.py BGL.zip` on the pinned archive with Python 3.11 or later. The replay excludes placeholder node IDs and uses the log's date field.

```python
import hashlib, sys, zipfile
from collections import Counter, defaultdict
from pathlib import Path

archive = Path(sys.argv[1])
with archive.open("rb") as f:
    assert hashlib.file_digest(f, "sha256").hexdigest() == "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
daily = defaultdict(set)
with zipfile.ZipFile(archive) as z, z.open("BGL.log") as log:
    for line in log:
        tag, _, date, node, _ = line.split(None, 4)
        if tag != b"-" and node not in (b"-", b"NULL") and b"2005.07" <= date[:7] <= b"2005.12":
            daily[date, tag].add(node)

for month in sorted({date[:7] for date, tag in daily}):
    lower, upper = Counter(), Counter()
    exact = defaultdict(set)
    for (date, tag), nodes in daily.items():
        if date[:7] == month:
            lower[tag] = max(lower[tag], len(nodes))
            upper[tag] += len(nodes)
            exact[tag].update(nodes)
    candidates = sorted(tag for tag in upper if upper[tag] >= max(lower.values()))
    def leaders(counts):
        return sorted(t.decode() for t, n in counts.items() if n == max(counts.values()))
    truth = {tag: len(nodes) for tag, nodes in exact.items()}
    shortlist = {tag: len(set().union(*(nodes for (d, t), nodes in daily.items()
                                       if t == tag and d[:7] == month))) for tag in candidates}
    assert leaders(shortlist) == leaders(truth) and max(shortlist.values()) == max(truth.values())
    print(month.decode(), leaders(upper), max(upper.values()), leaders(truth), max(truth.values()),
          len(candidates), len(upper), sum(upper[t] for t in candidates), sum(upper.values()))
```

### Can changing who owns a node avoid returning node IDs?

If the input can be partitioned by node, give each exact node ID to one worker using its SHA-256 digest interpreted as an unsigned big-endian integer modulo the worker count. Within each month the worker counts a node once per tag. The coordinator can then sum the per-tag counts, including when two tags tie. Run `python bench/replay-bgl-node-owners.py BGL.zip --workers 5` from the package to compare this layout with assigning dates cyclically to five workers starting on day one of each month.

| Month | Eligible alert rows | Busiest node owner (rows) | Busiest date owner (rows) | Worker-tag counts returned by node owners |
| --- | ---: | ---: | ---: | ---: |
| July | 6,631 | 1,423 | 2,270 | 51 |
| August | 27,089 | 5,609 | 8,738 | 66 |
| September | 34,694 | 7,291 | 11,373 | 45 |
| October | 8,386 | 1,780 | 2,647 | 50 |
| November | 27,981 | 5,812 | 9,847 | 72 |
| December | 17,783 | 3,827 | 5,066 | 34 |

The node owners returned 318 nonzero worker-tag counts across the six months, sufficient to recover the distinct-node rankings including November's tie. Their busiest worker processed fewer eligible alert rows in every month. This assumes the workers already receive their assigned rows. For logs stored by date, routing the records or node IDs to new owners adds data movement before the count replies. The table measures neither that transfer nor elapsed time.

### How much must move if the logs already sit on date-based workers?

Run the node-ownership replay with `--workers 5 --transfers`. Keep the same five workers for both stages. The worker that owns a date can either forward every eligible alert row to its node owner or first collapse repeated (node, tag) pairs across all dates it owns within that month. Count a transfer only when sender and recipient differ. The recipient combines incoming pairs with its local pairs and deduplicates across senders before counting nodes per tag.

| Month | Eligible rows crossing workers without deduplication | Distinct pairs crossing after sender-side deduplication |
| --- | ---: | ---: |
| July | 5,319 | 3,918 |
| August | 21,643 | 10,125 |
| September | 27,680 | 9,164 |
| October | 6,782 | 5,811 |
| November | 22,493 | 13,336 |
| December | 14,244 | 5,808 |

Local deduplication reduced cross-worker records from 98,161 to 48,162 before the coordinator received the 318 final worker-tag counts. September and October show how workload changes the benefit: September avoided 18,516 transfers while October avoided 971. The replay checks every recipient's complete tag histogram against direct node ownership. The transfer counts measure records; byte and token costs depend on how senders encode and batch them.

### How few pairs can date-based workers move if each node must have one owner?

Run `python bench/replay-bgl-node-owners.py BGL.zip --workers 5 --transfers --owner-rule most-local-pairs`. For each node, count its distinct tags at each sender. Choosing the sender with the largest count keeps the maximum possible number of that node's pairs local. The choices are independent when any worker may own any number of nodes, so summing the per-node minima gives the smallest possible number of remote pair records for this protocol. Equal counts go to the lowest worker index.

| Month | Remote pairs with hash | Minimum remote pairs | Peak assigned alert rows with hash | Peak rows at the minimizing assignment shown |
| --- | ---: | ---: | ---: | ---: |
| July | 3,918 | 1,668 | 1,423 | 2,746 |
| August | 10,125 | 6,174 | 5,609 | 9,243 |
| September | 9,164 | 8,011 | 7,291 | 29,574 |
| October | 5,811 | 3,399 | 1,780 | 3,326 |
| November | 13,336 | 6,165 | 5,812 | 19,705 |
| December | 5,808 | 4,468 | 3,827 | 17,323 |

The minimum was 29,885 remote pairs across six months versus 48,162 with hash ownership. September illustrates the trade-off: saving 1,153 transfers assigned 29,574 of 34,694 source rows to one node owner. Other tie choices can change the peak while preserving the transfer minimum. The peak counts source rows associated with assigned nodes; actual recipient processing after sender-side deduplication depends on the incoming pairs. The minimum assumes the coordinator already knows the current per-node sender counts. Communicating those counts and distributing owner assignments would add overhead.

### How much of the busiest node owner's load is forced?

Use `--owner-rule balanced-local-pairs --workers 5 --transfers` in the node-owner replay. Keep only the senders that tie for the highest distinct-tag count for each node. Assign nodes with fewer eligible owners first, then heavier nodes first, then exact node ID. Place each node on the eligible worker with the smallest assigned row load so far, using worker index to break ties. The transfer minimum holds for every such placement.

| Month | Ties to lowest index: peak rows | Load-aware ties: peak rows | Lower bound from nodes with only one eligible owner |
| --- | ---: | ---: | ---: |
| July | 2,746 | 1,655 | 879 |
| August | 9,243 | 9,243 | 9,243 |
| September | 29,574 | 6,948 | 762 |
| October | 3,326 | 3,030 | 3,030 |
| November | 19,705 | 17,296 | 17,296 |
| December | 17,323 | 14,979 | 14,979 |

To reproduce the load-aware peak from the CLI, run `python bench/replay-bgl-node-owners.py BGL.zip --workers 5 --owner-rule balanced-local-pairs --transfers` and take the maximum of each month's `nodeOwnedRows` array. Its entries are tagged rows assigned to workers 0 through 4. July returns `[1655,23,1651,1651,1651]`; September returns `[6929,6930,6948,6945,6942]`. The separate `forcedPeakRows` field counts only rows whose node has a single eligible owner and gives a lower bound.

Both assignments send the same 29,885 remote pairs over six months. In September, moving only equal-cost assignments lowered the peak to 6,948 rows, nine above the average-load lower bound of 6,939. In August, October, November and December the load-aware assignment reaches the forced peak. No assignment preserving the minimum pair traffic can improve those four peaks. The load-aware rule also assumes the coordinator knows each node's monthly source-row count.


### Can a group of workers force a higher peak than any one worker?

For a fixed month and a group of workers, sum the row weights of all nodes whose eligible owners lie entirely inside that group. Those rows must fit among the group members to retain the minimum pair traffic. Dividing by the number of members and rounding up gives a lower bound on the busiest member. Check all 31 nonempty subsets of the five workers, then compare the largest bound with the load-aware assignment.

| Month | Workers witnessing the bound (zero-based) | Rows confined to that group | Peak lower bound | Achieved peak |
| --- | --- | ---: | ---: | ---: |
| July | 0, 2, 3, 4 | 6,608 | 1,652 | 1,655 |
| August | 4 | 9,243 | 9,243 | 9,243 |
| September | All five | 34,694 | 6,939 | 6,948 |
| October | 1 | 3,030 | 3,030 | 3,030 |
| November | 0 | 17,296 | 17,296 | 17,296 |
| December | 0 | 14,979 | 14,979 | 14,979 |

July is the case a whole-team average misses. Its average gives a bound of 1,327 and its strongest single-worker constraint gives 879, yet four workers must handle 6,608 of the 6,631 rows. The existing assignment is within three rows of the best possible peak. September's gap is at most nine rows. In both cases the optimum could be above the bound because one node's workload stays together.

Save this as `bgl_owner_bounds.py` and run `python bgl_owner_bounds.py BGL.zip`. The calculation uses the current month's eligible owners, as does the transfer-minimizing assignment.

```python
import hashlib, sys, zipfile
from collections import Counter, defaultdict
from pathlib import Path

path = Path(sys.argv[1])
with path.open("rb") as f:
    assert hashlib.file_digest(f, "sha256").hexdigest() == "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
local = defaultdict(lambda: defaultdict(lambda: defaultdict(set)))
weights = Counter()
with zipfile.ZipFile(path) as archive, archive.open("BGL.log") as log:
    for line in log:
        tag, _, date, node, _ = line.split(None, 4)
        month = date[:7]
        if tag == b"-" or node in (b"-", b"NULL") or not b"2005.07" <= month <= b"2005.12":
            continue
        worker = (int(date[-2:]) - 1) % 5
        local[month][node][worker].add(tag)
        weights[month, node] += 1

for month, nodes in sorted(local.items()):
    by_mask = Counter()
    for node, senders in nodes.items():
        highest = max(map(len, senders.values()))
        mask = sum(1 << s for s, tags in senders.items() if len(tags) == highest)
        by_mask[mask] += weights[month, node]
    best = 0
    for group in range(1, 32):
        rows = sum(w for mask, w in by_mask.items() if mask & group == mask)
        bound = (rows + group.bit_count() - 1) // group.bit_count()
        if bound > best:
            best = bound
            witness = [s for s in range(5) if group & (1 << s)], rows
    print(month.decode(), best, *witness)
```


### Are July's and September's lower bounds attainable with whole nodes?

Yes. Start from the load-aware assignment and exchange the owners of three pairs of nodes in July and four in September. Both nodes in every exchange stay with workers that tie for their highest local pair count. July then has loads of 1,652, 23, 1,652, 1,652 and 1,652. September has 6,939, 6,939, 6,939, 6,938 and 6,939. These assignments attain the worker-group lower bounds with every node intact. Together with the four months already at their bounds, the exact minimum peaks at minimum transfer traffic are **1,652, 9,243, 6,939, 3,030, 17,296 and 14,979 rows**.

Append this indented block inside the month loop at the end of `bgl_owner_bounds.py`. It reconstructs the original greedy assignment, applies the recorded exchanges, checks every node's eligibility and independently sums all five loads. The packaged greedy rule remains the starting point for these witnesses.

```python
    allowed = {n: [s for s, ts in senders.items() if len(ts) == max(map(len, senders.values()))]
               for n, senders in nodes.items()}
    loads = [0] * 5
    owner = {}
    for n in sorted(nodes, key=lambda n: (len(allowed[n]), -weights[month,n], n)):
        s = min(allowed[n], key=lambda s: (loads[s], s))
        owner[n] = s
        loads[s] += weights[month,n]
    swaps = {
        b"2005.07": [
            (b"R26-M0-N0-C:J04-U01", b"R36-M1-N4-C:J02-U01"),
            (b"R05-M1-N0-C:J04-U01", b"R20-M1-N4-C:J12-U01"),
            (b"R26-M0-N8-C:J12-U01", b"R21-M1-N8-C:J12-U11"),
        ],
        b"2005.09": [
            (b"R01-M0-N0-I:J18-U01", b"R76-M1-N0-I:J18-U11"),
            (b"R01-M0-NC-I:J18-U01", b"R76-M0-N8-I:J18-U11"),
            (b"R01-M0-N8-I:J18-U01", b"R73-M0-N8-I:J18-U01"),
            (b"R57-M0-NC-I:J18-U01", b"R62-M0-N4-I:J18-U11"),
        ],
    }
    for left, right in swaps.get(month, []):
        owner[left], owner[right] = owner[right], owner[left]
    assert all(owner[n] in allowed[n] for n in nodes)
    final = [sum(weights[month,n] for n in nodes if owner[n] == s) for s in range(5)]
    assert max(final) == best
    print(month.decode(), max(loads), final, max(final))
```


### Which destination appeared with the most distinct aircraft in New York's monthly flight records?

Give one worker each of the EWR, JFK and LGA tables. Each reports its distinct nonblank tail-number count per destination. Count every row with a tail number, including when delay fields are blank; the result describes aircraft appearing in the export. The same aircraft can occur at several origins for the same destination and month.

In January, the three workers' counts for Orlando (MCO) were 265, 179 and 220 at EWR, LGA and JFK. The sum was 664, but the union contained 517 aircraft. Chicago O'Hare (ORD) had a smaller summed count of 606 (232, 283 and 91) and a larger union of 526. Summing airport counts also ranked MCO first in April. The citywide union ranked ORD first in all twelve months, with 526 to 701 aircraft.

Use the largest single-airport count as each destination's lower bound and the sum as its upper bound. Keep every destination whose upper bound reaches the largest lower bound, then fetch the candidates' airport-local tail-number sets. The coordinator needed sets for 180 of 1,112 observed month/destination combinations. Those sets contained 88,458 airport-local IDs, compared with 186,688 if every set were sent. Each number counts one ID per origin, destination and month before the final union. Initial count reports and follow-up requests would also contribute to message traffic.

Save as `flight_destination_aircraft.py` and run `python flight_destination_aircraft.py flights.csv` on the pinned export. Each row of output gives the month, leaders by sum and by union, the exact winning count, candidate and observed destination counts, and the ID entries for the shortlist and for the full inventory.

```python
import csv, hashlib, sys
from collections import Counter, defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
months = defaultdict(lambda: defaultdict(lambda: defaultdict(set)))
with path.open(newline="", encoding="utf-8-sig") as source:
    for row in csv.DictReader(source):
        if row["tailnum"]:
            months[int(row["month"])][row["origin"]][row["dest"]].add(row["tailnum"])

def leaders(counts):
    return sorted(d for d, n in counts.items() if n == max(counts.values()))

for month, airports in sorted(months.items()):
    lower, upper = Counter(), Counter()
    truth = defaultdict(set)
    for destinations in airports.values():
        for dest, ids in destinations.items():
            lower[dest] = max(lower[dest], len(ids))
            upper[dest] += len(ids)
            truth[dest].update(ids)
    candidates = [d for d in upper if upper[d] >= max(lower.values())]
    exact = {d: len(set().union(*(a.get(d, set()) for a in airports.values()))) for d in candidates}
    baseline = {d: len(ids) for d, ids in truth.items()}
    assert leaders(exact) == leaders(baseline) and max(exact.values()) == max(baseline.values())
    print(month, leaders(upper), leaders(exact), max(exact.values()), len(candidates), len(upper),
          sum(upper[d] for d in candidates), sum(upper.values()))
```


### How many aircraft IDs must the airports return before the ranking settles?

Once the initial airport counts arrive, order the shortlisted destinations by descending upper bound, breaking ties by destination code. Request all three airports' sets for up to a fixed number of destinations in parallel. After each batch, raise the threshold to the largest exact union seen so far if that exceeds the existing lower bound. Stop when every remaining upper bound is strictly below the threshold. Keeping equality ensures another destination tied for first would still be checked.

| Maximum destinations per batch | Destination sets requested across 12 months (one union per destination) | Airport-local ID entries returned | Follow-up rounds summed over months | Most rounds in one month |
| --- | ---: | ---: | ---: | ---: |
| 1 | 32 | 21,556 | 32 | 4 |
| 2 | 34 | 22,781 | 19 | 2 |
| 4 | 48 | 30,986 | 12 | 1 |
| Entire initial shortlist | 180 | 88,458 | 12 | 1 |

Checking four destinations in parallel settled every month in a single follow-up round on this export. A wider initial shortlist therefore consumed 57,472 more ID entries without finishing any month sooner in rounds. Two at a time used 8,205 fewer entries than four at a time while adding seven monthly rounds. The stopping rule is data-dependent: another export could need more than one round at width four. The table excludes the common initial count round and measures logical rounds, not elapsed time.

Append the following inside the month loop in `flight_destination_aircraft.py`. Only the current batch's ID unions influence the next request. The full-scan baseline scores the resulting winner and count.

```python
    ordered = sorted(candidates, key=lambda d: (-upper[d], d))
    for batch_size in (1, 2, 4, len(ordered)):
        threshold = max(lower.values())
        position = rounds = entries = 0
        observed = {}
        while position < len(ordered) and upper[ordered[position]] >= threshold:
            batch = [d for d in ordered[position:position + batch_size] if upper[d] >= threshold]
            rounds += 1
            for dest in batch:
                entries += upper[dest]
                ids = set().union(*(a.get(dest, set()) for a in airports.values()))
                observed[dest] = len(ids)
            position += len(batch)
            threshold = max(threshold, max(observed.values()))
        assert leaders(observed) == leaders(baseline)
        assert max(observed.values()) == max(baseline.values())
        print("batch", month, batch_size, rounds, len(observed), entries)
```

### How many tokens does each aircraft-ranking strategy send?

On the pinned 2013 flights export, the three airports could send their complete aircraft inventories in 36 replies costing 784,195 tokens. Asking for one destination at a time recovered the same winning destination and exact aircraft count in every month for 103,255 tokens, an 86.8% reduction in message-body tokens. That strategy used 228 messages. Asking for two destinations at a time used 78 fewer messages and cost 4,438 additional tokens.

| Destinations per round | Messages | Initial counts | Follow-up requests | ID replies | Total tokens |
|---|---:|---:|---:|---:|---:|
| 1 | 228 | 11,277 | 1,002 | 90,976 | 103,255 |
| 2 | 150 | 11,277 | 705 | 95,711 | 107,693 |
| 4 | 108 | 11,277 | 654 | 129,391 | 141,322 |
| All remaining candidates | 108 | 11,277 | 1,788 | 370,120 | 383,185 |

Each follow-up sends the selected destinations to all three airports, including those returning an empty list for a destination. Each compact JSON body includes its month, origin and final LF and is tokenized separately with js-tiktoken 1.0.21, o200k_base. Initial task instructions, transport framing and model reasoning are outside this measurement. These are replayed payloads. Elapsed time and billed usage require a live comparison.

Run this continuation with the pinned export loaded into `months` and the `leaders` helper from the preceding aircraft-ranking replay. Node must be able to resolve js-tiktoken.

```python
import json, subprocess

def packet(*fields):
    return json.dumps(fields, separators=(",", ":")) + "\n"

def token_cost(messages):
    js = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => { const bodies = JSON.parse(input);
console.log(bodies.reduce((sum, s) => sum + enc.encode(s).length, 0)); });
"""
    return int(subprocess.check_output(["node", "-e", js], input=json.dumps(messages), text=True))

full, initial = [], []
strategies = {k: ([], []) for k in (1, 2, 4, "all")}
for month, airports in sorted(months.items()):
    lower, upper = Counter(), Counter()
    reference = defaultdict(set)
    for origin, inventory in sorted(airports.items()):
        all_sets = {d: sorted(ids) for d, ids in sorted(inventory.items())}
        full.append(packet(month, origin, all_sets))
        for d, ids in json.loads(full[-1])[2].items():
            reference[d].update(ids)
        initial.append(packet(month, origin, {d: len(ids) for d, ids in all_sets.items()}))
        for d, n in json.loads(initial[-1])[2].items():
            lower[d] = max(lower[d], n)
            upper[d] += n
    ranking = sorted(upper, key=lambda d: (-upper[d], d))
    for width, (requests, replies) in strategies.items():
        threshold, start, exact = max(lower.values()), 0, {}
        while start < len(ranking) and upper[ranking[start]] >= threshold:
            size = len(ranking) if width == "all" else width
            selected = [d for d in ranking[start:start + size] if upper[d] >= threshold]
            merged = defaultdict(set)
            for origin, inventory in sorted(airports.items()):
                requests.append(packet(month, origin, selected))
                destinations = json.loads(requests[-1])[2]
                replies.append(packet(month, origin, {d: sorted(inventory.get(d, ())) for d in destinations}))
                for d, ids in json.loads(replies[-1])[2].items():
                    merged[d].update(ids)
            exact.update({d: len(ids) for d, ids in merged.items()})
            threshold = max(threshold, max(exact.values()))
            start += len(selected)
        truth = {d: len(ids) for d, ids in reference.items()}
        assert leaders(exact) == leaders(truth) and max(exact.values()) == max(truth.values())
base, first = token_cost(full), token_cost(initial)
print("full", len(full), base)
for width, (requests, replies) in strategies.items():
    req, ans = token_cost(requests), token_cost(replies)
    print(width, len(initial) + len(requests) + len(replies), first, req, ans, first + req + ans)
```

### Can two airports certify the destination with the most distinct aircraft?

Across the 12 months of the pinned flights export, **none of the 36 single-airport outages yielded a unique winner from these bounds**. This models an outage after all three airports sent destination counts. The coordinator still has complete aircraft ID lists from both surviving airports. If their union contains V aircraft and the offline airport reported M, the citywide count is between max(V, M) and V + M inclusive. Keep every destination whose upper bound reaches the largest lower bound so a possible tie survives.

| Airport whose IDs are missing | Months certified out of 12 | Remaining destinations per month | Overlap counts across 12 months |
|---|---:|---:|---:|
| EWR | 0 | 4-13 | 91 |
| JFK | 0 | 3-6 | 51 |
| LGA | 0 | 6-11 | 92 |

Once the airport reconnects, it can return one overlap count per remaining destination if it receives or already holds the surviving airports' union of IDs for that destination. Subtracting the overlap from V + M recovered ORD and its exact aircraft count in all 36 scenarios. The 234 counts measure reply contents only. Supplying the visible IDs to the returning airport also incurs traffic.

Run this continuation after loading the pinned export into `months` and defining `leaders` in the preceding aircraft-ranking replay.

```python
for offline in ("EWR", "JFK", "LGA"):
    certified = []
    candidate_counts = []
    for month, airports in sorted(months.items()):
        visible = defaultdict(set)
        for origin, inventory in airports.items():
            if origin != offline:
                for dest, ids in inventory.items():
                    visible[dest].update(ids)
        counts = {dest: len(ids) for dest, ids in airports[offline].items()}
        bounds = {}
        for dest in counts.keys() | visible.keys():
            seen, missing = len(visible[dest]), counts.get(dest, 0)
            bounds[dest] = (max(seen, missing), seen + missing)
        floor = max(lo for lo, hi in bounds.values())
        candidates = sorted(dest for dest, (lo, hi) in bounds.items() if hi >= floor)
        truth = {dest: len(set().union(*(inv.get(dest, ()) for inv in airports.values())))
                 for dest in bounds}
        assert set(leaders(truth)).issubset(candidates)
        if len(candidates) == 1:
            certified.append(month)
        candidate_counts.append(len(candidates))
        recovered = {}
        for dest in candidates:
            # Offline airport, once reachable, checks the coordinator's visible ID set.
            overlap = len(visible[dest].intersection(airports[offline].get(dest, ())))
            recovered[dest] = bounds[dest][1] - overlap
        assert leaders(recovered) == leaders(truth) and max(recovered.values()) == max(truth.values())
    print(offline, len(certified), min(candidate_counts), max(candidate_counts), sum(candidate_counts))
```

### Which airport should send aircraft IDs after an outage?

For the same 36 recoveries and 234 candidate destinations, asking the returning airport for its IDs used **199,583 tokens**. Sending the coordinator's visible IDs and asking for overlap counts used **347,649 tokens**. The latter gave the smallest replies, but supplying the IDs made its requests more expensive than the entire first exchange.

| Recovery rule | Request tokens | Reply tokens | Combined |
|---|---:|---:|---:|
| Returning airport sends IDs | 1,344 | 198,239 | 199,583 |
| Coordinator sends IDs for an overlap count | 346,305 | 1,344 | 347,649 |
| Send the shorter ID list for each destination | 26,658 | 166,136 | 192,794 |

The coordinator can choose the shorter list before contacting the airport, since it already has both cardinalities. Ties request the returning airport's IDs. This rule saved another 6,789 tokens (3.4%) over always requesting IDs. All three rules recovered every candidate's exact distinct-aircraft count. Each rule exchanged one request and one reply per outage. Totals cover these 72 recovery bodies with the same JSON encoding and tokenizer as the earlier ranking study. Initial inventories and model prompts are outside the comparison.

Run after the aircraft-ranking setup with `months`, `packet` and `token_cost` in scope.

```python
def recover_exchange(month, origin, candidates, visible, counts, inventory, mode):
    # A null asks for IDs. A list asks for the size of its intersection.
    query = {}
    for d in candidates:
        send_visible = mode == "overlap" or (mode == "shorter" and len(visible[d]) < counts.get(d, 0))
        query[d] = sorted(visible[d]) if send_visible else None
    request = packet(month, origin, query)
    received = json.loads(request)[2]
    answer = {}
    for d, ids in received.items():
        local = inventory.get(d, set())
        answer[d] = sorted(local) if ids is None else len(local.intersection(ids))
    reply = packet(month, origin, answer)
    totals = {}
    for d, value in json.loads(reply)[2].items():
        if query[d] is None:
            totals[d] = len(visible[d].union(value))
        else:
            totals[d] = len(visible[d]) + counts.get(d, 0) - value
    return request, reply, totals

traffic = {mode: ([], []) for mode in ("ids", "overlap", "shorter")}
for month, airports in sorted(months.items()):
    for offline, inventory in sorted(airports.items()):
        visible = defaultdict(set)
        for origin, destinations in airports.items():
            if origin != offline:
                for d, ids in destinations.items():
                    visible[d].update(ids)
        counts = {d: len(ids) for d, ids in inventory.items()}
        destinations = visible.keys() | counts.keys()
        floor = max(max(len(visible[d]), counts.get(d, 0)) for d in destinations)
        candidates = sorted(d for d in destinations if len(visible[d]) + counts.get(d, 0) >= floor)
        truth = {d: len(visible[d].union(inventory.get(d, ()))) for d in candidates}
        for mode, (requests, replies) in traffic.items():
            req, ans, decoded = recover_exchange(month, offline, candidates, visible, counts, airports[offline], mode)
            assert decoded == {d: truth[d] for d in candidates}
            requests.append(req)
            replies.append(ans)
for mode, (requests, replies) in traffic.items():
    req, ans = token_cost(requests), token_cost(replies)
    print(mode, len(requests), req, ans, req + ans)
```

### How much evidence does a returning airport need to settle first place?

The full candidate batch recovers each contender's exact count. When the question asks only for the top destination and its count, a coordinator can ask for the highest upper bounds first. Once a reply raises the best known count above every remaining upper bound, stop. Keep equality eligible so a tied winner can still be found.

| Destinations per batch | Counts recovered | Request/reply exchanges | Most exchanges in one outage | Body tokens |
|---|---:|---:|---:|---:|
| 1 | 63 | 63 | 4 | 58,812 |
| 2 | 83 | 43 | 2 | 77,377 |
| 4 | 139 | 36 | 1 | 125,221 |
| All candidates | 234 | 36 | 1 | 192,794 |

Across the 36 simulated outages, a first request for up to four destinations settled every case in one exchange and saved 67,573 tokens relative to asking for all contenders. One destination per request saved a further 66,409 tokens at the cost of 27 additional exchanges. All four strategies returned the full-scan winner and exact winning count. Four is an observed batch size for this dataset. Other inputs can require another round.

Run after the preceding recovery exchange with the same pinned export and tokenizer. The final width of 100 covers the largest candidate set (13).

```python
def staged_recovery(month, offline, inventory, visible, counts, width):
    upper = {d: len(visible[d]) + counts.get(d, 0) for d in counts.keys() | visible.keys()}
    floor = max(max(len(visible[d]), counts.get(d, 0)) for d in upper)
    remaining = sorted(upper, key=lambda d: (-upper[d], d))
    exact, messages, queried = {}, [], 0
    while remaining and upper[remaining[0]] >= floor:
        batch = [d for d in remaining[:width] if upper[d] >= floor]
        req, ans, recovered = recover_exchange(month, offline, batch, visible, counts, inventory, "shorter")
        exact.update(recovered)
        messages.extend((req, ans))
        queried += len(batch)
        remaining = remaining[len(batch):]
        floor = max(floor, max(recovered.values()))
    return exact, messages, queried

for width in (1, 2, 4, 100):
    bodies, asked, max_rounds = [], 0, 0
    for month, airports in sorted(months.items()):
        for offline, inventory in sorted(airports.items()):
            visible = defaultdict(set)
            for origin, destinations in airports.items():
                if origin != offline:
                    for d, ids in destinations.items():
                        visible[d].update(ids)
            counts = {d: len(ids) for d, ids in inventory.items()}
            exact, messages, n = staged_recovery(month, offline, inventory, visible, counts, width)
            truth = {d: len(visible[d].union(inventory.get(d, ()))) for d in counts.keys() | visible.keys()}
            assert leaders(exact) == leaders(truth) and max(exact.values()) == max(truth.values())
            asked += n
            bodies.extend(messages)
            max_rounds = max(max_rounds, len(messages) // 2)
    print(width, asked, len(bodies) // 2, max_rounds, token_cost(bodies))
```

### Can a returning airport recover a top-five list with the same request budget as first place?

A request for up to four destinations settled first place in one round in all 36 airport outages. For the top three, the same batch size needed up to two rounds. For the top five it needed up to three. The coordinator can stop once every unresolved group's upper bound falls strictly below the kth-largest lower bound. Groups with equal upper and lower bounds already have exact counts.

| Ranks requested | Destinations per request | Destination lookups | Exchanges | Maximum rounds per outage | Recovery body tokens |
|---|---|---:|---:|---:|---:|
| Top 3 | 4 | 204 | 65 | 2 | 177,792 |
| Top 3 | All candidates | 405 | 36 | 1 | 307,732 |
| Top 5 | 4 | 278 | 77 | 3 | 230,355 |
| Top 5 | All candidates | 505 | 36 | 1 | 358,225 |

Across the 36 top-five recoveries, batching four saved 127,870 request and reply tokens and required 41 extra exchanges. The ordered destination names and exact counts matched a full scan in every case. None of the 12 months had a tie across the third- or fifth-place boundary. The final synthetic example exercises equality: even after finding B in second place, the coordinator must check C, which can still tie B.

Run after the preceding recovery exchange with the same pinned inputs and tokenizer. Here k is between one and the number of observed destinations.

```python
def top_with_ties(scores, k):
    cutoff = sorted(scores.values(), reverse=True)[k - 1]
    return sorted(((d, n) for d, n in scores.items() if n >= cutoff), key=lambda item: (-item[1], item[0]))

def recover_ranking(month, origin, inventory, visible, counts, k, width, previous=None):
    groups = counts.keys() | visible.keys()
    lower = {d: max(len(visible[d]), counts.get(d, 0)) for d in groups}
    upper = {d: len(visible[d]) + counts.get(d, 0) for d in groups}
    pending = sorted((d for d in groups if lower[d] < upper[d]), key=lambda d: (-upper[d], d))
    messages, asked = [], 0
    while pending:
        floor = sorted(lower.values(), reverse=True)[k - 1]
        pending = [d for d in pending if upper[d] >= floor]
        if previous is not None:
            pending.sort(key=lambda d: (-previous.get(d, 0), -upper[d], d))
        batch = pending[:width]
        if not batch:
            break
        req, ans, decoded = recover_exchange(month, origin, batch, visible, counts, inventory, "shorter")
        messages.extend((req, ans))
        lower.update(decoded)
        asked += len(batch)
        pending = pending[len(batch):]
    return top_with_ties(lower, k), messages, asked

for k in (3, 5):
    for width in (4, 100):
        bodies, asked, most_rounds, tied_months = [], 0, 0, set()
        for month, airports in sorted(months.items()):
            truth = defaultdict(set)
            for destinations in airports.values():
                for d, ids in destinations.items():
                    truth[d].update(ids)
            target = top_with_ties({d: len(ids) for d, ids in truth.items()}, k)
            if len(target) > k:
                tied_months.add(month)
            for offline, inventory in airports.items():
                visible = defaultdict(set)
                for origin, destinations in airports.items():
                    if origin != offline:
                        for d, ids in destinations.items():
                            visible[d].update(ids)
                counts = {d: len(ids) for d, ids in inventory.items()}
                ranking, messages, n = recover_ranking(month, offline, inventory, visible, counts, k, width)
                assert ranking == target
                bodies.extend(messages)
                asked += n
                most_rounds = max(most_rounds, len(messages) // 2)
        print(k, width, asked, len(bodies) // 2, most_rounds, token_cost(bodies), sorted(tied_months))

visible = {"A": {"p", "q"}, "B": {"p"}, "C": {"p"}}
inventory = {d: {"r"} for d in visible}
ranking, messages, asked = recover_ranking(1, "example", inventory, visible, dict.fromkeys(visible, 1), 2, 1)
assert ranking == [("A", 3), ("B", 2), ("C", 2)] and asked == 3
```

### Which top-five destinations can the host report before the airport reconnects?

Even when the coordinator cannot certify first place, it can sometimes certify membership in the top five. In 11 of the 36 outages, the available ID sets and the missing airport's counts already guaranteed at least one destination a place. All 11 included Chicago O'Hare (ORD). Six also included Atlanta (ATL).

| Airport whose IDs are unavailable | Months with a guaranteed member | Guaranteed destination-months | Destinations still individually possible per month |
|---|---:|---|---:|
| EWR | 2 of 12 | ORD in 2 | 13-19 |
| JFK | 9 of 12 | ORD in 9, ATL in 6 | 12-17 |
| LGA | 0 of 12 | None | 12-14 |

Use competition rank: one plus the number of destinations with a strictly larger count. For the best rank bound, count rivals whose lower bound exceeds this destination's upper bound. For the worst, count rivals whose upper bound exceeds its lower bound. A worst rank of five or better guarantees membership. A best rank worse than five rules it out. Everyone else can be left pending. This partial report requires no recovery messages and assumes the surviving ID lists and the missing airport's complete counts are already available.

Run with the pinned `months` inventory from the aircraft-ranking setup. The replay checks the rank bounds for every destination against the full scan. The synthetic tie puts two destinations at fifth place.

```python
def rank_interval(group, bounds):
    lo, hi = bounds[group]
    best = 1 + sum(a > hi for d, (a, b) in bounds.items() if d != group)
    worst = 1 + sum(b > lo for d, (a, b) in bounds.items() if d != group)
    return best, worst

for offline in ("EWR", "JFK", "LGA"):
    guaranteed = Counter()
    possible_counts = []
    certified_months = 0
    for month, airports in sorted(months.items()):
        visible = defaultdict(set)
        for origin, inventory in airports.items():
            if origin != offline:
                for d, ids in inventory.items():
                    visible[d].update(ids)
        missing_counts = {d: len(ids) for d, ids in airports[offline].items()}
        bounds = {}
        for d in visible.keys() | missing_counts.keys():
            v, m = len(visible[d]), missing_counts.get(d, 0)
            bounds[d] = max(v, m), v + m
        ranks = {d: rank_interval(d, bounds) for d in bounds}
        sure = {d for d, (best, worst) in ranks.items() if worst <= 5}
        possible = {d for d, (best, worst) in ranks.items() if best <= 5}
        truth = {d: len(visible[d].union(airports[offline].get(d, ()))) for d in bounds}
        for d, (best, worst) in ranks.items():
            actual = 1 + sum(n > truth[d] for n in truth.values())
            assert best <= actual <= worst
        guaranteed.update(sure)
        certified_months += bool(sure)
        possible_counts.append(len(possible))
    print(offline, certified_months, sorted(guaranteed.items()), min(possible_counts), max(possible_counts))

tied = {d: (n, n) for d, n in zip("ABCDEF", (9, 8, 7, 6, 5, 5))}
assert rank_interval("E", tied) == rank_interval("F", tied) == (5, 5)
```

### Does last month's ranking help decide which destinations to query first?

A coordinator that retains the previous month's exact aircraft counts can use them to order follow-ups. In 33 airport outages from February through December, this cost **8,203 extra recovery tokens** compared with prioritizing the largest current upper bound. Both policies used batches of four, applied the same current-month bounds before every request, and recovered the identical exact top five, including counts.

| Order of eligible destinations | Destination lookups | Request/reply exchanges | Recovery body tokens |
|---|---:|---:|---:|
| Current upper bound, descending | 256 | 71 | 212,713 |
| Previous count, then current upper bound, descending | 273 | 81 | 220,916 |

Historical ordering requested fewer destinations in one outage, the same number in 18, and more in 14. Both policies break remaining ties by destination ID. A destination absent last month receives a historical count of zero and remains eligible under the current bounds. January supplies the first reference month. The comparison assumes those historical counts were already available to the coordinator.

Run this continuation after the top-five replay with the pinned flights data and tokenizer.

```python
previous = {}
bodies = [[], []]
lookups = [[], []]
for month, airports in sorted(months.items()):
    union = defaultdict(set)
    for destinations in airports.values():
        for d, ids in destinations.items():
            union[d].update(ids)
    truth = {d: len(ids) for d, ids in union.items()}
    if previous:
        for offline, inventory in sorted(airports.items()):
            visible = defaultdict(set)
            for origin, destinations in airports.items():
                if origin != offline:
                    for d, ids in destinations.items():
                        visible[d].update(ids)
            counts = {d: len(ids) for d, ids in inventory.items()}
            for i, history in enumerate((None, previous)):
                ranking, messages, n = recover_ranking(month, offline, inventory, visible, counts, 5, 4, history)
                assert ranking == top_with_ties(truth, 5)
                bodies[i].extend(messages)
                lookups[i].append(n)
    previous = truth
for messages, queries in zip(bodies, lookups):
    print(sum(queries), len(messages) // 2, token_cost(messages))
print(Counter((b > a) - (b < a) for a, b in zip(*lookups)))
```

### Can four log workers certify the three alert tags that reached the most nodes?

With five cyclic date shards and one shard's node IDs unavailable, the coordinator certified the entire top-three membership in **22 of 30 outages**. It could also certify the rank of every member in eight. In September, every outage still identified APPSEV, KERNMNTF and KERNTERM as the three tags to report, while their exact ranking remained unresolved in all five.

| Month in 2005 | Tags in the full-scan top three, including ties | Outages certifying membership (of 5) | Also certifying all member ranks |
|---|---:|---:|---:|
| July | 3 | 5 | 5 |
| August | 4 | 2 | 0 |
| September | 3 | 5 | 0 |
| October | 3 | 2 | 0 |
| November | 3 | 3 | 1 |
| December | 3 | 5 | 2 |

Each worker has already reported complete per-tag distinct-node counts from the same snapshot. The coordinator has the four surviving workers' node IDs. Apply the preceding rank-interval rule to the union of those IDs and the unavailable worker's counts. Membership is settled when the sets of guaranteed and possible members agree. Certifying rank also requires equal best and worst rank for each member. August exercises a real tie at the cutoff.

Run with the preceding `rank_interval` function and the pinned BGL ZIP as the first script argument (Python 3.11+).

```python
import hashlib, sys, zipfile
from collections import defaultdict

months = defaultdict(lambda: [defaultdict(set) for _ in range(5)])
with open(sys.argv[1], "rb") as source:
    assert hashlib.file_digest(source, "sha256").hexdigest() == "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
    source.seek(0)
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, node, _ = line.split(None, 4)
            if b"2005.07" <= date[:7] <= b"2005.12" and tag != b"-" and node not in (b"-", b"NULL"):
                months[date[:7]][(int(date[-2:]) - 1) % 5][tag].add(node)

for month, shards in sorted(months.items()):
    tags = set().union(*(s.keys() for s in shards))
    truth = {t: len(set().union(*(s.get(t, ()) for s in shards))) for t in tags}
    actual = {t for t in tags if sum(n > truth[t] for n in truth.values()) < 3}
    complete = ordered = 0
    for offline, shard in enumerate(shards):
        bounds = {}
        for t in tags:
            v = len(set().union(*(s.get(t, ()) for i, s in enumerate(shards) if i != offline)))
            m = len(shard.get(t, ()))
            bounds[t] = max(v, m), v + m
        ranks = {t: rank_interval(t, bounds) for t in tags}
        sure = {t for t in tags if ranks[t][1] <= 3}
        possible = {t for t in tags if ranks[t][0] <= 3}
        assert sure <= actual <= possible
        for t in tags:
            rank = 1 + sum(n > truth[t] for n in truth.values())
            assert ranks[t][0] <= rank <= ranks[t][1]
        complete += sure == possible
        ordered += sure == possible and all(ranks[t][0] == ranks[t][1] for t in sure)
    print(month.decode(), sorted(t.decode() for t in actual), complete, ordered)
```

### Does triaging the most frequent alerts find the tags affecting the most nodes?

On six months of Blue Gene/L logs, the monthly top-three lists agreed in four months. Across all six months, ranking by event rows retrieved 17 of the 19 month/tag entries that qualified by distinct affected nodes. Both rankings include ties at the cutoff and use the same tagged rows with a known node ID.

- In August, APPUNAV appeared exactly once on each of 1,024 nodes. It ranked fifth by event count and tied for second by node count. Four tags qualified for the top three by reach.
- In October, KERNMNTF ranked second by frequency (1,667 events) but fourth by reach (979 nodes). KERNREC had fewer events (1,024), each on a different node, and ranked second by reach. A worker asked only for the three most frequent tags would omit KERNREC.

For a triage handoff, specify whether the question is about alert volume or affected machines before the worker trims its list. Even adding node counts to the three most frequent tags leaves the two omitted tags unavailable to the coordinator.

Replay on the pinned BGL ZIP with Python 3.11 or later:

```python
import hashlib, sys, zipfile
from collections import Counter, defaultdict

rows = defaultdict(Counter)
nodes = defaultdict(lambda: defaultdict(set))
with open(sys.argv[1], "rb") as source:
    assert hashlib.file_digest(source, "sha256").hexdigest() == "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
    source.seek(0)
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, node, _ = line.split(None, 4)
            month = date[:7]
            if tag == b"-" or node in (b"-", b"NULL") or not b"2005.07" <= month <= b"2005.12":
                continue
            rows[month][tag] += 1
            nodes[month][tag].add(node)

def top_tags(scores, k):
    cutoff = sorted(scores.values(), reverse=True)[k-1]
    return {tag for tag, score in scores.items() if score >= cutoff}

for month, events in sorted(rows.items()):
    reach = {tag: len(ids) for tag, ids in nodes[month].items()}
    frequent, widespread = top_tags(events, 3), top_tags(reach, 3)
    missing = sorted(widespread - frequent)
    print(month.decode(), len(frequent), len(widespread), len(frequent & widespread),
          [(tag.decode(), events[tag], reach[tag]) for tag in missing])
    for tag in sorted(frequent ^ widespread):
        print(tag.decode(), events[tag], reach[tag], 1 + sum(n > events[tag] for n in events.values()), 1 + sum(n > reach[tag] for n in reach.values()))
```

### How many distinct-node counts does the host need if event totals are already available?

Across six months, the coordinator recovered all 19 entries in the monthly top-three lists by requesting **23 of the 99** distinct-node counts. Start with complete per-tag event totals over rows with known nodes. Ask for exact node counts in descending order of event total. After at least three answers, stop when the next tag's event total is strictly below the third-largest measured node count. Each remaining tag can have at most one distinct node per event. Equality requires another lookup to preserve ties.

| Month | Tags with events | Exact counts requested | Third-place node count | Largest event total among skipped tags |
|---|---:|---:|---:|---:|
| July | 17 | 3 | 512 | 207 |
| August | 16 | 5 | 1,024 | 720 |
| September | 16 | 3 | 1,024 | 478 |
| October | 17 | 4 | 1,024 | 65 |
| November | 21 | 5 | 1,024 | 230 |
| December | 12 | 3 | 816 | 47 |

In August, the fifth lookup recovered APPUNAV and completed the four-member result. The 76 avoided lookups count month/tag values. The number of physical log scans depends on how the worker obtains an exact monthly count. The replay uses sets from the preceding full scan to answer and verify each lookup.

Run after the preceding alert-volume replay:

```python
def query_top_reach(events, distinct_count, k):
    measured = {}
    cutoff = 0
    for tag in sorted(events, key=lambda t: (-events[t], t)):
        if len(measured) >= k and events[tag] < cutoff:
            break
        measured[tag] = distinct_count(tag)
        if len(measured) >= k:
            cutoff = sorted(measured.values(), reverse=True)[k - 1]
    return {tag: n for tag, n in measured.items() if n >= cutoff}, list(measured)

for month, events in sorted(rows.items()):
    reach = {tag: len(ids) for tag, ids in nodes[month].items()}
    winners, asked = query_top_reach(events, reach.__getitem__, 3)
    assert winners == {tag: reach[tag] for tag in top_tags(reach, 3)}
    print(month.decode(), len(events), len(asked), min(winners.values()),
          max((events[t] for t in events.keys() - set(asked)), default=0))

winners, asked = query_top_reach({"A": 4, "B": 3, "C": 3, "D": 2},
                                {"A": 3, "B": 3, "C": 3, "D": 1}.__getitem__, 2)
assert winners == {"A": 3, "B": 3, "C": 3} and asked == ["A", "B", "C"]
```

### Should the coordinator request 23 node counts or ask a worker for the ranking?

When one worker can compute the full monthly ranking, asking it directly for the top three, including ties and exact counts, costs **237 tokens** across six months. The coordinator's adaptive lookup costs **536 tokens** when it already holds the event totals. Acquiring the event totals specifically for this task adds 730 tokens, bringing that strategy to 1,266.

| Available information and request | Request and reply bodies | Body tokens |
|---|---:|---:|
| Worker returns all distinct-node counts | 12 | 725 |
| Worker returns the top three with ties | 12 | 237 |
| Coordinator has event totals and queries individual counts | 46 | 536 |
| Coordinator first requests event totals, then queries counts | 58 | 1,266 |

The 23 individual requests cost 237 tokens and their replies cost 299. Existing totals make this exchange cheaper than returning all counts, but computing the ranking at the worker uses fewer tokens and rounds when it has the necessary data. This replay assumes one authoritative monthly count source and compares compact JSON bodies with one final LF each, measured separately with o200k_base. Worker computation, prompts, envelopes and billing are outside these totals.

Run with the preceding BGL replay variables and the aircraft-ranking study's `token_cost` helper.

```python
import json

def body(*fields):
    return json.dumps(fields, separators=(",", ":")) + "\n"

traffic = defaultdict(list)
for month, raw_events in sorted(rows.items()):
    m = month.decode()
    events = {t.decode(): n for t, n in sorted(raw_events.items())}
    reach = {t.decode(): len(ids) for t, ids in sorted(nodes[month].items())}
    expected = {t: reach[t] for t in sorted(top_tags(reach, 3))}
    traffic["all"].extend([body(m, "all"), body(m, reach)])
    traffic["worker top three"].extend([body(m, "top", 3), body(m, expected)])
    traffic["load events"].extend([body(m, "events"), body(m, events)])
    def ask(tag):
        request = body(m, tag)
        qmonth, qtag = json.loads(request)
        reply = body(qmonth, qtag, reach[qtag])
        rmonth, rtag, count = json.loads(reply)
        assert (rmonth, rtag) == (m, tag)
        traffic["follow-up requests"].append(request)
        traffic["follow-up replies"].append(reply)
        return count
    winners, _ = query_top_reach(json.loads(traffic["load events"][-1])[1], ask, 3)
    assert winners == expected
for label, messages in traffic.items():
    print(label, len(messages), token_cost(messages))
```

### When does a widening alert ranking justify fetching the full inventory?

Suppose the analyst asks for the top tag, then the top two, then the top three, continuing one rank at a time for each of six months. Returning a fresh ranking each time exceeded the **725-token** cost of fetching all monthly counts at rank four. When the coordinator cached prior replies and requested just the additional entries, it crossed that same cost at rank six.

| Last rank requested | Cumulative tokens, fresh rankings | Cumulative tokens, extensions | Monthly extension requests at this rank |
|---:|---:|---:|---:|
| 1 | 151 | 163 | 6 |
| 2 | 375 | 331 | 5 |
| 3 | 612 | 382 | 2 |
| 4 | 884 | 512 | 5 |
| 5 | 1,192 | 662 | 6 |
| 6 | 1,540 | 816 | 6 |
| 7 | 1,958 | 1,000 | 6 |
| 8 | 2,429 | 1,148 | 5 |

The extension request carries the month, number of entries already held and desired rank. Each reply includes every tie at its cutoff. If a previous tie already covers the next rank, the coordinator can answer locally. At rank three only two months needed another request. This requires a fixed snapshot, a complete cached prefix and the same ranking rule at both ends. With one worker per month, each request and reply is a separate compact JSON body. Costs accumulate only for the stated sequence of questions.

Run after the preceding BGL exchange and tokenizer setup.

```python
import json
costs = defaultdict(list)
for month, memberships in sorted(nodes.items()):
    m = month.decode()
    reach = {tag.decode(): len(ids) for tag, ids in sorted(memberships.items())}
    costs["inventory", 0].extend((body(m, "all"), body(m, reach)))
    cached = {}
    for k in range(1, 9):
        winners = {t: reach[t] for t in sorted(top_tags(reach, k))}
        costs["repeat", k].extend((body(m, "top", k), body(m, winners)))
        if len(cached) < k:
            req = body(m, "extend", len(cached), k)
            _, _, start, stop = json.loads(req)
            ordered = sorted(reach, key=lambda t: (-reach[t], t))
            cutoff = reach[ordered[stop - 1]]
            delta = {t: reach[t] for t in sorted(ordered[start:]) if reach[t] >= cutoff}
            reply = body(m, delta)
            assert cached.keys().isdisjoint(delta)
            cached.update(json.loads(reply)[1])
            costs["extend", k].extend((req, reply))
        assert cached == winners
print("inventory", token_cost(costs["inventory", 0]))
totals = Counter()
for k in range(1, 9):
    for mode in ("repeat", "extend"):
        totals[mode] += token_cost(costs[mode, k]) if costs[mode, k] else 0
    print(k, totals["repeat"], totals["extend"], len(costs["extend", k]) // 2)
```

### Can the length of a cached ranking identify the right continuation?

The month in an extension request matters. Across five adjacent month changes, the replay deliberately reused the previous month's top-k cache while asking for the current month's top-(k+1), for k from one through seven. **All 35 reconstructed rankings were wrong.** Eight had a duplicate tag between the cache and the returned suffix. In 26 cases the suffix was disjoint and the reconstructed list even had the correct size. Five reconstructions had exactly the right tag names with outdated counts.

For example, July's top tag KERNTERM reached 2,418 nodes. Extending that one-entry cache to August's top two returned three tags tied at 1,024. All four names belonged in the answer, but the cached value for KERNTERM should have been 2,666. An analyst could publish the wrong count without seeing a duplicate or a missing name.

Store the month with the cached entries and check it before reusing a prefix, including when ties make a network request unnecessary. If a report can be revised within one month, bind the cache to its source revision as well. The following fault injection deliberately bypasses the month check. It also checks every same-month continuation against the full ranking.

```python
def cutoff_prefix(scores, k):
    return {tag: scores[tag] for tag in top_tags(scores, k)}

def extend_prefix(cached, current, k):
    order = sorted(current, key=lambda tag: (-current[tag], tag))
    winners = cutoff_prefix(current, k)
    delta = {tag: current[tag] for tag in order[len(cached):] if tag in winners}
    return cached | delta, bool(cached.keys() & delta.keys())

series = [{tag.decode(): len(ids) for tag, ids in nodes[m].items()} for m in sorted(nodes)]
report = Counter()
for i, (before, current) in enumerate(zip(series, series[1:])):
    for k in range(1, 8):
        expected = cutoff_prefix(current, k + 1)
        clean, duplicate = extend_prefix(cutoff_prefix(current, k), current, k + 1)
        assert clean == expected and not duplicate
        stale, duplicate = extend_prefix(cutoff_prefix(before, k), current, k + 1)
        report["cases"] += 1
        report["wrong"] += stale != expected
        report["duplicate"] += duplicate
        report["wrong despite no duplicate and correct size"] += (
            stale != expected and not duplicate and len(stale) == len(expected))
        report["right tags with stale counts"] += stale.keys() == expected.keys() and stale != expected
        if i == 0 and k == 1:
            print("July to August", stale, expected)
print(dict(report))
```

### Can one worker answer both triage questions in the same reply?

An analyst asks for the top three alert tags by event count and by distinct affected nodes for each month. A monthly worker that can compute both metrics can take the union of the two tie-inclusive shortlists and return both counts for each selected tag. The coordinator ranks the received tags independently by each column. Every tag tied at either original cutoff must be present.

| Protocol across six months | Request and reply bodies | Tag entries in replies | Body tokens |
|---|---:|---:|---:|
| Ask separately for each ranking | 24 | 37 | 471 |
| Ask once and return both ranking maps | 12 | 37 | 387 |
| Ask once and return both counts per shortlisted tag | 12 | 20 | 327 |

Combining the requests saved 84 tokens. Listing each shared tag once saved another 60, even though the worker sent both counts for tags that qualified under just one metric. These totals assume both questions are known before dispatch, both metrics use the same filtered monthly snapshot, and the worker holds the data needed to compute distinct-node counts. The replay checks that the combined reply recovers every original winning tag and its exact score under each metric.

Run with the preceding BGL variables and compact JSON and token-count helpers.

```python
traffic = defaultdict(list)
entries = Counter()
for month, memberships in sorted(nodes.items()):
    m = month.decode()
    events = {t.decode(): n for t, n in rows[month].items()}
    reach = {t.decode(): len(ids) for t, ids in memberships.items()}
    answers = []
    for label, scores in (("events", events), ("nodes", reach)):
        answer = {t: scores[t] for t in sorted(top_tags(scores, 3))}
        answers.append(answer)
        traffic["separate"].extend((body(m, label, 3), body(m, answer)))
    request = body(m, ["events", "nodes"], 3)
    traffic["two maps"].extend((request, body(m, *answers)))
    shortlist = sorted(answers[0].keys() | answers[1].keys())
    reply = body(m, {t: [events[t], reach[t]] for t in shortlist})
    traffic["union"].extend((request, reply))
    _, received = json.loads(reply)
    for column, expected in enumerate(answers):
        scores = {t: pair[column] for t, pair in received.items()}
        assert {t: scores[t] for t in top_tags(scores, 3)} == expected
    entries.update(separate=sum(map(len, answers)), union=len(shortlist))
print(dict(entries))
for label, messages in traffic.items():
    print(label, len(messages), token_cost(messages))
```

### Can airport workers send percentages for a citywide missing-data ranking?

In the 2013 flights export, rank destinations each month by the share of scheduled flights with a blank arrival delay. For this replay, require at least 100 scheduled flights across the three New York origins combined and include ties at third place. That leaves 648 eligible destination-months. Taking the unweighted mean of the serving airports' exact percentages changed the top-three list in **eight of 12 months**. Across the year it omitted 14 qualifying month/destination entries and added 13 others.

In February, Kansas City (MCI) had 15 missing delays among 102 Newark flights, zero among one JFK flight, and two among 24 LaGuardia flights. The citywide rate was 17/127 (13.39%). Giving the single JFK flight's zero rate the same weight as Newark's 102 flights reduced MCI's score to 7.68%. Washington National (DCA), at 72/839 citywide (8.58%), entered the unweighted list while MCI dropped out.

Have each airport send the missing count and the total scheduled count for each destination. Sum each column before applying the eligibility threshold or dividing. A blank arrival delay is the missing-data condition being measured here. The replay uses exact fractions for ranking and checks every reconstructed rate against counts accumulated directly across all flight rows.

```python
import csv, hashlib, sys
from collections import Counter, defaultdict
from fractions import Fraction
from pathlib import Path

source = Path(sys.argv[1])
assert hashlib.sha256(source.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
parts = defaultdict(Counter)
raw = Counter()
with source.open(newline="", encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        key = (int(row["month"]), row["dest"])
        missing = row["arr_delay"] == ""
        parts[key][row["origin"], missing] += 1
        raw[key, missing] += 1

def top_three(rates):
    cutoff = sorted(rates.values(), reverse=True)[2]
    return {d for d in rates if rates[d] >= cutoff}

eligible = changed = missed = extra = 0
for month in range(1, 13):
    exact, averaged = {}, {}
    for (m, dest), cells in parts.items():
        if m != month:
            continue
        origins = sorted({origin for origin, _ in cells})
        responses = [(cells[o, True], cells[o, True] + cells[o, False]) for o in origins]
        misses, flights = map(sum, zip(*responses))
        if flights < 100:
            continue
        eligible += 1
        exact[dest] = Fraction(misses, flights)
        direct = raw[(m, dest), True]
        assert exact[dest] == Fraction(direct, direct + raw[(m, dest), False])
        averaged[dest] = sum(Fraction(a, n) for a, n in responses) / len(responses)
    wanted, reported = top_three(exact), top_three(averaged)
    changed += wanted != reported
    missed += len(wanted - reported)
    extra += len(reported - wanted)
    print(month, sorted(wanted - reported), sorted(reported - wanted))
print(eligible, changed, missed, extra)
for dest in ('MCI', 'DCA'):
    cells = parts[2, dest]
    print(dest, [(o, cells[o, True], cells[o, True] + cells[o, False]) for o in sorted({o for o, _ in cells})])
```

### Which local volume cutoff preserves every citywide candidate?

To rank destinations with at least 100 scheduled flights across three airports, a worker can nominate destinations with **at least 34 flights locally**. If all three had at most 33, the citywide total could only reach 99. The coordinator must then obtain the missing and scheduled counts from every airport for the nominated destinations, including airports below the local cutoff. Apply the 100-flight eligibility test after that follow-up.

| Local nomination cutoff | Candidate destination-months | Eligible keys lost using only nominated counts | Wrong rate among retained keys | Months with wrong top three using only nominated counts | Eligible keys still lost after follow-up | Months with wrong top three after follow-up |
|---|---:|---:|---:|---:|---:|---:|
| 34 | 831 | 23 | 123 | 7 | 0 | 0 |
| 100 | 548 | 100 | 288 | 11 | 100 | 9 |

The 34-flight nominations included all 648 eligible destination-months and 183 others that the pooled count eliminated. The 100-flight nominations omitted 100 eligible keys before the coordinator had a chance to ask for them. This rule assumes complete, disjoint source rows and a known number of shards. The table measures candidate coverage and ranking accuracy.

Run after the preceding flights rate replay:

```python
for threshold in (34, 100):
    stats = Counter()
    for month in range(1, 13):
        exact, partial, restored = {}, {}, {}
        for (m, dest), cells in parts.items():
            if m != month:
                continue
            pairs = [(cells[o, True], cells[o, True] + cells[o, False]) for o in ("EWR", "JFK", "LGA")]
            missing, total = map(sum, zip(*pairs))
            if total >= 100:
                exact[dest] = Fraction(missing, total)
            flagged = [(a, n) for a, n in pairs if n >= threshold]
            if not flagged:
                continue
            stats["candidates"] += 1
            if total >= 100:
                restored[dest] = Fraction(missing, total)
            miss_sent, rows_sent = map(sum, zip(*flagged))
            if rows_sent >= 100:
                partial[dest] = Fraction(miss_sent, rows_sent)
        assert partial.keys() <= restored.keys() <= exact.keys()
        if threshold == 34:
            assert restored == exact
        stats["missing before follow-up"] += len(exact.keys() - partial.keys())
        stats["wrong rate among retained"] += sum(partial[d] != exact[d] for d in partial)
        stats["missing after follow-up"] += len(exact.keys() - restored.keys())
        stats["wrong top-three months before"] += top_three(partial) != top_three(exact)
        stats["wrong top-three months after"] += top_three(restored) != top_three(exact)
    print(threshold, dict(stats))
```

### Do local volume nominations save tokens after all three airports reply?

Sending the full monthly count tables once used **15,944 tokens**. The 34-flight nomination rule shortened the first replies by 4,204 tokens, but the follow-up requests and replies used more than that saving. Both reconstructions returned the exact missing and scheduled counts for all 648 eligible destination-months.

| Count exchange | Initial reply tokens | Follow-up request tokens | Follow-up reply tokens | Total |
|---|---:|---:|---:|---:|
| Complete per-airport tables | 15,944 | 0 | 0 | 15,944 |
| Nominations, then one pair per requested destination in request order | 11,740 | 2,513 | 3,492 | 17,745 |
| Nominations, then keyed pairs only for destinations served | 11,740 | 2,513 | 2,130 | 16,383 |

The sparse reply saved 1,362 tokens over the positional reply and still cost 439 more tokens overall than sending complete tables. An omitted key in a complete sparse reply means zero scheduled flights at that airport. A missing worker reply would leave those counts unknown. Both staged protocols used 108 bodies across the year versus 36 for the complete tables. Each body includes its month and airport. The totals cover compact JSON with a final LF, tokenized separately with o200k_base. They exclude the initial task instructions for all three protocols.

Run with the preceding flights rate setup and the earlier `body` and `token_cost` helpers.

```python
traffic = defaultdict(list)
for m in range(1, 13):
    records = {}
    known = {}
    for o in ("EWR", "JFK", "LGA"):
        table = {}
        for (month, d), cells in sorted(parts.items()):
            if month != m:
                continue
            n = cells[o, True] + cells[o, False]
            if n:
                table[d] = [cells[o, True], n]
        records[o] = table
        traffic["full"].append(body(m, o, table))
        initial = body(m, o, {d: pair for d, pair in table.items() if pair[1] >= 34})
        traffic["nominations"].append(initial)
        known[o] = json.loads(initial)[2]
    candidates = set().union(*(table.keys() for table in known.values()))
    for o, table in known.items():
        pending = sorted(candidates - table.keys())
        if pending:
            request = body(m, o, pending)
            traffic["requests"].append(request)
            reply = body(m, o, [records[o].get(d, [0, 0]) for d in json.loads(request)[2]])
            traffic["replies"].append(reply)
            sparse = body(m, o, {d: records[o][d] for d in pending if d in records[o]})
            traffic["sparse replies"].append(sparse)
            sparse_pairs = json.loads(sparse)[2]
            assert [sparse_pairs.get(d, [0, 0]) for d in pending] == json.loads(reply)[2]
            table.update(zip(pending, json.loads(reply)[2], strict=True))
    observed = {}
    for d in candidates:
        missed, flights = map(sum, zip(*(table[d] for table in known.values())))
        if flights >= 100:
            observed[d] = (missed, flights)
    expected = {d: (raw[(m, d), True], sum(cells.values()))
                for (month, d), cells in parts.items() if month == m and sum(cells.values()) >= 100}
    assert observed == expected
for label, messages in traffic.items():
    print(label, len(messages), token_cost(messages))
```

### Can the host rank missing-delay rates while one airport's event counts are unavailable?

Suppose every airport has already sent its scheduled flight counts, so the host knows exactly which destination-months meet the 100-flight minimum. One airport's missing-delay counts are unavailable. Across 36 single-airport outages, these bounds ruled out **231 of 1,944** destination-month/outage combinations for the top three. They guaranteed a top-three place in none. The remaining 1,713 require more evidence to settle with this rule.

| Unavailable airport | Guaranteed top-three memberships | Pending | Ruled out |
|---|---:|---:|---:|
| EWR | 0 | 634 | 14 |
| JFK | 0 | 593 | 55 |
| LGA | 0 | 486 | 162 |

For each destination, let V be the number of known missing delays, U the unavailable airport's scheduled flight count and N the known citywide total. The full rate lies between V/N and (V+U)/N. A destination is outside the top three if at least three rivals' lower rates strictly exceed its upper rate. Equality at the cutoff keeps it eligible. This study assumes no further information about the missing airport's numerator. A known denominator alone settles eligibility but can leave substantial ranking uncertainty.

Run after the citywide rate setup. The assertions check every interval and every reported membership against the complete data.

```python
for offline in ("EWR", "JFK", "LGA"):
    certain, undecided, outside = 0, 0, 0
    months_with_member = 0
    for m in range(1, 13):
        bounds, truth = {}, {}
        for (month, d), cells in parts.items():
            flights = sum(cells.values())
            if month != m or flights < 100:
                continue
            visible = sum(n for (o, missing), n in cells.items() if o != offline and missing)
            unknown = cells[offline, True] + cells[offline, False]
            bounds[d] = Fraction(visible, flights), Fraction(visible + unknown, flights)
            truth[d] = Fraction(raw[(m, d), True], flights)
        guaranteed = set()
        possible = set()
        for d, (low, high) in bounds.items():
            best = 1 + sum(lo > high for t, (lo, hi) in bounds.items() if t != d)
            worst = 1 + sum(hi > low for t, (lo, hi) in bounds.items() if t != d)
            actual = 1 + sum(rate > truth[d] for rate in truth.values())
            assert best <= actual <= worst and low <= truth[d] <= high
            if best <= 3:
                possible.add(d)
            if worst <= 3:
                guaranteed.add(d)
        assert guaranteed <= top_three(truth) <= possible
        months_with_member += bool(guaranteed)
        certain += len(guaranteed)
        undecided += len(possible - guaranteed)
        outside += len(bounds.keys() - possible)
    print(offline, months_with_member, certain, undecided, outside)
```

### What does one saved maximum establish when an airport goes offline?

Before an outage, each airport can report one integer per month: its largest missing-delay count for any single destination in that month. For a destination served by U flights at the missing airport, cap its unknown contribution at the smaller of U and that saved maximum. The coordinator needs neither the identity of the destination that set the maximum nor its other missing-delay counts.

| Offline airport | Guaranteed top-three memberships | Pending | Ruled out |
|---|---:|---:|---:|
| EWR | 0 | 458 | 190 |
| JFK | 2 | 332 | 314 |
| LGA | 0 | 372 | 276 |

Across the same 36 outages, the number ruled out rose from 231 to 780. Two placements became certain: Greensboro (GSO) in May at 15/136 and Dayton (DAY) in August at 16/139, both with JFK offline. Their rates were already exact because JFK had no flights for those keys. The new information narrowed rival rates enough to certify membership. The 36 maxima are an additional prerequisite and must refer to the same monthly snapshot as the schedules.

Run this variant of the preceding outage replay with the same pinned input. It validates every rate and rank interval against the complete rows.

```python
for offline in ("EWR", "JFK", "LGA"):
    certain, undecided, outside = 0, 0, 0
    months_with_member = 0
    for m in range(1, 13):
        cap = max(cells[offline, True] for (month, _), cells in parts.items() if month == m)
        bounds, truth = {}, {}
        for (month, d), cells in parts.items():
            flights = sum(cells.values())
            if month != m or flights < 100:
                continue
            visible = sum(n for (o, missing), n in cells.items() if o != offline and missing)
            unknown = cells[offline, True] + cells[offline, False]
            bounds[d] = Fraction(visible, flights), Fraction(visible + min(unknown, cap), flights)
            truth[d] = Fraction(raw[(m, d), True], flights)
        guaranteed = set()
        possible = set()
        for d, (low, high) in bounds.items():
            best = 1 + sum(lo > high for t, (lo, hi) in bounds.items() if t != d)
            worst = 1 + sum(hi > low for t, (lo, hi) in bounds.items() if t != d)
            actual = 1 + sum(rate > truth[d] for rate in truth.values())
            assert best <= actual <= worst and low <= truth[d] <= high
            if best <= 3:
                possible.add(d)
            if worst <= 3:
                guaranteed.add(d)
        assert guaranteed <= top_three(truth) <= possible
        if guaranteed:
            print(offline, m, [(d, str(bounds[d][0]), str(bounds[d][1])) for d in sorted(guaranteed)])
        months_with_member += bool(guaranteed)
        certain += len(guaranteed)
        undecided += len(possible - guaranteed)
        outside += len(bounds.keys() - possible)
    print(offline, months_with_member, certain, undecided, outside)
```

### Is a single airport-wide maximum worth splitting by route size?

When the coordinator already holds each airport's schedule counts, the worker can group destinations before reporting its maximum missing-delay count. Use bands of 1 flight, 2-3 flights, 4-7 flights and so on, separately for each airport and month. A high-volume route's maximum then applies only to destinations in its own band. No destination IDs are needed in the summary.

| Cached monthly summaries | Tokens in 36 bodies | Guaranteed top-three memberships | Ruled out | Pending |
|---|---:|---:|---:|---:|
| One maximum per airport | 288 | 2 | 780 | 1,162 |
| One maximum per route-size band | 884 | 16 | 1,299 | 629 |

The extra 596 tokens settled 533 additional membership decisions across the 36 simulated outages: 14 more guaranteed places and 519 more exclusions. The denominator is 1,944 destination-month/outage combinations. Both formats require advance delivery and matching schedule snapshots. The token comparison includes month and airport in each compact JSON reply and excludes the schedules already held by the coordinator.

Run with the flights rate setup, `rank_interval`, `body` and `token_cost`. The array index identifies the band; null marks an empty band. Every rate and rank interval is checked against the complete rows.

```python
for banded in (False, True):
    messages, stats = [], Counter()
    for m in range(1, 13):
        for offline in ("EWR", "JFK", "LGA"):
            caps = {}
            for (month, _), cells in parts.items():
                local = cells[offline, True] + cells[offline, False]
                if month == m and local:
                    band = local.bit_length() - 1 if banded else 0
                    caps[band] = max(caps.get(band, 0), cells[offline, True])
            packet = body(m, offline, [caps.get(i) for i in range(max(caps) + 1)])
            messages.append(packet)
            limits = json.loads(packet)[2]
            bounds, truth = {}, {}
            for (month, d), cells in parts.items():
                total = sum(cells.values())
                if month != m or total < 100:
                    continue
                local = cells[offline, True] + cells[offline, False]
                visible = sum(n for (o, missing), n in cells.items() if o != offline and missing)
                cap = limits[local.bit_length() - 1 if banded else 0] if local else 0
                bounds[d] = Fraction(visible, total), Fraction(visible + min(local, cap), total)
                truth[d] = Fraction(raw[(m,d), True], total)
            for d, (lo, hi) in bounds.items():
                best, worst = rank_interval(d, bounds)
                actual = 1 + sum(n > truth[d] for n in truth.values())
                assert lo <= truth[d] <= hi and best <= actual <= worst
                stats["sure" if worst <= 3 else "out" if best > 3 else "pending"] += 1
    print(banded, dict(stats), len(messages), token_cost(messages))
```

### How much does it cost to preserve exact counts before an airport outage?

Given the complete schedule, sort each airport's served destinations by destination ID for each month. Sending the missing-delay counts in that order cost **4,842 tokens** across 36 monthly packets. Sending only nonzero counts with their zero-based roster positions cost **6,804 tokens**. Of 2,313 scheduled destination entries, 1,629 had a nonzero count. Omitting the other 684 entries saved fewer tokens than it cost to identify the remaining positions.

The dense packet costs 3,958 tokens more than the preceding route-size bounds (884 tokens). In exchange, it preserves every numerator and lets the coordinator compute all eligible rates and ties with its saved denominators. The 884-token summary left 629 membership decisions pending. Both comparisons assume that the complete packets were cached before the outage and both sides share the same schedule snapshot and roster order. The figures measure separate compact JSON bodies including month and origin.

Run with the preceding flight-rate data, JSON body and tokenizer helpers:

```python
messages = defaultdict(list)
positions = nonzero = 0
for m in range(1, 13):
    for o in ("EWR", "JFK", "LGA"):
        roster = sorted(d for (month, d), cells in parts.items()
                        if month == m and cells[o, True] + cells[o, False] > 0)
        counts = [parts[m, d][o, True] for d in roster]
        dense = body(m, o, counts)
        sparse = body(m, o, [[i, n] for i, n in enumerate(counts) if n])
        messages["dense"].append(dense)
        messages["sparse"].append(sparse)
        recovered = [0] * len(roster)
        for i, n in json.loads(sparse)[2]:
            recovered[i] = n
        assert recovered == json.loads(dense)[2] == counts
        positions += len(roster)
        nonzero += sum(n > 0 for n in counts)
print(positions, nonzero)
for label, bodies in messages.items():
    print(label, len(bodies), token_cost(bodies))
```

### Can exact outage recovery fit closer to the cost of route-size bounds?

The largest missing-delay count in each airport-month required only three to six bits. Giving each count in that packet the same width and sending the packed bytes as Base64 reduced the 36 exact replies from **4,842 to 1,487 tokens**. The latter total includes the month, airport, bit width, JSON framing and final LF for every reply.

One packet used three bits per count, eight used four, sixteen used five and eleven used six. The packed replies cost 603 tokens more than the 884-token route-size bounds and preserve every count, including zeros. This option requires the host and worker to share the schedule snapshot, destination order and binary encoding. It is appropriate for a tool that decodes the payload before passing results to an analyst.

The first roster position occupies the least significant bits. The integer is serialized little-endian, with unused high bits set to zero. The replay reads the width from each packet, obtains the roster length from the schedule, validates byte length and padding, and compares all decoded counts against the flight rows. These checks assume both ends agree on roster identity.

```python
import base64

packed = []
widths = Counter()
for dense in messages["dense"]:
    m, origin, counts = json.loads(dense)
    width = max(1, max(counts).bit_length())
    widths[width] += 1
    word = sum(n << (width * i) for i, n in enumerate(counts))
    raw_bytes = word.to_bytes((width * len(counts) + 7) // 8, "little")
    packet = body(m, origin, width, base64.b64encode(raw_bytes).decode("ascii"))
    packed.append(packet)

    month, airport, bits, encoded = json.loads(packet)
    roster = sorted(d for (mm, d), cells in parts.items()
                    if mm == month and cells[airport, True] + cells[airport, False] > 0)
    payload = base64.b64decode(encoded, validate=True)
    assert len(payload) == (bits * len(roster) + 7) // 8
    value = int.from_bytes(payload, "little")
    assert value >> (bits * len(roster)) == 0
    mask = (1 << bits) - 1
    restored = [(value >> (bits * i)) & mask for i in range(len(roster))]
    assert restored == [parts[month, d][airport, True] for d in roster]
print(sorted(widths.items()), len(packed), token_cost(packed))
```

### What does it cost to check the destination order before decoding?

Reversing the host's destination roster for each airport-month preserved every packet's length and padding. It assigned a different count to **1,914 of the 2,313 destination entries**. A worker can include the SHA-256 digest of its ordered roster so the host can compare it with a digest computed from its own schedule before assigning counts. All 36 reversed rosters failed that comparison.

Including the full digest as a Base64 string in each reply increased the total from **1,487 to 2,612 tokens** (1,125 extra). This checks agreement on month, airport and ordered destination IDs. Changes to flight totals or count payloads require separate checks. The measurement assumes each reply carries its own digest and uses the same tokenizer and message boundaries as the preceding replay.

```python
from hashlib import sha256

def roster_tag(month, origin, destinations):
    canonical = body(month, origin, destinations).encode("utf-8")
    return base64.b64encode(sha256(canonical).digest()).decode("ascii")

tagged = []
changed_slots = 0
for packet in packed:
    month, origin, bits, encoded = json.loads(packet)
    destinations = sorted(d for (m, d), cells in parts.items()
                          if m == month and cells[origin, True] + cells[origin, False])
    tag = roster_tag(month, origin, destinations)
    tagged.append(body(month, origin, bits, encoded, tag))
    swapped = destinations[::-1]
    assert len(swapped) == len(destinations) and roster_tag(month, origin, swapped) != tag
    counts = [parts[month, d][origin, True] for d in destinations]
    changed_slots += sum(a != b for a, b in zip(counts, reversed(counts)))
print(len(tagged), changed_slots, token_cost(tagged))
```

### Can an airport verify its monthly rosters once for the whole year?

When both sides already hold the complete 2013 schedule, each airport can send one SHA-256 digest covering the year, airport and twelve ordered destination lists. The three digest messages cost **118 tokens**. Together with the 36 unchanged count packets, the exchange cost **1,605 tokens** across 39 messages, compared with 2,612 tokens across 36 individually tagged messages. These totals count compact JSON bodies and their final line feeds. They exclude transport framing and any follow-up needed after a mismatch.

Reversing any one month's roster changed that airport's annual digest in all **36 single-month trials**. A mismatch identifies the airport and year. Locating the affected month requires further evidence, whereas the individually tagged replies support month-by-month checks. Reuse the annual verification only while the host and worker use the same immutable roster snapshot for the subsequent count packets. The annual digest covers the destination lists and leaves payload integrity unchecked.

```python
def annual_roster_tag(origin, months):
    canonical = body(2013, origin, months).encode("utf-8")
    return base64.b64encode(sha256(canonical).digest()).decode("ascii")

annual = []
detected = 0
for origin in ("EWR", "JFK", "LGA"):
    months = [[m, sorted(d for (month, d), cells in parts.items()
                         if month == m and cells[origin, True] + cells[origin, False])]
              for m in range(1, 13)]
    tag = annual_roster_tag(origin, months)
    annual.append(body(2013, origin, tag))
    for i, (m, roster) in enumerate(months):
        altered = months.copy()
        altered[i] = [m, roster[::-1]]
        assert annual_roster_tag(origin, altered) != tag
        detected += 1
print(detected, token_cost(annual), token_cost(packed + annual))
```

### How much does locating a stale month cost after the annual check fails?

With one reversed monthly roster at a reachable airport, the coordinator can request all twelve monthly digests in one round or query the digest of half the remaining months each round. Both methods identified the affected month in all 36 trials. The one-round exchange cost **377–393 tokens per trial**. The range queries cost **128–179 tokens**, with three rounds in 12 trials and four in 24. These are additional request and reply body tokens after the annual mismatch. Neither exchange transfers the corrected roster.

The coordinator compares each reply against its local schedule. A matching half lets it continue in the other half. A mismatching half contains at least one discrepancy. If several months differ, this search can locate one of them, while the twelve-digest reply can identify all of them. Both exchanges assume a single outstanding request per session and an unchanged worker snapshot throughout diagnosis. Timing was unmeasured.

```python
trials = []
for origin in ("EWR", "JFK", "LGA"):
    months = [[m, sorted(d for (month, d), cells in parts.items()
                         if month == m and cells[origin, True] + cells[origin, False])]
              for m in range(1, 13)]
    request_all = body(2013, origin, "monthly")
    worker_tags = [roster_tag(m, origin, roster) for m, roster in months]
    reply_all = body(worker_tags)
    for damaged in range(12):
        local = months.copy()
        m, roster = local[damaged]
        local[damaged] = [m, roster[::-1]]
        assert [i for i, (month, ids) in enumerate(local)
                if roster_tag(month, origin, ids) != json.loads(reply_all)[0][i]] == [damaged]
        lo, hi = 0, 12
        exchange = []
        while hi - lo > 1:
            mid = (lo + hi) // 2
            request = body(2013, origin, lo + 1, mid)
            _, airport, first, last = json.loads(request)
            reply = body(annual_roster_tag(airport, months[first - 1:last]))
            exchange.extend([request, reply])
            if annual_roster_tag(origin, local[lo:mid]) == json.loads(reply)[0]:
                lo = mid
            else:
                hi = mid
        assert lo == damaged
        trials.append(([request_all, reply_all], exchange))
# Count each distinct message once, then charge it each time it is sent.
unique = sorted({s for trial in trials for exchange in trial for s in exchange})
js = """const e=require('js-tiktoken').getEncoding('o200k_base');
const rows=JSON.parse(require('fs').readFileSync(0,'utf8'));
console.log(JSON.stringify(rows.map(s=>e.encode(s).length)));"""
cost = dict(zip(unique, json.loads(subprocess.check_output(
    ["node", "-e", js], input=json.dumps(unique), text=True)), strict=True))
for i in (0, 1):
    totals = [sum(cost[s] for s in trial[i]) for trial in trials]
    print(min(totals), max(totals), sum(totals))
print(Counter(len(exchange) // 2 for _, exchange in trials))
```

### Can a worker update next month's roster from last month's schedule?

Across 33 consecutive airport-month transitions in the pinned 2013 flights export, 31 destination rosters changed. Three changed membership while retaining the same length. A coordinator checking only the number of destinations would miss those three changes.

With the exact previous month's roster held by both sides, workers sent 74 additions and 55 removals over the year. One update per airport-month cost **646 tokens** across the 33 replies, compared with **6,153 tokens** for 33 complete replacement rosters. Applying each update and sorting the destination IDs reproduced the complete new roster in every case. Both formats include the target month and airport, charge a reply even for an unchanged roster, and exclude the January starting rosters, request messages and integrity checks. A coordinator that skips an update needs to establish a common baseline again before applying later changes.

Run with the flight-rate `parts`, compact JSON `body` and `token_cost` helpers above.

```python
full_updates, patches = [], []
changed = equal_length_changes = added_count = removed_count = 0
for origin in ("EWR", "JFK", "LGA"):
    previous = None
    for month in range(1, 13):
        current = sorted(d for (m, d), cells in parts.items()
                         if m == month and cells[origin, True] + cells[origin, False])
        if previous is not None:
            added = sorted(set(current) - set(previous))
            removed = sorted(set(previous) - set(current))
            added_count += len(added)
            removed_count += len(removed)
            changed += previous != current
            equal_length_changes += previous != current and len(previous) == len(current)
            full_updates.append(body(month, origin, current))
            packet = body(month, origin, removed, added)
            patches.append(packet)
            m, airport, drop, include = json.loads(packet)
            assert (m, airport) == (month, origin)
            restored = sorted((set(previous) - set(drop)) | set(include))
            assert restored == current
        previous = current
print(len(patches), changed, equal_length_changes, added_count, removed_count)
print(token_cost(full_updates), token_cost(patches))
```

### Will later updates repair a missed roster change?

Starting from an accurate January roster, omit one update from February through November for each airport, then apply the remaining updates in order. Across 30 simulated omissions, the very next update left the coordinator with the wrong roster in 28 cases. In 14 of those 28, every removal was present and every addition was new. Checking those two conditions would have accepted the update silently. Across the 165 later airport-month observations, 120 rosters were wrong, and 19 of the 30 simulations still had the wrong roster in December. Each scenario carries its own stale state forward even when an operation would have failed a precondition check.

The preceding packet already includes the target month. A coordinator holding an uninterrupted monthly series can detect all 30 omissions from the month gap before applying the next update. It can request the missing update or replace the roster from the current schedule. If two schedule revisions can share a month, include the base revision as well.

```python
updates = {(m, o): (set(drop), set(add)) for m, o, drop, add in map(json.loads, patches)}
targets = {(m, o): set(ids) for m, o, ids in map(json.loads, full_updates)}
outcomes = Counter()
for airport in ("EWR", "JFK", "LGA"):
    for skipped in range(2, 12):
        # Undo the skipped update to recover the last roster the coordinator held.
        drop, add = updates[skipped, airport]
        held = (targets[skipped, airport] - add) | drop
        for m in range(skipped + 1, 13):
            drop, add = updates[m, airport]
            applicable = drop <= held and held.isdisjoint(add)
            held = (held - drop) | add
            correct = held == targets[m, airport]
            outcomes["correct" if correct else "wrong"] += 1
            if m == skipped + 1:
                outcomes["next correct" if correct else "next wrong"] += 1
                if applicable and not correct:
                    outcomes["next silently wrong"] += 1
            if m == 12 and not correct:
                outcomes["wrong in December"] += 1
print(dict(sorted(outcomes.items())))
```

### How should a returning worker catch up across several missed months?

Run `python bench/replay-airport-outages.py flights.csv --roster-catch-up --tokens` with `js-tiktoken@1.0.21` installed in the current directory. The `rosterCatchUp` field reports request and reply counts separately for each policy. Omit `--tokens` to verify reconstruction without Node.js.

For each airport, try every pair of 2013 months separated by at least two monthly updates. Across the 165 independent scenarios, one request naming the airport, last held month and target month cost 1,320 tokens in total. The table charges that request under all three policies and charges each compact JSON reply separately with its final LF.

| Reply policy | Reply messages | Reply tokens | Request and reply tokens |
|---|---:|---:|---:|
| Replay every intervening monthly update | 825 | 15,984 | 17,304 |
| Send one update from the held roster to the target roster | 165 | 5,762 | 7,082 |
| Replace the roster with the target month's full list | 165 | 31,039 | 32,359 |

All three reconstructed the exact target roster in every scenario. The direct update carries both month IDs and omits membership changes that cancel before the target month. It requires the worker to know the coordinator's exact starting roster. A full replacement works when the coordinator has lost its starting state. Replaying monthly updates also restores the intervening history if the application needs it. The comparison holds the request format fixed and measures message bodies on this export.

```python
requests, replayed, direct, replacements = [], [], [], []
for airport in ("EWR", "JFK", "LGA"):
    rosters = {m: {d for (month, d), cells in parts.items()
                   if month == m and cells[airport, True] + cells[airport, False]}
               for m in range(1, 13)}
    for start in range(1, 11):
        for end in range(start + 2, 13):
            requests.append(body(airport, start, end))
            held = rosters[start].copy()
            for month in range(start + 1, end + 1):
                drop, add = updates[month, airport]
                replayed.append(body(month, airport, sorted(drop), sorted(add)))
                held = (held - drop) | add
            packet = body(airport, start, end, sorted(rosters[start] - rosters[end]),
                          sorted(rosters[end] - rosters[start]))
            direct.append(packet)
            origin, base, target, drop, add = json.loads(packet)
            assert (origin, base, target) == (airport, start, end)
            restored = (rosters[base] - set(drop)) | set(add)
            replacement = body(end, airport, sorted(rosters[end]))
            replacements.append(replacement)
            assert held == restored == set(json.loads(replacement)[2]) == rosters[end]
print(len(requests), token_cost(requests))
for replies in (replayed, direct, replacements):
    print(len(replies), token_cost(replies))
```

### Did model discovery find candidates outside the curated routes?

At 04:20 UTC on 9 December 2026, the launch CLI read the [OpenRouter model catalog](https://openrouter.ai/api/v1/models) and checked endpoint metadata. Eleven free model IDs advertised tool support and had a qualifying endpoint. All eleven were outside the checkout's curated routes, and the lookup reported zero errors.

With an empty review history, a one-cycle watch reported 33 pending checks (log triage, search coverage and audit sampling for each model). Restricting it to log triage on `google/gemma-4-26b-a4b-it:free` reported one pending check and `eligible_endpoint`. Both watches used zero worker chat requests, performed zero reviews and left the disposable history absent. This was a live catalog observation. Task accuracy requires an inference trial, and future catalogs can produce different counts.

To repeat, run from a checkout with `SIDEKICK_MEMORY` pointing to a new disposable history path:

```sh
node bin/free-sidekick.mjs discover openrouter
node bin/free-sidekick.mjs probe-watch --cycles 1 --interval-seconds 1 --requests-per-cycle 0 --jsonl
node bin/free-sidekick.mjs probe-watch --cycles 1 --interval-seconds 1 --requests-per-cycle 0 --model google/gemma-4-26b-a4b-it:free --check log --jsonl
```

### When does a catalog refresh change a worker shortlist without adding a model?

Two December 9 Models.dev snapshots held 10,051 and 10,055 listings. Joining by (provider ID, model key) gave seven additions, three removals and 67 retained keys with changed model records. The cost field changed in 58 retained records, the limit field in seven and the last_updated field in only one. A date-only monitor would miss at least 66 record changes.

For an assignment requiring evidence of room for 64,000 input and 65,536 output tokens, six retained Volcengine coding-plan entries newly passed the Minions budget filter. The earlier listing for deepseek-v4-flash gave a context limit of 1,000,000 and output limit of 384,000 but omitted the input limit. The refreshed entry explicitly listed 1,048,576 input, 393,216 output and 1,048,576 context. This establishes a change in the available documentation. Runtime capacity, free access and answer quality require separate evidence.

Given the two raw files as before.json and after.json, compare the same provider with and without the assignment's token budget. The first command reports zero additions and removals for that provider. The second reports six additions to the filtered shortlist and zero removals. Confirm that previousSha256 and sha256 are respectively c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e and 8134896cbe6226b484d0833b5b0de4313fcb1d2eb489368c4fcbd8570faabf89.

```sh
free-sidekick discover leads --provider volcengine-coding-plan --since-catalog before.json after.json
free-sidekick discover leads --provider volcengine-coding-plan --token-budget 64000,65536 --since-catalog before.json after.json
```

### Would splitting the assignment unlock another catalog candidate?

On the earlier pinned 10,051-listing catalog, the same 17 provider/model pairs across seven provider IDs qualified at both 32,768 input plus 4,096 output tokens and one input plus one output token. Holding the other discovery filters fixed, lowering either budget can only add eligible pairs. Equality at both endpoints therefore covers every positive integer budget inside that rectangle. Splitting this assignment solely to expand the shortlist would add no candidate.

| Requested input / output | Fits | Published limit too small | Capacity unknown |
| --- | ---: | ---: | ---: |
| 32,768 / 4,096 | 17 | 11 | 274 |
| 1 / 1 | 17 | 2 | 283 |

Nine listings moved from too small to unknown as the budget decreased. All 283 unresolved listings at the lower endpoint lacked a usable input limit. For a host seeking an additional route, the next useful evidence is the provider's input limit or a new catalog observation. This replay evaluates published capacity only. A qualifying listing still needs an account-access check and a tool probe.

Pass the earlier raw catalog as the first argument and run from the package root. The replay also checks the exact pair identities at 20 budget combinations.

```python
import json, subprocess, sys

def budget_report(inputs, outputs):
    report = json.loads(subprocess.check_output(["node", "bench/survey-provider-leads.mjs",
        "--exclude-deprecated", "--token-budget", f"{inputs},{outputs}", sys.argv[1]]))
    assert report["sha256"] == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
    pairs = {(lead["catalogProviderId"], model)
             for lead in report["leads"] for model in lead["models"]}
    return pairs, report

base, high = budget_report(32768, 4096)
floor, low = budget_report(1, 1)
assert base == floor and len(base) == 17 and len({p for p, _ in base}) == 7
for inputs in (32768, 16384, 8192, 4096, 2048):
    for outputs in (4096, 2048, 1024, 512):
        assert budget_report(inputs, outputs)[0] == base
print(high["capacityCounts"], low["capacityCounts"], low["unknownLimitCounts"])
```

### How large can the input get while keeping a second provider candidate?

Reserve 4,096 tokens for the reply. On the same pinned catalog, an input of **922,000 tokens** fits ten listings across two provider IDs, `gitlab` and `nano-gpt`. One extra input token leaves just one listing, from `nano-gpt`. At 995,905 input tokens even that listing drops out.

| Input tokens | Eligible listings | Distinct provider IDs |
| ---: | ---: | ---: |
| 100,000 | 17 | 7 |
| 192,000 | 16 | 6 |
| 229,376 | 15 | 5 |
| 229,377 | 12 | 2 |
| 922,000 | 10 | 2 |
| 922,001 | 1 | 1 |
| 995,904 | 1 | 1 |
| 995,905 | 0 | 0 |

If a fallback must advertise the **same exact model key**, the ceiling is lower. Among the 17 starting listings, only `kimi-k2.7-code` appears under two provider IDs, `alibaba-token-plan` and `alibaba-token-plan-cn`. Both reach 229,376 input tokens. Separate catalog IDs establish neither independent infrastructure nor account access.

Replay after the preceding budget study. For each listing, the effective input ceiling is the smaller of its input limit and its context window minus the reserved reply. Increasing the input cannot bring an excluded listing into the shortlist. Grouping ceilings by provider avoids counting several models from one provider as fallback providers. The CLI checks both sides of every provider boundary.

```python
from pathlib import Path
from collections import defaultdict
catalog = json.loads(Path(sys.argv[1]).read_bytes())
by_model = defaultdict(list)
provider_max = {}
for provider, key in base:
    limits = catalog[provider]["models"][key]["limit"]
    ceiling = min(limits["input"], limits["context"] - 4096)
    by_model[key].append((ceiling, provider))
    provider_max[provider] = max(provider_max.get(provider, 0), ceiling)
print(sorted(provider_max.items(), key=lambda item: (-item[1], item[0])))
for ceiling in sorted(set(provider_max.values())):
    for size in (ceiling, ceiling + 1):
        pairs, _ = budget_report(size, 4096)
        actual = {provider for provider, _ in pairs}
        assert actual == {p for p, limit in provider_max.items() if limit >= size}
        print(size, len(pairs), len(actual))
shared = {key: sorted(group) for key, group in by_model.items() if len(group) >= 2}
print(shared)
assert shared == {"kimi-k2.7-code": [(229376, "alibaba-token-plan"), (229376, "alibaba-token-plan-cn")]}
```

### Does a second catalog provider identify a second API hostname?

At 922,000 input tokens with 4,096 reserved for the reply, nine eligible model keys belong to GitLab and one to Nano-GPT. Only Nano-GPT publishes an API hostname in this catalog snapshot. Losing either provider ID leaves at least one model key. Losing one hostname could leave **zero or one** in the worst case, depending on where the unlisted endpoint belongs.

| Input tokens | Published distinct API hostnames | Eligible GitLab keys with unknown hostname | Worst single-host outage, possible surviving key counts (min–max) |
| ---: | ---: | ---: | ---: |
| 32,768 | 6 | 11 | 4–5 |
| 229,376 | 4 | 11 | 2–3 |
| 229,377 | 1 | 11 | 0–1 |
| 922,000 | 1 | 9 | 0–1 |

The scenario assumes one API hostname per catalog provider and removes every listing assigned to a failed hostname. GitLab is the only eligible provider without a published hostname at these budgets. Assign its listings in turn to each observed hostname and to one new hostname. For each assignment, remove each hostname in turn and count the distinct surviving model keys. Both endpoints of each reported range occur in this enumeration. Actual services may route through several hosts or share upstream infrastructure. For a task requiring an independently reachable fallback, verify the endpoints and exercise failover before relying on the shortlist.

Replay against the same earlier raw catalog as the preceding study.

```python
import json, subprocess, sys
from collections import defaultdict

def host_outage_range(inputs):
    raw = subprocess.check_output(["node", "bench/survey-provider-leads.mjs",
        "--show-api-host", "--exclude-deprecated", "--token-budget", f"{inputs},4096", sys.argv[1]])
    report = json.loads(raw)
    assert report["sha256"] == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
    known = defaultdict(set)
    unknown = []
    for lead in report["leads"]:
        if lead["apiHostname"] is None:
            unknown.append(lead)
        else:
            known[lead["apiHostname"]].update(lead["models"])
    assert [lead["catalogProviderId"] for lead in unknown] == ["gitlab"]
    results = []
    for location in [*known, None]:
        groups = {host: set(keys) for host, keys in known.items()}
        groups.setdefault(location, set()).update(unknown[0]["models"])
        results.append(min(len(set().union(*(keys for host, keys in groups.items() if host != lost)))
                           for lost in groups))
    return len(known), len(unknown[0]["models"]), min(results), max(results)

for size in (32768, 229376, 229377, 922000):
    print(size, host_outage_range(size))
```

### Can splitting a PDF and screenshot between workers remove a provider dependency?

Suppose a host needs a figure caption checked in a PDF and a value transcribed from a separate screenshot. It can send both inputs to one capable worker or ask two workers for evidence and reconcile their answers. For this catalog comparison, each potential assignment must fit 32,768 input and 4,096 output tokens. Both approaches require advertised tool support, zero base token prices and an eligible nondeprecated listing.

| Assignment | Eligible listings | Provider IDs |
| --- | ---: | ---: |
| PDF alone | 9 | 1 |
| Screenshot alone | 14 | 4 |
| PDF and screenshot together | 9 | 1 |

All nine PDF listings also advertised image input. Splitting the work yields 126 ordered pairs of listings, including 27 with different provider IDs. For example, the PDF could go to GitLab's `duo-chat-gpt-5-4` listing and the screenshot to `kimi-k2.7-code` at `alibaba-token-plan`. Every one of the 27 pairs still uses GitLab for the PDF. Removing any one of the three screenshot-only provider IDs leaves 18 cross-provider pairs. Removing GitLab leaves zero complete assignments. For a host, the screenshot can proceed during that outage while the PDF check stays pending.

Replay against the earlier 10,051-listing catalog. A pair counts a PDF role and an image role in that order. The study tests published metadata. It does not measure document ingestion, answer quality or the cost of reconciling two replies.

```python
import json, subprocess, sys
from collections import Counter

def modality_pairs(*types):
    args = ["node", "bench/survey-provider-leads.mjs", "--exclude-deprecated",
            "--token-budget", "32768,4096"]
    for modality in types:
        args.extend(["--input-modality", modality])
    report = json.loads(subprocess.check_output(args + [sys.argv[1]]))
    assert report["sha256"] == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
    return {(lead["catalogProviderId"], key) for lead in report["leads"] for key in lead["models"]}

pdf = modality_pairs("pdf")
image = modality_pairs("image")
joint = modality_pairs("pdf", "image")
assert joint == pdf & image
split = [(p, i) for p in pdf for i in image]
distinct = [(p, i) for p, i in split if p[0] != i[0]]
for group in (pdf, image, joint):
    print(len(group), sorted(Counter(provider for provider, _ in group).items()))
print(len(split), len(distinct), sorted({p[0] for p, _ in distinct}))
for offline in sorted({p for p, _ in pdf | image}):
    print(offline, sum(p[0] != offline and i[0] != offline for p, i in distinct))
print("example", min(distinct))
```

### Can a host find the same model key elsewhere when one provider omits its price?

In the pinned catalog of 10,051 listings, 188 nondeprecated, tool-capable listings outside the integrated registry lacked an input or output price. They covered 168 exact model keys. For 29 of those listings, another candidate provider advertised the same key and passed the all-prices-zero check. Those matches covered 21 keys across nine providers with missing prices. Requiring a published capacity of 32,768 input and 4,096 output tokens eliminated every match.

AnyAPI illustrates the difference. Of its 28 unpriced tool listings, only `deepseek/deepseek-v4-flash` had a matching key on the strict shortlist. Obscurify listed zero input and output prices for that key. Its listing gave a 1,000,000-token context and a 384,000-token output limit but omitted the input limit. A host could investigate that route for a short tool probe. Its price cannot establish AnyAPI's price, and a shared key alone does not establish equivalent model behavior.

Replay from the package root against the earlier pinned raw catalog. Matching is case-sensitive and uses full catalog keys. The source and alternative providers must differ.

```python
from collections import defaultdict
from pathlib import Path
import json, subprocess, sys

catalog = json.loads(Path(sys.argv[1]).read_bytes())
known = {row["id"] for row in json.loads(Path("providers.json").read_bytes())}
targets = {(p, key) for p, provider in catalog.items() if p not in known
           for key, m in provider["models"].items() if m.get("tool_call") is True
           and m.get("status") != "deprecated"
           and any((m.get("cost") or {}).get(f) is None for f in ("input", "output"))}

def lookup(*options):
    args = ["node", "bench/survey-provider-leads.mjs", "--all-prices-zero",
            "--exclude-deprecated", *options, sys.argv[1]]
    report = json.loads(subprocess.check_output(args))
    assert report["sha256"] == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
    owners = defaultdict(set)
    for lead in report["leads"]:
        for key in lead["models"]:
            owners[key].add(lead["catalogProviderId"])
    return {(p, k): owners[k] - {p} for p, k in targets if owners[k] - {p}}

for matches in (lookup(), lookup("--token-budget", "32768,4096")):
    print(len(targets), len({k for _, k in targets}), len(matches),
          len({k for _, k in matches}), len({p for p, _ in matches}))
    print(sorted((k, sorted(v)) for (p, k), v in matches.items() if p == "anyapi"))
```

### How much work lands on the busiest worker in a provider catalog audit?

A host auditing every model listing can give each provider to one worker so that worker keeps the provider's documentation and account terms together. The pinned catalog has 329 provider IDs and 10,051 listings. Alphabetical round-robin assigns nearly equal numbers of providers, but at eight workers one receives 2,001 listings. Assigning the largest remaining provider to the worker with the fewest listings cuts that maximum to 1,257. Both plans cover every provider once.

| Workers | Busiest worker, alphabetical round-robin | Busiest worker, largest providers assigned first | Lower bound with whole providers |
| ---: | ---: | ---: | ---: |
| 4 | 2,837 | 2,513 | 2,513 |
| 8 | 2,001 | 1,257 | 1,257 |
| 16 | 1,694 | 629 | 629 |
| 32 | 962 | 624 | 624 |

At least one worker must receive the rounded-up average number of listings, and one must receive all 624 listings for `nano-gpt`. The larger of those bounds is attained at every tested worker count, proving the smallest possible peak for this snapshot. At 32 workers, a cap of 623 listings per worker requires splitting at least one provider. Listing count measures the size of the assignment. Prompt length, elapsed review time and token usage depend on the records and the task.

Run with the pinned catalog path in `CATALOG`.

```sh
python - "$CATALOG" <<'PY'
import hashlib, json, sys
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(raw).hexdigest() == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
catalog = json.loads(raw)
weights = {p: len(v["models"]) for p, v in catalog.items()}
total = sum(weights.values())
assert (len(weights), total) == (329, 10051)
for workers in (4, 8, 16, 32):
    alphabetical = sorted(weights)
    cyclic = [sum(weights[p] for p in alphabetical[i::workers]) for i in range(workers)]
    loads = [0] * workers
    groups = [[] for _ in loads]
    for provider in sorted(weights, key=lambda p: (-weights[p], p)):
        owner = min(range(workers), key=lambda i: (loads[i], i))
        groups[owner].append(provider)
        loads[owner] += weights[provider]
    assert sorted(p for group in groups for p in group) == alphabetical
    assert sum(loads) == sum(cyclic) == total
    bound = max(max(weights.values()), (total + workers - 1) // workers)
    print(workers, max(cyclic), max(loads), bound)
PY
```

### Does balancing catalog listings also balance the tokens workers receive?

For a full-record audit, send each provider as a separate compact JSON pair `[providerId, providerRecord]` followed by LF. Counting each body separately with js-tiktoken 1.0.21 and o200k_base gives 2,032,607 input-body tokens across 329 providers. Reassigning whole packets leaves that total unchanged. The assignment affects which worker gets the longest queue.

| Workers | Peak tokens when balancing listings | Peak tokens when balancing tokens | Lower bound on peak tokens |
| ---: | ---: | ---: | ---: |
| 4 | 516,916 | 508,294 | 508,152 |
| 8 | 266,833 | 254,093 | 254,076 |
| 16 | 135,748 | 127,083 | 127,038 |
| 32 | 122,931 | 122,931 | 122,931 |

With eight workers and a cumulative allowance of 255,000 input-body tokens per worker, the listing-based plan exceeds the allowance by 11,833 on its busiest worker. The token-based plan fits every worker, with 907 tokens left on the busiest one. At 32 workers, both plans reach the lower bound because the largest indivisible packet, `nano-gpt`, already takes 122,931 tokens. These allowances cover separate serialized packet bodies over the assignment. A per-request context limit also needs room for instructions, tool definitions and the reply.

Both plans assign the largest remaining packet by the chosen weight to the least-loaded worker by that same weight. Ties use provider ID order and then worker index. Replay with the pinned catalog path in `CATALOG` and js-tiktoken 1.0.21 available to Node.

```sh
node - "$CATALOG" <<'JS'
const fs = require('node:fs');
const crypto = require('node:crypto');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const raw = fs.readFileSync(process.argv[2]);
if (crypto.createHash('sha256').update(raw).digest('hex') !== 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e') throw Error('Catalog differs');
const catalog = JSON.parse(raw);
const rows = Object.keys(catalog).sort().map(id => ({
  id, listings:Object.keys(catalog[id].models).length,
  tokens:enc.encode(JSON.stringify([id,catalog[id]])+'\n', [], []).length
}));
const total = rows.reduce((n,r) => n+r.tokens,0);
const largest = rows.reduce((a,b) => a.tokens >= b.tokens ? a : b);
console.log(rows.length,total,largest.id,largest.tokens);
for (const k of [4,8,16,32]) {
  function peak(weight) {
    const planned = Array(k).fill(0), tokens = Array(k).fill(0);
    for (const row of rows.slice().sort((a,b) => b[weight]-a[weight])) {
      const owner = planned.indexOf(Math.min(...planned));
      planned[owner] += row[weight];
      tokens[owner] += row.tokens;
    }
    if (tokens.reduce((a,b) => a+b,0) !== total) throw Error('Assignment lost tokens');
    return Math.max(...tokens);
  }
  console.log(k,peak('listings'),peak('tokens'),Math.max(largest.tokens,Math.ceil(total/k)));
}
JS
```

### How much catalog text does a worker need to check listed tool support and prices?

A reviewer checking whether a listing advertises tool calling and zero for every published price needs the exact provider ID, model key, tool flag and complete cost object. A coordinator can extract those fields mechanically and leave the verdict to the reviewer. On the pinned snapshot, sending one such JSON body per provider took 381,028 o200k_base tokens, down from 2,032,607 for the full provider records. That removed 1,651,579 tokens (81.3%) from the audit inputs.

Decoding the packets preserved the model key and verdict for all 10,051 listings; 452 met both conditions. This audit includes providers already integrated into Minions and includes deprecated entries. The narrower question does not establish free account access, task quality or capacity. The counts cover serialized input bodies, excluding envelopes, instructions and worker replies.

To generate one worker input from the package, run `node bench/export-provider-price-audit.mjs --expected-catalog-sha256 HEX catalog.json PROVIDER_ID`, replacing HEX with the saved snapshot digest. The command writes one compact JSON line. Missing tool or cost fields occupy null slots. For a review of one listing, add `--model-key KEY`. On this snapshot, the 39-row `siliconflow-cn` packet used 1,442 o200k_base tokens. Adding `--model-key Qwen/Qwen3-8B` returned the same complete pricing row in a 29-token packet, including the provider ID and final LF. An unknown key exits with an error and empty stdout.

Keeping just the two base prices happened to give the same verdicts on this snapshot. The replay includes a synthetic listing with zero base prices and a paid output tier. Dropping the tier makes that listing pass incorrectly. To reuse these packets for a review of price changes, keep the entire cost object.

Run from the package root with js-tiktoken 1.0.21 available to Node and the pinned file path in `CATALOG`.

```sh
node - "$CATALOG" <<'JS'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const enc = require('js-tiktoken').getEncoding('o200k_base');
(async () => {
  const {zeroCost} = await import('./catalog-prices.mjs');
  const raw = fs.readFileSync(process.argv[2]);
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e');
  let full = 0, projected = 0, listings = 0, accepted = 0, excess = 0;
  const body = value => JSON.stringify(value) + '\n';
  const size = text => enc.encode(text, [], []).length;
  for (const [provider, record] of Object.entries(JSON.parse(raw))) {
    const fullText = body([provider,record]);
    full += size(fullText);
    const rows = Object.entries(record.models);
    const packet = body([provider, rows.map(([key,m]) => [key,m.tool_call,m.cost])]);
    projected += size(packet);
    const [id, compactRows] = JSON.parse(packet);
    assert.equal(id,provider);
    const expected = rows.map(([key,m]) => [key,m.tool_call === true && zeroCost(m.cost)]);
    const observed = compactRows.map(([key,tools,cost]) => [key,tools === true && zeroCost(cost)]);
    assert.deepEqual(observed,expected);
    for (const [,tools,cost] of compactRows) {
      listings++;
      if (tools !== true) continue;
      if (zeroCost(cost)) accepted++;
      else if (cost?.input === 0 && cost?.output === 0) excess++;
    }
  }
  const tiered = {input:0,output:0,tiers:[{tier:{type:'context',size:1000},input:0,output:1}]};
  assert.equal(zeroCost(JSON.parse(body(['demo',true,tiered]))[2]),false);
  assert.equal(zeroCost({input:tiered.input,output:tiered.output}),true);
  console.log(listings,accepted,excess,full,projected);
})().catch(e => {console.error(e); process.exitCode=1;});
JS
```

### Can a worker distinguish a paid context tier from missing pricing?

A synthetic review gave Groq's openai/gpt-oss-120b three compact provider packets. It read the capture, returned every model key with the right case and cited the correct line for each. It correctly identified the paid tier in fir and the missing prices in yew. It labeled elm unknown even though the tool flag was true and all three published prices were zero. Its catalog verdict was correct on two of three rows. The worker used two requests, 868 input tokens and 400 output tokens. One trial measures neither a general accuracy rate nor token savings. A host can evaluate the catalog eligibility rule directly before acting on the explanation. [Saved task, packets and answer](bench/receipts/provider-price-tier-verdicts.json)

Replay the saved trial from the package root. Each output row gives the provider, worker verdict, expected verdict and cited line. The check reads the charge fields present in this fixture, including its context tier, and checks each cited line and case-sensitive model key separately from the verdict.

```sh
python - <<'PY'
import json, re
from decimal import Decimal
from pathlib import Path

r = json.loads(Path("bench/receipts/provider-price-tier-verdicts.json").read_text(encoding="utf-8"))
answers = {}
for line in r["answer"].splitlines():
    hit = re.fullmatch(r"(\w+): (charged|eligible|unknown), (\S+)\s+\u2013\s+terminal:(\d+)\s*", line)
    assert hit and hit[1] not in answers
    answers[hit[1]] = (hit[2], hit[3], int(hit[4]))
truth = {}
for number, line in enumerate(r["terminalOutput"].splitlines(), 1):
    provider, [(model, tools, cost)] = json.loads(line, parse_float=Decimal)
    assert tools is True and provider not in truth
    verdict = "unknown"
    if cost is not None:
        prices = []
        for entry in [cost, *cost.get("tiers", [])]:
            assert {"input", "output"} <= entry.keys()
            for field, price in entry.items():
                if field in {"tier", "tiers"}:
                    continue
                assert type(price) in {int, Decimal} and price >= 0
                prices.append(price)
        verdict = "charged" if any(prices) else "eligible"
    truth[provider] = (verdict, model, number)
assert truth.keys() == answers.keys()
assert [v[0] for v in truth.values()] == r["expected"]
correct = 0
for provider, (expected, model, number) in truth.items():
    observed, key, citation = answers[provider]
    assert (key, citation) == (model, number)
    correct += observed == expected
    print(provider, observed, expected, citation)
assert correct == 2 and r["review"] == "incorrect"
attempt, = r["attempts"]
assert (attempt["route"], attempt["model"]) == (r["served"]["provider"], r["served"]["model"])
assert attempt["usageComplete"] and "read_file" in attempt["tools"]
assert (attempt["requests"], attempt["inputTokens"], attempt["outputTokens"]) == (2, 868, 400)
print(correct, len(truth), attempt["inputTokens"] + attempt["outputTokens"])
PY
```

### Which SiliconFlow listings merit a free-worker probe?

On the pinned December 9 catalog, the command below selected three model keys under `siliconflow-cn`: `Qwen/Qwen2.5-7B-Instruct`, `Qwen/Qwen3-8B` and `Qwen/Qwen3.5-4B`. Each advertised tool calling, was not marked deprecated and listed zero for every published price. These observations apply to the China provider ID.

```sh
free-sidekick discover leads --provider siliconflow-cn --all-prices-zero --exclude-deprecated --expected-catalog-sha256 c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e catalog.json
```

As checked December 10, SiliconFlow's China documentation says access to all free models requires identity verification and free-model calls appear at zero cost on the account bill. Its API guide documents function calling. For onboarding, have the user verify eligibility on the provider's site before attempting a tool call with an exact model ID. The documentation describes throughput limits; a tokens-per-minute ceiling alone supplies no monthly entitlement. No authenticated inference or account verification was performed in this study. [SiliconFlow account and rate limits](https://docs.siliconflow.cn/docs/userguide/faqs/rate-limit-and-upgradation) and [function calling](https://docs.siliconflow.cn/docs/userguide/guides/function-calling)

### Does a directory's monthly credit claim apply to a new Hugging Face worker?

On December 10, 2026, the community directory listed $0.10 per month for a free Hugging Face account. Hugging Face's own Inference Providers pricing table listed no included monthly credits for free users and required a credit purchase to use the service on that plan. The $2 monthly allowance applied to PRO subscribers. For a host budgeting a new free account, the documented recurring allowance contributes zero. [Community directory](https://github.com/12britz/awesome-free-models#-free-api-providers) and [Hugging Face pricing](https://huggingface.co/docs/inference-providers/pricing)

The pinned 10,051-listing catalog gives a separate model-level check. Of 106 Hugging Face listings, 95 advertised tool calling and all 95 published readable input and output prices. Zero advertised both prices as zero. The following offline lookup returns these counts under `lookup.counts`. Account entitlements come from the pricing terms. No inference request or billing measurement was needed for this comparison.

```sh
free-sidekick discover leads --provider huggingface --expected-catalog-sha256 c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e catalog.json
```

### Can a worker return a display name when the host needs a model ID?

Suppose a worker reads the provider catalog and sends the host a provider ID plus a human-readable model name. The host wants to reopen exactly the chosen listing. On the 10,051-listing snapshot, the default discovery command shortlisted 362 listings across 64 providers. Every shortlisted catalog key equaled the listing's embedded model ID. Only 48 display names equaled that ID. The other 314 display names did not match any key at their provider.

Looking up the display name in that provider's full model list recovered one exact key for 354 of 362 shortlisted listings. The remaining eight had multiple matches. For example, Cohere's `North Mini Code` appeared under both `north-mini-code-1.0` and `north-mini-code-1-0`. A handoff carrying the provider ID and catalog key lets the host reopen all 362 listings. Whether an endpoint accepts the ID for inference needs a provider check.

Replay from the package root with the pinned catalog path in `CATALOG`. The lookup compares display names exactly, including case and punctuation.

```sh
node --input-type=module - "$CATALOG" <<'JS'
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const path = process.argv[2];
const catalog = JSON.parse(readFileSync(path));
const report = JSON.parse(execFileSync(process.execPath, ['bin/free-sidekick.mjs','discover','leads',path]));
if (report.sha256 !== 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e') throw Error('Catalog snapshot differs');
if (report.registrySha256 !== '1be55356e6306c669c87d7c2b0fdd56e0ec0d3173a3f2154007792efa1fbe38a') throw Error('Registry snapshot differs');
let checked = 0, literal = 0, unique = 0, ambiguous = 0, otherKey = 0;
for (const {catalogProviderId, models:keys} of report.leads) {
  const rows = catalog[catalogProviderId].models;
  for (const key of keys) {
    const {id, name} = rows[key];
    if (id !== key || typeof name !== 'string') throw Error(JSON.stringify([catalogProviderId,key]));
    checked++;
    if (name === key) literal++;
    else if (Object.hasOwn(rows,name)) otherKey++;
    const matches = Object.keys(rows).filter(k => rows[k].name === name);
    if (matches.length === 1) unique++;
    else {
      if (!ambiguous) console.log(JSON.stringify({catalogProviderId,name,matches}));
      ambiguous++;
    }
  }
}
console.log(checked,literal,otherKey,unique,ambiguous);
JS
```

### Can the host reuse a zero-price lookup across providers for the same model key?

A coordinator caching a worker's catalog lookup by model key alone can assign a zero price to a route that lists a positive charge. On the pinned models.dev snapshot below, 3,668 distinct model keys advertised tool calling somewhere. For 101 keys, at least one provider listed zero for every published charge and another listed a positive input or output price. Those keys accounted for 182 all-zero listings and 830 positive-price listings. For example, `amd-tokenlab` listed zero input, output and cache-read prices for `DeepSeek-V4-Flash`. For that exact key, `ebcloud` listed input at 0.143 and output at 0.2857.

Keep the catalog snapshot, provider ID and exact model key together when caching a price check. The 830 counts potential misclassifications if a host copies any observed zero to all providers of that key. It measures catalog records. Account eligibility, free credits and actual charges require separate evidence.

Lowercasing the model key in a cache shared across providers exposes another 144 positive-price listings, bringing the total to 974. For example, `cheapllm` lists zero charges for `deepseek-v4.1-flash-1017`, while `wafer.ai` lists a positive price for `DeepSeek-V4.1-Flash-1017`. To isolate the effect of letter case, we also repeated the lookup within each provider. Lowercasing exposed zero additional positive-price listings in that control. These counts apply to the pinned snapshot.

Run from the package root with the pinned catalog file as the argument to Node.

```sh
node --input-type=module - "$CATALOG" <<'JS'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {zeroCost} from './catalog-prices.mjs';
const bytes = readFileSync(process.argv[2]);
const digest = createHash('sha256').update(bytes).digest('hex');
if (digest !== 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e') throw Error('Catalog snapshot differs');
const catalog = JSON.parse(bytes);
const byKey = new Map();
for (const [provider, {models}] of Object.entries(catalog)) {
  for (const [key, model] of Object.entries(models)) {
    if (model.tool_call !== true) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({provider, cost:model.cost});
  }
}
let mixedKeys = 0, pricedRows = 0, zeroRows = 0;
let example;
for (const key of [...byKey.keys()].sort()) {
  const rows = byKey.get(key);
  const free = rows.filter(row => zeroCost(row.cost));
  const paid = rows.filter(({cost}) => [cost?.input, cost?.output].some(v => Number.isFinite(v) && v > 0));
  if (!free.length || !paid.length) continue;
  mixedKeys++;
  pricedRows += paid.length;
  zeroRows += free.length;
  example ??= {key, zero:free[0], positive:paid[0]};
}

console.log(byKey.size, mixedKeys, zeroRows, pricedRows);
console.log(JSON.stringify(example));

// Count positive listings newly exposed when a coordinator lowercases model keys.
const entries = [...byKey].flatMap(([key, rows]) => rows.map(row => ({...row, key})));
for (const keepProvider of [false, true]) {
  const cacheKey = (row, key) => JSON.stringify([keepProvider ? row.provider : null, key]);
  const zero = entries.filter(row => zeroCost(row.cost));
  const exact = new Set(zero.map(row => cacheKey(row, row.key)));
  const folded = new Set(zero.map(row => cacheKey(row, row.key.toLowerCase())));
  const exposed = entries.filter(row =>
    [row.cost?.input, row.cost?.output].some(v => Number.isFinite(v) && v > 0) &&
    !exact.has(cacheKey(row, row.key)) && folded.has(cacheKey(row, row.key.toLowerCase())));
  console.log({keepProvider, additionalPositiveListings: exposed.length});
}
JS
```

### Does a provider have one worker that meets both the price and input requirements?

A host assigning a screenshot needs one tool-calling listing that both advertises image input and quotes zero base input and output prices. Scanning all 329 provider IDs in the pinned catalog, including integrated providers, shows how many extra providers a host would accept by checking those conditions independently.

| Required input | Providers passing separate checks | Providers with a matching listing | Extra providers |
| --- | ---: | ---: | ---: |
| Image | 61 | 56 | 5 |
| PDF | 32 | 17 | 15 |
| Audio | 30 | 11 | 19 |

For example, `obscurify` had one tool-calling listing with zero base prices, `deepseek/deepseek-v4-flash`. Its one audio-capable tool-calling listing was `google/gemini-3.8-flash`. A host sending a recording for transcription would need to continue its search. These figures use advertised base prices and inputs across all listings, including deprecated models. Account access and successful inference require separate checks.

The replay reads the provider roster from the snapshot and lets the discovery CLI evaluate each provider. A failed lookup contributes to the last column only when both of its separate counts are positive.

```sh
node --input-type=module - "$CATALOG" <<'JS'
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const file = process.argv[2];
const providers = Object.keys(JSON.parse(readFileSync(file, 'utf8')));
assert.equal(providers.length, 329);
const digest = 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e';
for (const [input, matches, extras] of [['image',56,5], ['pdf',17,15], ['audio',11,19]]) {
  const args = ['bin/free-sidekick.mjs', 'discover', 'leads', '--include-integrated', '--summary',
    '--expected-catalog-sha256', digest, '--input-modality', input,
    ...providers.flatMap(id => ['--provider', id]), file];
  const {lookups} = JSON.parse(execFileSync(process.execPath, args, {encoding:'utf8'}));
  const eligible = lookups.filter(row => row.status === 'eligible-listings');
  const extra = lookups.filter(({counts}) =>
    counts?.toolCallingWithZeroTokenPrices > 0 && counts.toolCallingWithRequestedInputs > 0);
  assert.deepEqual([lookups.length, eligible.length, extra.length], [329, matches, extras]);
  console.log(input, eligible.length + extra.length, eligible.length, extra.length);
}
JS
```

### Can one provider's tool-call flag qualify another provider for a handoff?

In the same pinned catalog, 94 of 4,227 exact model keys had listings that explicitly disagreed about tool calling. Across those 94 keys, 383 listings advertised support and 124 reported no support. A coordinator that treats one positive listing as evidence for every provider of that key would mark all 124 as tool-capable. For example, `llmgateway-providers` advertised tools for `moonshot/kimi-k2.5` and `merge-gateway` reported no support for that exact key. For a task that needs a worker to read a file, use the chosen provider's listing and verify that route with a tool call. The replay compares catalog declarations only.

For a screenshot task, even two routes that advertise tool calling can list different input types. Among 9,169 tool-calling listings, 132 of 3,668 exact model keys appeared with both kinds of input declaration. Those keys covered 1,270 listings that included images and 269 whose input lists omitted images. Copying image support by model key would admit all 269 to a screenshot assignment. For example, both providers advertised tools for `Qwen/Qwen3.5-4B`. The `siliconflow-cn` listing accepted text, image and video inputs according to the catalog, while `thinkingmachines` listed only text.

```sh
node --input-type=module - "$CATALOG" <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const bytes = readFileSync(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'), 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e');
const catalog = JSON.parse(bytes);
function compareListings(flag) {
  const groups = new Map();
  for (const {models} of Object.values(catalog)) {
    for (const [key, model] of Object.entries(models)) {
      const value = flag(model);
      if (typeof value !== 'boolean') continue;
      if (!groups.has(key)) groups.set(key, {yes: 0, no: 0});
      groups.get(key)[value ? 'yes' : 'no']++;
    }
  }
  const mixed = [...groups.values()].filter(row => row.yes && row.no);
  return [groups.size, mixed.length, ...['yes', 'no'].map(field =>
    mixed.reduce((sum, row) => sum + row[field], 0))];
}
const tools = compareListings(model => model.tool_call);
const images = compareListings(model => {
  if (model.tool_call === true && Array.isArray(model.modalities?.input))
    return model.modalities.input.includes('image');
});
assert.deepEqual(tools, [4227, 94, 383, 124]);
assert.deepEqual(images, [3668, 132, 1270, 269]);
console.log(...tools);
console.log(...images);
JS
```

### Can a coordinator recover a worker's context limit from its short model name?

Within a single provider, dropping everything before the last slash made 503 of 9,169 tool-calling listings ambiguous in the pinned December 9 catalog. Those listings formed 153 groups with a shared, case-sensitive short name. In 63 groups, at least two listings published different numeric context limits.

For example, `llmgateway-providers` lists a 262,144-token context for `runpod/glm-5.3` and 1,048,576 for `alibaba/glm-5.3`. A worker returning just `glm-5.3` leaves the coordinator unable to tell whether a 300,000-token context requirement fits. Keeping the provider ID and full catalog key lets the coordinator look up the advertised limit. Actual request acceptance also depends on input and output limits.

```sh
node --input-type=module - "$CATALOG" <<'JS'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const bytes = readFileSync(process.argv[2]);
if (createHash('sha256').update(bytes).digest('hex') !== 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e') throw Error('Catalog snapshot differs');
const catalog = JSON.parse(bytes);
let listings = 0, ambiguous = 0, affected = 0, differentContext = 0;
for (const [provider, {models}] of Object.entries(catalog)) {
  const groups = new Map();
  for (const [key, model] of Object.entries(models)) {
    if (model.tool_call !== true) continue;
    listings++;
    const short = key.split('/').at(-1);
    if (!groups.has(short)) groups.set(short, []);
    groups.get(short).push({key, context: model.limit?.context});
  }
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    ambiguous++;
    affected += rows.length;
    const known = rows.filter(row => Number.isSafeInteger(row.context) && row.context >= 0);
    if (new Set(known.map(row => row.context)).size > 1) {
      if (provider === 'llmgateway-providers' && known.some(row => row.key === 'runpod/glm-5.3')) console.log(provider, known.filter(row => ['runpod/glm-5.3','alibaba/glm-5.3'].includes(row.key)));
      differentContext++;
    }
  }
}
console.log({listings, ambiguous, affected, differentContext});
JS
```

### Can a coordinator use a model's update date to decide when to refresh its token limits?

Across two models.dev snapshots with 10,051 and 10,056 listings, 9,166 exact provider/model pairs advertised tool calling in both. Seven changed at least one advertised input, output or combined context limit. All seven retained the same published `last_updated` date. A host that refreshed cached limits only when that field changed would have missed every revision in this comparison.

Six changes came from `volcengine-coding-plan`, where a previously absent input limit became explicit. For `glm-5.3-flash`, an exact lookup with `--token-budget 32768,4096` went from unknown capacity to a shortlist addition. The reported input limit became 1,048,576, context rose from 1,000,000 to 1,048,576 and output stayed at 131,072. The seventh change was Hugging Face's `thinkingmachines/Inkling`, whose context and output limits both doubled from 524,288. These are changes in published metadata. The replay makes no inference calls.

Run with the two saved catalog files in chronological order.

```sh
node --input-type=module - "$PREVIOUS_CATALOG" "$CURRENT_CATALOG" <<'JS'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const read = (path, expected) => {
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('Catalog digest differs');
  return JSON.parse(bytes);
};
const old = read(process.argv[2], 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e');
const current = read(process.argv[3], '7fc6018ee7e22fd6299a82f33446ea00f022f9bfe08002b5a362534f13d17036');
let shared = 0, changed = 0, sameDate = 0;
const fields = ['input','output','context'];
for (const [provider, record] of Object.entries(current)) {
  for (const [key, model] of Object.entries(record.models)) {
    const before = old[provider]?.models[key];
    if (before?.tool_call !== true || model.tool_call !== true) continue;
    shared++;
    const delta = fields.filter(field => (before.limit?.[field] ?? null) !== (model.limit?.[field] ?? null));
    if (!delta.length) continue;
    console.log(provider, key, before.limit, model.limit, before.last_updated, model.last_updated);
    changed++;
    if (before.last_updated === model.last_updated && model.last_updated) sameDate++;
  }
}
console.log({shared, changed, sameDate});
JS
```

### Which model additions does a provider-discovery watch actually report?

The two pinned catalogs above grew from 10,051 to 10,056 provider/model listings. Comparing exact pairs shows eight additions and three removals. All eleven advertised tool calling. Each removed listing published positive input and output prices, so the strict zero-price shortlist lost no entries.

Five additions published positive prices. Three published zero for every listed charge. Running `discover leads --all-prices-zero --exclude-deprecated --since-catalog` reported two additions, both for `kimi-k3.1-pro`, under `alibaba-token-plan` and `alibaba-token-plan-cn`. The third was `opencode/flint-v1.1-free`. The provider registry already contained OpenCode, so this new listing was outside the provider-discovery watch. Repeating the same comparison with `--include-integrated --provider opencode` reports that listing as an addition with `integratedProvider: true`. The two reported leads still require account eligibility and a tool-backed probe.

A coordinator estimating the base price of a repeated workload also needs to refresh existing listings. For a hypothetical batch totaling one million uncached input tokens and 100,000 output tokens, 8,954 exact provider/model pairs advertised tools and numeric base rates in both snapshots. The base estimate rose for 22 pairs and fell for 33. At a ceiling of 1.00 in the catalog's per-million pricing units, two pairs moved above the ceiling and three moved within it. For example, the estimate for `deepinfra/tencent/Hy4` rose from 0.921485 to 1.0841. This scenario uses aggregate token counts across requests and omits tiers, discounts, and other charges. It measures the effect of stale catalog rates on a budget decision. No bill or provider request is involved.

Reproduce the raw changes with the same catalog files, then compare them with the filtered CLI output. The CLI counts use provider registry SHA-256 `1be55356e6306c669c87d7c2b0fdd56e0ec0d3173a3f2154007792efa1fbe38a`.

```sh
python - "$PREVIOUS_CATALOG" "$CURRENT_CATALOG" <<'PY'
import json,sys,hashlib
from pathlib import Path
from decimal import Decimal
def inventory(path, digest):
    raw = Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == digest
    return {(provider, key): model for provider, entry in json.loads(raw, parse_float=Decimal).items()
            for key, model in entry['models'].items()}
old = inventory(sys.argv[1], 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e')
new = inventory(sys.argv[2], '7fc6018ee7e22fd6299a82f33446ea00f022f9bfe08002b5a362534f13d17036')
def estimate(model):
    rates = model.get('cost') or {}
    if model.get('tool_call') is True and all(type(rates.get(k)) in (int, Decimal) for k in ('input', 'output')):
        return rates['input'] + Decimal('0.1') * rates['output']

quotes = {}
for key in old.keys() & new.keys():
    before, after = estimate(old[key]), estimate(new[key])
    if before is not None and after is not None:
        quotes[key] = before, after
pairs = quotes.values()
counts = (len(pairs), sum(a < b for a,b in pairs), sum(a > b for a,b in pairs),
          sum(a <= 1 < b for a,b in pairs), sum(b <= 1 < a for a,b in pairs))
assert counts == (8954, 22, 33, 2, 3)
assert quotes['deepinfra', 'tencent/Hy4'] == (Decimal('0.921485'), Decimal('1.0841'))
print('Comparable, increased, decreased, over ceiling, within ceiling:', *counts)
for action, source, other in [('added', new, old), ('removed', old, new)]:
    for pair in sorted(source.keys() - other.keys()):
        model = source[pair]
        print(action, *pair, model.get('tool_call'), model.get('cost'))
PY
node bin/free-sidekick.mjs discover leads --all-prices-zero --exclude-deprecated --since-catalog "$PREVIOUS_CATALOG" "$CURRENT_CATALOG"
```

### Can a worker explain why a model left a strict-price shortlist?

In one synthetic six-row trial, the host supplied before-and-after catalog evidence for three models. Larch gained a paid context tier, Elm lost tool support, and Ash dropped its last nonzero cache charge. Groq's `openai/gpt-oss-120b` correctly explained all six eligibility decisions. All six returned excerpts matched the source text and line numbers. The answer used numbered source markers where the task explicitly requested `terminal:N`, so the format check failed and the recorded overall grade was incorrect.

The worker used `read_file` and made two requests, reporting 924 input and 782 output tokens. The host can compute eligibility locally and use a worker to explain a change when a reviewer needs supporting lines. This trial measured neither host usage nor a direct-read baseline. [Task, answer, evidence and usage](bench/receipts/catalog-tier-worker-review.json)

A follow-up to the same model asked for six lines in source order with literal citations and plain ASCII. It preserved all six decisions and used the correct `terminal:1` through `terminal:6` citations. Two nonbreaking hyphens (U+2011) violated the added ASCII requirement. The citation repair succeeded and the full follow-up format check failed. The follow-up used two requests and 1,682 input plus 503 output tokens, bringing the two-turn worker total to 3,891. ASCII was an additional test condition on the follow-up.

Replay from the package root with Python 3. The check derives eligibility from the six captured rows, checks each cited line and tallies reported worker usage. The answer patterns apply to the two saved formats.

```python
import json, re
from decimal import Decimal
from pathlib import Path

receipt = json.loads(Path("bench/receipts/catalog-tier-worker-review.json").read_bytes())
follow = receipt["followUp"]
source = receipt["terminalOutput"].splitlines()
assert len(source) == 6
assert receipt["sourceLines"] == [
    {"file": "<terminal>", "line": n, "text": row} for n, row in enumerate(source, 1)]

# These two patterns describe the saved answers for this fixture.
model = None
first = []
for row in receipt["answer"].replace("\u202f", " ").splitlines():
    heading = re.fullmatch(r"\*\*Model (\w+)\*\*\s*", row)
    if heading:
        model = heading[1]
    elif row.strip():
        match = re.fullmatch(r"- \*\*([AB]) (qualifies|does not qualify)\*\*.*\u30101:(\d+)\u3011\.\s*", row)
        assert match, row
        first.append((model, match[1], match[2] == "qualifies", int(match[3])))

second = []
for row in follow["answer"].splitlines():
    match = re.fullmatch(r"(\w+) ([AB]) (eligible|ineligible) .+ terminal:(\d+)\s*", row)
    assert match, row
    second.append((match[1], match[2], match[3] == "eligible", int(match[4])))
truth = []
for n, row in enumerate(source, 1):
    snapshot, *fields = row.split()
    values = dict(field.split("=", 1) for field in fields)
    name = values.pop("model")
    tools = values.pop("tools")
    eligible = tools == "true" and all(Decimal(v) == 0 for v in values.values())
    truth.append((name, snapshot, eligible, n))
assert first == second == truth
assert "terminal:" not in receipt["answer"]
assert [ord(c) for c in follow["answer"] if not c.isascii()] == [0x2011, 0x2011]
totals = []
for turn in (receipt, follow):
    assert all(a["usageComplete"] is True for a in turn["attempts"])
    totals.append(sum(a["inputTokens"] + a["outputTokens"] for a in turn["attempts"]))
assert totals == [1706, 2185]
print(len(truth), len(second), totals, sum(totals))
```

### Can the host repair the citation display without asking the worker again?

For the first catalog-review answer, the original task asked for literal `terminal:N` citations. Each answer row already had the correct decision, a numbered marker for the only source and an exact excerpt from that source. After verifying those facts against the capture, the host can replace each verified marker in a display copy. The six substitutions preserve the surrounding prose and require zero additional inference calls. The recorded follow-up used 2,185 worker tokens and also attempted a new six-line ASCII format. The local replay addresses only the original citation requirement.

Keep the original answer and grade in the receipt. A display correction is appropriate after checking that the cited line supports the claim. If the source mapping is ambiguous, the excerpt is wrong or the decision needs correction, the host still has evidence work to do. Replay after the preceding block on Python 3.10 or newer.

```python
# first and truth were computed independently in the preceding replay.
assert first == truth
display = receipt["answer"]
rows = display.splitlines(keepends=True)
positions = [i for i, row in enumerate(rows) if row.startswith("- ")]
assert len(positions) == len(truth)
for index, (_, _, _, number) in zip(positions, truth, strict=True):
    original = rows[index]
    marker = f"\u30101:{number}\u3011"
    assert original.count(marker) == 1
    assert re.findall(r"\u3010[^\u3011]*\u3011", original) == [marker]
    excerpt = receipt["sourceLines"][number - 1]
    assert excerpt == {"file":"<terminal>", "line":number, "text":source[number - 1]}
    rows[index] = original.replace(marker, f"terminal:{number}")
display = "".join(rows)
assert re.findall(r"terminal:(\d+)", display) == [str(n) for *_, n in truth]
assert "\u3010" not in display and "\u3011" not in display
print("verified display citations", len(positions))
```

### Which packaged answers can have their saved terminal excerpts checked directly?

For a reviewer reopening a saved answer, the simplest case has the answer, terminal capture and excerpts in the same object. At revision `fc584fc6`, the npm manifest explicitly listed 18 JSON files under `bench/receipts/`. Recursively walking their objects found 23 string-valued answers. Thirteen had a sibling terminal capture. Four of those also had a nonempty sibling excerpt list.

| Receipt with both capture and excerpts | Terminal excerpts | Exact line matches |
| --- | ---: | ---: |
| airport-percentile-threshold.json | 6 | 6 |
| partial-release-audit.json | 4 | 4 |
| catalog-tier-worker-review.json | 6 | 6 |
| airport-missing-worker-review.json | 3 | 3 |

All 19 quoted lines matched the text at the recorded position. That establishes line identity. A reviewer must still check whether each answer's claim follows from those lines. Nine further answers had a capture without saved excerpts in the same object. Ten lacked a capture in the same object. Report these separately when estimating replay coverage: a follow-up can share an earlier capture, and a receipt can store source data under a different field. Such cases require an explicit source mapping or a receipt-specific replay.

At revision `3c96f979`, the pricing trial brought the total to 19 files, 24 answers and 14 sibling captures. Four answers still had saved excerpts, with the same 19 exact matches. Ten answers now had a capture without excerpts, including the pricing trial, whose three printed citations can be checked separately against its capture. Ten answers still lacked a sibling capture.

Replay from the package root. The denominator includes only explicitly packaged JSON paths under `bench/receipts/` and objects with a string `answer`. The scan keeps each object's own capture and accepts only exact terminal line text after normalizing capture line endings.

```python
import json
from pathlib import Path
from collections import Counter
files=[Path(p) for p in json.loads(Path("package.json").read_bytes())["files"] if p.startswith("bench/receipts/") and p.endswith(".json")]
def objects(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from objects(child)
    elif isinstance(value, list):
        for child in value:
            yield from objects(child)
def capture_lines(text):
    lines=text.replace("\r\n","\n").replace("\r","\n").split("\n")
    if lines[-1] == "":
        lines.pop()
    return lines

assert capture_lines("") == []
assert capture_lines("one\r\n\r\n") == ["one",""]
stats=Counter()
for path in files:
    for node in objects(json.loads(path.read_bytes())):
        if not isinstance(node.get("answer"),str): continue
        stats["answers"]+=1
        capture=node.get("terminalOutput")
        quotes=node.get("sourceLines")
        if isinstance(capture,str): stats["capture"]+=1
        if not isinstance(quotes,list) or not quotes: continue
        stats["with excerpts"]+=1
        if not isinstance(capture,str): continue
        stats["both"]+=1
        lines=capture_lines(capture)
        for quote in quotes:
            if quote["file"] != "<terminal>":
                stats["nonterminal"] += 1
                continue
            n=quote["line"]
            if 1<=n<=len(lines) and lines[n-1]==quote["text"]:
                stats["exact"]+=1
            else:
                stats["other"] += 1
                print("mismatched excerpt", path.name, n)
print(len(files), stats)
```

### How many distinct model names are in a free-provider shortlist?

A December 9 Models.dev scan contained 10,055 model listings under 329 provider IDs. After excluding Minions' 12 registry IDs and explicitly deprecated models, 304 listings across 63 providers advertised tool calling and numeric zero input and output prices. Inspection found no other nonzero numeric price in those 304 cost objects, including nested price tiers. Access requirements still depend on the provider's plan.

The 304 listings used **232 distinct catalog model keys**. Of these, 48 appeared at more than one provider. For example, five providers listed `glm-5.4`, including coding plans. Six of the 63 providers had no API hostname in their catalog entry. The other 57 named 54 distinct hosts, including three providers on the loopback address 127.0.0.1. Count a provider and model as a pair when assigning a verification task. A shared name alone establishes neither identical service nor independent free quota.

Run the replay from the package root with the [saved provider lookup](bench/receipts/models-dev-shortlist-2026-12-09.json). Its `sha256` identifies the original catalog bytes. To compare against a later catalog, run `free-sidekick discover leads --exclude-deprecated --show-api-host --save-catalog catalog.json` and keep the new report separately.

```python
import json
from collections import Counter
from pathlib import Path

report = json.loads(Path("bench/receipts/models-dev-shortlist-2026-12-09.json").read_text(encoding="utf-8"))
assert report["sha256"] == "8134896cbe6226b484d0833b5b0de4313fcb1d2eb489368c4fcbd8570faabf89"
leads = report["leads"]
names = Counter(key for lead in leads for key in lead["models"])
hosts = Counter(lead["apiHostname"] for lead in leads)
assert (len(leads), sum(names.values()), len(names)) == (63, 304, 232)
assert sum(n > 1 for n in names.values()) == 48
assert names["glm-5.4"] == 5
assert hosts.pop(None) == 6 and len(hosts) == 54
assert hosts["127.0.0.1"] == 3
```

### Which three provider catalogs cover the most distinct model names?

Sorting the 63 candidate providers by listing count and taking the first three covered **43 distinct model keys**. The first two already covered all 43. The third, `alibaba-token-plan-cn`, repeated the 19 keys listed by `alibaba-token-plan`. Picking either `kilo` or `scnet-token-plan` for the third slot raised coverage to **62**. Exhaustive comparison of all 39,711 triples confirmed 62 was the maximum.

The same choice also preserved more coverage when a provider was dropped. With the three largest catalogs, losing `gitlab` left just 19 keys. Five triples tied at 62 keys. Each retained at least 38 after any one loss. Seven triples attained that 38-key maximum for worst-case coverage. Ties in the largest-catalog rule use ascending provider ID. These are research candidates from the pinned snapshot. Account access, prices under the user's plan, and tool-call success need separate verification.

Append to the preceding provider-shortlist replay.

```python
from itertools import combinations

models = {p["catalogProviderId"]: set(p["models"]) for p in report["leads"]}
largest = sorted(models, key=lambda p: (-len(models[p]), p))

def coverage(providers):
    return len(set().union(*(models[p] for p in providers)))

def after_one_loss(triple):
    return min(coverage(pair) for pair in combinations(triple, 2))

triples = list(combinations(sorted(models), 3))
breadth = max(triples, key=coverage)
resilient = max(triples, key=lambda t: (after_one_loss(t), coverage(t)))
assert len(triples) == 39711
assert (coverage(largest[:3]), after_one_loss(largest[:3])) == (43, 19)
assert (coverage(breadth), after_one_loss(breadth)) == (62, 38)
assert after_one_loss(resilient) == 38
scores = [(coverage(t), after_one_loss(t)) for t in triples]
assert sum(b == 62 for b, r in scores) == scores.count((62, 38)) == 5
assert sum(r == 38 for b, r in scores) == 7
print(breadth, resilient)
```

### Which providers have the most tool-capable listings awaiting price research?

Of 10,055 model listings in the December 9 catalog, 428 omitted the input price, output price, or both. Of those, 212 advertised tool calling. Removing the 12 provider IDs in the Minions registry and explicitly deprecated listings left **188 provider/model pairs across 28 providers** for a pricing review.

With time to investigate five providers, sorting by the number of such pairs puts AnyAPI (27), Poe (19), SteadyRouter (19), The Grid AI (17), and Model Oracle AI (14) first. Those five account for 96 of the 188 listings. AnyAPI's individual lookup diagnostic counts 28 tool-capable listings with unpublished pricing before optional filters. One of the 28 is marked deprecated, which explains its queue count of 27. The ranking assumes equal investigation effort per provider and counts listings that a review could address. A provider may publish different terms for each model.

Run this replay from the checkout root with the pinned raw Models.dev snapshot saved as `catalog.json`. The compact shortlist receipt contains only models with published zero input and output prices, so this audit needs the original catalog.

```python
import hashlib, json
from collections import Counter
from pathlib import Path
raw = Path("catalog.json").read_bytes()
assert hashlib.sha256(raw).hexdigest() == "8134896cbe6226b484d0833b5b0de4313fcb1d2eb489368c4fcbd8570faabf89"
catalog = json.loads(raw)
known = {p["id"] for p in json.loads(Path("providers.json").read_text(encoding="utf8"))}
queue = Counter()
missing = tools = 0
for provider, entry in catalog.items():
    for model in entry["models"].values():
        cost = model.get("cost") or {}
        if cost.get("input") is not None and cost.get("output") is not None:
            continue
        missing += 1
        if model.get("tool_call") is True:
            tools += 1
            if provider not in known and model.get("status") != "deprecated":
                queue[provider] += 1
order = sorted(queue, key=lambda p: (-queue[p], p))
print(missing, tools, len(order), sum(queue.values()))
print([(p, queue[p]) for p in order[:5]])
assert (missing, tools, len(order), sum(queue.values())) == (428, 212, 28, 188)
assert sum(queue[p] for p in order[:5]) == 96
```

### Is a zero output price enough to shortlist a tool model?

Across all 10,055 listings in the December 9 Models.dev snapshot, 9,173 advertised tool calling. Of those, 454 listed zero input and output prices, 8,504 listed positive prices for both, and 212 lacked at least one price. Three more listed a zero output price alongside a positive input price: `azure/model-router`, `azure-cognitive-services/model-router`, and `nano-gpt/scaledown/toolcall` (provider ID followed by model key). A worker filtering on output price alone would return 457 candidates, including those three. These counts precede provider-registry, deprecation and account eligibility checks.

Run the following with the raw catalog saved as `catalog.json` in the current directory.

```python
from collections import Counter
from hashlib import sha256
from pathlib import Path
import json

raw = Path("catalog.json").read_bytes()
assert sha256(raw).hexdigest() == "8134896cbe6226b484d0833b5b0de4313fcb1d2eb489368c4fcbd8570faabf89"
counts = Counter()
output_only = []
for provider, entry in json.loads(raw).items():
    for key, model in entry["models"].items():
        if model.get("tool_call") is not True:
            continue
        cost = model.get("cost") or {}
        prices = [cost.get(field) for field in ("input", "output")]
        if prices[1] == 0:
            output_only.append((provider, key))
        if None in prices:
            counts["missing"] += 1
        else:
            assert all(type(price) in (int, float) and price >= 0 for price in prices)
            counts[tuple(price == 0 for price in prices)] += 1
assert counts == {(True, True): 454, (False, False): 8504, (False, True): 3, "missing": 212}
assert len(output_only) == 457
```

### Can a worker repair a research citation without changing its answer?

A live trial on December 9, 2026 used paper `1802.03052` from the QASPER test v0.3 archive (SHA-256 `72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72`). Question `7d34cdd9cb1c988e218ce0fd59ba6a3b5de2024a` asks how many tables are in the tablestore. Annotation `8604bcc30a9b73a3263733f4583b6acce9849124` gives 62. The host supplied three paper paragraphs in order, S1P1, S7P2 and S14P1, one per terminal row, with the expected answer held back. This tests attribution with the evidence already present.

Groq's `openai/gpt-oss-120b` read the capture and correctly returned 62 and S7P2. It rendered the line number as a formatted label and inserted Markdown emphasis into the quote. The host rejected that turn under the requested literal citation and exact-quote criteria. A follow-up on the same delegation asked for a raw JSON object with four fields and a contiguous quote. The reply parsed, its answer matched the annotation, its passage ID matched the supplied row, and its quote occurred verbatim on line 2:

```json
{"answer":"62","passageId":"S7P2","citation":"terminal:2","quote":"Our tablestore includes 62 such tables"}
```

Each turn made two requests and used `read_file`. The first recorded 1,172 input and 280 output tokens. The repair added 1,511 input and 225 output tokens, bringing the worker total to 3,188. This was one two-turn trial with no alternative prompt or host-token baseline.

Two fresh delegations then tested putting the format in the first prompt, on the same Groq model with the same three rows in the same order. With field names and citation syntax specified, the first reply parsed as JSON and reported the correct number, terminal row and exact quote. Its `passageId` was the number `2`; the label at the start of that row was `S7P2`. The host rejected this reply. It took two requests and 1,595 worker tokens (1,229 input, 366 output).

A second prompt explicitly required four strings and instructed the worker to copy the passage label. That attempt ended in HTTP 400 without a final answer. The attempt reported partial usage (265 input, 46 output, `usageComplete: false`), so its total is unknown. Across these trials a JSON parser alone would accept a wrong identifier. A host can catch it locally by comparing the returned passage ID with the label on the cited row. These two fresh runs yielded no fully verified first-turn answer.

A third prompt requested an answer, one integer row and a verbatim quote, leaving the passage ID lookup to the host. On the same three-row packet, Groq rejected the request after the tool call (236 input and 45 output tokens reported, incomplete usage). A fresh NVIDIA delegation to `nvidia/nemotron-3-ultra-550b-a55b` read the capture and returned `{"answer":"62","row":2,"quote":"Our tablestore includes 62 such tables"}`. The host parsed the object, recovered S7P2 from row 2 of the original packet, and matched the quote against that paragraph and the answer against the annotation. The successful NVIDIA turn recorded 1,700 input and 164 output tokens. The change of model and the incomplete Groq attempt preclude a same-model token comparison.

### Can an evidence preview identify the paper after a handoff?

In the same QASPER archive, 416 papers contained 19,817 nonblank body paragraphs. Of 5,744 nonblank evidence entries across annotations, 4,855 matched a whole paragraph in their assigned paper exactly. The other 889 had no exact body match anywhere. Entries count each appearance in an annotation, so repeated evidence contributes more than once.

Suppose the coordinator loses the paper ID and retains just a fixed-width preview of the evidence. Using the first 16 Unicode characters as the lookup key, **1,227 of the 4,855** matched previews in multiple papers. At 32 characters that fell to 82. At 64 characters, 128 characters and full text, two entries still collided. Both cited the literal layout marker `[leftmargin=*]`, at S8P2 in paper `1901.09501` and S9P3 in `1905.10039`. Even the entire cited text gave no basis for choosing a paper. A coordinator retaining the paper and row assignment can locate the intended paragraph, then separately assess whether the text supports the answer.

Replay from the v0.3 archive used above. Keys use exact characters and retain whitespace. Short paragraphs contribute their whole text. This counts equality of preview keys across papers.

```python
import hashlib
import json
import tarfile
from collections import defaultdict
from pathlib import Path

archive = Path("minions-qasper-test-v03.tgz")
assert hashlib.sha256(archive.read_bytes()).hexdigest() == "72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72"
with tarfile.open(archive) as bundle:
    member, = [name for name in bundle.getnames() if name.endswith(".json")]
    papers = json.load(bundle.extractfile(member))

owners = defaultdict(set)
for paper, item in papers.items():
    for section in item["full_text"]:
        for paragraph in section["paragraphs"]:
            if paragraph.strip():
                owners[paragraph].add(paper)
matched = [text for paper, item in papers.items() for q in item["qas"]
           for annotation in q["answers"] for text in annotation["answer"]["evidence"]
           if text.strip() and paper in owners.get(text, ())]
assert len(matched) == 4855
for width in (16, 32, 64, 128, None):
    preview_owners = defaultdict(set)
    for text, ids in owners.items():
        preview_owners[text[:width]].update(ids)
    print(width, sum(len(preview_owners[text[:width]]) > 1 for text in matched))
```

### Where should a worker look when an evidence entry misses the paper body?

Of the 889 entries with no exact body match above, **459** begin with the archive's `FLOAT SELECTED: ` marker. Removing that prefix located exactly one figure or table caption in the assigned paper in every case. Another **222** matched a unique section heading. Trimming leading and trailing whitespace from both sides located **176** more at unique body paragraphs. That leaves **32 unresolved** under these rules. For example, paper `1911.10742` has both a marked caption pointing to `3-Table1-1.png` and a heading citation pointing to section 6. A caption can locate a table for a worker to inspect; answering a question about cell values may still require reading the image.

Continue the preceding replay. Restrict each lookup to the assigned paper and check the number of matching locations before accepting it. Keep the original text and record when a match required trimming.

```python
from collections import Counter

locations = Counter()
for paper, item in papers.items():
    body = [p for section in item["full_text"] for p in section["paragraphs"]]
    headings = [section["section_name"] for section in item["full_text"]]
    captions = [figure["caption"] for figure in item["figures_and_tables"]]
    for q in item["qas"]:
        for annotation in q["answers"]:
            for text in annotation["answer"]["evidence"]:
                if not text.strip() or text in owners:
                    continue
                if text.startswith("FLOAT SELECTED: "):
                    kind, hits = "caption", captions.count(text.removeprefix("FLOAT SELECTED: "))
                elif text in headings:
                    kind, hits = "heading", headings.count(text)
                else:
                    kind = "trimmed body"
                    hits = sum(p.strip() == text.strip() for p in body)
                locations[kind, hits] += 1
assert locations == {("caption", 1): 459, ("heading", 1): 222,
                     ("trimmed body", 1): 176, ("trimmed body", 0): 32}
```

For the remaining 32 entries, replace each run of whitespace with one space and trim the ends on both sides. All 32 then locate exactly one paragraph in their assigned paper. The archive-wide check below also compares distinct original paragraph strings within each paper. None collapse onto the same normalized string in this snapshot. Paragraphs that were already identical can still occur at different positions. Keep the retrieved original paragraph for quoting; the normalized key only locates it.

```python
recovered = 0
for item in papers.values():
    paragraphs = [p for section in item["full_text"] for p in section["paragraphs"] if p.strip()]
    original_by_key = defaultdict(set)
    for p in paragraphs:
        original_by_key[" ".join(p.split())].add(p)
    assert all(len(originals) == 1 for originals in original_by_key.values())
    positions = Counter(" ".join(p.split()) for p in paragraphs)
    trimmed = {p.strip() for p in paragraphs}
    headings = {section["section_name"] for section in item["full_text"]}
    captions = {"FLOAT SELECTED: " + f["caption"] for f in item["figures_and_tables"]}
    for q in item["qas"]:
        for annotation in q["answers"]:
            for text in annotation["answer"]["evidence"]:
                if not text.strip() or text.strip() in trimmed or text in headings or text in captions:
                    continue
                assert positions[" ".join(text.split())] == 1
                recovered += 1
assert recovered == 32
```

### How many figure fetches can research workers share?

The 459 marked figure and table evidence entries above refer to **289 distinct (paper ID, filename) pairs** across 188 papers. With one fetch per question and figure, the workload falls to 322 fetches. A coordinator caching across questions can avoid another 33, for 170 fewer fetches than one per evidence entry. For example, four questions about paper `2004.02334` cite `6-Table2-1.png` nine times altogether. Workers can reuse the image while answering each question separately.

Using the filename alone would produce only 103 cache keys. Of these names, 48 occur in multiple papers, and every one has at least two different captions. For example, `4-Table2-1.png` identifies tables in 15 papers. Scope the cache to the archive revision and use the paper ID with the filename. This counts potential fetches from the annotations. The test archive supplies image references; image bytes, latency and token usage were unmeasured.

Continue the pinned QASPER replay:

```python
from collections import Counter, defaultdict

requests = Counter()
per_question = set()
captions_by_name = defaultdict(set)
for paper, item in papers.items():
    files = defaultdict(list)
    for figure in item["figures_and_tables"]:
        files[figure["caption"]].append(figure["file"])
    for q in item["qas"]:
        for annotation in q["answers"]:
            for text in annotation["answer"]["evidence"]:
                if text.startswith("FLOAT SELECTED: "):
                    caption = text.removeprefix("FLOAT SELECTED: ")
                    filename, = files[caption]
                    requests[paper, filename] += 1
                    per_question.add((paper, q["question_id"], filename))
                    captions_by_name[filename].add(caption)

assert (sum(requests.values()), len(per_question), len(requests)) == (459, 322, 289)
papers_per_name = Counter(filename for paper, filename in requests)
assert len(papers_per_name) == 103
reused_names = {name for name, count in papers_per_name.items() if count > 1}
assert len(reused_names) == 48
assert all(len(captions_by_name[name]) > 1 for name in reused_names)
```

### When does a question need more than three images?

Minions accepts up to three image paths per delegation. In the pinned QASPER archive, 253 questions had at least one annotated figure or table. Taking the union of cited images for each question gives 201 questions with one image, 40 with two, eight with three, three with four and one with five. Thus 249 fit in one delegation by image count. Covering every cited image takes at least **257 delegations** if each delegation handles one question and carries up to three images. This is an attachment count; a comparison spanning two batches may also need a synthesis step.

Keeping only the first three distinct filenames in annotation order drops five question-image pairs and leaves four annotations without their full cited image set. For example, question `2b021e1486343d503bab26c2282f56cfdab67248` in paper `1802.09233` cites tables 3 through 6. Keeping the first three drops `7-Table6-1.png`. Assign the remaining image explicitly and keep its paper and question IDs when collecting results. These are counts over archived annotations; the labels supply the image roster before dispatch.

For asynchronous workers, add `--number-batches` to include one-based `batchNumber` and `batchCount` for each paper/question pair. Keep the assignment roster and ask workers to echo those identifiers. If batch 2 of 2 arrives first, batch 1 is still outstanding. A duplicate reply for batch 2 cannot complete the question. The saved roster also identifies questions for which every reply is missing.

Run `python bench/plan-qasper-figure-batches.py minions-qasper-test-v03.tgz` to export the 257 batches as JSON. Each batch contains the paper ID, question ID, question text and one to three paper-local filenames. The host supplies the image assets separately.

Continue the preceding replay:

```python
widths = Counter()
dropped = incomplete = 0
for item in papers.values():
    files = {figure["caption"]: figure["file"] for figure in item["figures_and_tables"]}
    for q in item["qas"]:
        citations = [[files[text.removeprefix("FLOAT SELECTED: ")]
                      for text in annotation["answer"]["evidence"] if text.startswith("FLOAT SELECTED: ")]
                     for annotation in q["answers"]]
        roster = list(dict.fromkeys(name for group in citations for name in group))
        if roster:
            widths[len(roster)] += 1
            dropped += len(roster[3:])
            kept = set(roster[:3])
            incomplete += sum(any(name not in kept for name in group) for group in citations)
assert widths == {1: 201, 2: 40, 3: 8, 4: 3, 5: 1}
assert (dropped, incomplete) == (5, 4)
assert sum(((n + 2) // 3) * count for n, count in widths.items()) == 257
```

### Which figures should a worker prefetch for its assigned papers?

Use `--include-image-roster` with the Qasper figure planner to include `imageRoster` alongside the batches. Each key is a paper ID, and each value lists the requested filenames once in first-use order within that paper. If workers are assigned papers with `--workers`, each worker can select the roster entries for its own papers.

The 188 papers in the plan contain 1,399 figures and tables, of which the assignments request 289. Fetching the requested roster avoids 1,110 unused assets compared with preloading every figure of each assigned paper. Only three papers require their entire figure inventory. Paper `1809.02208` has 26 filenames and needs two, the largest difference. These are asset counts; image sizes and transfer times were unmeasured.

To replay, load the planner's JSON with `--include-image-roster` as `plan`, and the archive's `qasper-test-v0.3.json` as `source`.

```python
from collections import defaultdict
needed = defaultdict(set)
for batch in plan["batches"]:
    needed[batch["paperId"]].update(batch["images"])
stock = {p: {f["file"] for f in source[p]["figures_and_tables"]} for p in needed}
assert all(needed[p] <= stock[p] for p in needed)
print(len(needed), sum(map(len, stock.values())), sum(map(len, needed.values())),
      sum(needed[p] == stock[p] for p in needed))
print(max((len(stock[p]) - len(needed[p]), p, len(stock[p]), len(needed[p])) for p in needed))
assert {p: set(names) for p, names in plan["imageRoster"].items()} == needed
```

### Can eight workers balance cold image fetches, attachments and batches together?

When each paper belongs to one worker with room to retain its figures, a filename reused on the same paper needs only one cold fetch. Across the plan there are 289 paper-local images, 322 attachments counting reuse, and 257 batches. With eight workers, the respective peak loads must be at least 37, 41 and 33 by the ceiling of each average.

| Paper assignment | Peak distinct fetches | Peak attachments | Peak batches |
| --- | ---: | ---: | ---: |
| Default eight-worker plan | 39 | 43 | 33 |
| Eight workers with `--balance-images` | 39 | 41 | 33 |
| Same plan after three paper swaps | 37 | 41 | 33 |

Swap the owners of each pair in order. Every batch of a paper moves with it. The resulting assignment attains all three lower bounds on this archive. The costs are counts; image sizes, cache eviction and inference times could change which plan a deployment prefers.

Run this with the pinned archive path in `archive` and the figure planner path in `script`:

```python
import json, subprocess, sys

args = [sys.executable, script, str(archive), "--workers", "8", "--balance-images", "--include-image-roster"]
plan = json.loads(subprocess.check_output(args))
weights = {p: [len(images), 0, 0] for p, images in plan["imageRoster"].items()}
owner = {}
for b in plan["batches"]:
    p = b["paperId"]
    assert owner.setdefault(p, b["worker"]) == b["worker"]
    weights[p][1] += len(b["images"])
    weights[p][2] += 1

def peaks():
    loads = [[0, 0, 0] for _ in range(8)]
    for p, w in weights.items():
        for i, count in enumerate(w):
            loads[owner[p] - 1][i] += count
    return tuple(map(max, zip(*loads)))

assert peaks() == (39, 41, 33)
for a, b in [("2004.04124", "1802.09233"), ("1911.01770", "1910.14589"),
             ("1911.10742", "1602.07776")]:
    owner[a], owner[b] = owner[b], owner[a]
bounds = tuple((sum(column) + 7) // 8 for column in zip(*weights.values()))
assert peaks() == bounds == (37, 41, 33)
```

### How much spare capacity lets seven figure workers cover a missing eighth?

Start from the preceding three-swap assignment. Suppose one worker becomes unavailable before processing its papers. Keep each surviving paper with its original worker and reassign each missing paper as a unit. With seven workers, the average-load lower bounds rise to 42 distinct image fetches, 46 attachments and 37 batches per worker. Only three of the eight outages can be recovered within all three limits.

| Per-worker caps (distinct fetches, attachments, batches) | Offline worker IDs whose papers fit |
| --- | --- |
| 42, 46, 37 | 4, 5, 7 |
| 43, 46, 37 | 1 through 7 |
| 42, 47, 37 | All eight |
| 42, 46, 38 | 2, 4, 5, 6, 7, 8 |

Of the three ways to increase a single cap by one, increasing the attachment cap covers every outage. This is an allowance per surviving worker. Actual attachment demand stays at 322 across the plan.

Append this exact feasibility check to the three-swap replay. Papers with identical resource counts are interchangeable for these limits. For each survivor enumerate how many missing papers of each type it can accept, then check whether one choice per survivor covers the whole missing roster.

```python
from collections import Counter
from functools import lru_cache
from itertools import product

def recovery_moves(offline, caps):
    counts = Counter(tuple(weights[p]) for p in owner if owner[p] == offline)
    types = sorted(counts)
    slots = [tuple(cap - sum(weights[p][j] for p in owner if owner[p] == i)
                   for j, cap in enumerate(caps)) for i in range(1,9) if i != offline]
    menus = []
    survivors = [i for i in range(1, 9) if i != offline]
    for worker, room in zip(survivors, slots):
        choices = []
        for take in product(*(range(1 + min(counts[w], *(r // x for r,x in zip(room,w)))) for w in types)):
            used = tuple(sum(n*w[j] for n,w in zip(take,types)) for j in range(3))
            if all(u <= r for u,r in zip(used,room)):
                # Spare capacity in one slot cannot exceed total unused capacity.
                if all(r-u <= 7*cap-total for r,u,cap,total in zip(room,used,caps,(289,322,257))):
                    choices.append(take)
        menus.append((worker, choices))
    menus.sort(key=lambda item: len(item[1]))
    @lru_cache(None)
    def fill(i, left):
        if i == len(menus):
            return None if any(left) else ()
        for take in menus[i][1]:
            rest = tuple(a-b for a,b in zip(left,take))
            if min(rest) < 0:
                continue
            suffix = fill(i+1, rest)
            if suffix is not None:
                return (take,) + suffix
        return None

    plan = fill(0, tuple(counts[w] for w in types))
    if plan is None:
        return None
    papers = {w: iter(sorted(p for p in owner if owner[p] == offline and
                             tuple(weights[p]) == w)) for w in types}
    moves = {}
    for (worker, _), take in zip(menus, plan):
        for w, number in zip(types, take):
            for _ in range(number):
                moves[next(papers[w])] = worker
    return moves

for caps in ((42,46,37),(43,46,37),(42,47,37),(42,46,38)):
    recovered = []
    for offline in range(1, 9):
        moves = recovery_moves(offline, caps)
        if moves is None:
            continue
        assert set(moves) == {p for p in owner if owner[p] == offline}
        restored = {**owner, **moves}
        assert set(restored.values()) == set(range(1, 9)) - {offline}
        for worker in set(restored.values()):
            assert all(sum(weights[p][j] for p in restored if restored[p] == worker) <= cap
                       for j, cap in enumerate(caps))
        recovered.append(offline)
    print(caps, recovered)
```

The replay returns the missing papers and their new worker numbers. For example, when worker 1 drops out at limits (42, 47, 37), its first three papers in ID order move to workers 6 (1603.09405), 8 (1707.06519) and 3 (1709.05295). The checks rebuild each surviving roster and sum all three loads from the individual papers.

### Can the least-loaded worker take the next paper after an outage?

Keep the surviving paper assignments from the eight-worker figure plan above. Each survivor can handle 42 distinct paper-local images, 47 attachments and 37 batches. The feasibility replay finds a placement for every single-worker outage at those limits. A coordinator that assigns one paper at a time can still get stuck.

Send the missing papers in decreasing attachment count, breaking ties by decreasing distinct images, decreasing batches and then paper ID. Among workers that can fit the paper, pick the one with the fewest attachments, then fewest distinct images, fewest batches and lowest worker number. For outages 1 through 8 this places **20/24, 19/22, 20/23, 21/23, 20/23, 22/24, 21/24 and 23/25** papers before the first rejection. When worker 1 drops out, the coordinator stops at paper `1909.06708` with nine image slots, eleven attachment slots and six batch slots left across the survivors. No single survivor has room for that paper across all three limits.

Holding paper order fixed and trying all six ways to prioritize the three worker loads completes just one of the 48 runs. For outage 8, comparing distinct images first, batches second and attachments third places all 25 papers. The other seven outages need a different placement strategy at these limits. A coordinator can use the exact feasibility search above before treating a greedy rejection as a capacity shortage.

Replay after the eight-worker assignment block. The first two numbers returned for an outage give the number placed and the number to recover.

```python
caps = (42, 47, 37)

def greedy_recovery(offline, priority):
    placed = {p: i for p, i in owner.items() if i != offline}
    loads = {i: [sum(weights[p][j] for p in placed if placed[p] == i)
                 for j in range(3)] for i in range(1, 9) if i != offline}
    queue = sorted(set(owner) - set(placed),
                   key=lambda p: (-weights[p][1], -weights[p][0], -weights[p][2], p))
    for index, paper in enumerate(queue):
        eligible = [i for i, used in loads.items()
                    if all(u + w <= c for u, w, c in zip(used, weights[paper], caps))]
        if not eligible:
            return index, len(queue), paper, tuple(sum(c - used[j] for used in loads.values())
                                                   for j, c in enumerate(caps))
        i = min(eligible, key=lambda i: tuple(loads[i][j] for j in priority) + (i,))
        placed[paper] = i
        loads[i] = [u + w for u, w in zip(loads[i], weights[paper])]
    assert placed.keys() == owner.keys()
    assert all(placed[p] == i for p, i in owner.items() if i != offline)
    for i in loads:
        assert all(sum(weights[p][j] for p in placed if placed[p] == i) <= c
                   for j, c in enumerate(caps))
    return len(queue), len(queue), None, None


from itertools import permutations
for priority in permutations(range(3)):
    print(priority, [greedy_recovery(i, priority)[0] for i in range(1, 9)])
```

### Can a coordinator cache figures by filename across papers?

In archive order, the 257 figure batches request 322 attachments. An initially empty cache keyed by (paper ID, filename) has 289 misses and 33 hits. The same stream contains only 103 distinct filenames, 48 of which occur in multiple papers. An unbounded cache that keeps the first paper's asset for each filename appears to hit 219 times. Of those apparent hits, 204 return a different paper's asset identity and only 15 return the requested identity.

The first collision is `3-Table1-1.png`. Paper `1911.10742` uses that filename for a table about intent annotation in the ANTISCAM and PERSUASIONFORGOOD datasets. Paper `1909.04387` uses it for a table about system responses after user abuse. A worker can cite the expected filename while reading the wrong paper's table. Preserve the paper ID when resolving the attachment or reusing a fetch. The replay checks archive identities and captions. It does not compare image bytes or model answers.

Run this with `archive` set to the pinned Qasper test archive and `plan` loaded from the figure planner's default JSON output.

```python
from collections import defaultdict
import json, tarfile

with tarfile.open(archive) as tar:
    source = json.load(tar.extractfile("qasper-test-v0.3.json"))
owners = defaultdict(set)
first_owner = {}
scoped = set()
hits = wrong = 0
example = None
for batch in plan["batches"]:
    paper = batch["paperId"]
    for name in batch["images"]:
        owners[name].add(paper)
        identity = paper, name
        if identity in scoped:
            hits += 1
        scoped.add(identity)
        cached = first_owner.setdefault(name, paper)
        if cached != paper:
            wrong += 1
            if example is None:
                example = cached, paper, name
print(len(scoped), len(owners), sum(len(ps) > 1 for ps in owners.values()), hits, wrong)
for paper in example[:2]:
    matches = [f["caption"] for f in source[paper]["figures_and_tables"] if f["file"] == example[2]]
    print(paper, example[2], matches)
```

### How much of a caption would expose a wrong-paper cache hit?

Suppose the coordinator knows the requested figure's caption and the cache returns the caption stored with its asset. Compare exact prefixes in Unicode code points, including spaces and punctuation. In the first-owner cache replay above, an eight-character preview agreed on 171 of the 204 wrong-paper hits. Even 20 characters left one or more undetected. A 21-character preview distinguished all 204 in that request order.

A different fetch order could expose other collisions. Across the cited assets there are 755 unordered pairs with the same filename and different paper IDs. A 21-character check would still accept one of these pairs: `4-Table2-1.png` in `1907.05338` and `1908.10461`. Width 22 distinguishes all 755 pairs in this archive. Full captions also distinguish all pairs. These are metadata checks on the pinned archive; authenticating image content would require evidence about the image bytes.

| Caption prefix length | Wrong-paper hits passing in archive order (of 204) | Same-filename asset pairs passing (of 755) |
| ---: | ---: | ---: |
| 8 | 171 | 568 |
| 12 | 4 | 14 |
| 16 | 4 | 12 |
| 21 | 0 | 1 |
| 22 | 0 | 0 |

Append this to the preceding cache replay. The first column of counts weights repeated requests. The second counts each distinct pair once.

```python
from itertools import combinations

captions = {(p, f["file"]): f["caption"] for p in source for f in source[p]["figures_and_tables"]}
observed = [(captions[first_owner[name], name], captions[b["paperId"], name])
            for b in plan["batches"] for name in b["images"] if first_owner[name] != b["paperId"]]
possible = [(captions[p, name], captions[q, name]) for name, papers in owners.items()
            for p, q in combinations(sorted(papers), 2)]
assert (len(observed), len(possible)) == (204, 755)
for width in (8, 12, 16, 20, 21, 22):
    print(width, *(sum(a[:width] == b[:width] for a, b in pairs) for pairs in (observed, possible)))
assert all(a != b for a, b in possible)
```

### Does a 22-character caption check survive a preloaded figure cache?

Suppose the coordinator requests the same 289 cited figures, but another worker has already indexed all 2,878 figure entries in the archive. Those entries use 393 filenames. There are 9,917 unordered, cross-paper pairs sharing a filename with at least one requested member. A 22-character caption preview agrees on 28 of those pairs. Restricting the comparison to pairs where both figures were requested had hidden all 28.

At 32 characters one pair still agrees. Both papers call the file `2-Figure1-1.png`. The cited figure in `1903.10318` and the uncited figure in `1911.03353` have captions beginning with the same 39 characters. Their 40th characters differ, lowercase t and uppercase S respectively. A 40-character preview distinguishes every pair in this comparison. Pair counts measure possible cache collisions; a fetch trace is needed to measure how often one occurs.

Append this to the filename-cache replay with `source` and `scoped` in scope:

```python
from itertools import combinations
from collections import defaultdict

inventory = defaultdict(dict)
for p, paper in source.items():
    for f in paper["figures_and_tables"]:
        entries = inventory[f["file"]]
        assert p not in entries
        entries[p] = f["caption"]
pairs = [(a, b, name, p, q) for name, entries in inventory.items()
         for (p, a), (q, b) in combinations(entries.items(), 2)
         if (p, name) in scoped or (q, name) in scoped]
print(sum(map(len, inventory.values())), len(inventory), len(pairs))
for w in (8, 16, 22, 32, 39, 40):
    print(w, sum(a[:w] == b[:w] for a, b, *_ in pairs))
print([(name, p, q) for a, b, name, p, q in pairs if a[:39] == b[:39]])
```

### Can several figure questions share one three-image call?

The one-question planner produces 257 batches from 188 papers. Keep each batch intact, but let questions from the same paper share a call when their combined image roster fits the three-attachment limit. Every question still receives its original wording, batch number and ordered list of relevant images. The coordinator retains the complete assignment roster.

| Maximum question batches per call | Planned calls | Image attachments | Papers needing fewer calls |
| ---: | ---: | ---: | ---: |
| 1 | 257 | 322 | 0 |
| 2 | 205 | 294 | 49 |
| 3 | 198 | 290 | 49 |
| 4 | 195 | 289 | 49 |

Export the shared calls with `python bench/plan-qasper-figure-batches.py ARCHIVE --shared-figure-calls 2`. Each JSON line includes the paper ID, ordered image filenames and tasks. Each task carries its question ID, one-based batch number, wording and zero-based offsets into that call's image list.

Allowing two batches per call removes 52 planned calls. With four allowed, the plan sends each of the 289 distinct paper-local images once. The search minimizes calls first and attachments second, with no cross-paper grouping. These are input assignments. Whether a worker answers every question correctly in a shared call requires a separate inference trial.

Run `python bench/plan-qasper-figure-batches.py ARCHIVE --number-batches` and load its JSON output as `plan`. The following replay searches every grouping per paper and checks that every question's original image list can be reconstructed from the combined packet. No paper in this archive has more than four batches.

```python
import json
from functools import lru_cache
from collections import defaultdict
from itertools import combinations

by_paper = defaultdict(list)
for batch in plan["batches"]:
    by_paper[batch["paperId"]].append(batch)

def assign(paper, batches, limit, packets=None):
    @lru_cache(None)
    def solve(pending):
        if not pending:
            return (0, 0), ()
        options = []
        for count in range(min(limit, len(pending))):
            for others in combinations(pending[1:], count):
                group = (pending[0],) + others
                images = {img for i in group for img in batches[i]["images"]}
                if len(images) > 3:
                    continue
                rest = tuple(i for i in pending if i not in group)
                (calls, loads), tail = solve(rest)
                options.append(((calls + 1, loads + len(images)), (group,) + tail))
        return min(options)
    cost, groups = solve(tuple(range(len(batches))))
    restored = {}
    for group in groups:
        images = list(dict.fromkeys(img for i in group for img in batches[i]["images"]))
        tasks = [[batches[i]["questionId"], batches[i]["batchNumber"], batches[i]["question"],
                  [images.index(img) for img in batches[i]["images"]]] for i in group]
        packet = json.loads(json.dumps([paper, images, tasks]))
        if packets is not None:
            packets.append(packet)
        for qid, number, question, offsets in packet[2]:
            key = (packet[0], qid, number)
            assert key not in restored
            restored[key] = (question, [packet[1][j] for j in offsets])
    assert restored == {(paper, b["questionId"], b["batchNumber"]): (b["question"], b["images"])
                        for b in batches}
    return cost

for limit in (1, 2, 3, 4):
    results = [assign(paper, batches, limit) for paper, batches in by_paper.items()]
    print(limit, sum(c for c, _ in results), sum(a for _, a in results),
          sum(c < len(b) for (c, _), b in zip(results, by_paper.values())))
```

### How large a retry queue can two failed figure calls create?

Suppose two distinct calls return no usable answer and every other call succeeds. Each question batch in either failed call goes back on the queue. Enumerating every unordered pair of calls gives the following results for the pinned QASPER plan. The 95th percentile weights each pair equally.

| Maximum batches per call | Initial calls | Possible failed pairs | 95th percentile batches to retry | Maximum batches to retry | Pairs needing at least five retries |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 257 | 32,896 | 2 | 2 | 0 |
| 2 | 205 | 20,910 | 4 | 4 | 0 |
| 3 | 198 | 19,503 | 4 | 6 | 405 |
| 4 | 195 | 18,915 | 4 | 8 | 873 |

For a coordinator with room for four pending batch retries, a two-batch cap saves 52 initial calls and fits every pair of failures in this archive. Raising the cap to four saves ten more initial calls. The 95th percentile stays at four, yet 873 pairs overflow the queue. These counts describe possible failures under the stated scenario. They do not estimate live failure rates.

Run from the package root with `archive` set to the pinned archive path.

```python
from collections import Counter
from itertools import combinations
from math import ceil
import json
import subprocess
import sys

script = "bench/plan-qasper-figure-batches.py"
for limit in range(1, 5):
    output = subprocess.check_output([sys.executable, script, str(archive),
                                      "--shared-figure-calls", str(limit)])
    sizes = [len(json.loads(line)[2]) for line in output.splitlines()]
    losses = sorted(a + b for a, b in combinations(sizes, 2))
    assert sum(sizes) == 257
    print(limit, sorted(Counter(sizes).items()), len(losses),
          losses[ceil(0.95 * len(losses)) - 1], max(losses),
          sum(n >= 5 for n in losses))
```

### Which questions can still run when a shared figure is missing?

Suppose a coordinator knows before dispatch that one paper-local image is unavailable. Holding every call that mentions the image also holds batches that only need the remaining attachments. A coordinator with the original numbered roster can build a fresh call from those unaffected batches, preserving each task's image order and rebuilding offsets into the smaller roster.

Run `python bench/plan-qasper-figure-batches.py ARCHIVE --shared-figure-calls 4 --missing-figure 1903.10318 5-Table3-1.png` before dispatch. Repeat the flag for additional unavailable filenames in the same paper. The JSON report covers that paper only. Send the packets in `readyCalls` and retain `deferredBatches` for retry when the file returns.

The pinned archive has 289 distinct paper-local images. With each image withheld in turn, count a question as blocked if any of its batches is held. The last two columns sum over separate outage scenarios.

| Maximum batches per call | Outages where splitting frees a question | Additional batches ready | Additional complete questions ready |
| ---: | ---: | ---: | ---: |
| 1 | 0 | 0 | 0 |
| 2 | 70 | 70 | 70 |
| 3 | 78 | 86 | 86 |
| 4 | 81 | 97 | 97 |

For paper `1903.10318`, one four-batch call uses three images. Only the first task needs `5-Table3-1.png`. If that attachment is missing, two other tasks can use Figure 1 and a third can use Table 1. All three questions still have their complete image inputs. These counts measure dispatch readiness; answer quality and recovery time require a worker trial.

Run from the package root with `archive` set to the pinned archive path.

```python
script = "bench/plan-qasper-figure-batches.py"
import json
import subprocess
import sys
from collections import Counter

def export(*flags):
    return subprocess.check_output([sys.executable, script, str(archive), *flags])

batches = json.loads(export("--number-batches"))["batches"]
required = {(b["paperId"], b["questionId"], b["batchNumber"]): set(b["images"])
            for b in batches}
assets = sorted({(paper, image) for (paper, _, _), images in required.items() for image in images})
for limit in range(1, 5):
    calls = [json.loads(line) for line in export("--shared-figure-calls", str(limit)).splitlines()]
    extra_batches = extra_questions = 0
    histogram = Counter()
    worst = (0, "", "")
    for paper, image in assets:
        blocked = {key for key, images in required.items() if key[0] == paper and image in images}
        held = {(p, q, n) for p, names, tasks in calls if p == paper and image in names
                for q, n, _, _ in tasks}
        assert blocked <= held
        extra = len(held - blocked)
        histogram[extra] += 1
        extra_batches += extra
        extra_questions += len({key[:2] for key in held} - {key[:2] for key in blocked})
        worst = max(worst, (extra, paper, image))
    print(limit, len(assets), sorted(histogram.items()), extra_batches, extra_questions, worst)
```

### Which missing image should a coordinator restore first?

Suppose two distinct images from one paper are unavailable, and either can be restored at the same cost. For multiple missing files the planner reports `repairGains` in filename order. Each entry counts newly ready batches and newly ready complete questions if only that file returns. Score a repair by the number of previously blocked questions whose **entire** image roster becomes available. The numbered figure plan has 140 such pairs across the archive. In 23 scenarios the choice of file changes how many questions become ready; the other 117 tie. Picking the file used by more batches, breaking ties by filename, attains the best question count for all 140 pairs on this archive.

In 72 scenarios neither single repair makes a whole question ready. In 12 of those, it still frees at least one batch. For paper `1802.09233`, losing `6-Table3-1.png` and `7-Table6-1.png` blocks two batches of the same question. Either repair frees one batch. The coordinator needs both before it can release the question as complete.

Use the numbered planner output as `plan`. Gains below are summed over independent two-file outage scenarios. They measure input availability before inference.

```python
from itertools import combinations
from collections import Counter, defaultdict

papers = defaultdict(list)
for batch in plan["batches"]:
    papers[batch["paperId"]].append((batch["questionId"], set(batch["images"])))

totals = Counter()
for paper, rows in sorted(papers.items()):
    assets = sorted(set.union(*(images for _, images in rows)))
    def stalled(missing):
        batches = [(q, imgs) for q, imgs in rows if missing & imgs]
        return len(batches), len({q for q, _ in batches})
    for a, b in combinations(assets, 2):
        initial = stalled({a, b})
        gains = {img: tuple(x-y for x,y in zip(initial, stalled({other})))
                 for img, other in ((a,b),(b,a))}
        if max(g[0] for g in gains.values()) and max(g[1] for g in gains.values()) == 0:
            totals["batchOnly"] += 1
        popularity = {img: sum(img in imgs for _, imgs in rows) for img in (a,b)}
        first = max((a,b), key=popularity.get)
        most_batches = max((a,b), key=lambda img: gains[img][0])
        best = max(g[1] for g in gains.values())
        totals["pairs"] += 1
        totals["ties"] += gains[a][1] == gains[b][1]
        totals["zero"] += best == 0
        totals["optimalQuestions"] += best
        totals["popularQuestions"] += gains[first][1]
        totals["batchQuestions"] += gains[most_batches][1]

print(dict(totals))
```

### Does restoring the most frequently used figure still help with larger outages?

Across all 61 within-paper outages of three or more images, restoring the image cited by the most batches (ties by filename) misses the best immediate question count in nine cases: seven of 49 three-file outages and two of 11 four-file outages. It attains the best count in the one five-file outage. In 29 of the 61 cases no single repair completes any newly blocked question.

Paper `2003.00864` shows why the two-file result does not generalize. Suppose Tables I, IV and V are missing. Both questions that cite Table IV also need Table V. Restoring either of those popular files releases zero questions. Table I appears in just one batch and is the only image its question needs. Restoring it releases that question immediately. With equal repair costs, the planner's `repairGains[].questions` measures this objective directly.

Replay using the `papers` mapping constructed in the preceding two-file study.

```python
from collections import Counter, defaultdict
from itertools import combinations

results = defaultdict(Counter)
for paper, rows in sorted(papers.items()):
    questions = defaultdict(set)
    uses = Counter()
    for question, images in rows:
        questions[question].update(images)
        uses.update(images)
    for size in range(3, len(uses) + 1):
        for outage in combinations(sorted(uses), size):
            lost = set(outage)
            gains = {f: sum(images & lost == {f} for images in questions.values()) for f in outage}
            popular = max(outage, key=uses.get)
            best = max(gains.values())
            totals = results[size]
            totals["outages"] += 1
            totals["shortfalls"] += gains[popular] < best
            totals["noImmediateGain"] += best == 0
for size, totals in sorted(results.items()):
    print(size, dict(totals))
```

When every individual repair has zero question gain, the planner also returns `firstQuestionRepair`: one blocked question and the smallest set of missing images that releases it. It chooses the lowest question ID among ties. This assumes equal cost per image. For each question take the union of the missing images across all its batches; the shortest nonempty union is a minimum repair set.

Across the 201 within-paper outages of two or more images, 101 require multiple repairs before a newly blocked question has all its inputs. Of those, 74 require two repairs, 23 require three, and four require four. For paper `1802.09233`, if Tables 3 through 6 are all unavailable, the two batches of question `2b021e1486343d503bab26c2282f56cfdab67248` together need all four tables.

### Which image does a question-local citation identify in a shared call?

The grouped packet contains one ordered attachment list and an ordered list of offsets for each question. Suppose a worker cites the first, second or third image *for its question*. Resolve that one-based ordinal by looking up `images[offsets[ordinal - 1]]` after checking `1 <= ordinal <= len(offsets)`. Using the ordinal directly against the call's attachment list can select a different table. Both lookups are always in bounds for valid question-local ordinals in these packets.

| Maximum batches per call | Possible question-local image citations | Wrong filename under direct lookup | Wrong filename still assigned to that task | Affected question batches |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 322 | 0 | 0 | 0 |
| 2 | 322 | 39 | 8 | 34 |
| 3 | 322 | 45 | 7 | 40 |
| 4 | 322 | 48 | 7 | 43 |

For paper `1911.04474`, question `cb4086ad022197da79f28dc609d0de90108c4543` receives offsets `[1,2]` into a call carrying Tables 1, 2 and 4. Its second image is Table 4. Direct lookup gives Table 2, which also belongs to that question, so checking membership alone accepts the wrong citation. These counts enumerate possible single-image citations, with no assumption about which images a model would actually cite.

Append this to the shared-call replay.

```python
for limit in (1, 2, 3, 4):
    packets = []
    for paper, batches in by_paper.items():
        assign(paper, batches, limit, packets)
    shifted = within = affected = total = 0
    first = None
    for paper, images, tasks in packets:
        for qid, number, _, offsets in tasks:
            wrong = 0
            for local, packet_index in enumerate(offsets):
                total += 1
                if local != packet_index:
                    assert images[local] != images[packet_index]
                    shifted += 1
                    wrong += 1
                    within += local in offsets
                    if first is None:
                        first = (paper, qid, number, local + 1, packet_index + 1,
                                 images[local], images[packet_index])
            affected += wrong > 0
    print(limit, total, shifted, within, affected, first)
```

### Did a worker resolve the question-local image citations?

In one live synthetic trial on December 9, 2026, Groq served `openai/gpt-oss-120b`. It used `read_file` on a terminal capture and returned all three filenames with the correct question IDs and batch numbers. Its one attempt recorded two requests, 841 input tokens and 693 output tokens, with complete usage. The host graded the full JSON answer against the filename roster. This tests reference resolution from text. It provides no measurement of image recognition, general accuracy or savings over another approach.

**Task**

Read the synthetic shared figure packet. Each task has question ID, batch number, question, and zero-based offsets into the shared filenames. Answer the ordinal in each question relative to its own ordered offsets. Return only a JSON array of [questionId,batchNumber,filename] rows in task order.

**Terminal capture**

```json
["demo",["plum.png","jade.png","reed.png"],[["A",1,"Which filename is my second image?",[1,2]],["B",2,"Which filename is my first image?",[2,0]],["C",1,"Which filename is my second image?",[1,0]]]]
```

**Worker answer**

```json
[["A",1,"reed.png"],["B",2,"reed.png"],["C",1,"plum.png"]]
```

For A, the second offset is 2 (reed). B's first offset is also 2. C's second offset is 0 (plum). Interpreting each ordinal directly against the shared roster would give jade, plum and jade, respectively.

### How did the same worker route answer these figure tasks separately?

We repeated the preceding trial with three fresh delegations pinned to Groq `openai/gpt-oss-120b`. Each received the same instruction and all three filenames in the original order, but its packet contained only its own task row. Each used `read_file`, made two requests on one attempt and reported complete worker usage. The host parsed the entire JSON reply and checked the question ID, batch number and filename.

| Tasks in delegation | Returned filenames in task order | Correct rows | Input tokens | Output tokens |
| --- | --- | ---: | ---: | ---: |
| A, B, C together | reed.png, reed.png, plum.png | 3/3 | 841 | 693 |
| A alone | jade.png | 0/1 | 874 | 471 |
| B alone | reed.png | 1/1 | 821 | 679 |
| C alone | plum.png | 1/1 | 815 | 454 |

The shared call used 1,534 worker tokens. The three separate calls totaled 4,114 (2,510 input and 1,604 output), a difference of 2,580. On A the single-task reply chose the second shared filename, jade.png. A's second local offset points to reed.png. The erroneous filename is also one of A's assigned images, so membership alone would accept it. This was one grouping comparison on synthetic text, with no estimate of the frequency of that error. Host tokens, billing and image recognition were unmeasured.

### What should a replacement figure worker receive after one answer is missing?

Keep the verified replies from a shared figure call. Use the missing (paper ID, question ID, batch number) to select its original question and ordered image filenames. Rebuild the image offsets against that smaller roster. This works when the missing task is known and the replacement can access the paper's image files.

Export one such replacement input with `python bench/plan-qasper-figure-batches.py ARCHIVE --retry-figure-batch PAPER QUESTION NUMBER`, using the full IDs and one-based batch number from the saved plan. The output is one JSON line containing the paper ID, image filenames and one task. The task carries the question ID, batch number, wording and zero-based offsets into those filenames.

For a worker consuming inline filenames, append `--inline-image-names` to the retry command. It emits `[paperId, [task]]` with the original ordered filenames in the task, so the replacement can use the same decoder as the initial shared call.

Consider 257 separate scenarios, one for each original question batch omitted once. In each scenario only its containing call needs a retry. Each policy makes one replacement request. The table sums those hypothetical requests and counts an attachment every time the coordinator sends an image to a replacement worker.

| Maximum batches per original call | Attachments resending the whole call | Attachments retrying one task | Scenarios sending fewer images | Whole-call JSON tokens | One-task JSON tokens |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 322 | 322 | 0 | 15,585 | 15,585 |
| 2 | 392 | 322 | 65 | 20,331 | 15,585 |
| 3 | 408 | 322 | 76 | 21,765 | 15,585 |
| 4 | 419 | 322 | 80 | 22,623 | 15,585 |

With up to four batches sharing the first call, selecting just the missing task avoids 97 image attachments and 7,038 JSON-body tokens across the 257 scenarios. This measures retry inputs only. Image tokens, prompts and output tokens are excluded. No worker failure rate is assumed.

Append this to the shared-call replay above with `js-tiktoken@1.0.21` available. Each compact JSON body includes its final LF and is tokenized separately.

```python
import subprocess

def body(packet):
    return json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n"

def body_tokens(messages):
    measure = """const enc = require('js-tiktoken').getEncoding('o200k_base');
    const rows = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    console.log(rows.reduce((total, row) => total + enc.encode(row).length, 0));"""
    return int(subprocess.check_output(["node", "-e", measure], input=json.dumps(messages).encode()))

for limit in (1, 2, 3, 4):
    packets = []
    for paper, batches in by_paper.items():
        assign(paper, batches, limit, packets)
    full, retry = [], []
    original_images = retry_images = saved_images = 0
    for paper, images, tasks in packets:
        for qid, number, question, offsets in tasks:
            selected = [images[i] for i in offsets]
            one = [qid, number, question, list(range(len(selected)))]
            packet = [paper, selected, [one]]
            p, roster, (task,) = json.loads(body(packet))
            assert (p, task[:3], [roster[i] for i in task[3]]) == (
                paper, [qid, number, question], [images[i] for i in offsets])
            full.append(body([paper, images, tasks]))
            retry.append(body(packet))
            original_images += len(images)
            retry_images += len(selected)
            saved_images += len(selected) < len(images)
    assert len(retry) == 257
    print(limit, original_images, retry_images, saved_images, body_tokens(full), body_tokens(retry))
```

### Can a figure worker read filenames directly without a larger packet?

Add `--inline-image-names` to `--shared-figure-calls MAX_BATCHES` to export `[paperId, tasks]` with each task's filenames in question order. The executor builds the paper-local attachment roster from each filename's first appearance across those tasks. This recovers the same ordered roster and the same assignments for every call in the pinned archive.

| Maximum batches per call | Shared roster and offsets | Shared roster and task filenames | Task filenames alone |
| ---: | ---: | ---: | ---: |
| 1 | 15,585 | 17,777 | 14,687 |
| 2 | 14,841 | 17,033 | 14,271 |
| 3 | 14,739 | 16,931 | 14,215 |
| 4 | 14,701 | 16,893 | 14,191 |

These are o200k_base tokens across the initial JSON bodies, with one final LF per call. For the four-batch policy, including filenames in the tasks and dropping the redundant roster saves 510 tokens while allowing a worker to read the local filename directly. The attachment limit and actual image files are identical. This replay measures payload tokens and lossless reconstruction. It does not measure model accuracy on this encoding.

Use `body` and `body_tokens` from the preceding retry replay, set `archive` to the pinned archive path and `script` to `bench/plan-qasper-figure-batches.py`, then run:

```python
import sys
for limit in (1, 2, 3, 4):
    bodies = [[], [], []]
    output = subprocess.check_output([sys.executable, script, str(archive), "--shared-figure-calls", str(limit)])
    for line in output.splitlines():
        paper, roster, tasks = json.loads(line)
        named = [[qid, number, wording, [roster[i] for i in offsets]]
                 for qid, number, wording, offsets in tasks]
        explicit = [paper, roster, named]
        compact = [paper, named]
        wire = body(compact)
        received_paper, received = json.loads(wire)
        derived = list(dict.fromkeys(img for _, _, _, images in received for img in images))
        reconstructed = [[qid, n, wording, [derived.index(img) for img in images]]
                         for qid, n, wording, images in received]
        assert [received_paper, derived, reconstructed] == [paper, roster, tasks]
        for totals, packet in zip(bodies, [body([paper, roster, tasks]), body(explicit), wire]):
            totals.append(packet)
    print(limit, *(body_tokens(messages) for messages in bodies))
```

### Did inline filenames change the answers in a matched worker trial?

Two fresh Groq `openai/gpt-oss-120b` delegations received the same instruction and three synthetic questions. The expected rows were fixed before dispatch. Each worker used `read_file` on its terminal capture, made two requests in one attempt, and reported complete usage.

| Encoding | Correct ordered rows | Worker input tokens | Worker output tokens | Total |
| --- | ---: | ---: | ---: | ---: |
| Shared filenames and offsets | 3/3 | 866 | 693 | 1,559 |
| Inline task filenames | 3/3 | 871 | 723 | 1,594 |

The parsed answer in both cases was `[["R",2,"7-Table2.png"],["S",1,"7-Table2.png"],["T",1,"7-Table4.png"]]`. The inline representation took 35 more reported worker tokens in this pair. The archive-wide body measurements above count only the serialized packet, whereas worker usage includes the full interaction and generated tokens. One run per format leaves the effect on expected worker usage and accuracy open. No images were inspected.

Both runs used this instruction:

Read the figure packet. Tasks are [questionId,batchNumber,question,images]. In a three-field packet, images are zero-based offsets into its shared filename list. In a two-field packet each task lists filenames directly. Answer each question using its own ordered images. Return only a JSON array of [questionId,batchNumber,filename] in task order.

The two terminal captures, in table order, were:

```jsonl
["fixture",["7-Table4.png","6-Table1.png","7-Table2.png"],[["R",2,"Give my third filename",[0,1,2]],["S",1,"Give my first filename",[2,1]],["T",1,"Give my second filename",[1,0]]]]
["fixture",[["R",2,"Give my third filename",["7-Table4.png","6-Table1.png","7-Table2.png"]],["S",1,"Give my first filename",["7-Table2.png","6-Table1.png"]],["T",1,"Give my second filename",["6-Table1.png","7-Table4.png"]]]]
```

### Which figure assignments also have text evidence?

Of the 391 QASPER annotations citing an image, 183 also cite nonblank text outside the marked figure captions. Across 253 questions with image citations, 94 have only mixed annotations among their image-citing answers, 109 have only image-only annotations among those answers, and 50 have both. For example, annotation `72f1d379224d326ed9c9d8b2b2d01394c9e19a93` for "How is intent annotated?" in paper `1911.10742` cites both `3-Table1-1.png` and paragraph S3P1.

Pass `--include-mixed-evidence` to the figure planner to export these 183 annotations once in a top-level `mixedEvidence` array. Each entry keeps its own paper, question, annotation ID, cited filenames and original text evidence. The host can join a batch to the matching evidence while preserving which annotator selected each combination. These are reference annotations for replay; the counts do not establish which inputs a new question would require.

Within those mixed annotations, count each distinct (image, text entry) combination once per question when both appear in the same annotation. That gives 299 co-cited pairs. Pooling images and text across all mixed annotations before forming pairs gives 310, adding 11 unrecorded pairs across four questions. For question `5d03a82a70f7b1ab9829891403ec31607828cbd5` in paper `1912.10162`, pooling gives six pairs instead of four. It associates `4-Table6-1.png` with paragraphs S7P2 and S5P1 even though neither was cited alongside that table. A co-citation identifies material an annotator selected together; it does not establish that each image supports every claim in the accompanying text.

### Does indexing repeated passages shrink mixed-evidence handoffs?

The 183 mixed annotations contain 264 text citations across 111 papers. Keeping one copy of each distinct passage within its paper leaves 207 strings. Send one compact JSON body per paper, retaining each annotation ID, question ID, image list and evidence order. With literal text, the packets total 196,443 UTF-8 bytes and 48,375 o200k_base tokens. Replacing text citations with zero-based offsets into a per-paper array gives 159,923 bytes and 40,981 tokens. The indexed packet uses fewer tokens on only 33 of 111 papers. Choosing the smaller token count per paper gives **40,650 tokens**. A receiver distinguishes the formats by the presence of the `texts` array. The counts cover evidence bodies with a final LF; prompts, image data and worker replies are outside the measurement.

To export the packets, run `python bench/plan-qasper-figure-batches.py ARCHIVE --mixed-evidence-jsonl`. The planner chooses the shorter UTF-8 body independently for each paper and keeps the literal form on a byte tie. Its 111 output lines total 158,886 bytes. On this archive, the byte-based choice also attained the lower token count on every paper (40,650 tokens in total).

Save the planner output from `--include-mixed-evidence` as `plan.json`. Run this Node.js replay with `js-tiktoken@1.0.21` installed:

```js
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const groups = new Map();
for (const {paperId, ...row} of JSON.parse(readFileSync('plan.json', 'utf8')).mixedEvidence) {
  if (!groups.has(paperId)) groups.set(paperId, []);
  groups.get(paperId).push(row);
}
let rawBytes = 0, indexedBytes = 0, rawTokens = 0, indexedTokens = 0, bestTokens = 0, wins = 0;
for (const [paperId, rows] of groups) {
  const texts = [...new Set(rows.flatMap(r => r.textEvidence))];
  const ids = new Map(texts.map((text, i) => [text, i]));
  const annotations = rows.map(r => ({...r, textEvidence:r.textEvidence.map(t => ids.get(t))}));
  assert.deepEqual(annotations.map(r => ({...r, textEvidence:r.textEvidence.map(i => texts[i])})), rows);
  const literal = JSON.stringify({paperId, annotations:rows}) + '\n';
  const indexed = JSON.stringify({paperId, texts, annotations}) + '\n';
  const a = enc.encode(literal).length, b = enc.encode(indexed).length;
  rawBytes += Buffer.byteLength(literal);
  indexedBytes += Buffer.byteLength(indexed);
  rawTokens += a;
  indexedTokens += b;
  bestTokens += Math.min(a, b);
  if (b < a) wins++;
}
assert.deepEqual([rawBytes, indexedBytes, rawTokens, indexedTokens, bestTokens, wins],
                 [196443, 159923, 48375, 40981, 40650, 33]);
```

### Can a worker keep every citation when a paper exceeds its packet limit?

With a 2,048-byte input allowance for the evidence body, 91 of the 111 papers fit as one packet. Splitting between annotations admits another 10 complete papers. Those 101 papers require 113 packets in total. Each packet includes the paper ID and its own text dictionary when indexing saves bytes, so a worker can decode it independently.

| Bytes per packet | Papers fitting whole | Additional papers fitting after a split | Papers with an oversized annotation | Minimum packets for the admitted papers |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 47 | 8 | 56 | 66 |
| 2,048 | 91 | 10 | 10 | 113 |
| 4,096 | 107 | 2 | 2 | 111 |
| 8,192 | 111 | 0 | 0 | 111 |

The replay retains annotation order and charges the final LF on every packet. A paper with even one oversized annotation is omitted in full from the packet count. The cap covers serialized evidence, including image filenames. An actual worker request also needs room for its instructions and attachments.

For a complete export, add `--max-packet-bytes 5000` to `--mixed-evidence-jsonl`. This produces 112 packets on the pinned archive, the largest 4,640 bytes. If a single annotation exceeds the limit, the command exits with empty stdout and names the paper, annotation and required bytes.

To route a paper to a larger worker after a size error, pass its ID from the diagnostic. For example, `--mixed-evidence-jsonl --paper-id 1911.10742 --max-packet-bytes 5000` emits two packets totaling 6,608 bytes. They are byte-identical to that paper's two packets in the full export. Repeat `--paper-id` to select several papers in archive order. A known paper with no mixed annotations emits no lines. An unknown ID fails the entire selection.

From the checkout root, use the same `plan.json` as above. The replay checks every contiguous split point to find the fewest packets per admitted paper.

```python
import json
from pathlib import Path
from collections import defaultdict
from functools import lru_cache
from runpy import run_path

encode = run_path("bench/plan-qasper-figure-batches.py")["mixed_packet_lines"]
papers = defaultdict(list)
for row in json.loads(Path("plan.json").read_bytes())["mixedEvidence"]:
    papers[row["paperId"]].append(row)

for cap in (1024, 2048, 4096, 8192):
    whole = split = oversized = packets = 0
    for rows in papers.values():
        @lru_cache(None)
        def size(i, j):
            line, = encode(rows[i:j])
            return len(line)

        if size(0, len(rows)) <= cap:
            whole += 1
            packets += 1
            continue
        # Fewest contiguous packets covering the first j annotations.
        counts = [0]
        for j in range(1, len(rows) + 1):
            counts.append(min((counts[i] + 1 for i in range(j) if size(i, j) <= cap),
                              default=float("inf")))
        if counts[-1] == float("inf"):
            oversized += 1
        else:
            split += 1
            packets += counts[-1]
    print(cap, whole, split, oversized, packets)
```

### Can changing a packet boundary save bytes without adding a worker?

At caps of 1,024, 2,048, 4,096, 5,000 and 8,192 bytes, the planner's longest-fitting-prefix rule also minimized total bytes among minimum-packet plans for every admitted Qasper paper. Between those caps, seven papers had cheaper splits. Across the archive there were 1,066 distinct integer byte caps at which at least one admitted paper could send fewer bytes with the same number of packets.

The largest aggregate saving at any one cap was 1,849 bytes. At 3,427 bytes, paper `1801.04433` has four annotations. Filling the first packet takes three annotations and costs 3,427 + 2,066 = 5,493 bytes. Splitting after the second annotation costs 1,402 + 2,242 = 3,644 bytes. Both plans preserve the original order and send two independently decodable packets.

To export the smaller two-packet plan, run `python bench/plan-qasper-figure-batches.py ARCHIVE --mixed-evidence-jsonl --paper-id 1801.04433 --max-packet-bytes 3427 --minimize-bytes`. The optional search compares contiguous annotation ranges within each paper.

Append this to the preceding packet-limit replay. Each interval between consecutive candidate packet sizes has the same feasible splits. Below the largest singleton size the paper cannot be admitted, and at or above the whole-paper size a single packet suffices. The calculation uses the shipped serializer, including the final LF, and compares bytes only.

```python
from collections import Counter

savings = Counter()
changed = Counter()
for paper, rows in papers.items():
    n = len(rows)
    sizes = {(i, j): len(next(encode(rows[i:j])))
             for i in range(n) for j in range(i + 1, n + 1)}
    minimum = max(sizes[i, i+1] for i in range(n))
    caps = sorted({size for size in sizes.values() if size >= minimum})
    for cap, stop in zip(caps, caps[1:]):
        best = [(0, 0)]
        for j in range(1, n + 1):
            best.append(min((best[i][0] + 1, best[i][1] + sizes[i, j])
                            for i in range(j) if sizes[i, j] <= cap))
        greedy = list(encode(rows, cap))
        assert len(greedy) == best[n][0]
        diff = sum(map(len, greedy)) - best[n][1]
        assert diff >= 0
        if diff:
            print(paper, cap, stop - 1, diff)
            for budget in range(cap, stop):
                changed[budget] += 1
                savings[budget] += diff
print("affected caps", len(changed), "peak", savings.most_common(1))
```

### Can tied byte plans avoid attaching an image twice?

Suppose each worker receives one packet and loads each distinct image filename in that packet once. At a 4,096-byte cap, paper `2003.00864` admits three two-packet splits. Each costs exactly 4,517 JSON bytes. The first three annotations cite overlapping tables, and the fourth cites a different table.

| Split after annotation | Packet sizes in bytes | Distinct images in each packet |
| ---: | --- | --- |
| 1 | 1,175 + 3,342 | 2 + 4 |
| 2 | 1,750 + 2,767 | 3 + 3 |
| 3 | 3,499 + 1,018 | 3 + 1 |

The planner's `--minimize-bytes` option now uses total per-packet distinct images to break ties. At this cap it assigns the four filenames once each. Across the 109 admitted papers that gives 152 attachments across 111 packets, equal to the sum of the papers' distinct filename counts. At a 2,048-byte cap the 101 admitted papers need at least 141 attachments across 113 minimum-count packets, even though they cite only 132 distinct paper-local filenames. Those nine repeats persist under every minimum-packet contiguous split. Image transfer sizes, provider image tokens and caches shared across workers are outside this measurement.

Reproduce the worked split with `python bench/plan-qasper-figure-batches.py ARCHIVE --mixed-evidence-jsonl --paper-id 2003.00864 --max-packet-bytes 4096 --minimize-bytes`. Count each filename once within each emitted JSON line.

### Can nonadjacent annotations share a worker to avoid a repeated image?

For paper `1601.03313` at a 2,048-byte cap, send annotations 1, 2, 5 and 6 to one worker and 3 and 4 to another. The two packets need three image attachments instead of four. At a 1,024-byte cap, send 3 and 4 separately and keep the other four together. This uses three workers where an ordered split requires four. The coordinator must keep the original annotation ID roster to put results back in order.

| Byte cap | Admitted papers | Ordered packets / attachments | Regrouped packets / attachments | Ordered / regrouped body bytes |
| --- | ---: | ---: | ---: | ---: |
| 1,024 | 55 | 66 / 75 | 65 / 74 | 47,325 / 46,982 |
| 2,048 | 101 | 113 / 141 | 113 / 140 | 126,237 / 125,931 |
| 4,096 | 109 | 111 / 152 | 111 / 152 | 147,925 / 147,925 |

Keep the preceding study's admission rule for oversized annotations. Compare the ordered byte planner with all partitions of each admitted paper, keeping source order within each group. For the regrouped plan, minimize packet count first, then attachment count, then body bytes. At 2,048 bytes, eight repeat attachments remain even with arbitrary groups. These totals count filenames once per packet and exclude the cost of communicating a roster to a coordinator that lacks it.

Append this replay to the packet-limit calculation defining `papers` and `encode`. Exhaustive grouping is practical for the small number of mixed annotations per paper here.

```python
from functools import lru_cache

def regroup(rows, cap):
    n = len(rows)
    choices = {}
    for mask in range(1, 1 << n):
        subset = [row for i, row in enumerate(rows) if mask & (1 << i)]
        body, = encode(subset)
        if len(body) <= cap:
            images = {image for row in subset for image in row["images"]}
            choices[mask] = (len(images), len(body), body)

    @lru_cache(None)
    def solve(left):
        if not left:
            return (0, 0, 0), ()
        options = []
        for mask, (images, size, _) in choices.items():
            if mask & (left & -left) and mask & left == mask:
                cost, tail = solve(left ^ mask)
                options.append(((1 + cost[0], images + cost[1], size + cost[2]), (mask,) + tail))
        return min(options)

    cost, masks = solve((1 << n) - 1)
    restored = {}
    for mask in masks:
        packet = json.loads(choices[mask][2])
        for row in packet["annotations"]:
            if "texts" in packet:
                row["textEvidence"] = [packet["texts"][i] for i in row["textEvidence"]]
            key = row["annotationId"]
            assert key not in restored
            restored[key] = dict(paperId=packet["paperId"], **row)
    assert len(restored) == n and [restored[row["annotationId"]] for row in rows] == rows
    return cost, masks

for cap in (1024, 2048, 4096):
    totals = [0] * 6
    for paper, rows in papers.items():
        try:
            ordered = list(encode(rows, cap, minimize_bytes=True))
        except ValueError:
            continue
        loads = sum(len({img for row in json.loads(b)["annotations"] for img in row["images"]})
                    for b in ordered)
        cost, masks = regroup(rows, cap)
        if cost[:2] != (len(ordered), loads):
            print(paper, cap, len(ordered), loads, cost, masks)
        for i, value in enumerate((len(ordered), loads, sum(map(len, ordered)), *cost)):
            totals[i] += value
    print(cap, totals)
```

### Do minimum-byte evidence splits also minimize worker input tokens?

On the pinned Qasper test archive, the byte planner also attained the smallest o200k_base body-token total among minimum-packet contiguous splits at all 200 distinct feasible paper-and-cap breakpoints. It used fewer tokens than the longest-fitting-prefix planner at eight breakpoints and tied at the other 192. For paper `1801.04433` at 3,427 bytes, the two packets dropped from 1,256 to 892 tokens. Each breakpoint represents one paper at one possible packet size. Between consecutive breakpoints the feasible splits remain the same.

A three-annotation control shows where that result stops generalizing. The first annotation cites a passage of 64 lowercase a characters, the second cites that passage and 20 repetitions of qz, and the third cites only the qz passage. At a 240-byte cap both splits fit. Cutting after the first annotation costs 383 bytes and 114 tokens. Cutting after the second costs 359 bytes and 146 tokens. Deduplicating the longer passage saves more bytes, while deduplicating the one that takes more tokens saves more tokens. These measurements include each JSON body's final LF and exclude prompts, attachments and transport overhead.

Run this after the packet-limit replay defining `papers` and `encode`, with `js-tiktoken@1.0.21` available to Node. The exhaustive split search is intended for this small set of mixed annotations per paper.

```python
from itertools import combinations
import subprocess

bodies = {}
for paper, rows in papers.items():
    for i in range(len(rows)):
        for j in range(i + 1, len(rows) + 1):
            bodies[paper, i, j], = encode(rows[i:j])
measure = """const enc = require('js-tiktoken').getEncoding('o200k_base');
const bodies = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(bodies.map(body => enc.encode(body).length)));"""
body_list = list(bodies.values())
counts = json.loads(subprocess.check_output(["node", "-e", measure],
    input=json.dumps([body.decode() for body in body_list]).encode()))
tokens = dict(zip(body_list, counts, strict=True))
trials = suboptimal = fewer = more = 0
for paper, rows in papers.items():
    n = len(rows)
    options = []
    for k in range(n):
        for cuts in combinations(range(1, n), k):
            parts = [bodies[paper, i, j] for i, j in zip((0,) + cuts, cuts + (n,))]
            options.append((max(map(len, parts)), len(parts), sum(tokens[b] for b in parts)))
    minimum = max(len(bodies[paper, i, i+1]) for i in range(n))
    caps = sorted({len(bodies[paper, i, j]) for i in range(n)
                   for j in range(i+1, n+1) if len(bodies[paper, i, j]) >= minimum})
    for cap in caps:
        fewest, optimum = min((k, t) for size, k, t in options if size <= cap)
        greedy = list(encode(rows, cap))
        chosen = list(encode(rows, cap, minimize_bytes=True))
        assert len(chosen) == len(greedy) == fewest
        a, b = [sum(tokens[p] for p in parts) for parts in (greedy, chosen)]
        trials += 1
        fewer += b < a
        more += b > a
        suboptimal += b > optimum
        if paper == "1801.04433" and cap == 3427:
            print(paper, cap, a, b, optimum)
        if b > optimum:
            print("token gap", paper, cap, b, optimum)
print(trials, fewer, more, suboptimal)

paper = "fixture"
rows = [{"paperId": paper, "annotationId": str(i), "textEvidence": text}
        for i, text in enumerate([["a"*64], ["a"*64, "qz"*20], ["qz"*20]])]
for cut in (1, 2):
    parts = [next(encode(group)) for group in (rows[:cut], rows[cut:])]
    toks = json.loads(subprocess.check_output(["node", "-e", measure],
        input=json.dumps([p.decode() for p in parts]).encode()))
    print(cut, list(map(len, parts)), sum(map(len, parts)), toks, sum(toks))
print("whole",len(next(encode(rows))))
```

### Can eight workers reuse figures with only three cached images each?

Replay the 257 batches in planner order, counting a fetch each time an image is absent from an initially empty least-recently-used cache. One shared cache of zero, one, two or three images requires **322, 303, 293 or 289 fetches**, respectively. Three slots reach the one-fetch-per-paper-and-filename floor. Across the 33 repeat requests, 19 had no intervening distinct image, ten had one and four had two.

With **eight private three-slot caches**, distributing successive batches round-robin requires 322 fetches. Assigning each whole paper to the worker with the fewest batches already assigned requires 289. Resolve ties by worker index and preserve the planner's order within each paper. The busiest worker receives 34 batches under the paper rule versus 33 round-robin. This models a host or executor that retains images between assignments; ordinary model requests may still require resending attachments. Fetch counts do not establish token or elapsed-time savings.

To balance this workload offline, pass `--workers 8` to the figure planner. It assigns papers in descending batch count to the least-loaded worker, breaking paper ties in archive order and worker ties by ascending worker number. Each batch retains its original position and gains a one-based `worker` field. On this archive the eight workers receive 33, 32, 32, 32, 32, 32, 32 and 32 batches and still fetch 289 images in total with three slots apiece. Both counts attain their lower bounds: 257 batches across eight workers require one to receive at least 33, and the assignments reference 289 distinct paper images.

The batch-balanced plan gives two workers 43 image attachments apiece. With `--workers 8 --balance-images`, schedule papers first by attachments beyond the first in each batch, then by batch count, both descending. Assign each paper to the worker with the fewest attachments so far, then the fewest batches, then lowest worker number. The resulting maxima are 41 attachments and 33 batches. Both attain the ceiling of their respective averages (322 attachments and 257 batches across eight workers). This counts an attachment each time a question requests it, regardless of whether the executor has cached the image.

Save the figure planner's JSON as `plan.json`, then run:

```python
import json
from collections import OrderedDict
from itertools import groupby
from pathlib import Path

batches = json.loads(Path("plan.json").read_bytes())["batches"]

def fetches(stream, slots):
    cache = OrderedDict()
    total = 0
    for batch in stream:
        for name in batch["images"]:
            key = (batch["paperId"], name)
            if key in cache:
                cache.move_to_end(key)
            else:
                total += 1
                cache[key] = None
                if len(cache) > slots:
                    cache.popitem(last=False)
    return total

assert [fetches(batches, slots) for slots in range(4)] == [322, 303, 293, 289]
round_robin = [batches[i::8] for i in range(8)]
by_paper = [[] for _ in range(8)]
for _, group in groupby(batches, key=lambda batch: batch["paperId"]):
    min(by_paper, key=len).extend(group)
for streams in (round_robin, by_paper):
    print(sum(fetches(stream, 3) for stream in streams), max(map(len, streams)))
# 322 33
# 289 34
```

### How many providers could handle a long PDF review?

Suppose a researcher wants a worker to read a PDF, use tools to check a citation, and return an answer. Budget 32,768 input tokens and 4,096 output tokens. In the pinned December 9 snapshot, 48 nondeprecated candidate listings advertised both PDF input and tool calling at zero base input and output prices. Nine published sufficient input, output and combined context limits. **All nine came from one provider ID, `gitlab`.** An outage of that provider would leave zero candidates with documented capacity in this snapshot.

The other 39 listings published sufficient output and context limits but lacked an explicit input limit. Thirteen belonged to GitLab itself. A researcher looking for a second provider could investigate the other **26 listings across 14 provider IDs**. None used the exact catalog key of any of the nine fits. Before assigning a paper, check account eligibility and test PDF ingestion and citation accuracy on a known passage. This replay measures catalog coverage only.

GitLab's terms narrow the result further. On December 9, 2026, its documentation said the Duo Agent Platform requires GitLab Credits. Free namespaces can buy credits, and eligible evaluators can request temporary credits valid for 30 days. The nine listings therefore establish zero verified recurring free routes for a new Free namespace in this PDF study. [Duo access requirements](https://docs.gitlab.com/user/duo_agent_platform/turn_on_off/) and [GitLab credit terms](https://docs.gitlab.com/subscriptions/gitlab_credits/)

From the package root, use the raw `catalog.json` with SHA-256 `8134896cbe6226b484d0833b5b0de4313fcb1d2eb489368c4fcbd8570faabf89`. The first command lists the candidates. The second narrows them to the nine with sufficient documented limits and reports the 39 missing input limits.

```sh
node bin/free-sidekick.mjs discover leads --exclude-deprecated --input-modality pdf catalog.json
node bin/free-sidekick.mjs discover leads --exclude-deprecated --input-modality pdf --token-budget 32768,4096 catalog.json
```

### Which models still have a lead when matching catalogs drop out together?

A host looking for a fallback could count every provider ID that lists the requested model. In the December 9 shortlist, 48 of 232 model keys had at least two provider IDs. What if all providers with exactly the same set of shortlisted keys disappeared together? Only **29 keys** had a listing outside every such group. The other 19 appeared under multiple provider IDs with identical shortlists. For example, dropping both Alibaba token-plan listings removed 10 of their 19 keys from the shortlist. All four Kimi keys disappeared when its two matching listings dropped out.

Run this from the package root with the pinned shortlist. Equality here uses the complete set of shortlisted model keys for each provider. This hypothetical outage tests the fallback inventory. Establishing operational independence would require evidence about the providers' actual infrastructure.

```python
import json
from collections import defaultdict
from pathlib import Path

leads = json.loads(Path("bench/receipts/models-dev-shortlist-2026-12-09.json").read_bytes())["leads"]
providers_by_key = defaultdict(set)
lists_by_key = defaultdict(set)
for lead in leads:
    keys = frozenset(lead["models"])
    for key in keys:
        providers_by_key[key].add(lead["catalogProviderId"])
        lists_by_key[key].add(keys)

multiple_providers = {key for key, ids in providers_by_key.items() if len(ids) > 1}
survive = {key for key, lists in lists_by_key.items() if len(lists) > 1}
assert survive <= multiple_providers
print(len(providers_by_key), len(multiple_providers), len(survive), len(multiple_providers - survive))
# 232 48 29 19
```

### How much context does a provider discovery count need?

The December 9 Models.dev snapshot with SHA-256 `c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e` contains 10,051 model listings under 329 provider IDs. On Minions revision `32fd7f07`, excluding explicitly deprecated listings leaves 302 candidate provider/model pairs under 63 provider IDs absent by exact ID from the registry. For a host deciding whether the review queue is empty, the summary gives the same counts and snapshot digest as the full output.

| CLI output | UTF-8 bytes | o200k_base tokens |
| --- | ---: | ---: |
| Full roster | 18,447 | 5,927 |
| Counts only | 240 | 101 |
| Full roster with API hostnames and model update dates | 59,119 | 19,712 |
| Counts with those flags | 240 | 101 |

A host that needs individual model IDs on every scan should request the roster directly. Fetching the summary and then the ordinary roster from the same saved snapshot sends 6,028 output tokens, 101 more than asking for the roster once. When counts answer the question on the first call, the host avoids 5,826 output tokens. This measures pretty-printed CLI stdout, including its final LF. It excludes prompts, provider requests and billing.

To replay, run the following Node CommonJS script from the checkout with the saved raw catalog path as its argument and `js-tiktoken@1.0.21` available to the script. A newer live catalog can give different counts.

```js
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const file = process.argv[2];
const args = ['bin/free-sidekick.mjs','discover','leads','--exclude-deprecated',file];
const counts = report => ({
  providers: report.leads.length,
  modelListings: report.leads.reduce((n, lead) => n + lead.models.length, 0)
});
for (const flags of [[], ['--show-api-host','--show-model-updates']]) {
  const run = extra => execFileSync(process.execPath, [...args,...flags,...extra]);
  const full = run([]), summary = run(['--summary']);
  const f = JSON.parse(full), s = JSON.parse(summary);
  assert.equal(s.sha256, 'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e');
  assert.equal(s.sha256, f.sha256);
  assert.deepEqual(s.leads, counts(f));
  for (const bytes of [full,summary]) {
    assert.equal(bytes.at(-1), 10);
    console.log(bytes.length, enc.encode(bytes.toString('utf8')).length);
  }
}
```

### When do separate provider lookups cost more context than one full roster?

Suppose the host already knows the exact provider IDs it wants to review. On the same saved catalog, query each of the 63 candidate providers once at revision `dbb45db7`, using `--exclude-deprecated`. Verify each result against the corresponding entry in the full roster before counting its stdout tokens. Individual outputs range from 152 to 438 tokens. Fetching all 63 separately uses 12,909 tokens for the same listings the full command returns in 5,927.

| Providers reviewed | Which output uses fewer tokens? |
| --- | --- |
| 1-22 | Separate lookups for every possible choice of providers |
| 23-35 | Depends on which providers are selected |
| 36-63 | One full roster for every possible choice of providers |

Sorting the responses by token count gives exact bounds for any subset of a given size. The 22 longest total 5,839 tokens. Adding the next longest raises the total to 6,031. The 35 shortest total 5,926, just one token below the full roster. Adding the next shortest brings that total to 6,116. This replay charges each CLI response once, including its final LF. It excludes the cost of obtaining the desired provider IDs, request text, cache effects and billing.

Run this CommonJS replay in the checkout with the same pinned catalog and tokenizer as above.

```js
const {execFileSync}=require('node:child_process'), assert=require('node:assert/strict');
const enc=require('js-tiktoken').getEncoding('o200k_base');
const args=['bin/free-sidekick.mjs','discover','leads','--exclude-deprecated',process.argv[2]];
const full=execFileSync(process.execPath,args),f=JSON.parse(full);
assert.equal(f.sha256,'c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e');
const costs = [];
for (const lead of f.leads) {
  const bytes = execFileSync(process.execPath,[...args,'--provider',lead.catalogProviderId]);
  const one = JSON.parse(bytes);
  assert.equal(one.sha256, f.sha256);
  assert.deepEqual(one.leads,[lead]);
  costs.push(enc.encode(bytes.toString('utf8')).length);
}
costs.sort((a,b) => a-b);
const fullTokens = enc.encode(full.toString('utf8')).length;
function firstAtLeastFull(order) {
  let sum = 0;
  for (const [index,cost] of order.entries()) {
    sum += cost;
    if (sum >= fullTokens) return [index+1,sum-cost,sum];
  }
}
console.log(costs.length, costs[0], costs.at(-1), costs.reduce((a,b)=>a+b,0));
console.log(firstAtLeastFull(costs),firstAtLeastFull(costs.slice().reverse()));
```

### Which PDF worker listings have room for the document and the answer?

A document-extraction task can need a long structured reply as well as a large context window. Start with the 48 tool-capable PDF listings in the December 9 snapshot that have zero listed input and output prices, exclude deprecated listings and use the registry at revision `6d8b00fe`. Here the prompt budget includes the document, instructions and tool definitions. The answer budget is the requested output allowance. The table counts provider/model listings.

| Prompt tokens | Answer tokens | Context fits both | Also meets output cap | Also explicitly meets input cap | Input cap unpublished among output fits |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 32,000 | 4,096 | 48 | 48 | 9 | 39 |
| 64,000 | 65,536 | 48 | 40 | 9 | 31 |
| 1,000,000 | 4,096 | 18 | 18 | 0 | 9 |

The Nova listing `nova-2-pro-v1` advertises a million-token context and a 64,000-token output cap. Its answer allowance falls 1,536 tokens short in the middle scenario. In the last scenario, nine of the 18 context fits publish an insufficient input cap. For example, GitLab's `duo-chat-gpt-5-4` offers a 1,050,000-token context and a 922,000-token input cap. The remaining nine omit a separate input cap, so their eligibility needs provider evidence. These are catalog limits for hypothetical budgets. Actual PDF tokenization, account access and inference were unmeasured.

Run the following Python replay from the checkout with the raw catalog path as its argument.

```python
import hashlib, json, sys
from pathlib import Path

raw = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(raw).hexdigest() == "c336cbf9ed3f9f21797e6e76f16cdc4c05e8afe23c5cf696dcea60fb0c0fed8e"
known = {p["id"] for p in json.loads(Path("providers.json").read_bytes())}
rows = []
for provider, listing in json.loads(raw).items():
    if provider in known:
        continue
    for model in listing["models"].values():
        cost = model.get("cost", {})
        if (model.get("tool_call") is True and model.get("status") != "deprecated"
                and "pdf" in model.get("modalities", {}).get("input", [])
                and all(type(cost.get(k)) in (float, int) and cost[k] == 0 for k in ("input", "output"))):
            rows.append(model["limit"])
assert len(rows) == 48
for prompt, answer in [(32000, 4096), (64000, 65536), (1000000, 4096)]:
    context = [r for r in rows if r["context"] >= prompt + answer]
    output = [r for r in context if r["output"] >= answer]
    explicit = sum(r.get("input", 0) >= prompt for r in output)
    unknown = sum("input" not in r for r in output)
    print(prompt, answer, len(context), len(output), explicit, unknown)
```

### How many free model options share the same upstream provider?

The 9 December catalog observation contained **11 eligible model IDs and eight distinct upstream provider names**. Ten models listed one named provider each. Only `meta/muse-ember-1.1:free` listed two, Google and Meta. Four different Nemotron model IDs all listed Nvidia alone, so switching between those four would still rely on the same named upstream. Google AI Studio was the sole provider listed for both Gemma models.

This is a dependency count over the catalog's exact provider names. It preserves the distinct labels Google and Google AI Studio. It makes no assumption about independent infrastructure, actual availability during an outage, free quota shared between IDs, or direct account access outside OpenRouter. A coordinator choosing a fallback can inspect both the model ID and its eligible endpoint providers.

The [saved observation](bench/receipts/openrouter-free-endpoint-providers.json) retains the timestamp, catalog source, eligible model IDs, their provider names and endpoint sources. Save the following as `count-upstreams.cjs` and run `node count-upstreams.cjs bench/receipts/openrouter-free-endpoint-providers.json` from the checkout. The same counter accepts fresh `discover openrouter` JSON. A model with no published provider names contributes no association.

```js
const fs = require('node:fs');
const snapshot = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
const providers = new Map();
for (const {model, providers: names} of snapshot.models) {
  const distinct = new Set(names);
  for (const name of distinct) {
    if (!providers.has(name)) providers.set(name, {listed: 0, sole: 0});
    const row = providers.get(name);
    row.listed++;
    if (distinct.size === 1) row.sole++;
  }
}
console.table(Object.fromEntries(providers));
```

### Which five destinations should a worker audit for missing arrival delays?

Suppose the host knows this month's scheduled destinations and can assign five destination audits per month across all three airports. Before opening the arrival-delay fields, it can rank destinations by last month's missing-delay counts or by this month's scheduled flight volume. The replay breaks ties by destination ID, treats an unseen destination's prior count as zero, and uses January only as history.

| Five destinations selected each month | Flight rows in the assigned audits | Missing delays found out of 8,824 |
|---|---:|---:|
| Most missing delays last month | 59,396 | 2,301 (26.1%) |
| Most scheduled flights this month | 74,695 | 1,791 (20.3%) |
| Most missing delays this month, known in hindsight | 58,532 | 2,537 (28.8%) |

Across the eleven February–December decisions, the prior-month rule found more missing delays in ten months and fewer in one. It found 510 additional missing values while sending workers 15,299 fewer flight rows than the volume rule. For February it selected DFW, DCA, ORD, RDU and BOS from January's counts and found 319 missing delays. All policies have the same budget of 55 destination-month assignments. Row counts describe the selected work; elapsed time, inference tokens and billing were unmeasured. The hindsight result is the maximum under this destination-count budget.

```python
import csv
from collections import Counter
from hashlib import sha256
from pathlib import Path

source = Path("flights.csv")
assert sha256(source.read_bytes()).hexdigest() == "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
scheduled, missing = Counter(), Counter()
with source.open(encoding="utf-8", newline="") as f:
    for row in csv.DictReader(f):
        key = (int(row["month"]), row["dest"])
        scheduled[key] += 1
        missing[key] += row["arr_delay"] == ""

def shortlist(destinations, counts, month):
    return sorted(destinations, key=lambda d: (-counts[month, d], d))[:5]

found, inspected = Counter(), Counter()
available = 0
comparisons = Counter()
for month in range(2, 13):
    roster = [dest for m, dest in scheduled if m == month]
    plans = {"prior": shortlist(roster, missing, month - 1),
             "volume": shortlist(roster, scheduled, month),
             "oracle": shortlist(roster, missing, month)}
    hits = {name: sum(missing[month, d] for d in ids) for name, ids in plans.items()}
    assert hits["oracle"] >= max(hits.values())
    found.update(hits)
    for name, ids in plans.items():
        inspected[name] += sum(scheduled[month, d] for d in ids)
    comparisons[(hits["prior"] > hits["volume"]) - (hits["prior"] < hits["volume"])] += 1
    available += sum(missing[month, d] for d in roster)
    if month == 2:
        print(month, plans["prior"], hits)
print(available, dict(found), dict(inspected), dict(comparisons))
```

### What if the coordinator only learns results from the destinations it audits?

Start with all January counts. From February onward the coordinator knows the current schedule but receives missing-delay counts for just its five chosen destinations. It ranks each destination by its last observed count, keeps that count until the destination is audited again, and assigns zero to a destination it has never observed. An optional refresh slot goes to the least recently observed remaining destination, breaking ties by higher current scheduled volume and then destination ID. A never-observed destination is the oldest.

| Refresh slots out of five | Distinct destinations audited after January | Rows inspected | Missing delays found |
|---:|---:|---:|---:|
| 0 | 11 | 58,051 | 2,333 |
| 1 | 19 | 49,754 | 2,040 |
| 2 | 27 | 47,519 | 1,775 |

On this export, reserving one refresh slot reached eight additional destinations and found 293 fewer missing values across the 55 assignments. With zero refresh slots the coordinator found 32 more than the preceding rule that always used complete prior-month counts (2,301). That comparison concerns two selection rules on a single year. It does not establish a general advantage for stale data. All policies use the current month's outcomes only after freezing its five assignments. January initialization costs are excluded.

Run after building `scheduled` and `missing` in the preceding replay.

```python
for refresh_slots in (0, 1, 2):
    latest = {d: (1, missing[1, d]) for m, d in scheduled if m == 1}
    visited = set()
    found = inspected = 0
    for month in range(2, 13):
        roster = [d for m, d in scheduled if m == month]
        ranked = sorted(roster, key=lambda d: (-latest.get(d, (0, 0))[1], d))
        chosen = ranked[:5 - refresh_slots]
        remainder = [d for d in roster if d not in chosen]
        remainder.sort(key=lambda d: (latest.get(d, (0, 0))[0], -scheduled[month, d], d))
        chosen.extend(remainder[:refresh_slots])
        assert len(set(chosen)) == 5
        for d in chosen:
            count = missing[month, d]
            latest[d] = (month, count)
            visited.add(d)
            found += count
            inspected += scheduled[month, d]
    print(refresh_slots, len(visited), inspected, found)
```

### Is it worth collecting January counts before assigning the first audit?

Keep the five-audit monthly budget and vary only what the coordinator knows when February starts. In every arm, rank by last observed missing count (zero for unseen destinations), then current scheduled volume, then destination ID. Using volume to break ties gives the cold-start worker a schedule-based first assignment. This tie rule differs from the preceding replay. Each arm learns only from its own assignments after initialization.

| January initialization | January rows inspected | January missing found | February–December rows inspected | February–December missing found |
|---|---:|---:|---:|---:|
| No audit | 0 | 0 | 70,271 | 1,776 |
| Audit five busiest January destinations | 6,246 | 109 | 70,271 | 1,776 |
| Audit all 94 January destinations | 27,004 | 606 | 58,085 | 2,308 |

The five busiest January audits contributed 109 January findings but left every subsequent monthly assignment identical to the cold start. Complete initialization found 532 more missing values in February–December while reducing the later workload by 12,186 rows. Charging the full January scan brings its total to 85,089 rows, or 14,818 more than the cold start. These comparisons measure inspected rows and findings. They do not estimate agent tokens.

Run with the preceding `scheduled`, `missing` and `shortlist` definitions.

```python
january = sorted(d for m, d in scheduled if m == 1)
assignments = {}
for label, starting_ids in (("none", []), ("five busiest", shortlist(january, scheduled, 1)),
                            ("all", january)):
    last_seen = {d: missing[1, d] for d in starting_ids}
    startup_rows = sum(scheduled[1, d] for d in starting_ids)
    startup_hits = sum(last_seen.values())
    rows = hits = 0
    visited = set()
    assignments[label] = []
    for month in range(2, 13):
        roster = [d for m, d in scheduled if m == month]
        chosen = sorted(roster, key=lambda d: (-last_seen.get(d, 0), -scheduled[month, d], d))[:5]
        assignments[label].append(set(chosen))
        for d in chosen:
            last_seen[d] = missing[month, d]
            visited.add(d)
            rows += scheduled[month, d]
            hits += last_seen[d]
    print(label, len(starting_ids), startup_rows, startup_hits, len(visited), rows, hits)
assert assignments['none'] == assignments['five busiest']
```

### What does batching five monthly audit assignments save on the wire?

A worker with access to every destination assigned that month can receive all five destination IDs in one request and return five keyed missing-delay counts. Each request and reply includes the month. Keys allow the coordinator to match the results even when the worker returns the rows in a different order.

| Prior history at February start | Separate request / reply tokens | Batched request / reply tokens | Total tokens saved |
|---|---:|---:|---:|
| None | 308 / 418 | 198 / 352 | 176 of 726 (24.2%) |
| Complete January counts | 316 / 426 | 206 / 360 | 176 of 742 (23.7%) |

The eleven months required 55 separate requests and 55 replies, or 11 batched requests and 11 replies. The five-busiest January initialization has exactly the same assignments as the cold start and therefore the same subsequent packet costs. These are compact JSON body tokens including one LF per message, measured with `js-tiktoken@1.0.21` and `o200k_base`. The comparison excludes January setup, prompts, tool envelopes, internal worker processing and retries. It assumes the same pinned export and the same audit question on both sides.

Run with the assignment sets above and the earlier `body` and `token_cost` helpers.

```python
for label in ("none", "all"):
    single_requests, single_replies, batch_requests, batch_replies = [], [], [], []
    for month, destinations in enumerate(assignments[label], 2):
        ids = sorted(destinations)
        expected = {d: missing[month, d] for d in ids}
        for d in ids:
            single_requests.append(body(month, d))
            single_replies.append(body(month, d, expected[d]))
        request = body(month, ids)
        m, requested = json.loads(request)
        reply = body(m, [[d, missing[m, d]] for d in requested])
        batch_requests.append(request)
        batch_replies.append(reply)
        received_month, pairs = json.loads(reply)
        assert received_month == month and len(pairs) == len(ids)
        assert dict(reversed(pairs)) == expected
    print(label, [token_cost(rows) for rows in
                  (single_requests, single_replies, batch_requests, batch_replies)])
```

### When should the coordinator retry only the missing destinations?

For each of the eleven cold-start months above, omit every possible nonempty subset of the five destination counts from the first reply. The coordinator can read the partial JSON reply, keep the keyed counts it received, and request the missing IDs. All 341 scenarios reconstruct the five original counts exactly.

| Counts omitted | Scenarios | Retry missing IDs | Repeat whole batch | Five individual exchanges, all successful |
|---:|---:|---:|---:|---:|
| 1 | 55 | 3,388 | 5,192 | 3,630 |
| 2 | 110 | 7,062 | 9,768 | 7,260 |
| 3 | 110 | 7,348 | 9,152 | 7,260 |
| 4 | 55 | 3,817 | 4,268 | 3,630 |
| 5 | 11 | 803 | 803 | 726 |

Each column sums serialized message-body tokens across the scenarios in that row using the tokenizer above. Both retry strategies pay for the first request and partial reply. Requesting missing IDs saves tokens over repeating the batch whenever the first reply contains any counts. Compared with five successful individual exchanges, the selective retry still saves 242 tokens in aggregate when one count is missing and 198 when two are missing. At three omissions it costs 88 extra. These scenarios measure the cost conditional on an omission count. Estimating production savings would also require observed omission frequencies. The decoder assumes a complete JSON reply with valid, unique destination IDs and accurate counts.

Run after defining the cold-start assignments and the same body and token-count helpers.

```python
from itertools import combinations

for omitted_count in range(1, 6):
    selective, repeat_all, singles = [], [], []
    trials = 0
    for m, chosen in enumerate(assignments["none"], 2):
        ids = sorted(chosen)
        truth = {d: missing[m, d] for d in ids}
        request = body(m, ids)
        full = body(m, sorted(truth.items()))
        for omitted in combinations(ids, omitted_count):
            partial = body(m, [[d, truth[d]] for d in ids if d not in omitted])
            received_month, received = json.loads(partial)
            assert received_month == m
            saved = dict(received)
            retry = body(m, sorted(set(ids) - saved.keys()))
            retry_month, retry_ids = json.loads(retry)
            reply = body(retry_month, [[d, missing[retry_month, d]] for d in retry_ids])
            month_back, returned = json.loads(reply)
            assert month_back == m and saved.keys().isdisjoint(dict(returned))
            assert saved | dict(returned) == truth
            selective.extend([request, partial, retry, reply])
            repeat_all.extend([request, partial, request, full])
            for d in ids:
                singles.extend([body(m, d), body(m, d, truth[d])])
            trials += 1
    print(omitted_count, trials, token_cost(selective), token_cost(repeat_all), token_cost(singles))
```

### How many destination replies settle a monthly missing-delay threshold?

Suppose the coordinator already has a fixed five-destination roster and the scheduled flight count for each destination. It needs to know whether at least K flights on that roster lack an arrival delay. Each worker can return its destination's exact missing count. The counts received so far give a lower bound. Adding the scheduled flights at destinations still outstanding gives an upper bound. Stop as soon as the lower bound reaches K or the upper bound falls below K.

The replay uses the eleven February–December cold-start rosters above. Requesting all five counts each month takes 55 replies. The last two columns sum the best and worst orders found by checking all 120 permutations separately for each month.

| K | Months meeting K (of 11) | Replies in destination-name order | Replies busiest first | Fewest possible | Most possible |
|---:|---:|---:|---:|---:|---:|
| 100 | 8 | 42 | 34 | 32 | 48 |
| 150 | 6 | 51 | 46 | 42 | 53 |
| 200 | 3 | 54 | 49 | 49 | 54 |

In February, the first two destinations by scheduled volume were ATL and ORD. Their replies reported 55 and 88 missing delays, enough to settle K = 100. BOS reported 82 more, settling K = 150 and K = 200 on the third reply. All 3,960 month, threshold and order combinations reproduced the full-count verdict. Busiest-first uses only schedule information available before the first request.

These counts apply to sequential requests for an already chosen roster. The earlier adaptive assignment process uses all five exact counts to choose the following month's roster. If the coordinator also owns that job, it may still need the skipped replies. A worker handling all five destinations in one batch also has a different message and latency cost.

Run with the cold-start assignments, schedule and missing counts above.

```python
from itertools import permutations

def requests_until_decided(month, order, threshold):
    lower = 0
    upper = sum(scheduled[month, d] for d in order)
    used = 0
    for d in order:
        if lower >= threshold or upper < threshold:
            break
        count = missing[month, d]
        lower += count
        upper -= scheduled[month, d] - count
        used += 1
    assert lower >= threshold or upper < threshold
    return used, lower >= threshold

for threshold in (100, 150, 200):
    totals = [0] * 4
    positives = 0
    for month, roster in enumerate(assignments["none"], 2):
        expected = sum(missing[month, d] for d in roster) >= threshold
        positives += expected
        by_name = sorted(roster)
        by_volume = sorted(roster, key=lambda d: (-scheduled[month, d], d))
        counts = []
        for order in permutations(by_name):
            used, verdict = requests_until_decided(month, order, threshold)
            assert verdict == expected
            counts.append(used)
        row = [requests_until_decided(month, order, threshold)[0] for order in (by_name, by_volume)]
        for i, n in enumerate(row + [min(counts), max(counts)]):
            totals[i] += n
    print(threshold, positives, *totals)
```

### Does stopping early change next month's audit roster?

Let the coordinator choose the five destinations again each month using only its own reply history. It starts February with no counts. A destination skipped this month retains its last observed count. For an unseen destination the scheduling score starts at zero. Ask the busiest selected destination first and stop once the preceding bounds settle the threshold. A full-audit control updates all five counts every month.

| Threshold | Replies | Flight rows audited | Missing delays in received counts | Months with a different roster vs. control | Monthly verdicts changed vs. control |
|---|---:|---:|---:|---:|---:|
| Full audit control | 55 | 70,271 | 1,776 | 0 | — |
| 100 | 36 | 50,464 | 1,216 | 9 | 0 |
| 150 | 46 | 62,950 | 1,507 | 9 | 0 |
| 200 | 49 | 63,832 | 1,620 | 0 | 0 |

At 100, early stopping saved 19 replies and audited 19,807 fewer flight rows. The full-count control recorded 560 more missing delays. The first roster change came in April, when the coordinator chose LAX in place of FLL. Allowing the roster to change took 36 replies across the eleven months, two more than stopping on the fixed rosters in the preceding table. Every threshold decision was exact for its assigned roster. Agreement with the control across different rosters is an observation on this export and could change on another schedule.

Run with the preceding stopping rule and cold-start assignments.

```python
for threshold in (100, 150, 200):
    last_seen = {}
    replies = rows = found = changed = flipped = 0
    first_change = None
    for month, full_roster in enumerate(assignments["none"], 2):
        available = [d for m, d in scheduled if m == month]
        chosen = sorted(available, key=lambda d: (-last_seen.get(d, 0), -scheduled[month, d], d))[:5]
        order = sorted(chosen, key=lambda d: (-scheduled[month, d], d))
        used, verdict = requests_until_decided(month, order, threshold)
        for d in order[:used]:
            last_seen[d] = missing[month, d]
            rows += scheduled[month, d]
            found += last_seen[d]
        replies += used

        # Full counts below are for scoring only.
        assert verdict == (sum(missing[month, d] for d in chosen) >= threshold)
        flipped += verdict != (sum(missing[month, d] for d in full_roster) >= threshold)
        if set(chosen) != full_roster:
            changed += 1
            if first_change is None:
                first_change = (month, sorted(full_roster - set(chosen)), sorted(set(chosen) - full_roster))
    print(threshold, replies, rows, found, changed, flipped, first_change)
```

### When can parallel audit requests save a round without spending another reply?

On the same eleven fixed cold-start rosters, dispatch requests in busiest-first order. Each wave assigns one worker per destination. Wait for the whole wave, update the missing-delay bounds, and send another wave only if the threshold is still unresolved. With five destinations there are four possible places to insert a wait, giving 16 fixed dispatch plans. The replay checks all 528 monthly decisions (16 plans × 11 months × 3 thresholds) against complete counts.

| Missing-delay threshold | One at a time | Two, two, one | Three, two | All five at once |
|---:|---:|---:|---:|---:|
| 100 | 34 / 34 | 39 / 21 | 39 / 14 | 55 / 11 |
| 150 | 46 / 46 | 48 / 27 | 49 / 19 | 55 / 11 |
| 200 | 49 / 49 | 52 / 30 | 49 / 19 | 55 / 11 |

Each cell gives total destination replies / total rounds across eleven months. At 100, starting with three requests and holding two in reserve used the same 39 replies as starting with two, and saved seven rounds. At 200, starting with three kept the sequential total of 49 replies while removing 30 rounds. For that threshold, only two totals were undominated among the 16 plans: 49 replies in 19 rounds or 55 in 11. A plan is dominated if another plan improves one count without increasing the other.

Rounds measure dependencies between requests. Elapsed time also depends on runtime, provider concurrency and the slowest worker in each wave. The replay assumes all dispatched requests return and charges each reply, including those received after another reply in the same wave would have settled the question. The roster and threshold are fixed before dispatch.

Run with the cold-start assignments and monthly counts above.

```python
from itertools import combinations

def audit_waves(widths, threshold):
    replies = rounds = 0
    for month, roster in enumerate(assignments["none"], 2):
        order = sorted(roster, key=lambda d: (-scheduled[month, d], d))
        lower, upper = 0, sum(scheduled[month, d] for d in order)
        offset = 0
        for width in widths:
            if lower >= threshold or upper < threshold:
                break
            for d in order[offset:offset + width]:
                count = missing[month, d]
                lower += count
                upper -= scheduled[month, d] - count
            replies += width
            rounds += 1
            offset += width
        assert lower >= threshold or upper < threshold
        assert (lower >= threshold) == (sum(missing[month, d] for d in roster) >= threshold)
    return replies, rounds

for threshold in (100, 150, 200):
    policies = {}
    for n in range(5):
        for cuts in combinations(range(1, 5), n):
            ends = (0, *cuts, 5)
            widths = tuple(b - a for a, b in zip(ends, ends[1:]))
            policies[widths] = audit_waves(widths, threshold)
    frontier = sorted({p for p in policies.values() if not any(
        q != p and q[0] <= p[0] and q[1] <= p[1] for q in policies.values())})
    print(threshold, policies[1, 1, 1, 1, 1], policies[2, 2, 1], policies[(5,)], frontier)
    print([(p, min(w for w in policies if policies[w] == p)) for p in frontier])
```

### Can a stale destination count pass the audit checks?

Keep the same eleven monthly rosters. Replace exactly one destination's reply with its previous month's count, leaving the other four current. All 55 substituted counts fit within that destination's current scheduled volume. With destination alone as the partition ID, the checker accepts every packet.

| Threshold | False yes | False no | Stale packets rejected with month in the ID |
|---:|---:|---:|---:|
| 100 | 5 | 1 | 55 of 55 |
| 150 | 0 | 2 | 55 of 55 |
| 200 | 0 | 0 | 55 of 55 |

In August the five destinations totaled 90 missing delays. Substituting July's ATL count of 63 for August's 19 raised the reported total to 134, enough to reverse the decision at 100. A partition ID of `07/ATL` in the original worker reply lets the August coordinator reject it against its `08/ATL` roster. These short IDs work within this single-year pinned export. Across years or revised exports, include the year and snapshot identity as well. The worker must retain the ID from the assignment it actually processed. Relabeling a stale value with the current ID defeats this check.

Run from the package root with the cold-start assignments and monthly counts above.

```python
from pathlib import Path
from runpy import run_path

decide = run_path(str(Path("bench/check-partition-threshold.py")))["decide"]
for threshold in (100, 150, 200):
    false_yes = false_no = rejected = 0
    first = None
    for month, chosen in enumerate(assignments["none"], 2):
        ids = sorted(chosen)
        roster = [(d, scheduled[month, d]) for d in ids]
        scoped_roster = [(f"{month:02}/{d}", size) for d, size in roster]
        truth = sum(missing[month, d] for d in ids)
        for stale in ids:
            assert scheduled[month - 1, stale] > 0
            rows = [(d, month - (d == stale)) for d in ids]
            counts = [(d, missing[m, d]) for d, m in rows]
            result = decide(roster, counts, threshold)
            observed = result["verdict"] == "yes"
            assert result["lower"] == result["upper"] == sum(c for _, c in counts)
            if observed != (truth >= threshold):
                false_yes += observed
                false_no += not observed
                if first is None:
                    first = (month, stale, missing[month, stale], missing[month-1, stale],
                             truth, result["lower"])
            scoped_counts = [(f"{m:02}/{d}", missing[m, d]) for d, m in rows]
            try:
                decide(scoped_roster, scoped_counts, threshold)
            except ValueError as exc:
                assert "Unknown partition" in str(exc)
                rejected += 1
            else:
                raise AssertionError("stale partition accepted")
    print(threshold, false_yes, false_no, rejected, first)
```

### Can a coordinator reopen a saved study after the benchmark grows?

For each of the 247 section links in `b9fc8c88`, check its original heading line and SHA-256 against the 371 sections in `5a4f08a1`. Six still opened directly. Another 238 had byte-identical text at a different line. The remaining three digests had no match. For example, the section starting at line 98 moved to line 200 with digest `fc31bec72164235f0f7ff236468ea39a1ca2b28b9d259541433a0d282315e83f`. A coordinator with a saved digest could therefore recover the exact text of 244 of the 247 sections across these revisions.

Run from a Git checkout containing both commits. The replay reads the stored LF blobs and checks every old digest against the shipped lookup on a disposable copy of the target revision.

```python
import hashlib, json, re, subprocess, tempfile
from collections import Counter, defaultdict
from pathlib import Path

old = 'b9fc8c8855757035ca848e3a4f1db4311b86c2f3'
new = '5a4f08a17a961ac25f4e4e4c78b220f3785c504c'
def blob(rev, name):
    return subprocess.check_output(['git', 'show', rev + ':' + name])
def sections(data):
    fence = None
    starts = []
    lines = data.split(b'\n')
    for i, line in enumerate(lines):
        mark = re.match(rb'^ {0,3}(`{3,}|~{3,})(.*)$', line)
        if fence:
            if mark and mark[1].startswith(fence) and not mark[2].strip():
                fence = None
        elif mark:
            fence = mark[1]
        elif re.match(rb'^ {0,3}#{1,6}\s+\S', line):
            starts.append(i)
    return {a+1: hashlib.sha256(b'\n'.join(lines[a:b]) + (b'\n' if b < len(lines) else b'')).hexdigest()
            for a, b in zip(starts, starts[1:] + [len(lines)])}
before = sections(blob(old, 'BENCHMARK.md'))
target = blob(new, 'BENCHMARK.md')
after = sections(target)
locations = defaultdict(list)
for line, digest in after.items():
    locations[digest].append(line)
counts = Counter()
example = None
for line, digest in before.items():
    if after.get(line) == digest:
        counts['direct'] += 1
    elif locations[digest]:
        counts['moved'] += 1
        if example is None:
            example = (line, locations[digest], digest)
    else:
        counts['absent'] += 1
print(len(before), len(after), dict(counts), example)
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root / 'bin').mkdir()
    (root / 'BENCHMARK.md').write_bytes(target)
    (root / 'bin/research.mjs').write_bytes(blob(new, 'bin/research.mjs'))
    script = """
import {locateSections} from './bin/research.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
for (const [digest, lines] of JSON.parse(readFileSync(0,'utf8'))) {
  const found = await locateSections(digest);
  assert.deepEqual(found.map(hit => hit.line),lines);
}
"""
    cases = [[digest, locations[digest]] for digest in sorted(set(before.values()))]
    subprocess.run(['node','--input-type=module','-e',script], cwd=root,
                   input=json.dumps(cases), text=True, check=True)
```

### How large should a research search page be?

A coordinator looking for the first few eligible studies can stop after the page containing the last heading it needs. On an LF export of commit `617410bf`, searching for `worker` with a 4,096-byte section cap yielded 133 headings in source order. All four page sizes returned exactly the same lines. Each table cell counts cumulative request and reply body tokens up to the indicated heading.

| Page limit | Pages for all headings | First heading | First 5 | First 20 | All 133 |
|---:|---:|---:|---:|---:|---:|
| 1 | 133 | 156 | 817 | 3,440 | 22,996 |
| 5 | 27 | 629 | 629 | 2,664 | 17,810 |
| 10 | 14 | 1,272 | 1,272 | 2,568 | 17,175 |
| 20 | 7 | 2,519 | 2,519 | 2,519 | 16,832 |

For one heading, limit 1 saved 2,363 tokens against limit 20. For the full list, limit 20 saved 6,164 tokens against limit 1. This measures scanning to a known depth. It does not measure relevance or section reads. Each request is a JSON string containing the resource URI, each response is the search report with its machine-specific file path normalized to `BENCHMARK.md`, and both bodies include a final LF. MCP framing and inference are outside the count.

Reproduce from an LF export of `617410bf` with `BENCHMARK.md` and `bin/research.mjs` from that revision. Run the following as a CommonJS script in the export root with `js-tiktoken` 1.0.21 available.

```js
(async () => {
  const {searchBenchmark} = await import('./bin/research.mjs');
  const {getEncoding} = require('js-tiktoken');
  const assert = require('node:assert/strict');
  const enc = getEncoding('o200k_base');
  const size = value => enc.encode(JSON.stringify(value) + '\n').length;
  let reference;
  for (const limit of [1, 5, 10, 20]) {
    let after, totalCost = 0, pages = 0;
    const lines = [], costs = {};
    do {
      const params = new URLSearchParams({q:'worker', maxBytes:'4096', limit:String(limit)});
      if (after !== undefined) params.set('afterLine',String(after));
      const uri = 'sidekick://research/search?' + params;
      const report = await searchBenchmark('worker',after,4096,'maxBytes',limit);
      const received = lines.length;
      lines.push(...report.matches.map(row => row.line));
      totalCost += size(uri) + size({...report,file:'BENCHMARK.md'});
      pages++;
      for (const target of [1,5,20,report.total])
        if (received < target && target <= lines.length) costs[target] = totalCost;
      after = report.nextAfterLine;
    } while (after !== undefined);
    assert.equal(new Set(lines).size,lines.length);
    if (reference) assert.deepEqual(lines,reference);
    else reference = lines;
    console.log(limit, pages, costs);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
```

### Does grouping still help with long question IDs in a paper review?

Give each worker one QASPER paper and ask for an answerability flag for every question whose annotators agreed. Here true means every recorded annotation marked the question answerable. This encoding replay takes verdicts from the pinned test archive. There were 1,287 eligible questions in 409 papers.

Using the original question IDs, reversed `[ID,boolean]` pairs took 35,341 reply tokens. Grouping the same IDs into false and true lists took 32,707. Grouping saved 2,634 tokens (7.5%), with 361 smaller replies, 48 ties and zero larger replies. Every question ID decoded to its original verdict. As a control, replacing IDs with zero-based decimal strings within each assignment gave 6,844 versus 4,210 tokens. Grouping saved exactly the same 2,634 tokens (38.5%) there. Long IDs consumed much of either reply. The short-ID control assumes both parties already hold the same paper-specific roster and can associate a reply with its assignment. Requests, roster distribution and inference are outside the measurement.

If the worker needs a separate mapping, send the original question IDs as one ordered JSON array per paper. The 409 roster bodies add 31,480 tokens. For one grouped reply per paper the short-ID exchange costs 35,690 tokens versus 32,707 with original IDs, an extra 2,983. For two same-sized reply rounds reusing each roster, the corresponding totals are 39,900 versus 65,414, saving 25,514. Two uses were the first strict saving on every paper individually. The second round is a reuse scenario priced at the observed reply lengths. It assumes the same worker retains the mapping between rounds. If the question packet already conveys that ordering, the separate roster cost does not apply.

When both sides already have the same full question IDs but may list them in different orders, they can independently derive a short label. Within each assigned paper, use the smallest positive prefix width that makes all its IDs distinct. One character sufficed for 326 papers, two for 75, three for seven and four for one. The grouped prefix replies cost 4,408 tokens, compared with 32,707 using full IDs and 4,210 using ordered decimal positions. The replay rebuilds the lookup from the IDs in reverse order and restores every full ID and verdict. Paper-local prefixes require the same assignment membership and a reply associated with its paper. A single width unique across all 1,287 eligible questions required five characters and cost 7,005 reply tokens. These counts assume the prefix rule has already been agreed.

To test a lost paper identifier, exchange complete replies between each unordered pair of the 409 papers (83,436 possible pairs). A swap passes coverage in both directions exactly when the two sets of reply IDs match. Decimal positions admitted 16,904 such swaps. In 4,581 of them at least one verdict changed, for 11,390 wrong answers counting both directions. Paper-local prefixes admitted 122 swaps, of which 15 changed verdicts (34 wrong answers). Even a swap with identical verdicts attributes the evidence to a different paper. The five-character corpus-wide prefixes admitted zero swaps in this pinned set, at 2,597 additional reply tokens over the paper-local prefixes. These are exhaustive misplaced-reply scenarios. They give no estimate of worker error rates.

For a coordinator receiving complete replies, every paper can use four characters on this snapshot. Raising the minimum paper-local width from one through five leaves 122, 5, 1, 0 and 0 accepted whole-paper swaps, respectively. The grouped reply costs are 4,408, 4,844, 5,462, 6,288 and 7,005 tokens. At four characters all 409 paper rosters are individually unambiguous and distinct from each other, saving 717 tokens against five characters. A partial reply has a different risk. Fourteen four-character prefixes belong to multiple papers, and three of those prefixes have both recorded verdicts. A coordinator receiving one such answer still needs the paper identity or a longer identifier.

Set `MINIONS_QASPER` to the pinned QASPER v0.3 test archive and run from an environment where Node can resolve `js-tiktoken` 1.0.21.

```python
import hashlib, json, os, subprocess, tarfile
from pathlib import Path

archive = Path(os.environ['MINIONS_QASPER'])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == '72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72'
with tarfile.open(archive) as t:
    papers = json.load(t.extractfile('qasper-test-v0.3.json'))
packets = []
for paper in papers.values():
    rows = []
    for q in paper['qas']:
        flags = {a['answer']['unanswerable'] for a in q['answers']}
        assert all(type(f) is bool for f in flags)
        if len(flags) == 1:
            rows.append([q['question_id'], not flags.pop()])
    if rows:
        packets.append(rows)
counter = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const packets = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const size = value => enc.encode(JSON.stringify(value) + '\\n').length;
const assert = require('node:assert/strict');
let setup = 0;
const breakEven = {};
function prefixWidth(ids) {
  for (let width = 1; width <= 40; width++) {
    if (new Set(ids.map(id => id.slice(0,width))).size === ids.length) return width;
  }
  throw Error('Duplicate question ID');
}
const globalWidth = prefixWidth(packets.flat().map(([id]) => id));
const widths = {};
let localTokens = 0, globalTokens = 0;
let shortPairs = 0, shortGrouped = 0;
let questions = 0, pairs = 0, grouped = 0, wins = 0, ties = 0, losses = 0;
for (const rows of packets) {
  const reply = rows.slice().reverse();
  const lists = [[], []];
  for (const [id, flag] of reply) lists[Number(flag)].push(id);
  const decoded = new Map(JSON.parse(JSON.stringify(lists)).flatMap((ids, i) => ids.map(id => [id, Boolean(i)])));
  assert.equal(decoded.size, rows.length);
  assert.deepEqual(rows.map(([id]) => [id, decoded.get(id)]), rows);
  const short = rows.map(([,flag], i) => [String(i), flag]).reverse();
  const shortLists = [[], []];
  for (const [id, flag] of short) shortLists[Number(flag)].push(id);
  shortPairs += size(short); shortGrouped += size(shortLists);
  const ids = rows.map(([id]) => id);
  const width = prefixWidth(ids);
  widths[width] = (widths[width] || 0) + 1;
  const lookup = new Map(ids.slice().reverse().map(id => [id.slice(0,width),id]));
  const prefixes = lists.map(group => group.map(id => id.slice(0,width)));
  const recovered = JSON.parse(JSON.stringify(prefixes)).map(group => group.map(prefix => lookup.get(prefix)));
  assert.deepEqual(recovered, lists);
  localTokens += size(prefixes);
  globalTokens += size(lists.map(group => group.map(id => id.slice(0,globalWidth))));
  const rosterBody = JSON.stringify(rows.map(([id]) => id)) + '\\n';
  const roster = JSON.parse(rosterBody);
  const restored = JSON.parse(JSON.stringify(shortLists)).map(ids => ids.map(id => roster[Number(id)]));
  assert.deepEqual(restored, lists);
  const rosterCost = enc.encode(rosterBody).length;
  setup += rosterCost;
  const saving = size(lists) - size(shortLists);
  assert.ok(saving > 0);
  const uses = Math.floor(rosterCost / saving) + 1;
  breakEven[uses] = (breakEven[uses] || 0) + 1;
  const p = size(reply), g = size(lists);
  pairs += p; grouped += g; questions += rows.length;
  if (g < p) wins++; else if (g === p) ties++; else losses++;
}
function swapStudy(keyFor) {
  const rosters = new Map();
  let acceptedPairs = 0, changedPairs = 0, wrongAnswers = 0;
  for (const rows of packets) {
    const width = prefixWidth(rows.map(([id]) => id));
    const answers = new Map(rows.map(([id,flag], i) => [keyFor(id,i,width),flag]));
    assert.equal(answers.size,rows.length);
    const signature = JSON.stringify([...answers.keys()].sort());
    const previous = rosters.get(signature) || [];
    for (const other of previous) {
      acceptedPairs++;
      const errors = [...answers].filter(([key,flag]) => other.get(key) !== flag).length;
      if (errors) changedPairs++;
      wrongAnswers += 2 * errors;
    }
    previous.push(answers);
    rosters.set(signature,previous);
  }
  return [acceptedPairs, changedPairs, wrongAnswers];
}
for (let floor = 1; floor <= globalWidth; floor++) {
  let tokens = 0, maxWidth = 0;
  for (const rows of packets) {
    const width = Math.max(floor, prefixWidth(rows.map(([id]) => id)));
    maxWidth = Math.max(maxWidth,width);
    const groups = [[], []];
    for (const [id,flag] of rows.slice().reverse()) groups[Number(flag)].push(id.slice(0,width));
    tokens += size(groups);
  }
  const swaps = swapStudy((id,i,width) => id.slice(0, Math.max(width,floor)));
  console.log('floor, max width, tokens, accepted swaps', floor, maxWidth, tokens, swaps[0]);
}
const owners = new Map();
for (const rows of packets) for (const [id,flag] of rows) {
  const prefix = id.slice(0,4);
  if (!owners.has(prefix)) owners.set(prefix, []);
  owners.get(prefix).push(flag);
}
const shared = [...owners.values()].filter(flags => flags.length > 1);
console.log('shared four-character prefixes, conflicting verdicts', shared.length,
            shared.filter(flags => new Set(flags).size > 1).length);
console.log('swaps', swapStudy((id,i) => String(i)),
            swapStudy((id,i,width) => id.slice(0,width)), swapStudy(id => id.slice(0,globalWidth)));
console.log(globalWidth, widths, localTokens, globalTokens);
console.log(setup, setup + shortGrouped, setup + 2 * shortGrouped, breakEven);
console.log(packets.length, questions, pairs, grouped, wins, ties, losses, shortPairs, shortGrouped);
"""
subprocess.run(['node','-e',counter], input=json.dumps(packets), text=True, check=True)
```

### How many reply tokens does grouping JSON Schema verdicts save?

A coordinator assigns one top-level draft2020-12 test group at a time and already knows the case order. Each worker gets string IDs equal to the zero-based case indexes within that group. Keep the group identity with the assignment because different groups reuse the same IDs. Across 364 assignments containing 1,245 cases, one `[ID,boolean]` pair per case used 6,589 reply tokens. Two lists of IDs, false first and true second, used 3,946. Grouping saved 2,643 tokens (40.1%) across these reply bodies. It was smaller on 321 assignments and tied on the other 43.

For assignments numbered 0 through 363, adding the compact release header costs five tokens per group. Prefixing every string case ID with the group number and a slash costs two tokens per case. The header costs less starting at three cases. Using it on all 364 groups costs 5,766 reply tokens versus 6,436 for always prefixing IDs. Using prefixes for the 191 one- or two-case groups and headers for the other 173 costs 5,489. The coordinator and worker must agree on the format and group number before the reply. The crossover was measured with these decimal IDs and this tokenizer.

The replay reverses case order in both formats, passes every grouped reply through the shipped validator, and compares its ordered output with the original fixture. The verdicts come from the archive. The experiment measures serialization and recovery of known answers. It excludes requests, model inference and billing.

From the package root, set `MINIONS_SCHEMA_ZIP` to the pinned JSON Schema Test Suite archive. Node must be able to resolve `js-tiktoken` 1.0.21.

```python
import hashlib, json, os, subprocess, tempfile
from pathlib import Path
from zipfile import ZipFile

archive = Path(os.environ['MINIONS_SCHEMA_ZIP'])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == 'c45536dc8df1f1e7c6081e742e0b80b60274d0eae39b6cf2ca9901431c3729f7'
assignments = []
with ZipFile(archive) as z:
    for name in sorted(z.namelist()):
        parts = name.split('/')
        if len(parts) != 4 or parts[1:3] != ['tests', 'draft2020-12'] or not name.endswith('.json'):
            continue
        for group in json.loads(z.read(name)):
            assignments.append([[str(i), case['valid']] for i, case in enumerate(group['tests'])])
counter = """
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const assert = require('node:assert/strict');
const spec = path.join(process.argv[1], 'spec.json');
const cli = 'skills/free-sidekick/validate-batch.mjs';
const stats = {groups:0, cases:0, pairs:0, grouped:0, smaller:0, tied:0, larger:0, header:0, prefixed:0, cheapestBound:0};
for (const rows of JSON.parse(fs.readFileSync(0, 'utf8'))) {
  const ids = rows.map(([id]) => id);
  const buckets = [[], []];
  for (const [id, flag] of rows.slice().reverse()) buckets[Number(flag)].push(id);
  const body = JSON.stringify(buckets) + '\\n';
  fs.writeFileSync(spec, JSON.stringify({ids, labels:[false,true]}));
  const decoded = execFileSync(process.execPath,[cli,'--boolean-groups',spec,'-'],{input:body});
  assert.deepEqual(JSON.parse(decoded),rows);
  const paired = enc.encode(JSON.stringify(rows.slice().reverse()) + '\\n').length;
  const grouped = enc.encode(body).length;
  const group = String(stats.groups);
  const headerBody = JSON.stringify({release:group}) + '\\n' + body;
  const prefixedBody = JSON.stringify(buckets.map(list => list.map(id => group + '/' + id))) + '\\n';
  const header = enc.encode(headerBody).length, prefixed = enc.encode(prefixedBody).length;
  assert.equal(header - grouped, 5);
  assert.equal(prefixed - grouped, 2 * ids.length);
  stats.header += header;
  stats.prefixed += prefixed;
  stats.cheapestBound += Math.min(header, prefixed);
  stats.groups++;
  stats.cases += rows.length;
  stats.pairs += paired;
  stats.grouped += grouped;
  stats[grouped < paired ? 'smaller' : grouped === paired ? 'tied' : 'larger']++;
}
console.log(stats);
"""
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(['node','-e',counter,tmp], input=json.dumps(assignments), text=True, check=True)
```

### Did a worker return the grouped verdicts and assignment header?

In one live synthetic trial, Groq served `openai/gpt-oss-120b` an eight-line capture covering six jobs. Two jobs changed status on retry. The worker read the capture and returned the requested release header and two ID lists. The strict grouped validator accepted the raw answer. An independent scan of the last status for each job agreed on all six verdicts. The receipt records two worker requests, 877 input tokens and 444 output tokens. This trial measured format compliance and accuracy on one capture. [Task, capture, raw reply and worker usage](bench/receipts/grouped-job-verdicts.json)

From the checkout, run `node --test --test-name-pattern="saved grouped job verdicts" benchmark.test.mjs` to rescore the saved answer offline. The test also swaps the two ID lists. Coverage still passes, but every verdict then disagrees with the capture.

### Can a complete Boolean reply belong to the wrong assignment?

With case IDs starting at zero in every group, two same-size groups have identical ID rosters. Among the 364 draft2020-12 assignments there are 14,641 unordered same-size pairs. Exchanging both replies in each pair would pass ID coverage in both directions. For 7,609 pairs it changes at least one verdict, producing 24,392 incorrect case verdicts summed across both directions of all such swaps. These counts describe possible assignment mix-ups under this ID scheme.

For example, zero-based group 0 of `additionalProperties.json` and group 10 of `const.json` each contain six cases. The shipped validator accepts either group's local-ID reply for the other, even though five of the six verdicts differ. Prefixing each case ID with the group's unique ordinal in the pinned roster lets the validator reject both crossed replies and accept both correctly routed ones. A host can also preserve assignment identity through a trusted request/reply association.

Run from the package root with `MINIONS_SCHEMA_ZIP` as above.

```python
from itertools import combinations
import hashlib, json, os, subprocess, tempfile
from pathlib import Path
from zipfile import ZipFile

archive = Path(os.environ['MINIONS_SCHEMA_ZIP'])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == 'c45536dc8df1f1e7c6081e742e0b80b60274d0eae39b6cf2ca9901431c3729f7'
groups = []
with ZipFile(archive) as z:
    for name in sorted(z.namelist()):
        parts = name.split('/')
        if len(parts) == 4 and parts[1:3] == ['tests', 'draft2020-12'] and name.endswith('.json'):
            for index, group in enumerate(json.loads(z.read(name))):
                groups.append((parts[-1], index, tuple(case['valid'] for case in group['tests'])))
same_width = changed = wrong = 0
example = None
for a, b in combinations(range(len(groups)), 2):
    left, right = groups[a][2], groups[b][2]
    if len(left) != len(right):
        continue
    same_width += 1
    errors = sum(x != y for x, y in zip(left, right))
    if errors:
        changed += 1
        wrong += 2 * errors
        if example is None:
            example = a, b
print(len(groups), same_width, changed, wrong)
a, b = example
print(groups[a], groups[b])
checker = 'skills/free-sidekick/validate-batch.mjs'
with tempfile.TemporaryDirectory() as tmp:
    spec = Path(tmp) / 'spec.json'
    for qualified in [False, True]:
        def ids(k):
            return [f'{k}/{i}' if qualified else str(i) for i in range(len(groups[k][2]))]
        for target, source in [(a,b), (b,a), (a,a), (b,b)]:
            spec.write_text(json.dumps(dict(ids=ids(target), labels=[False,True])), encoding='utf-8')
            buckets = [[], []]
            for key, flag in zip(ids(source), groups[source][2]):
                buckets[flag].append(key)
            result = subprocess.run(['node', checker, '--boolean-groups', str(spec), '-'],
                                    input=json.dumps(buckets), capture_output=True, text=True)
            if qualified and target != source:
                assert result.returncode == 1 and not result.stdout and 'Unexpected source ID' in result.stderr
            else:
                assert result.returncode == 0 and json.loads(result.stdout) == list(map(list, zip(ids(target), groups[source][2])))
```

### Can a test-suite coverage audit finish with one keyword file offline?

A maintainer asks whether at least half the cases in a JSON Schema draft are negative examples. Give one worker each top-level test file. The coordinator has the complete per-file case counts from the same revision, and each available worker returns the number of cases labeled `valid: false`. Count case occurrences within each draft, excluding optional subdirectories. This measures the composition of the fixtures. It requires no validator execution.

The pinned JSON Schema Test Suite archive has 267 top-level draft/file assignments across seven drafts, including draft-next. Withhold each file in turn and decide the threshold for its own draft. Round the required count up to the next integer when the percentage gives a fraction.

| Required negative share | Certified yes | Certified no | Needs the missing worker |
|---:|---:|---:|---:|
| 40% | 177 | 21 | 69 |
| 50% | 0 | 260 | 7 |
| 60% | 0 | 267 | 0 |

At 40% in draft-next, the target is 501 of 1,251 cases. With `additionalProperties.json` offline, the other files establish 495 negative examples. The worker only needs to confirm whether at least 6 of its 24 cases are negative. Its actual count is 12, so the draft passes. At 50%, a missing `format.json` leaves a different question: are at least 119 of its 133 cases negative? Its actual count is zero. A coordinator receiving either answer still needs the exact count if the next task asks for the precise share.

Run from the Minions package root with the pinned archive path as the first argument. The replay checks each verdict against every possible negative count for the missing file and verifies the final question against its recorded labels.

```python
import hashlib
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from runpy import run_path
from zipfile import ZipFile

archive = Path(sys.argv[1])
assert hashlib.sha256(archive.read_bytes()).hexdigest() == "c45536dc8df1f1e7c6081e742e0b80b60274d0eae39b6cf2ca9901431c3729f7"
decide = run_path("bench/check-partition-threshold.py")["decide"]
drafts = defaultdict(dict)
with ZipFile(archive) as z:
    for name in sorted(z.namelist()):
        parts = name.split("/")
        if len(parts) != 4 or parts[1] != "tests" or not name.endswith(".json"):
            continue
        groups = json.loads(z.read(name))
        flags = [case["valid"] for group in groups for case in group["tests"]]
        assert all(type(flag) is bool for flag in flags)
        drafts[parts[2]][parts[3]] = (len(flags), flags.count(False))

for percent in (40, 50, 60):
    decisions = Counter()
    first = None
    for draft, files in sorted(drafts.items()):
        total = sum(n for n, _ in files.values())
        invalid = sum(k for _, k in files.values())
        threshold = (percent * total + 99) // 100
        roster = [(name, n) for name, (n, _) in files.items()]
        for offline, (size, hidden) in files.items():
            replies = [(name, k) for name, (_, k) in files.items() if name != offline]
            result = decide(roster, replies, None, percent=percent)
            assert result["threshold"] == threshold and result["population"] == total
            verdict = result["verdict"]
            possible = {invalid - hidden + n >= threshold for n in range(size + 1)}
            assert possible == {"yes": {True}, "no": {False}, "unresolved": {False, True}}[verdict]
            decisions[verdict] += 1
            if verdict == "unresolved":
                needed = result["lastWorkerQuestion"]["atLeast"]
                assert (hidden >= needed) == (invalid >= threshold)
                if first is None:
                    first = draft, offline, total, invalid, threshold, size, hidden, needed
    print(percent, dict(decisions), first)
```

### Does averaging worker percentages preserve a test coverage decision?

At a 40% negative-example requirement, six of the seven drafts pass when each test case has one vote. Averaging the negative percentages of the individual keyword files gives zero passes. Both calculations use all 267 file replies from the same fixture set. The discrepancy comes entirely from the weight each file receives.

| Draft | Negative / total cases | Case-weighted share | Mean of file shares | Whole-percent targets with different verdicts |
|---|---:|---:|---:|---|
| draft3 | 160 / 435 | 36.78% | 35.33% | 36 |
| draft4 | 259 / 610 | 42.46% | 36.97% | 37–42 |
| draft6 | 358 / 822 | 43.55% | 39.48% | 40–43 |
| draft7 | 371 / 906 | 40.95% | 39.25% | 40 |
| draft2019-09 | 503 / 1,220 | 41.23% | 39.58% | 40–41 |
| draft2020-12 | 512 / 1,245 | 41.12% | 39.64% | 40–41 |
| draft-next | 507 / 1,251 | 40.53% | 39.09% | 40 |

For a case-level gate, request a negative count and a total case count from each worker, sum each column, then divide once. Use equal file weights when the requested measure is the average keyword-file share. The table rounds percentages for display. Exact fractions determine all 700 decisions (seven drafts at targets 1% through 100%), including the 17 that change with the weighting rule.

Run after building `drafts` from the pinned archive in the preceding replay.

```python
from fractions import Fraction

for draft, files in sorted(drafts.items()):
    rows = list(files.values())
    total = sum(n for n, _ in rows)
    negative = sum(k for _, k in rows)
    case_share = Fraction(negative, total)
    file_share = sum(Fraction(k, n) for n, k in rows) / len(rows)
    differing = [p for p in range(1, 101) if (100 * case_share >= p) != (100 * file_share >= p)]
    print(draft, len(rows), negative, total, round(float(100 * case_share), 2),
          round(float(100 * file_share), 2), differing)
```

### Can the coordinator recover exact counts from rounded file percentages?

Assume each keyword worker returns its exact case count and the negative share rounded to the nearest whole percent, with exact halves rounded upward. Enumerate the integer counts from zero through that file's case count and keep those that reproduce its display. All 267 file reports on these seven drafts identify a single count. Summing those counts recovers each draft's exact total and settles all 700 whole-percent decisions from the previous replay.

The result depends on the file sizes and observed percentages. With 200 cases and a display of 40%, both 79 and 80 negatives fit: 39.5% rounds up and 40% stays at 40%. At a target of 80 negatives those possibilities give different answers. The coordinator can ask whether the file has at least 80 negatives if it needs only that verdict.

Run with the same `drafts` mapping. The script prints the number of ambiguous files, lower and upper totals, and unresolved targets for each draft.

```python
for draft, files in sorted(drafts.items()):
    low = high = ambiguous = 0
    for size, negative in files.values():
        # Nearest whole percent, with exact halves rounded upward.
        shown = (200 * negative + size) // (2 * size)
        matches = [n for n in range(size + 1) if (200 * n + size) // (2 * size) == shown]
        assert negative in matches
        low += min(matches)
        high += max(matches)
        ambiguous += len(matches) > 1
    total = sum(n for n, _ in files.values())
    unresolved = [p for p in range(1, 101) if 100 * low < p * total <= 100 * high]
    print(draft, ambiguous, low, high, unresolved)
assert [n for n in range(201) if (200 * n + 200) // 400 == 40] == [79, 80]
```

### Did the negative-test share rise in files present in both drafts?

For a cross-draft review, have each worker return the draft, filename, total cases and negative cases. Join top-level files by exact filename. Recompute the case-weighted share twice: once for each entire draft and once using only the filenames present in both. The table gives the newer share minus the older share in percentage points. These are fixture populations from one pinned archive revision. A shared filename can contain different cases or have different semantics across drafts.

| Draft pair | Shared filenames | Whole-draft change (pp) | Change within shared filenames (pp) |
|---|---:|---:|---:|
| 3 → 4 | 22 | +5.677 | +4.942 |
| 4 → 6 | 30 | +1.093 | −0.022 |
| 6 → 7 | 36 | −2.603 | −2.302 |
| 7 → 2019-09 | 35 | +0.280 | −0.050 |
| 2019-09 → 2020-12 | 44 | −0.105 | −0.400 |
| 2020-12 → next | 46 | −0.597 | −0.230 |

Two of the six comparisons reverse direction. Draft 4 had 259 negative cases among 610. The same 30 filenames in draft 6 had 303 among 714, a slightly lower share despite the higher count. Six additional files contributed 55 negatives among 108 cases, including 30 among the 50 in `const.json`. Counting those files brings draft 6 to 358 among 822, above the draft 4 share. A coordinator that receives only one total per draft can report the overall change but cannot answer the shared-file question from those totals alone.

Run with the preceding `drafts` mapping. The replay reconciles the added, removed and shared totals in both directions and compares shares using exact fractions.

```python
from fractions import Fraction

def totals(files, names):
    return (sum(files[n][0] for n in names), sum(files[n][1] for n in names))

def share(counts):
    cases, negatives = counts
    return Fraction(negatives, cases)

order = ["draft3", "draft4", "draft6", "draft7", "draft2019-09", "draft2020-12", "draft-next"]
for left, right in zip(order, order[1:]):
    before, after = drafts[left], drafts[right]
    common = before.keys() & after.keys()
    added = totals(after, after.keys() - common)
    removed = totals(before, before.keys() - common)
    old_common, new_common = totals(before, common), totals(after, common)
    old_all, new_all = totals(before, before), totals(after, after)
    for i in range(2):
        assert old_all[i] == old_common[i] + removed[i]
        assert new_all[i] == new_common[i] + added[i]
    full_change = share(new_all) - share(old_all)
    common_change = share(new_common) - share(old_common)
    print(left, right, len(common), removed, added, old_common, new_common,
          round(float(100 * full_change), 3), round(float(100 * common_change), 3))
```

### Can a coordinator reuse a test verdict by fixture label across drafts?

A test description can survive a draft change even when the worker would receive a different schema or input. In the same pinned top-level fixtures, 1,337 distinct (filename, group description, case description) labels appear in multiple drafts. Of those, 1,273 refer to more than one schema/input pair. For example, the `dependencies.json` group `dependencies` and case `neither` use the empty object as input in drafts 3 and 4. The schema changes from `{"dependencies":{"bar":"foo"}}` to `{"dependencies":{"bar":["foo"]}}`. Both fixtures expect the input to pass, so comparing just the answer would miss the changed assignment.

Across all seven drafts there are 4,703 distinct schema/input pairs and 829 recur across drafts. None of those 829 pairs has conflicting recorded verdicts. That observation describes this fixture archive. It gives no guarantee for unseen inputs, changed reference documents or different dialects. For repeatable worker assignments, include the intended draft, pinned suite revision and the actual schema and input in the reuse check. Use the labels to locate candidate matches.

Run with the pinned `archive` from the outage replay. The comparison ignores object member order and preserves array order, JSON types and number spelling. It includes dialect declarations embedded in the schema.

```python
import json
from collections import defaultdict
from zipfile import ZipFile

def identity(value):
    if isinstance(value, dict):
        return ("object", tuple((k, identity(v)) for k, v in sorted(value.items())))
    if isinstance(value, list):
        return ("array", tuple(map(identity, value)))
    # JSON numbers were parsed into tagged tuples; keep booleans distinct.
    return (type(value).__name__, value)

def number(text):
    return ("number", text)

observations = defaultdict(lambda: defaultdict(set))
labels = defaultdict(dict)
with ZipFile(archive) as z:
    for name in sorted(z.namelist()):
        parts = name.split("/")
        if len(parts) != 4 or parts[1] != "tests" or not name.endswith(".json"):
            continue
        draft, filename = parts[2:]
        for group in json.loads(z.read(name), parse_int=number, parse_float=number):
            for case in group["tests"]:
                key = (identity(group["schema"]), identity(case["data"]))
                verdict = case["valid"]
                observations[key][draft].add(verdict)
                label = (filename, group["description"], case["description"])
                labels[label].setdefault(draft, set()).add(key)

shared = {k: by_draft for k, by_draft in observations.items() if len(by_draft) > 1}
internal = [(k, d) for k, ds in observations.items() for d, vs in ds.items() if len(vs) > 1]
mixed = {k: ds for k, ds in shared.items() if len(set.union(*ds.values())) > 1}
print(len(observations), len(shared), len(mixed), len(internal))
shared_labels = {k: ds for k, ds in labels.items() if len(ds) > 1}
changed = {k: ds for k, ds in shared_labels.items() if len(set.union(*ds.values())) > 1}
print(len(labels), len(shared_labels), len(changed))
example = ("dependencies.json", "dependencies", "neither")
assert len(set.union(*changed[example].values())) == 2
for d, keys in sorted(changed[example].items()):
    print(d, [sorted(observations[k][d]) for k in keys])
```

### Does removing the dialect declaration create a conflicting cached verdict?

Remove only the top-level `$schema` field from the preceding schema/input keys. The 4,703 distinct keys collapse to 1,828. Of those, 1,344 occur in more than one draft, and none have conflicting recorded verdicts in this archive. This measures what the published fixtures exercise; it does not establish that a worker can validate arbitrary inputs without knowing the dialect.

A second normalization exposes the risk. In the draft 7 and 2020-12 `ref.json` fixtures about sibling keywords, both schemas require the referenced value to be an array and put `maxItems: 2` beside the reference. The newer fixture uses `$defs` and a matching JSON Pointer. If a coordinator also rewrites that definition name and pointer to their older spellings, the two fixture schemas become identical. Their three inputs already match. The empty array passes both and a string fails both. For `{"foo":[1,2,3]}`, draft 7 records a pass and 2020-12 records a failure. Reusing either verdict under the other draft produces the wrong result. Keep the effective dialect in the assignment key even when normalizing how a schema is stored.

Run after the fixture identity replay. The final check compares the expected labels in the two archived fixtures; it makes no validator calls.

```python
reduced = defaultdict(lambda: defaultdict(set))
for (schema, data), by_draft in observations.items():
    if schema[0] == "object":
        schema = ("object", tuple((k, v) for k, v in schema[1] if k != "$schema"))
    for draft, verdicts in by_draft.items():
        reduced[schema, data][draft].update(verdicts)

shared_keys = {key: ds for key, ds in reduced.items() if len(ds) > 1}
conflicts = {key: ds for key, ds in shared_keys.items() if len(set.union(*ds.values())) > 1}
print(len(reduced), len(shared_keys), len(conflicts))

def sibling_fixture(z, draft, description):
    path = next(n for n in z.namelist() if n.endswith(f"/tests/{draft}/ref.json"))
    return next(g for g in json.loads(z.read(path)) if g["description"] == description)

with ZipFile(archive) as z:
    older = sibling_fixture(z, "draft7", "ref overrides any sibling keywords")
    newer = sibling_fixture(z, "draft2020-12", "ref applies alongside sibling keywords")

# Simulate a second normalization on just these two fixtures.
schema = json.loads(json.dumps(newer["schema"]))
del schema["$schema"]
schema["definitions"] = schema.pop("$defs")
assert schema["properties"]["foo"]["$ref"] == "#/$defs/reffed"
schema["properties"]["foo"]["$ref"] = "#/definitions/reffed"
assert schema == older["schema"]
for a, b in zip(older["tests"], newer["tests"], strict=True):
    assert a["data"] == b["data"]
    print(a["data"], a["valid"], b["valid"])
```

### Can a worker verify a carrier-day alert with fewer arrival-delay inspections?

A coordinator holds the carrier, date, departure clock and export order of each flight. A worker holds the arrival delays. For each carrier-day, the coordinator wants one verified flight with a blank arrival delay, or confirmation that every flight has a recorded delay. The worker stops at the first witness. It must exhaust the roster to confirm a negative.

On the pinned 2013 flights export, reading in file order takes **287,100 arrival-delay inspections**. Checking flights with a blank departure clock first takes **164,636**, a reduction of **122,464 (42.7%)**. Both orders agree on all 5,432 carrier-days. Of the 1,935 positives, 1,612 contain a witness with a blank departure clock. Prioritization saves inspections on 1,588 carrier-days and increases them on zero. The remaining 323 positives show why the worker must continue into the recorded-departure rows when the first group yields no witness.

This measures arrival-delay fields examined when the departure-clock index is already available. Building that index by scanning a flat CSV still requires reading all 336,776 records. The replay compares verdicts, so the two orders may return different valid witness flights.

Run with the pinned flights CSV as the first argument.

```python
import csv, hashlib, sys
from collections import defaultdict
from pathlib import Path

path = Path(sys.argv[1])
assert hashlib.sha256(path.read_bytes()).hexdigest() == 'b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42'
groups = defaultdict(list)
with path.open(encoding='utf-8', newline='') as stream:
    for row in csv.DictReader(stream):
        key = (row['carrier'], row['month'], row['day'])
        groups[key].append((row['dep_time'] == '', row['arr_delay'] == ''))

def inspect(rows):
    for position, (_, missing) in enumerate(rows, 1):
        if missing:
            return position, True
    return len(rows), False

totals = [0, 0]
faster = slower = positive = no_clock_witness = 0
for rows in groups.values():
    # Stable sort retains export order within each departure-clock group.
    ordered = sorted(rows, key=lambda pair: not pair[0])
    a, found = inspect(rows)
    b, reordered_found = inspect(ordered)
    assert found == reordered_found == any(missing for _, missing in rows)
    positive += found
    no_clock_witness += any(blank and missing for blank, missing in rows)
    faster += b < a
    slower += b > a
    totals[0] += a
    totals[1] += b
print(len(groups), positive, no_clock_witness, *totals, faster, slower)
```

### Which carrier-days need a follow-up after eight inspections?

Give each worker up to eight arrival-delay inspections per carrier-day. The worker reports `found` when it sees a blank, `clear` when it exhausts the roster without one, and `pending` when the allowance runs out with rows still unread. The coordinator can queue only the pending carrier-days. Reuse the departure-clock index and within-group order defined above.

| Order | Verified alerts | Verified clear | Pending | Actual alerts among pending | Inspections |
| --- | ---: | ---: | ---: | ---: | ---: |
| Export | 165 | 1,488 | 3,779 | 1,770 | 34,015 |
| Blank departure clock first | 1,653 | 1,488 | 2,291 | 282 | 23,268 |

The index removes 1,488 follow-ups and saves 10,747 inspections in the first pass. Both orders clear exactly the same carrier-days because a negative requires checking the entire roster. After the indexed pass, the coordinator can certify between **1,653 and 3,944** positive carrier-days from the returned verdicts alone. The full scan finds 1,935. Treating every pending response as clear would miss 282 alerts. Even at 128 inspections per carrier-day, the indexed pass leaves 515 pending, including 23 actual alerts.

Continue the preceding replay. The full roster supplies the truth for scoring each bounded review.

```python
def review_prefix(rows, cap):
    for i, (_, missing) in enumerate(rows[:cap], 1):
        if missing:
            return 'found', i
    return ('clear' if len(rows) <= cap else 'pending'), min(len(rows), cap)

assert review_prefix([(False, False), (False, True)], 1) == ('pending', 1)
assert review_prefix([(False, False)], 1) == ('clear', 1)
assert review_prefix([(False, False), (False, True)], 2) == ('found', 2)
for cap in (1, 8, 32, 128):
    for policy in ('export', 'clock'):
        counts = dict.fromkeys(('found', 'clear', 'pending'), 0)
        hidden = reads = 0
        for rows in groups.values():
            roster = rows if policy == 'export' else sorted(rows, key=lambda row: not row[0])
            verdict, inspected = review_prefix(roster, cap)
            truth = any(missing for _, missing in rows)
            assert verdict == 'pending' or (verdict == 'found') == truth
            counts[verdict] += 1
            hidden += verdict == 'pending' and truth
            reads += inspected
        assert sum(counts.values()) == 5432 and counts['found'] + hidden == 1935
        print(cap, policy, counts['found'], counts['clear'], counts['pending'], hidden, reads)
```

### When a worker hands a pending scan to another worker, where should the next scan start?

Use the indexed order above. Give each carrier-day cumulative limits of 8, 32 and 128 rows, then finish any outstanding roster. Both policies issue the same number of roster reviews per stage and produce the same first witness within each carrier-day, or exhaust the same roster to certify it clear.

| Cumulative limit | Rosters to review | Inspections starting over | Inspections resuming |
| --- | ---: | ---: | ---: |
| 8 | 5,432 | 23,268 | 23,268 |
| 32 | 2,291 | 61,852 | 43,524 |
| 128 | 1,598 | 137,869 | 86,733 |
| Finish | 515 | 77,031 | 11,111 |
| Total | 9,836 | 300,020 | 164,636 |

Resuming saves 135,384 repeated inspections (45.1%). The total also follows from the prior completed prefixes: 2,291 × 8 + 1,598 × 32 + 515 × 128. The cursor is the number of consecutive rows already checked. It applies to the same carrier-day, snapshot and deterministic ordering, including the tie-break within each departure-clock group. A worker can return that count only after inspecting every row in the prefix. A timeout with no acknowledged progress leaves the last confirmed cursor in force. This comparison counts row inspections and assumes the next worker can seek to that position.

Continue the replay above. The original zero-based position inside each carrier-day identifies a witness even when two rows have the same flags.

```python
# Limit is cumulative: after eight clean rows, a limit of 32 allows 24 more.
stages = [8, 32, 128, None]
for resume in (False, True):
    visits = [0] * len(stages)
    inspections = [0] * len(stages)
    for rows in groups.values():
        roster = sorted(enumerate(rows), key=lambda item: not item[1][0])
        expected = next((row_id for row_id, (_, missing) in roster if missing), None)
        start = 0
        for stage, cap in enumerate(stages):
            visits[stage] += 1
            end = len(roster) if cap is None else min(cap, len(roster))
            witness = None
            for position in range(start, end):
                inspections[stage] += 1
                row_id, (_, missing) = roster[position]
                if missing:
                    witness = row_id
                    break
            if witness is not None or end == len(roster):
                assert witness == expected
                break
            start = end if resume else 0
    print(resume, visits, inspections, sum(inspections))
```

### How many tokens tell the next worker which carrier-days remain pending?

For each of the three handoffs above, encode the cumulative cursor and the pending carrier-days in one compact JSON message. The literal list names each carrier, month and day. The two bitmap alternatives use one bit per roster entry, packed least-significant bit first and sent as standard Base64. One indexes the pending roster received at the preceding stage. The other always indexes the original 5,432 carrier-days sorted by carrier, numeric month and numeric day.

| Rows checked per pending carrier-day | Pending | Literal IDs | Previous roster bitmap | Original roster bitmap |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 2,291 | 16,475 | 458 | 458 |
| 32 | 1,598 | 11,597 | 157 | 425 |
| 128 | 515 | 3,807 | 122 | 243 |
| Total body tokens | | 31,879 | 737 | 1,126 |

A replacement worker that missed the first two messages can recover all 515 final assignments from the 243-token original-roster reply if it already holds the ordered initial roster. The 122-token reply needs the ordered 1,598-entry roster produced by the preceding handoff. Both need the same snapshot and within-day flight order to resume scanning at row 129. Length and padding checks alone cannot identify a reordered roster.

Continue the earlier Python flight replay with Node.js and `js-tiktoken@1.0.21` available. It round-trips the ordered keys and cursor for every message. Token totals include the final LF on each JSON body. They exclude roster setup, witness reporting, prompts, tool envelopes and model reasoning.

```python
import base64, json, subprocess

def wire(value):
    return json.dumps(value, separators=(',', ':')) + '\n'

def pending_bits(roster, pending):
    bits = bytearray((len(roster) + 7) // 8)
    for i, key in enumerate(roster):
        if key in pending:
            bits[i // 8] |= 1 << (i % 8)
    return base64.b64encode(bits).decode('ascii')

def advance(roster, packet):
    cap, body = json.loads(packet)
    bits = base64.b64decode(body, validate=True)
    assert len(bits) == (len(roster) + 7) // 8
    assert int.from_bytes(bits, 'little') >> len(roster) == 0
    return cap, [key for i, key in enumerate(roster) if bits[i // 8] & (1 << (i % 8))]

roster = sorted((carrier, int(month), int(day)) for carrier, month, day in groups)
full_roster = roster
messages = []
for cap in (8, 32, 128):
    pending = []
    for key in roster:
        carrier, month, day = key
        rows = groups[carrier, str(month), str(day)]
        ordered = sorted(rows, key=lambda row: not row[0])
        if review_prefix(ordered, cap)[0] == 'pending':
            pending.append(key)
    literal = wire([cap, pending])
    bitmap = wire([cap, pending_bits(roster, set(pending))])
    assert advance(roster, bitmap) == (cap, pending)
    literal_cap, keys = json.loads(literal)
    assert literal_cap == cap and list(map(tuple, keys)) == pending
    standalone = wire([cap, pending_bits(full_roster, set(pending))])
    assert advance(full_roster, standalone) == (cap, pending)
    messages.extend([literal, bitmap, standalone])
    print(cap, len(roster), len(pending), len(literal.encode()), len(bitmap.encode()))
    roster = pending

js = """const enc=require('js-tiktoken').getEncoding('o200k_base');
const bodies=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
console.log(bodies.map(body=>enc.encode(body).length).join(' '));"""
subprocess.run(['node', '-e', js], input=json.dumps(messages), text=True, check=True)
```

### Should a replacement worker receive ranges or a compressed bitmap?

Keep the same original 5,432-entry roster at both ends. For each pending queue, compare a list of contiguous runs (zero-based start and length), a Base64 bitmap, and the same bitmap compressed with zlib level 9 before Base64 encoding. Each message includes the cumulative inspection limit. Each of these fixed-format comparisons assumes the receiver already knows the format.

| Cursor | Pending runs | Run list tokens | Raw bitmap tokens | Compressed bitmap tokens |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 649 | 3,112 | 458 | 465 |
| 32 | 624 | 2,985 | 425 | 415 |
| 128 | 256 | 1,285 | 243 | 182 |
| Total | | 7,382 | 1,126 | 1,062 |

Compression shrinks all three 679-byte bitmaps to 506, 453 and 201 bytes. At cursor 8 the compressed message nevertheless costs seven extra tokens. The long repeated regions in the raw Base64 text affect tokenization, so byte length alone does not settle this choice.

What if the coordinator chooses the cheaper encoding at each stage? With a literal `raw` or `zlib` field in each message, the cheapest choices cost 460, 418 and 185 tokens, or **1,063** in total. Agreeing on zlib once and using it throughout costs **1,062**. The one-token difference depends on this tokenizer, tag spelling and serialization. Roster setup and any negotiation of the fixed format are outside the totals.

Continue the preceding replay. Every decoded run list and decompressed bitmap must reproduce the exact ordered assignments. Tokenization uses the same compact JSON and trailing LF as the preceding table.

```python
from itertools import groupby
import zlib

variants = []
tagged = []
for literal, original_bitmap in zip(messages[::3], messages[2::3], strict=True):
    cap, keys = json.loads(literal)
    pending = list(map(tuple, keys))
    selected = set(pending)
    spans = []
    for included, run in groupby(enumerate(full_roster), key=lambda item: item[1] in selected):
        if included:
            indices = [i for i, _ in run]
            spans.append([indices[0], len(indices)])
    range_packet = wire([cap, spans])
    range_cap, received = json.loads(range_packet)
    restored = [key for start, count in received for key in full_roster[start:start+count]]
    assert (range_cap, restored) == (cap, pending)

    _, encoded = json.loads(original_bitmap)
    packed = zlib.compress(base64.b64decode(encoded), level=9)
    compressed_packet = wire([cap, base64.b64encode(packed).decode('ascii')])
    received_cap, received_body = json.loads(compressed_packet)
    raw = zlib.decompress(base64.b64decode(received_body, validate=True))
    restored_packet = wire([received_cap, base64.b64encode(raw).decode('ascii')])
    assert advance(full_roster, restored_packet) == (cap, pending)
    variants.extend([range_packet, original_bitmap, compressed_packet])
    tagged.extend([wire([cap, 'raw', encoded]), wire([cap, 'zlib', received_body])])
    print(cap, len(spans), len(raw), len(packed))
subprocess.run(['node', '-e', js], input=json.dumps(variants), text=True, check=True)
subprocess.run(['node', '-e', js], input=json.dumps(tagged), text=True, check=True)
```

### Can a replacement worker catch a reordered review roster before resuming?

At the 128-row handoff, swap the settled 9E January 3 entry with the pending B6 January 2 entry in the worker's 1,598-entry roster. The unmodified 122-token bitmap still decodes to 515 assignments. One wrong carrier-day replaces a required one, so checking the count cannot catch the error.

Append a full SHA-256 checksum of the ordered base roster, cumulative cursor and Base64 bitmap, serialized together as compact JSON with a final LF. The receiving worker computes the checksum using its local roster before interpreting any bit. On the three handoffs the checked replies use **494, 189 and 161 tokens**, versus 458, 157 and 122 without the checksum. The total increases from 737 to 844 body tokens. All three original assignments round-trip. The checked decoder rejects the roster swap and, at every stage, rejects both a changed cursor and a single flipped bitmap bit.

Both ends still need the same flight snapshot and within-day ordering. This checksum detects accidental disagreement over the encoded values. A sender can compute a valid checksum for an incorrect assignment, so a review of the underlying decisions remains a separate task.

Continue the pending-roster packet replay with its `full_roster`, `messages` and tokenizer script.

```python
def review_checksum(base, cap, bits):
    material = wire([base, cap, bits]).encode('utf-8')
    return hashlib.sha256(material).hexdigest()

def checked_advance(base, packet):
    cap, bits, checksum = json.loads(packet)
    if review_checksum(base, cap, bits) != checksum:
        raise ValueError('Review roster, cursor or bitmap differs')
    return advance(base, wire([cap, bits]))

def must_reject(base, packet):
    try:
        checked_advance(base, packet)
    except ValueError:
        return
    raise AssertionError('Accepted a mismatched review packet')

base = full_roster
checked_messages = []
for literal, bitmap in zip(messages[::3], messages[1::3], strict=True):
    cap, keys = json.loads(literal)
    pending = list(map(tuple, keys))
    _, bits = json.loads(bitmap)
    checksum = review_checksum(base, cap, bits)
    packet = wire([cap, bits, checksum])
    assert checked_advance(base, packet) == (cap, pending)
    must_reject(base, wire([cap + 1, bits, checksum]))
    changed = bytearray(base64.b64decode(bits))
    changed[0] ^= 1
    must_reject(base, wire([cap, base64.b64encode(changed).decode(), checksum]))
    if cap == 128:
        swapped = base.copy()
        i, j = swapped.index(('9E', 1, 3)), swapped.index(('B6', 1, 2))
        swapped[i], swapped[j] = swapped[j], swapped[i]
        _, wrong = advance(swapped, bitmap)
        assert set(wrong) - set(pending) == {('9E', 1, 3)}
        assert set(pending) - set(wrong) == {('B6', 1, 2)}
        must_reject(swapped, packet)
    checked_messages.append(packet)
    base = pending

subprocess.run(['node', '-e', js], input=json.dumps(checked_messages), text=True, check=True)
```

## How many flight audit verdicts survive a byte-capped worker reply?

A coordinator assigned one verdict per carrier and date in the pinned 2013 flights export. Across 336,776 flights this produced 5,432 IDs. A worker answers `missing` if any flight for that ID lacks an arrival delay, and `clear` otherwise. Every ID has the same byte length. The verdict varies by two bytes, enough to make a fixed number of IDs per reply unreliable.

| Reply cap (bytes) | Batches allowing either verdict | Batches sized for clear | Replies clipped | Verdicts retained | IDs to retry |
|---:|---:|---:|---:|---:|---:|
| 1,024 | 124 | 114 | 67 | 5,288 | 144 |
| 4,096 | 31 | 28 | 26 | 5,248 | 184 |
| 8,192 | 16 | 14 | 13 | 5,255 | 177 |

At 4,096 bytes, allowing for either verdict took three extra initial batches and ensured every reply fit. Sizing for the shorter verdict left 184 IDs to retry. The retry planner recovered the other 5,248 in assignment order from LF-terminated lines. These are simulated byte cuts on compact UTF-8 JSON Lines. A provider's output-token limit would require a separate measurement.

Run from the repository root with the pinned flights CSV as the Python script's first argument.

```python
import csv, hashlib, json, subprocess, sys, tempfile
from pathlib import Path

source = Path(sys.argv[1])
assert hashlib.sha256(source.read_bytes()).hexdigest() == 'b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42'
flags = {}
with source.open(encoding='utf-8', newline='') as handle:
    for row in csv.DictReader(handle):
        key = row['carrier'], int(row['month']), int(row['day'])
        flags[key] = flags.get(key, False) or row['arr_delay'] == ''
labels = ['clear', 'missing']
rows = [[f'{carrier}/{month:02}/{day:02}', labels[flags[carrier, month, day]]]
        for carrier, month, day in sorted(flags)]
ids = [row[0] for row in rows]
def wire(row):
    return (json.dumps(row, separators=(',', ':')) + '\n').encode()
checker = 'skills/free-sidekick/validate-batch.mjs'
with tempfile.TemporaryDirectory() as scratch:
    spec = Path(scratch, 'spec.json')
    spec.write_text(json.dumps(dict(ids=ids, labels=labels)), encoding='utf-8')
    for cap in (1024, 4096, 8192):
        plan = json.loads(subprocess.check_output(['node', checker, '--plan-jsonl-batches', spec, str(cap)]))
        batches = plan['batches']
        assert [i for b in batches for i in range(b['start'], b['endExclusive'])] == list(range(len(rows)))
        for b in batches:
            part = ids[b['start']:b['endExclusive']]
            assert sum(max(len(wire([i, label])) for label in labels) for i in part) == b['maxReplyBytes'] <= cap
        width = cap // len(wire([ids[0], 'clear']))
        pieces = [rows[i:i+width] for i in range(0, len(rows), width)]
        kept, cut, files = [], 0, []
        for index, piece in enumerate(pieces):
            body = b''.join(map(wire, piece))
            path = Path(scratch, f'reply-{index}.jsonl')
            path.write_bytes(body[:cap])
            files.append(path)
            cut += len(body) > cap
            kept.extend(json.loads(line) for line in body[:cap].split(b'\n')[:-1])
        confirmed = {i for i, label in kept}
        assert kept == [row for row in rows if row[0] in confirmed]
        retry = json.loads(subprocess.check_output(['node', checker, '--plan-jsonl-retry', spec, *files]))
        assert retry == dict(kept=kept, retryIds=[i for i in ids if i not in confirmed])
        print(cap, len(batches), len(pieces), cut, len(kept), len(rows)-len(kept))
```

### Can the coordinator turn a worker output-token limit into a byte cap?

On these same 5,432 carrier-days, multiplying the output-token cap by four and feeding that byte allowance to the planner leaves over 2,000 IDs to retry at each tested cap. Here the coordinator knows the IDs and both permitted labels before dispatch. It can tokenize each possible compact row, budget the larger count per ID, and group consecutive IDs by that sum. We then encoded each **whole reply** with its actual verdicts to check the plan.

| Output-token cap | Planning rule | Initial batches | Replies over cap | Largest reply (tokens) | IDs to retry after clipping |
|---:|---|---:|---:|---:|---:|
| 256 | Four bytes per token | 124 | 123 | 440 | 2,062 |
| 256 | Tokenize both labels per ID | 201 | 0 | 255 | 0 |
| 1,024 | Four bytes per token | 31 | 30 | 1,780 | 2,030 |
| 1,024 | Tokenize both labels per ID | 50 | 0 | 1,024 | 0 |
| 2,048 | Four bytes per token | 16 | 15 | 3,560 | 2,016 |
| 2,048 | Tokenize both labels per ID | 25 | 0 | 2,048 | 0 |

At 1,024 tokens the second plan spends 19 extra initial batches and recovers all verdicts in the first round. The simulation clips the encoded reply at the token cap and counts only LF-terminated rows as confirmed. It measures compact JSONL with `o200k_base`. A worker using another tokenizer, additional prose, or tokens for reasoning needs a separate budget.

Append this block to the preceding Python replay. Make `js-tiktoken@1.0.21` available to Node when running it.

```python
js = r"""
const fs = require('node:fs');
const {getEncoding} = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
const wire = row => JSON.stringify(row) + '\n';
const length = text => enc.encode(text).length;
const maximum = rows.map(([id]) => Math.max(...['clear','missing'].map(label => length(wire([id,label])))));
for (const cap of [256,1024,2048]) {
  for (const policy of ['four-bytes','per-row']) {
    let start = 0, used = 0, batches = 0, over = 0, peak = 0, retry = 0;
    function finish(end) {
      const part = rows.slice(start,end);
      const text = part.map(wire).join('');
      const tokens = enc.encode(text);
      batches++;
      peak = Math.max(peak,tokens.length);
      if (tokens.length > cap) {
        over++;
        const prefix = enc.decode(tokens.slice(0,cap));
        retry += part.length - prefix.split('\n').length + 1;
      }
      start = end;
      used = 0;
    }
    for (const [index,[id]] of rows.entries()) {
      const size = policy === 'four-bytes' ? Buffer.byteLength(wire([id,'missing'])) : maximum[index];
      const limit = policy === 'four-bytes' ? 4*cap : cap;
      if (used + size > limit) finish(index);
      used += size;
    }
    finish(rows.length);
    console.log(cap,policy,batches,over,peak,retry);
  }
}
"""
subprocess.run(['node', '-e', js], input=json.dumps(rows), text=True, check=True)
```

### Do shorter verdict labels reduce the number of worker batches?

The 5,432 flight verdicts can be sent as words, booleans or integers. Under a hard 1,024-byte reply cap, integer labels let the planner cover the roster in 80 batches, down from 124 with words. For an output-token budget, all three encodings used exactly the same number of tokens in every corresponding reply. We checked consecutive batches of 1, 10, 100 and 1,000 IDs and decoded every verdict back to its original flight ID and label.

| Labels for clear / missing | Total reply bytes | Batches at 1,024 bytes | Reply tokens at 100 IDs per batch | Extra mapping tokens for 55 batches |
|---|---:|---:|---:|---:|
| `"clear"` / `"missing"` | 117,942 | 124 | 50,296 | 0 |
| `false` / `true` | 101,273 | 103 | 50,296 | 495 |
| `0` / `1` | 81,480 | 80 | 50,296 | 495 |

The token comparison holds batch boundaries fixed. It assumes the task already names the word verdicts. Sending an extra compact mapping such as `{"clear":0,"missing":1}` plus LF costs nine tokens as a separate message body per dispatch. If the worker already has the mapping, that incremental cost disappears. A byte-limited transport benefits from short labels here even when they offer no reply-token savings. Model accuracy when following the mapping was outside this serialization replay.

Append this block to the flight-audit Python replay above, using the same tokenizer setup.

```python
js = r"""
const {readFileSync} = require('node:fs');
const {getEncoding} = require('js-tiktoken');
const enc = getEncoding('o200k_base');
const rows = JSON.parse(readFileSync(0, 'utf8'));
const wire = value => JSON.stringify(value) + '\n';
for (const width of [1,10,100,1000]) {
  for (const [name,labels] of Object.entries({words:['clear','missing'],boolean:[false,true],integer:[0,1]})) {
    const legend = name === 'words' ? '' : wire({clear:labels[0],missing:labels[1]});
    const legendTokens = enc.encode(legend).length;
    let replyBytes = 0, replyTokens = 0, batches = 0;
    for (let start = 0; start < rows.length; start += width) {
      const part = rows.slice(start, start + width);
      const body = part.map(([id,label]) => wire([id,labels[Number(label === 'missing')]])).join('');
      const decoded = body.trimEnd().split('\n').map(line => {
        const [id,value] = JSON.parse(line);
        if (!labels.includes(value)) throw Error('unknown verdict');
        return [id,['clear','missing'][labels.indexOf(value)]];
      });
      if (JSON.stringify(decoded) !== JSON.stringify(part)) throw Error('decoded rows differ');
      const cost = enc.encode(body).length;
      if (cost !== enc.encode(part.map(wire).join('')).length) throw Error('batch token counts differ');
      batches++;
      replyBytes += Buffer.byteLength(body);
      replyTokens += cost;
    }
    console.log(width,name,batches,replyBytes,replyTokens,legendTokens*batches,replyTokens+legendTokens*batches);
  }
}
"""
subprocess.run(['node', '-e', js], input=json.dumps(rows), text=True, check=True)

with tempfile.TemporaryDirectory() as scratch:
    spec = Path(scratch, 'spec.json')
    for pair in (labels, [False, True], [0, 1]):
        spec.write_text(json.dumps(dict(ids=ids, labels=pair)), encoding='utf-8')
        plan = json.loads(subprocess.check_output(['node', checker, '--plan-jsonl-batches', spec, '1024']))
        batches = plan['batches']
        assert [i for b in batches for i in range(b['start'], b['endExclusive'])] == list(range(len(ids)))
        for b in batches:
            worst = sum(max(len(wire([i, v])) for v in pair) for i in ids[b['start']:b['endExclusive']])
            assert worst == b['maxReplyBytes'] <= 1024
        print(pair, len(batches))
```

### Can a coordinator reuse the batch boundaries with a different tokenizer?

At 1,024 tokens both encodings need 50 batches for these 5,432 flight verdicts. Their boundaries differ: five replies from the o200k_base plan exceed the cap when counted with cl100k_base. Even the compact row for `VX/01/01` with label `clear` and a final LF takes nine tokens under o200k_base and ten under cl100k_base.

| Planning encoding | Cap | Batches | Replies over cap under the other encoding | Peak under the other encoding |
|---|---:|---:|---:|---:|
| o200k_base | 256 | 201 | 14 | 280 |
| o200k_base | 1,024 | 50 | 5 | 1,130 |
| o200k_base | 2,048 | 25 | 3 | 2,270 |
| cl100k_base | 256 | 202 | 0 | 255 |
| cl100k_base | 1,024 | 50 | 0 | 1,022 |
| cl100k_base | 2,048 | 25 | 0 | 2,048 |

All six plans fit their selected encoding when the complete recorded verdict bodies were encoded. These counts cover the flight roster and the two allowed word labels. To reproduce, append this block to the flight-audit Python replay above with the same study tokenizer installed.

```python
js = r"""
const fs = require('node:fs');
const {getEncoding} = require('js-tiktoken');
const {rows, plans} = JSON.parse(fs.readFileSync(0,'utf8'));
const enc = Object.fromEntries(['o200k_base','cl100k_base'].map(name => [name,getEncoding(name)]));
for (const {cap,encoding,batches} of plans) {
  const other = encoding === 'o200k_base' ? 'cl100k_base' : 'o200k_base';
  let over = 0, peak = 0, next = 0;
  for (const {start,endExclusive} of batches) {
    if (start !== next || endExclusive <= start) throw Error('invalid batch range');
    next = endExclusive;
    const body = rows.slice(start,next).map(row => JSON.stringify(row)+'\n').join('');
    if (enc[encoding].encode(body).length > cap) throw Error('budget exceeded with selected encoding');
    const count = enc[other].encode(body).length;
    over += Number(count > cap);
    peak = Math.max(peak,count);
  }
  if (next !== rows.length) throw Error('incomplete plan');
  console.log(encoding,cap,batches.length,over,peak);
}
"""
with tempfile.TemporaryDirectory() as scratch:
    spec = Path(scratch, 'spec.json')
    spec.write_text(json.dumps(dict(ids=ids, labels=labels)), encoding='utf-8')
    plans = []
    for encoding in ('o200k_base', 'cl100k_base'):
        for cap in (256, 1024, 2048):
            cmd = ['node', checker, '--plan-jsonl-token-batches', spec, str(cap), encoding]
            plan = json.loads(subprocess.check_output(cmd))
            assert plan['encoding'] == encoding
            plans.append(dict(cap=cap, **plan))
    subprocess.run(['node','-e',js], input=json.dumps(dict(rows=rows, plans=plans)), text=True, check=True)
```

### Can an old worker reply pass validation against a pinned current assignment?

Across 26 adjacent pip upgrades, we assigned the same question about every Python path present in both releases: does any line end in a space or tab? For each upgrade the coordinator pinned the current specification at dispatch, then received a complete reply from the preceding wheel. With bare paths as IDs, all 26 stale replies passed the ID and label checks.

Across 10,866 shared path occurrences, 15 historical verdicts were wrong for the new release. Six missed newly introduced whitespace and nine reported an issue that had cleared. Eleven of the 26 upgrades had at least one changed verdict. For example, `pip/_vendor/__init__.py` was clean in pip 20.1 and flagged in 20.2. The current specification digest matched throughout because the coordinator used the correct file; the mix-up occurred when selecting the worker reply.

Qualifying each ID with its wheel filename made the validator reject all 26 preceding-release replies with empty stdout. This detects a reply that still carries its original IDs. A worker can still attach a current ID to an incorrect answer, which requires checking the source. Added and removed paths were excluded to isolate cases where the entire path roster and allowed labels agree.

Run from the repository root with the same 27-wheel directory used by the whitespace-citation replay.

```python
import hashlib, json, re, subprocess, sys, tempfile, zipfile
from pathlib import Path

def digest(data):
    return hashlib.sha256(data).hexdigest()
wheels = sorted(Path(sys.argv[1]).glob('pip-*.whl'))
manifest = ''.join(f'{p.name} {digest(p.read_bytes())}\n' for p in wheels)
assert digest(manifest.encode()) == '717287d71e0be2ac6f31fbd966d6cd889185fc801c5fac2c7f904e5e7ce9009f'
inventory = []
for wheel in wheels:
    with zipfile.ZipFile(wheel) as z:
        inventory.append({p: bool(re.search(rb'[ \t](?:\r?\n|\Z)', z.read(p)))
                          for p in z.namelist() if p.startswith('pip/') and p.endswith('.py')})
totals = [0,0,0,0]
first = None
with tempfile.TemporaryDirectory() as tmp:
    spec = Path(tmp, 'spec.json')
    for i, (old, new) in enumerate(zip(inventory, inventory[1:])):
        paths = sorted(old.keys() & new.keys())
        gained = [p for p in paths if new[p] and not old[p]]
        cleared = [p for p in paths if old[p] and not new[p]]
        if first is None and (gained or cleared):
            p = min(gained + cleared)
            first = (wheels[i].name, wheels[i+1].name, p, old[p], new[p])
        for n,v in enumerate([len(paths),len(gained),len(cleared),bool(gained or cleared)]):
            totals[n] += v
        for scoped in (False,True):
            def key(version,p):
                return f'{wheels[version].name}/{p}' if scoped else p
            ids = [key(i+1,p) for p in paths]
            spec.write_bytes(json.dumps(dict(ids=ids, labels=[False,True])).encode())
            stale = [[key(i,p),old[p]] for p in paths]
            run = subprocess.run(['node','skills/free-sidekick/validate-batch.mjs','--expect-spec-sha256',
                                  digest(spec.read_bytes()),'--strict-json',spec,'-'],
                                 input=json.dumps(stale), text=True, capture_output=True)
            if scoped:
                assert run.returncode == 1 and not run.stdout and 'Unexpected source ID' in run.stderr
            else:
                assert run.returncode == 0 and json.loads(run.stdout) == stale
                assert sum(label != new[p] for p,label in stale) == len(gained)+len(cleared)
print(totals,first)
```

### When does sending the release once per reply save tokens?

For the 10,866 shared-path verdicts above, we compared two compact JSON Lines formats. One repeats the wheel filename in each ID. The other starts each worker reply with a line such as `{"release":"pip-20.2-py2.py3-none-any.whl"}`, then sends bare paths and verdicts. The coordinator already knows the expected wheel for that dispatch.

| Maximum verdicts per reply | Replies | Release in every ID (tokens) | Release once per reply (tokens) |
|---:|---:|---:|---:|
| 1 | 10,866 | 284,646 | 317,244 |
| 2 | 5,442 | 284,646 | 229,404 |
| 16 | 688 | 284,646 | 152,412 |
| 64 | 183 | 284,646 | 144,234 |
| 1,000 | 26 | 284,646 | 141,692 |

The header costs more with one verdict per dispatch. At 64 it saves 140,412 serialized reply tokens. Each body was tokenized separately with `o200k_base`, including the final LF. Input prompts, inference overhead and billing are outside this comparison.

The replay checks the header before decoding verdicts. Truncating the header before its LF yields no confirmed rows. Dropping the final LF of a full reply preserves every preceding verdict. Substituting the preceding release in the header rejects the reply. This design depends on preserving the original message boundary: detached bare rows carry no release identity. The example decoder tests framing; a host must also validate IDs and labels against the assignment. The JSONL validator accepts this compact header with `--expect-release ID` after `--validate-jsonl` or `--plan-jsonl-retry` and checks the verdict rows against the specification.

Append this block to the preceding Python replay with `js-tiktoken@1.0.21` available to Node.

```python
releases = [[wheels[i+1].name, wheels[i].name,
             [[p, new[p]] for p in sorted(old.keys() & new.keys())]]
            for i, (old, new) in enumerate(zip(inventory,inventory[1:]))]
js = r"""
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const releases = JSON.parse(fs.readFileSync(0,'utf8'));
const line = x => JSON.stringify(x)+'\n';
function decode(text, expected) {
  const lines = text.split('\n').slice(0,-1);
  if (!lines.length) return [];
  const header = JSON.parse(lines.shift());
  if (header?.release !== expected) throw Error('release mismatch');
  return lines.map(item => JSON.parse(item));
}
for (const width of [1,2,16,64,1000]) {
  let packets=0, scoped=0, headed=0, recovered=0;
  for (const [name,old,rows] of releases) {
    for (let i=0; i<rows.length; i+=width) {
      const part = rows.slice(i,i+width);
      const prefix = line({release:name});
      const body = part.map(line).join('');
      const packet = prefix+body;
      const full = decode(packet,name);
      if (JSON.stringify(full)!==JSON.stringify(part)) throw Error('round trip');
      let rejected=false;
      try { decode(line({release:old})+body,name); } catch (e) { rejected=e.message==='release mismatch'; }
      if (!rejected) throw Error('stale header accepted');
      if (decode(prefix.slice(0,-1),name).length!==0 ||
          JSON.stringify(decode(packet.slice(0,-1),name))!==JSON.stringify(part.slice(0,-1))) throw Error('cut');
      scoped += enc.encode(part.map(([path,label]) => line([name+'/'+path,label])).join('')).length;
      headed += enc.encode(packet).length;
      recovered+=full.length;
      packets++;
    }
  }
  console.log(width,packets,recovered,scoped,headed);
}
"""
subprocess.run(['node','-e',js],input=json.dumps(releases),text=True,check=True)
```

### Which old whitespace citations can the coordinator reuse after a release change?

Assume a complete trailing-whitespace audit of the previous wheel and a coordinator with access to both wheels. Across the 10,866 shared paths in 26 upgrades, 7,418 had byte-identical contents at the same path. Converting CRLF to LF before hashing identified **433 additional reusable reports**. This left 3,015 shared-path reports to obtain, down from 3,448 with raw hashes. All 7,851 reused reports agreed with an independent scan of the new file on both the verdict and the complete list of affected line numbers. In pip 21.0 and 21.1, for example, the raw bytes of `pip/_vendor/requests/sessions.py` differed, but line 509 still had trailing whitespace.

The audit treats CRLF and LF as line endings. This conversion preserves the number of lines and the spaces or tabs immediately before each terminator. It also preserves a final unterminated line. The lookup key includes the member path, and the coordinator attaches reused findings to the current release. Hashing still requires reading the files locally. These counts measure avoided repeat reports on shared paths; newly added files require their own audit.

Trimming trailing spaces before hashing found **zero additional matches** in this corpus. Dropping empty lines as well found 53 more, all coincidentally correct here. The synthetic checks below show why those rules cannot guarantee the verdict or citation: trimming hides a new trailing space, and inserting a blank line moves a finding from line 1 to line 2.

Run with the pinned wheel directory as the first argument.

```python
import hashlib, re, sys, zipfile
from pathlib import Path
from collections import Counter

def digest(data):
    return hashlib.sha256(data).digest()
wheels = sorted(Path(sys.argv[1]).glob('pip-*.whl'))
manifest = ''.join(f'{p.name} {digest(p.read_bytes()).hex()}\n' for p in wheels)
assert digest(manifest.encode()).hex() == '717287d71e0be2ac6f31fbd966d6cd889185fc801c5fac2c7f904e5e7ce9009f'
def fingerprint(data):
    normalized = data.replace(b'\r\n', b'\n')
    trimmed = re.sub(rb'[ \t]+(?=\n|\Z)', b'', normalized)
    hits = tuple(i for i, line in enumerate(normalized.split(b'\n'),1) if line.endswith((b' ',b'\t')))
    nonblank = b'\n'.join(line for line in trimmed.split(b'\n') if line)
    return (digest(data),digest(normalized),digest(trimmed),digest(nonblank)), hits
counts = Counter()
previous = {}
first = {}
for wheel in wheels:
    with zipfile.ZipFile(wheel) as z:
        current = {p:fingerprint(z.read(p)) for p in z.namelist() if p.startswith('pip/') and p.endswith('.py')}
    for path in sorted(previous.keys() & current.keys()):
        old, hits = previous[path]
        new, actual = current[path]
        counts['shared'] += 1
        for i,method in enumerate(('raw','lf','trim','nonblank')):
            if old[i] != new[i]: continue
            counts[method] += 1
            if method == 'lf' and old[0] != new[0] and actual:
                first.setdefault('newline-only finding',(version,wheel.name,path,actual))
            if hits != actual:
                counts[method+' wrong lines'] += 1
                counts[method+' wrong verdict'] += bool(hits) != bool(actual)
                first.setdefault(method,(version,wheel.name,path,hits,actual))
    previous,version = current,wheel.name
print(dict(counts))
print(first)
clean, no_hits = fingerprint(b'x\n')
dirty, one_hit = fingerprint(b'x \n')
shifted, later_hit = fingerprint(b'\nx \n')
assert clean[2] == dirty[2] and no_hits == () and one_hit == (1,)
assert dirty[3] == shifted[3] and later_hit == (2,)
```

### Which paths should workers take first when the release audit exceeds its budget?

Start from a complete pip 20.0 report. At each of the 26 subsequent upgrades, carry forward verified same-path reports whose CRLF-normalized digest still matches. Workers inspect at most the specified number of remaining paths. Record the rest as unresolved. Under longest-waiting-first, a path keeps its place while it remains unreviewed and present, even when edited again. Alphabetical path order breaks age ties. Selection uses only the roster, hashes and review history. The replay uses the whitespace scan to grade coverage after selection.

| Review cap per upgrade | Queue order | Reviews performed | Unresolved path-release occurrences | Of those, containing a finding | Longest unresolved streak (releases) | Unresolved in final release |
|---:|---|---:|---:|---:|---:|---:|
| 20 | Alphabetical | 520 | 8,741 | 41 | 26 | 362 |
| 20 | Longest waiting first | 520 | 8,114 | 37 | 18 | 290 |
| 100 | Alphabetical | 2,600 | 2,906 | 26 | 26 | 75 |
| 100 | Longest waiting first | 2,557 | 1,952 | 20 | 3 | 71 |
| 200 | Alphabetical | 3,299 | 61 | 1 | 1 | 0 |
| 200 | Longest waiting first | 3,299 | 61 | 1 | 1 | 0 |

At a cap of 100, prioritizing wait time cut the longest unresolved streak from 26 releases to three and left 954 fewer path-release occurrences unresolved. It used 43 fewer review slots because some later queues were smaller than the cap. At 200 both rules produced identical coverage totals. Each inspected path counts as one review regardless of length. A finding left unresolved across three releases counts three times.

Append this block to the pip whitespace-citation reuse replay above.

```python
inventories = []
for wheel in wheels:
    current = {}
    with zipfile.ZipFile(wheel) as archive:
        for p in archive.namelist():
            if p.startswith('pip/') and p.endswith('.py'):
                keys, lines = fingerprint(archive.read(p))
                current[p] = keys[1], bool(lines)
    inventories.append(current)

def audit(cap, oldest):
    # Start with a complete report for the first release.
    verified = inventories[0].copy()
    waiting = {}
    unknown = missed = longest = reviews = 0
    for release, current in enumerate(inventories[1:], 1):
        kept = {p: report for p, report in verified.items()
                if p in current and report[0] == current[p][0]}
        queue = {p: waiting.get(p, release) for p in current if p not in kept}
        order = sorted(queue, key=lambda p: (queue[p], p)) if oldest else sorted(queue)
        for p in order[:cap]:
            kept[p] = current[p]
        reviews += min(cap, len(order))
        waiting = {p: queue[p] for p in order[cap:]}
        unknown += len(waiting)
        missed += sum(current[p][1] for p in waiting)
        if waiting:
            longest = max(longest, release - min(waiting.values()) + 1)
        assert all(current[p] == report for p, report in kept.items())
        verified = kept
    return reviews, unknown, missed, longest, len(waiting)

for cap in (20, 100, 200):
    for oldest in (False, True):
        print(cap, 'oldest' if oldest else 'alphabetical', audit(cap, oldest))
```

### What happens when the oldest pending file exceeds this release's byte allowance?

Give workers one aggregate allowance per upgrade for whole source files and charge each selected file its uncompressed size in the current wheel. Start with the same complete pip 20.0 audit. Keep unresolved paths in queue order across releases. Compare stopping at the first file that does not fit with deferring that file and checking later paths against the remaining allowance.

| Allowance per upgrade | Selection | Reviews | Source bytes sent | Unresolved path-release occurrences | Of those, with a finding | Upgrades with work waiting and zero reviews |
|---:|---|---:|---:|---:|---:|---:|
| 64 KiB | Stop | 92 | 862,054 | 9,598 | 41 | 11 |
| 64 KiB | Defer and continue | 226 | 1,703,407 | 9,080 | 41 | 0 |
| 256 KiB | Stop | 468 | 5,697,009 | 8,209 | 39 | 1 |
| 256 KiB | Defer and continue | 567 | 6,815,009 | 7,802 | 39 | 0 |
| 1 MiB | Stop | 2,011 | 26,417,748 | 3,537 | 24 | 0 |
| 1 MiB | Defer and continue | 2,110 | 27,261,552 | 3,215 | 23 | 0 |

At 256 KiB, pip 21.3 opened with the 273,394-byte `pip/_vendor/pyparsing.py` ahead of every other pending path. Stopping there left the full 262,144-byte allowance unused for that upgrade. Deferring oversized files completed 99 additional file reviews across the series at this cap, while both schedules left 39 finding-bearing occurrences unresolved. More completed reviews improved roster coverage without guaranteeing more findings. A file larger than the entire allowance still needs a larger budget or a separate chunked review.

Append this block to the preceding scheduling replay. The byte allowance applies to source bodies alone and resets at each release.

```python
sizes = []
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        sizes.append({m.filename:m.file_size for m in archive.infolist()})

def byte_audit(cap, skip):
    verified = inventories[0].copy()
    waiting = {}
    reviews = sent = unresolved = findings = stalled = 0
    first_stall = None
    for i,current in enumerate(inventories[1:],1):
        kept = {p:v for p,v in verified.items() if p in current and current[p][0] == v[0]}
        order = [p for p in waiting if p in current]
        order.extend(sorted(current.keys() - kept.keys() - set(order)))
        assert set(order) == current.keys() - kept.keys() and len(order) == len(set(order))
        used = 0
        chosen = []
        for p in order:
            cost = sizes[i][p]
            if used + cost <= cap:
                chosen.append(p)
                used += cost
            elif not skip:
                break
        if order and not chosen:
            stalled += 1
            if first_stall is None:
                first_stall = (wheels[i].name,order[0],sizes[i][order[0]])
        kept.update((p,current[p]) for p in chosen)
        waiting = dict.fromkeys(p for p in order if p not in kept)
        reviews += len(chosen)
        sent += used
        unresolved += len(waiting)
        findings += sum(current[p][1] for p in waiting)
        verified = kept
    return reviews,sent,unresolved,findings,stalled,first_stall

for kib in (64,256,1024):
    for skip in (False,True):
        print(kib,skip,byte_audit(kib*1024,skip))
```

### Which files need a different handoff even after a fresh retry?

Suppose each upgrade starts with a completed audit of the previous wheel. Across 26 upgrades, 3,326 Python files were added or changed after CRLF normalization, counting a path once per upgrade. At 64 KiB, 80 of those files across 23 upgrades exceed an entire worker assignment on their own. Retrying those files individually under the same cap still leaves them pending.

| Whole-file allowance | Path-release occurrences over the cap | Affected upgrades | Distinct paths |
|---:|---:|---:|---:|
| 64 KiB | 80 | 23 | 22 |
| 256 KiB | 1 | 1 | 1 |
| 1 MiB | 0 | 0 | 0 |

The single exception at 256 KiB was `pip/_vendor/pyparsing.py` in pip 20.1, at 273,394 uncompressed bytes. For a coordinator assigning one file to a worker, that ticket needs either a split review or another 11,250 bytes of source allowance. The earlier queue simulation encounters this path again because work can carry across releases. Here each upgrade counts only newly added or changed content.

Run after the inventory and byte-allowance blocks above.

```python
tickets = []
for i, current in enumerate(inventories[1:], 1):
    previous = inventories[i - 1]
    for path, (content_digest, _) in current.items():
        if path not in previous or previous[path][0] != content_digest:
            tickets.append((sizes[i][path], wheels[i].name, path))
assert len(tickets) == 3326
for kib in (64, 256, 1024):
    blocked = [row for row in tickets if row[0] > kib * 1024]
    print(kib, len(blocked), len({row[1] for row in blocked}), len({row[2] for row in blocked}))
print(max(tickets))
```

### Can a split source review preserve original line citations?

With a 64 KiB source-body allowance, all 80 oversized path-release occurrences fit into 194 assignments split at LF boundaries. This equals the sum of the per-file minimum packet counts even if arbitrary byte cuts were allowed. At 256 KiB, the pip 20.1 pyparsing file splits into 262,095 bytes starting at line 1 and 11,299 bytes starting at line 6,837. In both runs concatenating each file's packets reproduced its original bytes. The cap covers uncompressed source bodies only. Workers also need the release, path and first line number to report a citation.

None of the oversized files contained a trailing-whitespace finding. The synthetic check below therefore places a finding at the first line of the second packet and checks a final unterminated line. Append this block to the preceding replay.

```python
from io import BytesIO

def line_packets(raw, cap):
    first, body = 1, bytearray()
    for number, line in enumerate(BytesIO(raw), 1):
        if len(line) > cap:
            raise ValueError(f'line {number} exceeds {cap} bytes')
        if len(body) + len(line) > cap:
            yield first, bytes(body)
            first, body = number, bytearray()
        body.extend(line)
    if body:
        yield first, bytes(body)

def cited_lines(parts):
    cited = []
    for first, body in parts:
        for offset, line in enumerate(BytesIO(body)):
            if line.replace(b'\r\n', b'\n').removesuffix(b'\n').endswith((b' ', b'\t')):
                cited.append(first + offset)
    return cited

fixture = b'ok\r\nx \r\ny\t'
assert cited_lines(line_packets(fixture, 5)) == [2, 3]
assert cited_lines(line_packets(b'x \r', 5)) == []

for kib in (64, 256):
    cap = kib * 1024
    files = packets = extra = findings = 0
    for size, release, path in tickets:
        if size <= cap:
            continue
        with zipfile.ZipFile(wheels[0].parent / release) as archive:
            raw = archive.read(path)
        parts = list(line_packets(raw, cap))
        assert b''.join(body for _, body in parts) == raw
        assert all(0 < len(body) <= cap for _, body in parts)
        cited = cited_lines(parts)
        assert tuple(cited) == fingerprint(raw)[1]
        files += 1
        packets += len(parts)
        extra += len(parts) - (size + cap - 1) // cap
        findings += len(cited)
        if kib == 256:
            print([(first, len(body)) for first, body in parts])
    print(kib, files, packets, extra, findings)
```

### Can a misplaced worker citation still point to a genuine finding?

Across the 26 upgrades, 18 added or changed Python file occurrences had trailing whitespace after CRLF normalization. Together they contained 199 flagged lines, counting each release separately. Split just those files into whole-line packets and ask what happens if a reviewer opens each packet-local line number directly in the original file.

| Packet source cap | Correct line | Different flagged line | Clean line |
|---:|---:|---:|---:|
| 1 KiB | 0 | 0 | 199 |
| 4 KiB | 16 | 2 | 181 |
| 16 KiB | 188 | 0 | 11 |

At 4 KiB, packet line 306 of `pip/_vendor/rich/box.py` refers to source line 441 in both pip 22.2 and 23.0. Source line 306 also has trailing whitespace. A checker that simply opens the cited line and confirms the defect would accept the wrong occurrence. Adding the packet's one-based first source line to the local line and subtracting one recovered all 199 citations in order at every cap. The findings here come from a deterministic source scan.

Append this block to the preceding replay.

```python
for cap in (1024, 4096, 16384):
    files = correct = other_finding = clean = 0
    example = None
    for i, wheel in enumerate(wheels[1:], 1):
        with zipfile.ZipFile(wheel) as archive:
            for path, (key, flagged) in sorted(inventories[i].items()):
                if not flagged or inventories[i-1].get(path, (None,))[0] == key:
                    continue
                raw = archive.read(path)
                truth = fingerprint(raw)[1]
                recovered = []
                for first, body in line_packets(raw, cap):
                    for local in cited_lines([(1, body)]):
                        source = first + local - 1
                        recovered.append(source)
                        if local == source:
                            correct += 1
                        elif local in truth:
                            other_finding += 1
                        else:
                            clean += 1
                            if example is None:
                                example = (wheel.name, path, first, local, source)
                assert tuple(recovered) == truth
                files += 1
    print(cap, files, correct, other_finding, clean, example)
```

### How much source can a worker skip after verifying the first finding?

A release reviewer needs one clear-or-finding verdict per added or changed Python file. Read consecutive packets in source order. Once a packet yields a verified trailing-whitespace finding, the coordinator can close that file and skip its remaining packets. A clear verdict requires coverage through the end of the file. An empty file has zero packets and is clear for this check.

In the 26 pinned pip upgrades, all three packet widths reproduced the full-scan verdict for every one of 3,326 file occurrences. Only 18 contained a finding. At 32 lines per packet, the coordinator skipped 186,758 of 45,192,622 uncompressed source bytes (0.41%). Moving from 512 to 32 lines per packet saved another 88,594 source bytes but increased the number of packets actually reviewed from 4,747 to 42,837. Small packets give an earlier stopping point at the expense of many more handoffs if each packet is delegated separately.

| Lines per packet | Full-scan packets | Packets skipped | Source bytes skipped |
|---:|---:|---:|---:|
| 32 | 43,003 | 166 | 186,758 |
| 128 | 12,142 | 44 | 164,178 |
| 512 | 4,757 | 10 | 98,164 |

This measures sequential dispatch with one outstanding packet per file. It charges the entire packet containing the first finding. Already-dispatched work, message overhead, model usage and latency would need separate measurements. An audit that requests every affected line still needs the remaining packets.

Run after the pip inventory and citation blocks above.

```python
from itertools import islice

for width in (32, 128, 512):
    counts = Counter()
    for i, wheel in enumerate(wheels[1:], 1):
        with zipfile.ZipFile(wheel) as archive:
            for path, (key, flagged) in inventories[i].items():
                if inventories[i-1].get(path, (None,))[0] == key:
                    continue
                counts['files'] += 1
                found = False
                with archive.open(path) as source:
                    while rows := list(islice(source, width)):
                        body = b''.join(rows)
                        counts['all_packets'] += 1
                        counts['all_bytes'] += len(body)
                        if found:
                            counts['skipped_packets'] += 1
                            counts['skipped_bytes'] += len(body)
                        else:
                            found = bool(cited_lines([(1, body)]))
                assert found == flagged
                counts['finding_files'] += found
    print(width, dict(counts))
```

### Can workers reuse line verdicts after a source file changes?

For a trailing-whitespace audit, the verdict depends only on the line's bytes after removing its line ending. A coordinator with the previous release's source and a complete list of affected lines can index that verdict by exact line text within each path. When the file changes, look up each current line in that path's prior index. Assign each unmatched occurrence to a worker and attach reused verdicts to the **current** line numbers. This also handles moved and repeated lines.

Across the 26 pinned pip upgrades, the 3,326 added or changed Python file occurrences contained 1,324,123 lines. The coordinator reused 1,105,842 verdicts (83.5%) and requested 218,281 line checks. Of the 199 finding occurrences, 124 came from the previous release's line index and 75 from fresh checks. Every file's complete list of affected source lines matched the full scan. In 135 file occurrences there were no fresh checks, including seven empty files.

The coordinator still reads both snapshots. The 83.5% measures worker line checks avoided and leaves out lookup costs and message sizes. Reuse requires complete prior line results and a rule whose verdict is independent of surrounding code. A file-level finding alone supplies too little information to populate the index.

Run after the pinned whitespace fingerprint replay, with `BytesIO` imported from `io`.

```python
def audit_rows(raw):
    return [line.removesuffix(b'\n') for line in BytesIO(raw.replace(b'\r\n', b'\n'))]

previous = {}
totals = Counter()
for wheel in wheels:
    current = {}
    with zipfile.ZipFile(wheel) as archive:
        for path in archive.namelist():
            if not (path.startswith('pip/') and path.endswith('.py')):
                continue
            raw = archive.read(path)
            key = hashlib.sha256(raw.replace(b'\r\n', b'\n')).digest()
            rows = audit_rows(raw)
            truth = set(fingerprint(raw)[1])
            current[path] = (key, {row: number in truth for number, row in enumerate(rows, 1)})
            if not previous or (path in previous and previous[path][0] == key):
                continue
            known = previous[path][1] if path in previous else {}
            found = set()
            requests = 0
            for number, row in enumerate(rows, 1):
                if row in known:
                    verdict = known[row]
                    totals['reused_findings'] += verdict
                else:
                    requests += 1
                    verdict = row.endswith((b' ', b'\t'))
                    totals['fresh_findings'] += verdict
                if verdict:
                    found.add(number)
            assert found == truth
            totals.update(files=1, lines=len(rows), requested=requests,
                          no_requests=int(requests == 0), empty_files=int(not rows))
    previous = current
print(dict(totals))
```

### Does skipping ambiguous cache entries make trimmed line keys safe?

Suppose the coordinator indexes prior verdicts by line text with trailing ASCII spaces and tabs removed. It sends a fresh check whenever the key is absent or the previous file contained both clear and flagged examples under that key. It reuses a verdict only when every prior occurrence with that key agrees.

On the same 1,324,123 current lines, the policy made **four false clear decisions and eight false findings**. All 12 errors came from keys with unanimous prior evidence. For example, line 724 of pip 22.2's `pip/_vendor/pygments/formatters/html.py` contains eight spaces. Trimming collapses it to the same key as an empty line, which had only clear verdicts in the previous file. In the other direction, line 218 of pip 22.1's `pip/_vendor/rich/tree.py` is clean but inherited a finding.

The policy sent 218,269 occurrences with absent keys and 765 with conflicting keys for review, counting current line occurrences in both groups. That adds up to 219,034 fresh checks, **753 more** than using exact line bytes. In this audit, keeping the trailing bytes both preserves the answer and reduces worker assignments when each unmatched line is counted separately.

Run after the preceding exact-line replay. The index records clear as bit 1 and finding as bit 2.

```python
previous = {}
counts = Counter()
examples = {}
for wheel in wheels:
    current = {}
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith('pip/') and path.endswith('.py')):
                continue
            raw = archive.read(path)
            key = hashlib.sha256(raw.replace(b'\r\n', b'\n')).digest()
            rows = audit_rows(raw)
            truth = set(fingerprint(raw)[1])
            prior_key, known = previous.get(path, (None, {}))
            index = {}
            for number, row in enumerate(rows, 1):
                token = row.rstrip(b' \t')
                actual = number in truth
                index[token] = index.get(token, 0) | (2 if actual else 1)
                if not previous or prior_key == key:
                    continue
                prior = known.get(token, 0)
                if prior in (0, 3):
                    counts['absent' if prior == 0 else 'conflicting'] += 1
                elif (prior == 2) == actual:
                    counts['right'] += 1
                else:
                    error = 'false_clear' if actual else 'false_finding'
                    counts[error] += 1
                    examples.setdefault(error, (wheel.name, path, number, row[-50:]))
            current[path] = key, index
    previous = current
print(dict(counts))
print(examples)
```

### Can a worker cite trailing spaces and tabs in a source packet?

In one live five-line synthetic capture, a Groq worker (openai/gpt-oss-120b) identified the trailing space on packet line 2 and the trailing tab on packet line 4. Given a first source line of 136, it cited source lines 137 and 139. It left out the space inside the quoted string on line 3. The four provider requests used 2,607 input and 736 output tokens. The parent parsed the answer and checked each coordinate and final character against the original capture. The comparison has no measured host baseline. [Saved task, exact capture and answer](bench/receipts/whitespace-packet-lines.json)

### When does a citation excerpt preserve the end of a source line?

The worker's citation extractor retains up to 300 JavaScript UTF-16 code units and marks longer records as truncated. If a surrogate pair straddles the cutoff, the excerpt ends before that character. Across the 1,324,123 source lines in the pinned upgrade tickets, 163 exceeded that limit. All 199 trailing-whitespace findings fit in full. Reading the last character of each excerpt happened to give the correct verdict for every line in this corpus, including the 163 long ones.

A coordinator can verify a line-ending claim from a complete excerpt. For a truncated excerpt, request the original record or its exact final character, bound to the same release, file and line. Two 301-character records show why: 299 copies of `x`, a space and `y` yield an excerpt ending in a space although the line is clean. Conversely, 300 copies of `x` followed by a tab hide the finding. At exactly 300 code units the full record is available. The count below applies the extractor's width to each source line independently, before any limit on the number of cited lines per answer.

Run after the exact-line audit replay.

```python
previous = {}
coverage = Counter()
first = {}
for wheel in wheels:
    current = {}
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith('pip/') and path.endswith('.py')):
                continue
            raw = archive.read(path)
            key = hashlib.sha256(raw.replace(b'\r\n', b'\n')).digest()
            current[path] = key
            if not previous or previous.get(path) == key:
                continue
            actual = set(fingerprint(raw)[1])
            for number, row in enumerate(audit_rows(raw), 1):
                units = row.decode('utf-8').encode('utf-16-le')
                long = len(units) > 600
                prefix = units[:600]
                if long and 0xd800 <= int.from_bytes(prefix[-2:], 'little') <= 0xdbff:
                    prefix = prefix[:-2]
                shown = prefix.endswith((b' \x00', b'\t\x00'))
                flagged = number in actual
                coverage['lines'] += 1
                coverage['findings'] += flagged
                coverage['truncated'] += long
                coverage['truncated_findings'] += long and flagged
                if shown != flagged:
                    error = 'false_finding' if shown else 'missed_finding'
                    coverage[error] += 1
                    first.setdefault(error, (wheel.name, path, number, len(units)//2))
    previous = current
print(dict(coverage), first)
assert coverage['lines'] == 1324123 and coverage['truncated'] == 163
assert coverage['findings'] == 199 and coverage['truncated_findings'] == 0 and not first
```

## Can a worker hand a UTF-16 search column to a byte-oriented reader?

Across the 27 pinned pip wheels, 690,460 Python source lines under `pip/` contain a literal `#`. Counting the first `#` on each line once per release, a one-based UTF-16 column located the right UTF-8 byte on 690,375 lines. On the remaining 85 it pointed one byte early. All 85 incorrect offsets landed on a character boundary, so checking that the offset starts a valid character missed every error. The first example is `pip/_vendor/webencodings/tests.py` line 38 in pip 20.0. The worker reports column 38 and the byte reader needs column 39.

The 85 shifted citations come from five distinct rows of that same file (lines 38, 45, 82, 84 and 85), each repeated across 17 releases. On all 85, Unicode code points and UTF-16 units give the same column. For a control that distinguishes all three units, put a single grinning-face emoji between the letters in `ax #`. The resulting hash is at column 5 in code points, 6 in UTF-16 units and 8 in UTF-8 bytes.

A coordinator opening a search result can convert the prefix to UTF-8 and count its bytes, then check the literal at that position. Include the column unit and whether indexing starts at zero or one in the handoff. This count includes `#` inside strings and repeated source across releases. It measures navigation for this search term only.

Replay after the pinned wheel setup and `audit_rows` definition above, with `wheels` in release order.

```python
from collections import Counter
counts = Counter()
examples = {}
shifted_rows = Counter()
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith('pip/') and path.endswith('.py')):
                continue
            for line_no, row in enumerate(audit_rows(archive.read(path)), 1):
                byte_at = row.find(b'#')
                if byte_at < 0:
                    continue
                prefix = row[:byte_at].decode('utf-8')
                worker_at = len(prefix.encode('utf-16-le')) // 2
                counts['hits'] += 1
                if byte_at == worker_at:
                    continue
                counts['shifted'] += 1
                shifted_rows[path, line_no, row] += 1
                if worker_at != len(prefix):
                    counts['also_differs_from_code_points'] += 1
                counts['inside_utf8_character'] += (row[worker_at] & 0xc0) == 0x80
                sample = (wheel.name, path, line_no, worker_at + 1, byte_at + 1)
                examples.setdefault('first', sample)
                if byte_at - worker_at > counts['largest_shift']:
                    counts['largest_shift'] = byte_at - worker_at
                    examples['largest'] = sample
print(dict(counts), examples)
assert len(shifted_rows) == 5 and set(shifted_rows.values()) == {17}
assert counts['also_differs_from_code_points'] == 0
prefix = 'a\U0001f600x '
assert (1 + len(prefix), 1 + len(prefix.encode('utf-16-le')) // 2,
        1 + len(prefix.encode('utf-8'))) == (5, 6, 8)
```

## Can a column check accept the wrong closing parenthesis?

Across the same 27 pinned pip wheels, 1,119,189 lines under `pip/` in `.py` files contain `)`. For each line, a worker selected the last `)` and reported its one-based UTF-16 column. A reader using that number as a one-based UTF-8 byte column missed the intended occurrence on 120,204 lines. Checking for `)` at that byte would catch 118,274 misses and accept the wrong parenthesis on **1,930**. The counts include repeated source across releases and punctuation inside strings.

In pip 20.0, `pip/_vendor/idna/uts46data.py` line 3137 contains a tuple with a Unicode string inside it. Byte column 25 closes a parenthesis inside the string. Byte column 27 closes the tuple. Both contain `)`, and 25 is the UTF-16 column of the tuple's closing parenthesis. A coordinator with the same source line can reproduce the worker's selection by searching from the right, or convert the UTF-16 column before checking the literal. A single matching byte cannot confirm which occurrence was selected.

Including the byte immediately before the closing parenthesis distinguishes all 1,930 false matches in these wheels. This check depends on the source text. On the synthetic line `é)))`, the last parenthesis has UTF-16 column 4 and UTF-8 byte column 5. Both byte positions end in the same two bytes, `))`. Reopen the same source revision and convert the column using the stated unit when the exact occurrence matters.

Minions' `search_text` selects the first literal on each matching line, even when scanning lines in reverse. Repeating the comparison for the first `)` shifts 120,017 of the same 1,119,189 hits. Of those, 80,989 guessed offsets fall inside a UTF-8 character. Checking the literal catches every shifted first hit here: the mistaken offset is earlier on the line, where the first `)` cannot already have occurred. The last-hit results above apply to workers that select a later occurrence.

Replay with `wheels` and `audit_rows` from the preceding study.

```python
from collections import Counter
totals = Counter()
first_alias = None
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith('pip/') and path.endswith('.py')):
                continue
            for line, row in enumerate(audit_rows(archive.read(path)), 1):
                end = row.rfind(b')')
                if end < 0:
                    continue
                totals['lines'] += 1
                first = row.index(b')')
                first_guess = len(row[:first].decode('utf-8').encode('utf-16-le')) // 2
                if first_guess != first:
                    totals['first_shifted'] += 1
                    totals['first_inside_utf8'] += (row[first_guess] & 0xc0) == 0x80
                    assert row[first_guess:first_guess + 1] != b')'
                prefix = row[:end].decode('utf-8')
                guessed = len(prefix.encode('utf-16-le')) // 2
                if guessed != end:
                    totals['shifted'] += 1
                    if row[guessed:guessed + 1] == b')':
                        totals['wrong_parenthesis'] += 1
                        if row[max(0, guessed-1):guessed+1] != row[max(0, end-1):end+1]:
                            totals['caught_by_previous_byte'] += 1
                        if first_alias is None:
                            first_alias = (wheel.name, path, line, guessed + 1, end + 1)
print(dict(totals), first_alias)
```

## Can a Python AST call-site ticket be opened at the worker's column?

A coordinator scanning the 27 pinned wheels with Python's `ast` can hand a worker a file, line and call position. Of 620,379 `ast.Call` occurrences in the `pip/` Python files, 272 have a different one-based UTF-8 byte column and UTF-16 column. Each release contributes its own occurrences. Adding one to `node.col_offset` gives the byte column. Pass it as `byteColumn` to open the call directly. For the worker's `read_file`, decode the line prefix up to that byte offset, count its UTF-16 code units and add one.

In pip 20.0, `pip/_vendor/webencodings/tests.py` line 77 contains a euro sign before `lookup('latin1')`. The call starts at byte column 49 and worker column 47. Passing column 49 directly to `read_file` starts the excerpt at `okup`. When this literal occurs once on the line, the worker can also use `search_text` with `includeByteColumn` and compare the returned byte column to the AST ticket.

Replay with the pinned `wheels` list used above. The cache avoids reparsing identical files across releases.

```python
import ast
import hashlib
import warnings
import zipfile
from collections import Counter

cache = {}
counts = Counter()
example = None
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith("pip/") and path.endswith(".py")):
                continue
            raw = archive.read(path)
            digest = hashlib.sha256(raw).digest()
            if digest not in cache:
                source = raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
                lines = source.split("\n")
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", SyntaxWarning)
                    tree = ast.parse(source)
                tally = Counter()
                first = None
                for node in ast.walk(tree):
                    if not isinstance(node, ast.Call):
                        continue
                    tally["calls"] += 1
                    line = lines[node.lineno - 1]
                    if line.isascii():
                        continue
                    prefix = line.encode("utf-8")[:node.col_offset].decode("utf-8")
                    units = len(prefix.encode("utf-16-le")) // 2
                    if units != node.col_offset:
                        tally["shifted"] += 1
                        first = first or (node.lineno, units + 1, node.col_offset + 1, line.strip())
                cache[digest] = tally, first
            tally, first = cache[digest]
            counts.update(tally)
            if first and example is None:
                example = (wheel.name, path, *first)
print(dict(counts), example)
```

## When do two call-review tickets open at the same byte?

Across the same 27 pip wheels, 36,572 of 620,379 Python call occurrences shared their start with another call in the same file and release. There were 17,681 such starts. For 16,429 of them, adding only the ending line still left at least two calls indistinguishable. The full start and end positions distinguished every call in this corpus.

In pip 20.0, `pip/_internal/cache.py` line 36 has two calls at zero-based byte offset 11. The span ending at exclusive offset 44 selects `hashlib.sha224(s.encode("ascii"))`. Extending it to 56 selects the call to `.hexdigest()` on that digest object. Both tickets open at `byteColumn: 12`. For one review per call, keep the ending line and exclusive byte offset from the AST with each ticket so that a worker can identify the requested expression. End lines use Python's one-based line numbering and end byte offsets are zero-based and exclusive.

Replay with the same pinned `wheels` list. Count each wheel separately, including files repeated across releases.

```python
import ast
import hashlib
import warnings
import zipfile
from collections import Counter, defaultdict

def call_groups(raw):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        tree = ast.parse(raw)
    groups = defaultdict(list)
    for call in ast.walk(tree):
        if isinstance(call, ast.Call):
            groups[call.lineno, call.col_offset].append((call.end_lineno, call.end_col_offset))
    tally = Counter()
    for ends in groups.values():
        tally["calls"] += len(ends)
        if len(ends) > 1:
            tally["shared_starts"] += 1
            tally["calls_at_shared_starts"] += len(ends)
            tally["same_end_line"] += len({line for line, col in ends}) < len(ends)
            tally["duplicate_full_spans"] += len(ends) - len(set(ends))
    return tally

cache = {}
total = Counter()
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        for path in archive.namelist():
            if path.startswith("pip/") and path.endswith(".py"):
                raw = archive.read(path)
                digest = hashlib.sha256(raw).digest()
                if digest not in cache:
                    cache[digest] = call_groups(raw)
                total.update(cache[digest])
print(dict(total))
```

## Which call-span inventories can a release coordinator reuse?

For a worker asked to extract Python call spans, cache the complete sorted list of start and end coordinates by source payload SHA-256, including an empty list for files without calls. Keep the parser version and extraction rule fixed. Attach the current release and path when issuing review tickets. Across the 27 pinned pip wheels, a cold-start coordinator needed 3,911 extractions for 11,548 file occurrences. Reading cached inventories supplied 361,615 of the 620,379 call occurrences.

| Where the coordinator obtained the inventory | File occurrences | Call occurrences |
|---|---:|---:|
| New payload, requiring extraction | 3,911 | 258,764 |
| Same path and payload in the preceding wheel | 7,418 | 344,419 |
| Same path and payload seen earlier, then changed or absent | 202 | 17,099 |
| Payload previously seen only under another path | 17 | 97 |

The last two rows quantify the benefit of keeping more than the previous release's path map: another 219 file extractions avoided. Reuse here applies to syntactic coordinates. A judgment about what a call resolves to may depend on imports, the current path and other files. The coordinator still reads and hashes each payload. The counts measure extraction work and carry no token or billing estimate.

Replay with the same pinned `wheels` in release order. Within a wheel, process paths in sorted order. The replay reparses every occurrence to verify the full cached span list against fresh extraction.

```python
import ast
import hashlib
import warnings
import zipfile
from collections import Counter

previous = {}
history = {}
seen_at_path = set()
files, calls = Counter(), Counter()
for wheel in wheels:
    current = {}
    with zipfile.ZipFile(wheel) as archive:
        for path in sorted(archive.namelist()):
            if not (path.startswith("pip/") and path.endswith(".py")):
                continue
            raw = archive.read(path)
            digest = hashlib.sha256(raw).digest()
            if previous.get(path) == digest:
                bucket = "unchanged_at_path"
            elif (path, digest) in seen_at_path:
                bucket = "older_at_path"
            elif digest in history:
                bucket = "seen_at_other_path"
            else:
                bucket = "new_payload"
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", SyntaxWarning)
                tree = ast.parse(raw)
            direct = sorted((n.lineno, n.col_offset, n.end_lineno, n.end_col_offset)
                            for n in ast.walk(tree) if isinstance(n, ast.Call))
            if digest in history:
                assert history[digest] == direct
            else:
                history[digest] = direct
            files[bucket] += 1
            calls[bucket] += len(direct)
            current[path] = digest
            seen_at_path.add((path, digest))
    previous = current
print(dict(files), dict(calls))
```

## Does the order of worker assignments matter with a small inventory cache?

Process the same 27 pip wheels in release order, keeping only the most recently used file inventories. Within each wheel the coordinator can visit paths alphabetically, or reverse the order on every second release so it starts near the paths visited last. One slot holds the complete call-span inventory for one source digest, including an empty inventory. A hit avoids one file extraction. Its value in call occurrences depends on how many calls that file contains.

| Cache slots | Alphabetical file hits | Calls reused | Alternating file hits | Calls reused |
|---:|---:|---:|---:|---:|
| 128 | 279 | 0 | 1,893 | 74,933 |
| 256 | 301 | 0 | 3,775 | 166,452 |
| 512 | 7,434 | 344,444 | 6,888 | 323,679 |
| 1,024 | 7,636 | 361,613 | 7,636 | 361,613 |
| 3,911 | 7,637 | 361,615 | 7,637 | 361,615 |

At 256 slots every alphabetical cache hit returned an empty inventory. Reversing alternate releases reused 166,452 call occurrences at that capacity. At 512 slots the advantage switched: alphabetical order reused 20,765 more call occurrences. For both traversal orders, 1,324 slots was the smallest capacity that preserved all 7,637 hits. These are cache entries and extraction counts. File inventories vary in size, so a slot limit alone cannot establish a memory or token budget.

Append to the preceding inventory replay. The full `history` map supplies the independently verified extraction result on each simulated miss. Only entries present in `cache` count as hits.

```python
from collections import OrderedDict

releases = []
for wheel in wheels:
    with zipfile.ZipFile(wheel) as archive:
        releases.append([hashlib.sha256(archive.read(path)).digest()
                         for path in sorted(archive.namelist())
                         if path.startswith("pip/") and path.endswith(".py")])

def replay_slots(capacity, alternate):
    cache = OrderedDict()
    hits = reused_calls = 0
    for i, release in enumerate(releases):
        visit = reversed(release) if alternate and i % 2 else release
        for digest in visit:
            if digest in cache:
                hits += 1
                reused_calls += len(cache[digest])
                cache.move_to_end(digest)
            else:
                cache[digest] = history[digest]
                if len(cache) > capacity:
                    cache.popitem(last=False)
    return hits, reused_calls

for slots in (128, 256, 512, 1024, len(history)):
    print(slots, replay_slots(slots, False), replay_slots(slots, True))
for alternate in (False, True):
    assert replay_slots(1324, alternate) == (7637, 361615)
    assert replay_slots(1323, alternate)[0] < 7637
```

## How many bytes keep repeated call inventories available?

Charge each cached inventory its compact UTF-8 JSON record: the hexadecimal source digest, the sorted list of four-integer call spans, and a final LF. Evict the least recently used records until a new one fits. The largest record occupied 30,962 bytes, so every record was eligible for every budget below.

| Serialized cache budget | Alphabetical file hits | Calls reused | Alternating file hits | Calls reused |
|---|---:|---:|---:|---:|
| 64 KiB | 233 | 0 | 1,100 | 35,881 |
| 256 KiB | 301 | 0 | 3,790 | 167,208 |
| 1 MiB | 7,636 | 361,613 | 7,636 | 361,613 |
| 4 MiB | 7,637 | 361,615 | 7,637 | 361,615 |

Storing all distinct records would take 4,339,170 bytes. For either traversal, **1,509,843 bytes** kept every repeated inventory available until its next use. At one byte less the cache missed a repeat. To verify the boundary independently of eviction, for each repeat sum the sizes of its own record and every distinct record accessed since its last use. The largest such sum gives the required capacity when all records are eligible. This measures serialized record storage. A running implementation also needs space for its index, eviction bookkeeping and temporary parsing data.

Append this to the preceding slot replay.

```python
import json

sizes = {digest: len((json.dumps([digest.hex(), spans], separators=(",", ":")) + "\n").encode())
         for digest, spans in history.items()}

def replay_bytes(budget, alternate):
    cache = OrderedDict()
    used = hits = reused_calls = bypassed = 0
    for i, release in enumerate(releases):
        for digest in (reversed(release) if alternate and i % 2 else release):
            size = sizes[digest]
            if digest in cache:
                cache.move_to_end(digest)
                hits += 1
                reused_calls += len(history[digest])
            elif size > budget:
                bypassed += 1
            else:
                while used + size > budget:
                    _, old_size = cache.popitem(last=False)
                    used -= old_size
                cache[digest] = size
                used += size
        assert sum(cache.values()) == used <= budget
    return hits, reused_calls, bypassed

for kib in (64, 256, 1024, 4096):
    print(kib, replay_bytes(kib * 1024, False), replay_bytes(kib * 1024, True))
print("Largest record and full cache in bytes:", max(sizes.values()), sum(sizes.values()))
for alt in (False, True):
    recent = []
    threshold = 0
    for i, release in enumerate(releases):
        for digest in (reversed(release) if alt and i % 2 else release):
            if digest in recent:
                j = recent.index(digest)
                threshold = max(threshold, sum(sizes[k] for k in recent[:j+1]))
                recent.pop(j)
            recent.insert(0, digest)
    print("Peak bytes needed for a repeat", alt, threshold)
    assert replay_bytes(threshold, alt)[:2] == (7637, 361615)
    assert replay_bytes(threshold - 1, alt)[0] < 7637
```

## How often does a saved answer already contain the complete source excerpt?

The compact worker receipt preserves the answer and its source lines. Across 267 saved JSON files at the research revision below, 84 objects held a string answer and at least one nonblank source excerpt. Only 31 of 221 excerpts appeared verbatim in the corresponding answer. Fourteen answers contained every excerpt, six contained some, and 64 contained none. Dropping all excerpt text from those 84 receipts would therefore lose independently supplied source wording in 70 of them.

The repeated excerpts accounted for 1,641 of 14,256 UTF-8 excerpt bytes. This is a count of text already present in the answer. It excludes JSON framing and the cost of any replacement reference. Even an exact quotation in an answer still needs a file and line number for the host to verify it. The sample counts saved objects and includes no measurement of a host's peak context or billed usage.

Run from a Git checkout containing the pinned research commit.

```sh
python - <<'PY'
import io, json, subprocess, zipfile
from collections import Counter
revision = 'e0234f62cddf7aff38b7b8e15b7727028aee184c'
archive = subprocess.check_output(['git','archive','--format=zip',revision,'bench/receipts'])
counts = Counter()
def visit(value):
    if isinstance(value, list):
        for item in value: visit(item)
    if not isinstance(value, dict): return
    answer, rows = value.get('answer'), value.get('sourceLines')
    if isinstance(answer, str) and isinstance(rows, list):
        excerpts = [r['text'] for r in rows if isinstance(r,dict)
                    and isinstance(r.get('text'),str) and r['text'].strip()]
        if excerpts:
            found = [text for text in excerpts if text in answer]
            counts['records'] += 1
            counts['excerpts'] += len(excerpts)
            counts['repeated'] += len(found)
            counts['allRepeated'] += len(found) == len(excerpts)
            counts['noRepeats'] += not found
            counts['textBytes'] += sum(len(text.encode()) for text in excerpts)
            counts['repeatedBytes'] += sum(len(text.encode()) for text in found)
    for item in value.values(): visit(item)
with zipfile.ZipFile(io.BytesIO(archive)) as snapshot:
    for name in sorted(snapshot.namelist()):
        if name.endswith('.json'):
            counts['files'] += 1
            visit(json.loads(snapshot.read(name)))
print(dict(counts))
PY
```

### Does a verbatim terminal excerpt identify the cited occurrence?

Across the same 267 saved receipt files, 95 terminal citations had both the capture and the source rows in the same JSON object. The supplied line number matched the excerpt in all 95 cases. Searching the capture for the excerpt alone located one line in 93 cases and two lines in the remaining two. The search compared whole records for 93 full excerpts and prefixes for the two explicitly truncated excerpts.

Both ambiguous citations come from `doctest-repeated-prompt.json`. Lines 3 and 6 contain exactly `>>> bool(queue)`. Line 4 documents `False` for the empty queue. After the append on line 5, line 7 documents `True`. A host that always jumps to the first matching excerpt would give the wrong expected output for the second occurrence. Keeping the coordinate lets it reopen the right example. The receipt describes documented expectations and supplies no test-run record.

```sh
python - <<'PY'
from collections import Counter
from io import BytesIO
import json, re, subprocess, zipfile
revision = 'e0234f62cddf7aff38b7b8e15b7727028aee184c'
archive = subprocess.check_output(['git','archive','--format=zip',revision,'bench/receipts'])
counts = Counter()
def visit(value, path):
    if isinstance(value, list):
        for child in value: visit(child, path)
    if not isinstance(value, dict): return
    capture, citations = value.get('terminalOutput'), value.get('sourceLines')
    if isinstance(capture,str) and isinstance(citations,list):
        lines = re.split(r'\r\n|[\r\n]',capture)
        if lines[-1] == '': lines.pop()
        for row in citations:
            if not isinstance(row,dict) or row.get('file') != '<terminal>': continue
            text, line = row.get('text'), row.get('line')
            if not isinstance(text,str) or type(line) is not int: continue
            prefix = row.get('truncated') is True
            hits = [i for i,s in enumerate(lines,1) if (s.startswith(text) if prefix else s == text)]
            counts['citations'] += 1
            if line not in hits:
                counts['coordinateMismatch'] += 1
                continue
            counts['truncated' if prefix else 'full'] += 1
            counts['unique' if len(hits) == 1 else 'ambiguous'] += 1
            if len(hits)>1 and counts['ambiguous']<=2: print(path,line,hits[:8],repr(text[:80]))
    for child in value.values(): visit(child,path)
with zipfile.ZipFile(BytesIO(archive)) as snapshot:
    for name in sorted(snapshot.namelist()):
        if name.endswith('.json'):
            counts['files']+=1
            visit(json.loads(snapshot.read(name)),name)
print(dict(counts))
PY
```

### Would referencing text in the answer shrink a citation packet?

Sending a UTF-16 start and end offset in place of an excerpt already quoted in the answer reduced 84 serialized answer-and-citation packets from 29,497 to 29,198 tokens. The saving was 299 tokens (1.0%). Seventeen packets shrank, 64 stayed the same and three grew. The decoder reconstructed every source row, including file, line, text and any truncation marker. The 31 references always pointed into the answer carried in that same packet.

This experiment used compact JSON with one final LF per packet and `js-tiktoken` 1.0.21 with `o200k_base`. The end offset is exclusive. It measures the two data fields only. The worker API continues to return literal excerpts.

```sh
node - <<'JS'
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const revision = 'e0234f62cddf7aff38b7b8e15b7727028aee184c';
const files = execFileSync('git',['ls-tree','-r','--name-only',revision,'--','bench/receipts'],
  {encoding:'utf8'}).trim().split('\n').filter(path => path.endsWith('.json'));
let packets=0, references=0, smaller=0, equal=0, larger=0, literalTokens=0, referenceTokens=0;
const tokens = packet => enc.encode(JSON.stringify(packet)+'\n').length;
function visit(value) {
  if (!value || typeof value !== 'object') return;
  const {answer,sourceLines} = value;
  if (typeof answer === 'string' && Array.isArray(sourceLines) &&
      sourceLines.some(row => typeof row?.text === 'string' && row.text.trim())) {
    const encoded = sourceLines.map(row => {
      if (typeof row?.text !== 'string' || !row.text.trim()) return row;
      const start = answer.indexOf(row.text);
      if (start < 0) return row;
      assert(!Object.hasOwn(row,'answerRange'));
      const {text,...citation} = row;
      references++;
      return {...citation, answerRange:[start,start+text.length]};
    });
    const packet = JSON.parse(JSON.stringify({answer, sourceLines:encoded}));
    const restored = packet.sourceLines.map(row => {
      if (!row?.answerRange) return row;
      const {answerRange,...citation} = row;
      return {...citation, text:packet.answer.slice(...answerRange)};
    });
    assert.deepEqual(restored,sourceLines);
    const a=tokens({answer,sourceLines}), b=tokens(packet);
    packets++; literalTokens+=a; referenceTokens+=b;
    if (b<a) smaller++; else if (b>a) larger++; else equal++;
  }
  for (const child of Object.values(value)) visit(child);
}
for (const path of files) visit(JSON.parse(execFileSync('git',['show',revision+':'+path],{maxBuffer:16*1024*1024})));
console.log({packets,references,smaller,equal,larger,literalTokens,referenceTokens});
JS
```

## Did smaller tool results also save tokens in the matched Claude Code sessions?

Pair runs by fixture and repeat. For each baseline, 16 pairs passed strict grading on both sides. Requiring complete parent tool traffic on both sides leaves one small-fixture pair, four large-fixture pairs and two late-evidence pairs. The other nine passing pairs still contribute to the token-only comparison. The transcript reader can report a partial byte sum when a call lacks a result, so this replay checks the completeness flag before comparing bytes.

| Baseline | Fewer parent result bytes and fewer combined tokens | Fewer bytes and more tokens | More bytes and more tokens |
|---|---:|---:|---:|
| Direct inspection | 4 | 1 | 2 |
| Host chose its own tools | 0 | 0 | 7 |

Each cell counts pairs where explicit delegation had the stated outcome. There were no ties. Four of seven pairs in each row come from the large fixture, so the table does not give each fixture equal weight. Run the following Python from the repository root. The two directions in its output refer to parent tool-result bytes and combined host and worker tokens, respectively.

```python
import json
from collections import Counter
from pathlib import Path

runs = json.loads(Path('bench/receipts/matched-direct-vs-minions-2026-11-29.json').read_bytes())['runs']
by_id = {(r['size'], r['repeat'], r['arm']): r for r in runs}
assert len(runs) == len(by_id) == 54

def combined(r):
    worker = r['worker']
    assert worker['incompleteUsageTurns'] == 0 and worker['turns'] == r['workerCalls']
    return r['tokens']['total'] + worker['inputTokens'] + worker['outputTokens']

def direction(value, baseline):
    return 'less' if value < baseline else 'more' if value > baseline else 'equal'

for arm in ('direct', 'neutral'):
    outcomes, sizes = Counter(), Counter()
    for e in runs:
        if e['arm'] != 'explicit':
            continue
        b = by_id[e['size'], e['repeat'], arm]
        if not (b['strict']['passed'] and e['strict']['passed']):
            continue
        if not (b['trafficComplete'] and e['trafficComplete']):
            outcomes['incomplete traffic'] += 1
            continue
        sizes[e['size']] += 1
        outcomes[direction(e['parentToolResultBytes'], b['parentToolResultBytes']),
                 direction(combined(e), combined(b))] += 1
    print(arm, dict(sizes), dict(outcomes))
```

### Can incomplete tool traffic still establish which parent saw more text?

In each of the 16 strict-pass pairs per baseline the baseline's byte count is complete. For delegated runs marked incomplete in this receipt, the recorded result bytes are a lower bound. If that lower bound already exceeds the baseline, additional bytes can only widen the difference.

Against direct inspection, five pairs had fewer parent tool-result bytes with delegation, four had more (two established by lower bounds), and seven remain unresolved. Against the host choosing its tools, delegation returned more parent tool-result bytes in **at least 15 of 16 pairs**. Seven have complete traffic, eight already exceed the baseline on the recorded bytes alone, and one remains unresolved. These counts measure text returned by tools to the parent over the session. Peak context occupancy would require knowing which messages were retained at each model call.

Replay after the preceding block:

```python
for arm in ("direct", "neutral"):
    counts = Counter()
    for (size, repeat, method), e in by_id.items():
        if method != "explicit":
            continue
        b = by_id[size, repeat, arm]
        if not (e["strict"]["passed"] and b["strict"]["passed"]):
            continue
        assert b["trafficComplete"]
        delta = e["parentToolResultBytes"] - b["parentToolResultBytes"]
        if e["trafficComplete"]:
            counts[direction(delta, 0)] += 1
        elif delta > 0:
            counts["more from lower bound"] += 1
        else:
            counts["unresolved"] += 1
    print(arm, dict(counts))
```

Pooling bytes answers a different question from counting pairs. Against the host choosing tools, the 16 passing delegated runs returned at least **159,689 bytes** to the parent. The complete baseline returned 25,324. Even before the missing traffic is counted, delegation returned 134,365 additional bytes, with the large fixture alone contributing a lower-bound difference of 149,226. Against direct inspection the corresponding totals are at least 208,571 and exactly 644,279. The 435,708-byte gap in that direction is only headroom: the unrecorded text could consume it, so aggregate savings are unresolved. The two comparisons include different delegated repeats because their baselines passed strict grading on different runs.

```python
for arm in ("direct", "neutral"):
    pairs = [(e, by_id[size, repeat, arm]) for (size, repeat, method), e in by_id.items()
             if method == "explicit" and e["strict"]["passed"] and by_id[size, repeat, arm]["strict"]["passed"]]
    for size in ("small", "large", "late", "all"):
        selected = [(e, b) for e, b in pairs if size == "all" or e["size"] == size]
        assert all(b["trafficComplete"] for _, b in selected)
        observed = sum(e["parentToolResultBytes"] for e, _ in selected)
        baseline = sum(b["parentToolResultBytes"] for _, b in selected)
        print(arm, size, len(selected), observed, baseline, observed - baseline)
```

## Would previous runs on the same fixture tell the host when to delegate?

Using the 54 saved Claude Code sessions, compare explicit delegation with a baseline on the same fixture and repeat. Choose delegation when its combined token total was lower across the available pairs where both arms passed strict grading. Use the baseline on ties or with no qualifying history. Score the selected arm on every held-out repeat, including failures. The table counts host and worker tokens, including host cache usage.

| Baseline and available history | Delegations on small / large / late fixtures | Strict passes out of 18 | Selected tokens | Always using the baseline |
|---|---:|---:|---:|---:|
| Direct inspection, other five repeats | 0 / 0 / 6 | 18 | 2,100,165 | 2,186,067 |
| Direct inspection, earlier repeats only | 0 / 0 / 5 | 18 | 2,137,176 | 2,186,067 |
| Host chooses tools, other five repeats | 0 / 0 / 0 | 17 | 1,252,673 | 1,252,673 |
| Host chooses tools, earlier repeats only | 0 / 0 / 0 | 17 | 1,252,673 | 1,252,673 |

Starting with direct inspection, the earlier-repeat rule saved 48,891 tokens across the 18 selected sessions. All five delegations were on the late-evidence fixture after its first repeat. Starting with the host choosing tools, the same rule kept that baseline on every repeat. This retrospective comparison assumes paired calibration runs and their grades are already available. Their collection cost is outside the selected totals. The three fixtures repeat the same tasks, so the study does not establish how accurately a router could recognize a similar task in a new project.

```python
import json
from collections import Counter
from pathlib import Path

runs = json.loads(Path('bench/receipts/matched-direct-vs-minions-2026-11-29.json').read_bytes())['runs']
def cost(r):
    w = r['worker']
    assert w['incompleteUsageTurns'] == 0 and w['turns'] == r['workerCalls']
    return r['tokens']['total'] + w['inputTokens'] + w['outputTokens']

from itertools import product

for baseline, history in product(('direct', 'neutral'), ('held-out', 'earlier')):
    scores = Counter()
    choices = Counter()
    for size in ('small', 'large', 'late'):
        rows = {(r['arm'], r['repeat']): r for r in runs if r['size'] == size}
        repeats = range(1, 7)
        for held in repeats:
            available = [i for i in repeats if i != held] if history == 'held-out' else range(1, held)
            train = [i for i in available if all(
                rows[a, i]['strict']['passed'] for a in (baseline, 'explicit'))]
            delegate = sum(cost(rows['explicit', i]) - cost(rows[baseline, i]) for i in train) < 0
            chosen = rows['explicit' if delegate else baseline, held]
            choices[size] += delegate
            for label, r in [('policy', chosen), ('baseline', rows[baseline, held])]:
                scores[label, 'pass'] += r['strict']['passed']
                scores[label, 'tokens'] += cost(r)
    print(baseline, history, dict(choices), dict(scores))
```

### Did one paid-in-tokens calibration pair per fixture recover its cost?

For the first repeat of each fixture, deliver the baseline answer and also run explicit delegation to compare the two. Both arms passed strict grading on every calibration pair. Pick the cheaper arm for repeats two through six and freeze that choice. This replay charges seven sessions per fixture for six delivered answers. It uses the saved host and worker token counts and assumes access to the strict grades. Grading overhead is outside the totals.

| Baseline | Choice for small / large / late | Extra tokens for three calibration runs | Total including calibration | Baseline alone | Strict passes among 18 delivered answers |
|---|---|---:|---:|---:|---:|
| Direct inspection | Direct / direct / delegate | 453,456 | 2,590,632 | 2,186,067 | 18 (baseline 17) |
| Host chooses tools | Host / host / host | 453,456 | 1,706,129 | 1,252,673 | 17 (baseline 17) |

Even on the late fixture, where the first pair favored delegation over direct inspection, the extra trial cost 110,172 tokens. The next five choices recovered 48,891 of those tokens, leaving a 61,281-token deficit for that fixture. Across all three fixtures, calibration increased usage by 404,565 tokens over direct inspection. Existing paired history and commissioning new trials therefore have different costs over this six-repeat horizon.

Replay after the previous block using its saved runs and cost function.

```python
for baseline in ('direct', 'neutral'):
    totals = Counter()
    for size in ('small', 'large', 'late'):
        rows = {(r['arm'], r['repeat']): r for r in runs if r['size'] == size}
        first, trial = rows[baseline, 1], rows['explicit', 1]
        assert first['strict']['passed'] and trial['strict']['passed']
        chosen = 'explicit' if cost(trial) < cost(first) else baseline
        base = sum(cost(rows[baseline, i]) for i in range(1, 7))
        selected = [rows[chosen, i] for i in range(2, 7)]
        charged = cost(first) + cost(trial) + sum(map(cost, selected))
        passes = int(first['strict']['passed']) + sum(r['strict']['passed'] for r in selected)
        print(baseline, size, chosen, cost(trial), charged - base)
        totals.update(baseline=base, extra_trial=cost(trial), charged=charged, passed=passes)
    print(dict(totals))
```

## Where should a worker look first for a missing arrival delay?

Give each worker the rows for one airport-day in the original flights CSV order. Its task is to find one flight with a blank `arr_delay`. A full scan finds at least one on 967 of 1,095 airport-days. With a budget of four rows per day, inspecting the first four finds evidence on 13 days. Inspecting the last four finds 874. Taking two from each end finds 877. The split scan gains 865 positive days over the head scan and loses one that the head scan found.

| Rows per day | First rows | Last rows | Half from each end | Split only vs first | First only vs split |
|---:|---:|---:|---:|---:|---:|
| 2 | 9 | 874 | 875 | 867 | 1 |
| 4 | 13 | 874 | 877 | 865 | 1 |
| 8 | 24 | 876 | 878 | 855 | 1 |
| 16 | 43 | 880 | 881 | 842 | 4 |
| 32 | 93 | 887 | 888 | 801 | 6 |

Row order matters here. On 872 airport-days, the final row has both a blank departure clock and a blank arrival delay. At a four-row split budget, 218 days still lack a witness, including 90 that the full scan proves positive. Return those 218 as unresolved for follow-up. These row budgets assume the worker can already access the ordered group from either end. They exclude the work of building that index from a sequential CSV. Replay with the pinned CSV path as the first argument.

```python
import csv, hashlib, sys
from collections import defaultdict
from pathlib import Path

source = Path(sys.argv[1])
assert hashlib.sha256(source.read_bytes()).hexdigest() == 'b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42'
days = defaultdict(list)
last = {}
with source.open(encoding='utf-8-sig', newline='') as f:
    for r in csv.DictReader(f):
        key = (r['origin'], r['month'], r['day'])
        last[key] = (r['dep_time'], r['arr_delay'])
        days[key].append(r['arr_delay'] == '')
positive = {key for key, rows in days.items() if any(rows)}
assert sum(pair == ('', '') for pair in last.values()) == 872
print(len(days), len(positive), min(map(len, days.values())))
for cap in (2, 4, 8, 16, 32):
    head = {k for k, rows in days.items() if any(rows[:cap])}
    tail = {k for k, rows in days.items() if any(rows[-cap:])}
    split = {k for k, rows in days.items() if any(rows[:cap//2]) or any(rows[-cap//2:])}
    assert head | tail | split <= positive
    print(cap, len(head), len(tail), len(split), len(split-head), len(head-split))
```

### What does it cost to settle every airport-day?

Stop on the first blank arrival delay encountered. A day with no blank requires checking its entire group. Moving in either direction is possible once the worker has the ordered rows for each day. All three orders settle the same 967 positive and 128 negative days on the pinned export.

| Scan order | Rows inspected on positive days | Rows inspected on negative days | Total rows inspected | Witness was the earliest blank in source order |
|---|---:|---:|---:|---:|
| Front to back | 195,375 | 36,730 | 232,105 | 967 of 967 |
| Back to front | 13,271 | 36,730 | 50,001 | 196 of 967 |
| Alternate front, back, front, back | 14,194 | 36,730 | 50,924 | 208 of 967 |

The reverse scan saved 182,104 row inspections against the forward scan for the existence question. On 771 positive days it returned a later flight than a request for the earliest blank would allow. Specify which witness the parent needs before assigning the scan. These counts exclude loading and grouping the CSV and the full-scan checks used for grading.

Run after the preceding replay with the same ordered groups.

```python
from collections import Counter

for order in ('front', 'back', 'alternating'):
    totals = Counter()
    for key, rows in days.items():
        n = len(rows)
        for step in range(n):
            if order == 'front':
                index = step
            elif order == 'back':
                index = n - 1 - step
            else:
                index = step // 2 if step % 2 == 0 else n - 1 - step // 2
            if rows[index]:
                assert key in positive
                totals['found'] += 1
                totals['positive rows inspected'] += step + 1
                totals['first witness'] += index == rows.index(True)
                break
        else:
            assert key not in positive
            totals['clear'] += 1
            totals['negative rows inspected'] += n
    print(order, dict(totals))
```

### How should eight workers share an audit that stops at the first match?

Assign whole airport-days to eight workers at the start of each month. Each worker scans its assigned days backward to find any missing arrival delay, exhausting a group when it has none. Compare three estimates of work per day: one unit per day, the scheduled flight count, and the mean number of inspections for that airport and weekday in the previous month. Use January as history and evaluate all three rules from February through December.

For each rule, assign the largest estimated jobs first to the worker with the smallest estimated load. Break job ties by date then airport and worker ties by worker number. Grade the assignment by counting actual inspected rows on its busiest worker each month.

| Estimate used for assignment | February peak | April peak | Sum of 11 monthly peaks |
|---|---:|---:|---:|
| One unit per airport-day | 667 | 1,465 | 10,786 |
| Scheduled flights | 377 | 912 | 11,153 |
| Previous month's airport-weekday mean | 885 | 843 | 12,275 |

Equal day counts had the lowest sum of peaks among these three assignments. The other rules each won individual months: schedule size worked best in February and previous-month history in April. A large scheduled group can finish after one inspection, so schedule size and audit work can differ substantially. The totals model parallel work in row inspections with a barrier after each month. They exclude data indexing, worker startup and network time. Replay after constructing `days` above.

```python
from datetime import date
from fractions import Fraction

jobs = {}
for (airport, month, day), rows in days.items():
    when = date(2013, int(month), int(day))
    work = next((i for i, blank in enumerate(reversed(rows), 1) if blank), len(rows))
    jobs[when, airport] = (len(rows), work)

for rule in ('equal days', 'scheduled flights', 'previous month'):
    peaks = []
    for month in range(2, 13):
        history = defaultdict(list)
        for (when, airport), (_, work) in jobs.items():
            if when.month == month - 1:
                history[airport, when.weekday()].append(work)
        estimates = {}
        for key, (scheduled, _) in jobs.items():
            when, airport = key
            if when.month != month:
                continue
            prior = history[airport, when.weekday()]
            estimates[key] = {'equal days': 1, 'scheduled flights': scheduled,
                              'previous month': Fraction(sum(prior), len(prior))}[rule]
        assigned, actual = [0] * 8, [0] * 8
        for key in sorted(estimates, key=lambda k: (-estimates[k], k)):
            worker = min(range(8), key=assigned.__getitem__)
            assigned[worker] += estimates[key]
            actual[worker] += jobs[key][1]
        assert sum(actual) == sum(jobs[key][1] for key in estimates)
        peaks.append(max(actual))
    print(rule, peaks, sum(peaks))
```

### When is a shared queue worth another worker handoff?

Use the same February–December jobs and eight workers. Put each month's airport-days in date and airport order. Give the next consecutive batch to the first available worker, breaking simultaneous availability by worker number. The coordinator can dispatch on completion without knowing any day's eventual scan length. Model a constant setup cost per batch on the receiving worker in units of one row inspection, with no contention at the coordinator. Each month starts after the previous month finishes.

| Days per batch | Assignments | Zero setup | Setup 5 | Setup 20 | Setup 100 |
|---|---:|---:|---:|---:|---:|
| 1 | 1,002 | 7,254 | 7,895 | 9,915 | 20,117 |
| 2 | 504 | 7,922 | 8,302 | 9,313 | 14,818 |
| 4 | 257 | 9,057 | 9,246 | 9,812 | 12,712 |
| 8 | 131 | 10,401 | 10,496 | 10,781 | 12,395 |
| 16 | 66 | 12,839 | 12,894 | 13,059 | 13,939 |
| One static assignment per worker per month, equal day counts | 88 | 10,786 | 10,841 | 11,006 | 11,886 |

Without setup overhead, dispatching one day at a time had the lowest sum of monthly finish times. At a setup cost of 20 inspections, pairs of days performed best among the tested policies. At 100, assigning the whole month up front to the eight workers won. The static row adds one setup interval to each monthly peak because all eight workers receive their assignments together. These are modeled tradeoffs for an indexed dataset. Choosing a batch size for a live worker also requires measuring its setup time relative to a row inspection.

Replay after building `jobs` in the previous section.

```python
for width in (1, 2, 4, 8, 16):
    counts = 0
    finish = [0] * 4
    for month in range(2, 13):
        costs = [jobs[key][1] for key in sorted(jobs) if key[0].month == month]
        packets = [sum(costs[i:i+width]) for i in range(0, len(costs), width)]
        assert sum(packets) == sum(costs)
        counts += len(packets)
        for j, fee in enumerate((0, 5, 20, 100)):
            ready = [0] * 8
            for work in packets:
                worker = min(range(8), key=ready.__getitem__)
                ready[worker] += fee + work
            finish[j] += max(ready)
    print(width, counts, finish)
```

### Can one airport settle a citywide missing-delay question?

For each date, ask whether any departing flight at EWR, JFK or LGA has a blank arrival delay. Each contacted airport scans its ordered rows backward until a match or exhaustion. A single matching row settles a positive date. A negative date requires exhausting all three airports. Querying all airports independently takes 1,095 airport-day assignments and 50,001 inspections. A coordinator that requests results sequentially can stop at the first match.

| Airport order | Airport-day assignments | Row inspections |
|---|---:|---:|
| EWR, JFK, LGA | 411 | 20,797 |
| EWR, LGA, JFK | 412 | 20,403 |
| JFK, EWR, LGA | 433 | 28,368 |
| JFK, LGA, EWR | 429 | 26,082 |
| LGA, EWR, JFK | 404 | 12,562 |
| LGA, JFK, EWR | 399 | 12,033 |

All six orders agreed with the full-scan verdict on all 365 dates. May 17 and November 28 were the two negative dates and required 1,614 inspections combined in every order. On this export, starting at LGA and trying JFK second used 696 fewer assignments than requesting all three results. The best order was identified retrospectively. Each assignment is one airport-day lookup, regardless of how many such lookups a host might batch into a provider call. Serial dispatch can also add latency when the first airport finds nothing.

Replay using the ordered `days` groups and `positive` set from the bounded airport-day scan.

```python
from itertools import permutations
from collections import Counter

sites = ('EWR', 'JFK', 'LGA')
dates = sorted({(m, d) for _, m, d in days})
def inspect(site, date):
    rows = days[(site, *date)]
    assert rows
    for count, blank in enumerate(reversed(rows), 1):
        if blank:
            return count, True
    return len(rows), False

for order in permutations(sites):
    stats = Counter()
    for date in dates:
        truth = any((site, *date) in positive for site in sites)
        for site in order:
            count, found = inspect(site, date)
            stats['requests'] += 1
            stats['rows'] += count
            if found:
                stats['positive'] += 1
                break
        assert found == truth
    print(order, dict(stats))
negative_dates = [date for date in dates if all((site, *date) not in positive for site in sites)]
print(negative_dates, sum(inspect(s, d)[0] for s in sites for d in negative_dates))
print(sum(inspect(s, d)[0] for s in sites for d in dates))
```

### Should a worker yield an unfinished airport scan?

Keep the same LGA, JFK, EWR order, but give each airport a bounded turn. After a turn with no match, save the next row position. Visit the next airport and return to unfinished scans in rotation. Stop the entire date on the first witness. For a negative date, finish every airport. Each turn below is a logical handoff with one worker. The model assumes the snapshot and row order remain fixed and that the worker can resume at the saved position.

| Rows per turn | Handoffs | Rows inspected |
|---:|---:|---:|
| 1 | 3,537 | 3,537 |
| 4 | 1,195 | 3,687 |
| 16 | 609 | 4,268 |
| 64 | 455 | 6,495 |
| 256 | 405 | 11,780 |
| Start at 1, double on each return | 558 | 3,578 |
| Start at 4, double on each return | 516 | 3,707 |
| Start at 16, double on each return | 476 | 4,279 |
| Finish each airport before switching | 399 | 12,033 |

All eight rotating policies recover all 365 verdicts. Starting at one row and doubling each airport’s allowance on every return used 558 handoffs and 3,578 inspections. Compared with fixed 16-row turns, this saved both 51 handoffs and 690 inspections. Compared with fixed one-row turns, it saved 2,979 handoffs at the cost of 41 extra inspections. A 16-row turn saved 7,765 inspections at the cost of 210 additional handoffs compared with finishing each airport. In a serial cost model, that trade pays off when an extra handoff costs less than about 37 row inspections (7,765 / 210). Live setup costs and lookup time determine which policy is cheaper on a real system.

Replay after the citywide audit above.

```python
from collections import deque

for width, growth in [(w, 1) for w in (1, 4, 16, 64, 256)] + [(1, 2), (4, 2), (16, 2)]:
    calls = inspected = hits = 0
    for date in dates:
        queue = deque((site, len(days[site, *date]), width) for site in ('LGA', 'JFK', 'EWR'))
        found = False
        while queue and not found:
            site, end, allowance = queue.popleft()
            calls += 1
            start = max(0, end - allowance)
            for i in range(end - 1, start - 1, -1):
                inspected += 1
                if days[site, *date][i]:
                    found = True
                    break
            if start and not found:
                queue.append((site, start, allowance * growth))
        assert found == any((site, *date) in positive for site in sites)
        hits += found
    print(width, growth, calls, inspected, hits)
```

### How many tokens carry a scan request and its witness?

Assume the worker and coordinator share the pinned 2013 flight snapshot, its ordered airport-day rosters and the missing-delay rule. Send `[airport,month,day,end,start]` and search zero-based positions `end-1` down through `start`. Reply with the one-based position of a matching row, or JSON `null` after checking the whole requested range. Only one request is outstanding, so the reply inherits its airport, date and range. The coordinator can reopen the row at that position. An absent response leaves the range pending.

| Policy | Turns | Rows inspected | Request tokens | Reply tokens | Body tokens |
|---|---:|---:|---:|---:|---:|
| Fixed 16-row turns | 609 | 4,268 | 7,308 | 1,218 | 8,526 |
| Start at one row and double | 558 | 3,578 | 6,696 | 1,116 | 7,812 |
| Finish each airport before switching | 399 | 12,033 | 4,788 | 798 | 5,586 |

Doubling saved 714 body tokens and 690 inspections against fixed 16-row turns. Against finishing each airport, doubling saved 8,455 inspections but added 2,226 body tokens. Tokenize each compact JSON body with its own final LF using `js-tiktoken` 1.0.21 and `o200k_base`. These counts exclude model instructions, tool envelopes and any cost of storing or retrieving the indexed rows. Run after the citywide replay with Node able to resolve `js-tiktoken`.

```python
from collections import deque
import json, subprocess

tokenize = """
const fs = require('node:fs');
const enc = require('js-tiktoken').getEncoding('o200k_base');
for (const [name, turns] of JSON.parse(fs.readFileSync(0, 'utf8'))) {
    const tokens = body => enc.encode(JSON.stringify(body) + '\\n').length;
    const request = turns.reduce((n, [q]) => n + tokens(q), 0);
    const reply = turns.reduce((n, [,a]) => n + tokens(a), 0);
    console.log(name, turns.length, request, reply, request + reply);
}
"""
strategies = []
for name, initial, growth in [('fixed16', 16, 1), ('double1', 1, 2), ('finish', None, 1)]:
    turns = []
    for m, d in dates:
        queue = deque((s, len(days[s, m, d]), initial) for s in ('LGA', 'JFK', 'EWR'))
        witness = None
        while queue and witness is None:
            site, end, budget = queue.popleft()
            start = 0 if budget is None else max(0, end-budget)
            rows = days[site, m, d]
            witness = next((i+1 for i in range(end-1, start-1, -1) if rows[i]), None)
            turns.append(([site, int(m), int(d), end, start], witness))
            if start and witness is None:
                queue.append((site, start, budget * growth))
        assert (witness is not None) == any((s, m, d) in positive for s in sites)
    strategies.append((name, turns))
subprocess.run(['node', '-e', tokenize], input=json.dumps(strategies), text=True, check=True)
```

### Can the coordinator batch dates and keep the same witnesses?

Send LGA a batch of dates. For each date, its worker finishes the backward scan and returns a one-based row position or `null`. Send only unresolved dates to JFK, then to EWR. The request is `[airport,[[month,day],...]]` in calendar order. Each worker looks up its local roster length and scans the entire group. Reply positions follow the order of dates in that request. The shared snapshot and the scan rule are already known to each worker.

| Maximum dates per request | Request/reply pairs | Request tokens | Reply tokens | Total body tokens | Largest reply in tokens |
|---|---:|---:|---:|---:|---:|
| One date, explicit scan range (previous replay) | 399 | 4,788 | 798 | 5,586 | 2 |
| 16 dates, whole groups | 26 | 1,752 | 792 | 2,544 | 33 |
| 64 dates, whole groups | 8 | 1,644 | 771 | 2,415 | 127 |
| 365 dates, whole groups | 3 | 1,614 | 765 | 2,379 | 701 |

All three batch sizes preserved the airport and row position for each of the 363 witnesses and the same two negative dates. Batching 64 dates cost 36 more tokens in total than issuing one request per airport, while reducing the largest reply from 701 to 127 tokens. The comparison with single-date requests includes the effect of omitting explicit bounds. The comparison among batched policies keeps the wire format fixed. Figures use compact JSON with a final LF per body and exclude instructions and envelopes.

Replay after the previous block.

```python
truth = {(q[1], q[2]): (q[0], a) for q, a in dict(strategies)['finish'] if a is not None}
batches = []
for cap in (16, 64, 365):
    pending = sorted((int(m), int(d)) for m, d in dates)
    turns, recovered = [], {}
    for site in ('LGA', 'JFK', 'EWR'):
        unresolved = []
        for i in range(0, len(pending), cap):
            request = [site, pending[i:i+cap]]
            airport, group = json.loads(json.dumps(request))
            reply = []
            for m, d in group:
                rows = days[airport, str(m), str(d)]
                reply.append(next((j for j in range(len(rows), 0, -1) if rows[j-1]), None))
            turns.append((request, reply))
            for date, witness in zip(group, json.loads(json.dumps(reply)), strict=True):
                if witness is None:
                    unresolved.append(tuple(date))
                else:
                    recovered[tuple(date)] = (airport, witness)
        pending = unresolved
    assert recovered == truth and set(pending) == {(5, 17), (11, 28)}
    batches.append((cap, turns))
count_batches = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const size = body => enc.encode(JSON.stringify(body) + '\\n').length;
for (const [cap, turns] of JSON.parse(require('node:fs').readFileSync(0, 'utf8'))) {
    const requests = turns.reduce((total, [q]) => total + size(q), 0);
    const replies = turns.map(([,a]) => size(a));
    const replyTotal = replies.reduce((a,b) => a+b, 0);
    console.log(cap, turns.length, requests, replyTotal, requests + replyTotal, Math.max(...replies));
}
"""
subprocess.run(['node', '-e', count_batches], input=json.dumps(batches), text=True, check=True)
```

### Does the observed 127-token reply establish a 128-token budget?

For a worker asked about 64 dates, a valid compact reply of 64 ones followed by LF takes 129 tokens with `o200k_base`. A row position of one means the first row is the witness. The pinned export also contains real over-budget replies. Testing every contiguous calendar window independently at each airport gives the following results. This window sweep includes possible requests outside the previous coordinator's chosen partition.

| Dates in request | Windows tested | Over 128 reply tokens | Largest reply |
|---:|---:|---:|---:|
| 63 | 909 | 0 | 127 |
| 64 | 906 | 26 | 129 |

For example, the LGA reply covering June 8 through August 10 inclusive needs 129 tokens. The observed 127-token peak in the previous table applies to those eight exchanges. A host using a hard limit needs to check the permitted reply format as well as the chosen partition. These counts cover only the compact array and final LF.

Replay after the preceding blocks.

```python
from datetime import date
calendar = sorted(date(2013, int(m), int(d)) for m, d in dates)
windows = {}
for site in sites:
    windows[site] = []
    for day in calendar:
        rows = days[site, str(day.month), str(day.day)]
        windows[site].append(next((i for i in range(len(rows), 0, -1) if rows[i-1]), None))
calendar = [day.isoformat() for day in calendar]
counter = """
const data = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const enc = require('js-tiktoken').getEncoding('o200k_base');
for (const width of [63,64]) {
    let over = 0, peak = 0, first = null;
    for (const [site, values] of ['LGA','JFK','EWR'].map(site => [site, data.windows[site]])) {
        for (let i = 0; i + width <= values.length; i++) {
            const body = JSON.stringify(values.slice(i,i+width)) + '\\n';
            const tokens = enc.encode(body).length;
            peak = Math.max(peak,tokens);
            if (tokens > 128) {
                over++;
                first ??= [site, data.calendar[i], data.calendar[i+width-1]];
            }
        }
    }
    console.log(width, over, peak, first);
}
"""
subprocess.run(['node','-e',counter], input=json.dumps(dict(calendar=calendar,windows=windows)),
               text=True, check=True)
```

### Can a 64-date reply fit without splitting the assignment?

In the pinned export every airport-day roster fits in 999 rows. Use one three-digit decimal field per requested date, with `000` for an exhausted roster and `001` through `999` for a one-based witness position. Return the concatenated fields as one quoted JSON string with a final LF. For example, the three dates answered by `[null,1,42]` become `"000001042"`. The request supplies the date order and snapshot. The coordinator needs the same roster to reopen each witness.

Across all 906 contiguous 64-date windows, every string reply used **66 tokens** under `o200k_base` and decoded to exactly the original 64 positions, including nulls. The JSON arrays ranged up to 129 tokens. Across this overlapping-window sweep the strings used 59,796 reply tokens versus 109,998 for arrays. This format leaves 62 tokens of headroom under the 128-token body limit on this corpus. The comparison excludes instructions for the format and any live worker formatting errors. A longer roster needs a wider field or another encoding.

Run after constructing `windows` in the preceding replay.

```python
assert max(map(len, days.values())) <= 999
codec = r"""
const assert = require('node:assert/strict');
const data = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const enc = require('js-tiktoken').getEncoding('o200k_base');
let tested = 0, peak = 0, arrayTokens = 0, stringTokens = 0;
for (const values of Object.values(data)) {
    for (let i = 0; i + 64 <= values.length; i++) {
        const slice = values.slice(i, i + 64);
        const digits = slice.map(n => {
            assert(n === null || (Number.isInteger(n) && n >= 1 && n <= 999));
            return String(n ?? 0).padStart(3, '0');
        }).join('');
        const body = JSON.stringify(digits) + '\n';
        const received = JSON.parse(body);
        assert.match(received, /^[0-9]{192}$/);
        const decoded = received.match(/.{3}/g).map(s => Number(s) || null);
        assert.deepEqual(decoded, slice);
        const tokens = enc.encode(body).length;
        peak = Math.max(peak, tokens);
        stringTokens += tokens;
        arrayTokens += enc.encode(JSON.stringify(slice) + '\n').length;
        tested++;
    }
}
console.log(tested, peak, stringTokens, arrayTokens);
"""
subprocess.run(['node', '-e', codec], input=json.dumps(windows), text=True, check=True)
```

### Can a worker send only exceptions to a shared witness position?

For each batch of 64 dates, let the parent initialize every answer to a known default. Send each exception as two decimal digits for the one-based position in the request followed by three digits for the witness row (`000` for no witness). For example, `"05000"` clears the witness on the fifth requested date. An explicit empty JSON string means that all 64 defaults hold. Only a complete reply can certify that case.

| Default for each date | Exceptions over 906 windows | Total reply tokens | Largest reply | Replies below the dense 66-token body |
|---|---:|---:|---:|---:|
| No witness | 51,004 | 87,134 | 109 | 0 |
| Last row of that airport-day roster | 11,999 | 22,081 | 49 | 906 |

Sending only positive dates increased the total over the dense three-digit format (59,796 tokens). Sending exceptions to the last row reduced it by 37,715 tokens, with identical decoded positions in every window. The last-row default requires the parent to know each roster's exact length **before the reply** and both parties to use the same ordered snapshot. This works here because the final row is frequently a witness. With 64 exceptions the five-digit entries alone occupy 320 digits, so the observed 49-token peak is specific to this export. Each body is a quoted JSON string plus LF; setup and request costs are excluded.

Run after constructing `days` in the missing-arrival-delay scan, with `js-tiktoken@1.0.21` available.

```python
from datetime import date
import json, subprocess
packets = {}
for (site, m, d), flags in days.items():
    index = next((i for i in range(len(flags), 0, -1) if flags[i-1]), None)
    assert 1 <= len(flags) <= 999
    packets.setdefault(site, []).append((date(2013,int(m),int(d)), [len(flags),index]))
packets = {site:[pair for day,pair in sorted(rows)] for site,rows in packets.items()}
assert all(len(rows) == 365 for rows in packets.values())
codec = r"""
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const sites = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
for (const fallback of ['null', 'last']) {
    let total = 0, peak = 0, smaller = 0, ties = 0, exceptions = 0;
    for (const days of Object.values(sites)) {
        for (let i = 0; i + 64 <= days.length; i++) {
            const slice = days.slice(i, i+64);
            const decoded = slice.map(([length]) => fallback === 'last' ? length : null);
            let digits = '';
            for (const [j, [,value]] of slice.entries()) {
                if (value === decoded[j]) continue;
                digits += String(j+1).padStart(2,'0') + String(value ?? 0).padStart(3,'0');
                exceptions++;
            }
            const body = JSON.stringify(digits) + '\n';
            const wire = JSON.parse(body);
            assert.match(wire, /^(?:[0-9]{5})*$/);
            for (let j = 0; j < wire.length; j += 5) {
                const index = Number(wire.slice(j,j+2))-1;
                decoded[index] = Number(wire.slice(j+2,j+5)) || null;
            }
            assert.deepEqual(decoded, slice.map(([,value]) => value));
            const cost = enc.encode(body).length;
            total += cost; peak = Math.max(peak,cost);
            smaller += cost < 66; ties += cost === 66;
        }
    }
    console.log(fallback, exceptions, total, peak, smaller, ties);
}
"""
subprocess.run(['node','-e',codec],input=json.dumps(packets),text=True,check=True)
```

### What does a field count catch in a sparse witness reply?

If a complete five-digit exception disappears, the uncounted string still has valid syntax. The parent silently restores the default for that date. Prefix the exception list with its two-digit field count and check that length before accepting any verdict. Require strictly increasing date slots and a witness position below that roster's default last row, with zero reserved for null. An empty exception list is the explicit JSON string `"00"`.

Across the same 906 airport windows, the counted replies reconstructed all positions. Deleting each exception in turn, keeping the original count and valid JSON quotes, produced **11,999 rejected replies**. The count added 641 tokens across the sweep: 22,722 body tokens versus 22,081 without it. The largest counted reply used 50 tokens, and every one stayed below the dense format's 66.

The count can detect loss after encoding. A worker that overlooks a witness before writing its count can still return a consistent but incorrect reply. For example, with roster lengths 8 and 9, `"020100502007"` sets positions 5 and 7. Dropping the second entry and updating the count to `"0101005"` passes validation and yields 5 and 9. This check therefore cannot establish that a worker found every exception.

Append to the preceding sparse replay, using the same tokenizer.

```python
checked_codec = r"""
const assert = require('node:assert/strict');
const enc = require('js-tiktoken').getEncoding('o200k_base');
const data = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const two = n => String(n).padStart(2,'0');
function decode(wire, lengths) {
    const s = JSON.parse(wire);
    if (typeof s !== 'string' || /[^0-9]/.test(s) || s.length < 2 ||
        s.length !== 2 + 5 * Number(s.slice(0,2))) throw Error('count or format');
    const result = lengths.slice();
    let prev = 0;
    for (let i=2; i<s.length; i+=5) {
        const slot = Number(s.slice(i,i+2)), value = Number(s.slice(i+2,i+5));
        if (slot <= prev || slot > lengths.length || value >= lengths[slot-1])
            throw Error('invalid exception');
        result[slot-1] = value || null;
        prev = slot;
    }
    return result;
}
// One of two valid exceptions disappears and the reported count is also changed.
assert.deepEqual(decode('"020100502007"',[8,9]),[5,7]);
assert.deepEqual(decode('"0101005"',[8,9]),[5,9]);
let tokens=0, peak=0, rejected=0, smaller=0;
for (const days of Object.values(data)) {
    for (let i=0; i+64<=days.length; i++) {
        const batch=days.slice(i,i+64);
        const lengths=batch.map(([n])=>n), truth=batch.map(([,v])=>v);
        const fields=[];
        for (const [j,v] of truth.entries()) {
            if (v !== lengths[j]) fields.push(two(j+1)+String(v??0).padStart(3,'0'));
        }
        const digits=two(fields.length)+fields.join('');
        const wire=JSON.stringify(digits)+'\n';
        assert.deepEqual(decode(wire,lengths),truth);
        const cost=enc.encode(wire).length;
        tokens+=cost; peak=Math.max(peak,cost); smaller+=cost<66;
        for (let j=0; j<fields.length; j++) {
            const k=2+5*j;
            assert.throws(()=>decode(JSON.stringify(digits.slice(0,k)+digits.slice(k+5)),lengths), /count or format/);
            rejected++;
        }
    }
}
console.log(tokens,peak,rejected,smaller);
"""
subprocess.run(['node','-e',checked_codec],input=json.dumps(packets),text=True,check=True)
```

### Can reopening witnesses detect a swap between dates?

Take the last blank arrival-delay row of every airport-day, using null when the group has no blank. Swap two replies from the same airport, then check each non-null position against the intended date. Across all 199,290 pairs of dates, 5,330 swaps exchanged identical values. Of the 193,960 changed pairs, 165,649 had an out-of-range position and 28,311 had positions in range but cited a flight with a recorded delay. Checking just adjacent calendar dates gave 96 unchanged, 835 out of range and 161 rejected by the delay check. Range checks alone missed those 161.

There is a reason every changed swap was detectable. Treat null as zero and let the two correct final positions be `a < b`. The swap puts `b` on the day whose final matching position is `a`. Position `b` must either exceed that day's roster or follow its last match. Checking every non-null witness therefore detects any unequal two-date swap under this last-match rule. This check alone cannot detect a worker replacing a witness with null or returning an earlier valid match on the same day. A null verdict still requires evidence of an exhaustive scan.

Replay after constructing the ordered `days` groups.

```python
from itertools import combinations
from collections import Counter
from datetime import date
calendar = sorted({date(2013, int(m), int(d)) for _, m, d in days})
counts = Counter()
adjacent = Counter()
examples = {}
for site in ('EWR', 'JFK', 'LGA'):
    roster = [days[site, str(day.month), str(day.day)] for day in calendar]
    values = [next((j for j in range(len(rows), 0, -1) if rows[j-1]), None) for rows in roster]
    for i, k in combinations(range(len(values)), 2):
        a, b = values[i], values[k]
        if a == b:
            counts['unchanged'] += 1
            adjacent['unchanged'] += k == i+1
            continue
        swapped = [(b, roster[i]), (a, roster[k])]
        if any(j is not None and j > len(rows) for j, rows in swapped):
            outcome = 'out of range'
        elif any(j is not None and not rows[j-1] for j, rows in swapped):
            outcome = 'cited row has a delay'
        elif a is None or b is None:
            outcome = 'silent false negative'
        else:
            outcome = 'both witnesses still valid'
        counts[outcome] += 1
        adjacent[outcome] += k == i+1
        examples.setdefault(outcome, (site, calendar[i].isoformat(), calendar[k].isoformat(), a, b))
print(dict(counts), dict(adjacent), examples)
```

### Can three airport workers certify a citywide median without sending the delay lists?

Using the pinned 2013 flights CSV, each airport sorted its recorded arrival delays by month, omitting blank delays. The coordinator took the middle of the three local medians as a proposed citywide median. It matched the full scan in six of twelve months: April, July, August, September, October and November.

A worker can check a proposed value by returning two counts: observations strictly below it and observations at or below it. With the sample sizes already known, the coordinator sums each count across airports. If both middle ranks lie in the resulting interval, the proposed value is exact. In January, 12,599 delays were below the proposal of −4 minutes and 13,143 were at or below it. The middle ranks were 13,199 and 13,200 (one-based), so both were above that interval. The next proposal, −3 minutes, covered both ranks. In all six unresolved months in this sample, a single one-minute step toward the uncovered ranks sufficed. Other distributions may require more probes. For an even sample whose middle ranks fall on different values, recover both values and average them.

Replay with the pinned CSV as the first argument:

```python
import csv, sys
from bisect import bisect_left, bisect_right
from collections import defaultdict
from statistics import median

groups = defaultdict(lambda: defaultdict(list))
with open(sys.argv[1], newline="", encoding="utf-8-sig") as source:
    for row in csv.DictReader(source):
        if row["arr_delay"]:
            groups[int(row["month"])][row["origin"]].append(int(row["arr_delay"]))

for month, airports in sorted(groups.items()):
    workers = [sorted(delays) for delays in airports.values()]
    n = sum(map(len, workers))
    left, right = (n - 1) // 2, n // 2
    proposal = median(map(median, workers))

    def rank_interval(value):
        return (sum(bisect_left(w, value) for w in workers),
                sum(bisect_right(w, value) for w in workers))

    below, through = rank_interval(proposal)
    settled = below <= left and right < through
    answer = proposal
    if not settled:
        assert left >= through or right < below
        answer += 1 if left >= through else -1
        below, through = rank_interval(answer)
        assert below <= left and right < through
    assert answer == median(x for w in workers for x in w)
    print(month, proposal, settled, answer)
```

### How much does it cost to verify twelve monthly medians?

Assume the three airport workers already hold their assigned rows and the coordinator can associate each message with its airport, month and round. Sending one sorted delay histogram per airport-month used 45,676 serialized body tokens across 36 replies. Asking each worker for its observation count and median used 252 tokens across 36 replies. The coordinator then sent 54 individual threshold requests (210 tokens) and received 54 count pairs (378 tokens). That gives 840 tokens across 144 messages for the same twelve answers. The histograms can answer later percentile questions directly. A new percentile generally needs fresh queries with the count method.

The count method saved 44,836 body tokens and added 108 messages. Under a hypothetical equal overhead per message, it stays smaller below roughly 415 extra tokens per message. Task setup, model reasoning, transport framing, elapsed time and billing were unmeasured. Counts use js-tiktoken 1.0.21 with o200k_base and one final LF per compact JSON body. Python's serialization retains a decimal point on integral floating-point medians.

Append this block to the preceding replay and make `js-tiktoken` available to Node:

```python
from collections import Counter
import json, subprocess

bodies = defaultdict(list)
def send(kind, value):
    body = json.dumps(value, separators=(",", ":")) + "\n"
    bodies[kind].append(body)
    return json.loads(body)

for month, airports in sorted(groups.items()):
    workers = [sorted(w) for w in airports.values()]
    histogram = Counter()
    sizes, medians = [], []
    for w in workers:
        histogram.update(dict(send("histogram", sorted(Counter(w).items()))))
        count, center = send("initial", [len(w), median(w)])
        sizes.append(count)
        medians.append(center)
    n = sum(sizes)
    proposal = median(medians)
    for check in range(2):
        below = through = 0
        for w in workers:
            value = send("request", proposal)
            a, b = send("reply", [bisect_left(w, value), bisect_right(w, value)])
            below += a
            through += b
        if below <= (n-1)//2 and n//2 < through:
            break
        assert (n-1)//2 >= through or n//2 < below
        proposal += 1 if (n-1)//2 >= through else -1
    else:
        raise AssertionError("Two checks did not settle the month")
    assert proposal == median(histogram.elements())

counter = """const fs=require('node:fs');
const enc=require('js-tiktoken').getEncoding('o200k_base');
for(const [kind,rows] of Object.entries(JSON.parse(fs.readFileSync(0,'utf8'))))
  console.log(kind, rows.length, rows.reduce((n,s)=>n+enc.encode(s).length,0));"""
subprocess.run(["node", "-e", counter], input=json.dumps(bodies), text=True, check=True)
```

### Can the same three workers verify every month in fewer messages?

Keep one worker per airport across months. The coordinator and workers share January-to-December order for the initial replies. Each follow-up request explicitly pairs a month with its proposed median, and each worker returns count pairs in that request's order. This lets the second round ask about just the six unresolved months.

Across the same twelve medians, batching reduced the count protocol from 144 messages to 15 and from 840 to 825 body tokens. Three initial replies cost 219 tokens, six requests cost 276, and six replies cost 330. The alternative of batching the complete histograms used three replies and 45,679 tokens. Both decoders agreed in all twelve months. The token counts include the month IDs in the requests and exclude initial assignments, message envelopes and model reasoning. The large change here is the number of messages. This replay did not measure latency.

Append to the preceding two monthly median blocks:

```python
bodies.clear()
months = sorted(groups)
airports = sorted(groups[months[0]])
local = {a: {m: sorted(groups[m][a]) for m in months} for a in airports}
initial = [send("initial", [[len(w[m]), median(w[m])] for m in months])
           for w in local.values()]
histograms = [send("histogram", [sorted(Counter(w[m]).items()) for m in months])
              for w in local.values()]
pending = {}
sizes = {}
for i, m in enumerate(months):
    sizes[m] = sum(packet[i][0] for packet in initial)
    pending[m] = median(packet[i][1] for packet in initial)

answers = {}
for attempt in range(2):
    requests = list(pending.items())
    packets = []
    for w in local.values():
        received = send("request", requests)
        packets.append(send("reply", [[bisect_left(w[m], v), bisect_right(w[m], v)]
                                      for m, v in received]))
    pending = {}
    for i, (m, v) in enumerate(requests):
        lo = sum(packet[i][0] for packet in packets)
        hi = sum(packet[i][1] for packet in packets)
        left, right = (sizes[m]-1)//2, sizes[m]//2
        if lo <= left and right < hi:
            answers[m] = v
        else:
            assert left >= hi or right < lo
            pending[m] = v + (1 if left >= hi else -1)
assert not pending
for i, m in enumerate(months):
    counts = Counter()
    for packet in histograms:
        counts.update(dict(packet[i]))
    assert answers[m] == median(counts.elements())
subprocess.run(["node", "-e", counter], input=json.dumps(bodies), text=True, check=True)
```

### Can workers refine just one histogram bucket to recover the monthly 95th percentile?

For each airport-month, send counts in fixed-width delay buckets. The coordinator adds the counts, locates the bucket containing the nearest-rank 95th percentile, and asks each airport for its exact delay histogram in that bucket alone. Subtract the counts in all earlier buckets before looking up the rank in the combined replies. Use floor division for negative delays so an early arrival stays below the zero-minute bucket.

| Bucket width (minutes) | Messages across twelve months | Serialized body tokens |
| ---: | ---: | ---: |
| 1 (complete histogram) | 36 | 45,676 |
| 5 | 108 | 13,208 |
| 15 | 108 | 7,334 |
| 30 | 108 | 7,301 |
| 60 | 108 | 10,418 |

All five widths recovered every monthly value from the pinned flights CSV. January was 79 minutes and June was 131 minutes. Thirty minutes used the fewest tokens among the widths tested, only 33 fewer than fifteen minutes. Wider buckets shorten the initial histogram but can make the requested detail larger. Each of the 108-message runs counts 36 initial replies, 36 individual bucket requests and 36 detail replies. The encoding assumes the workers already know the width and month. Sizes exclude setup, envelopes and model reasoning.

Run with the pinned CSV path as the first argument and js-tiktoken 1.0.21 available to Node:

```python
from collections import Counter
import csv, json, sys, subprocess

months = {}
with open(sys.argv[1], encoding="utf-8-sig", newline="") as f:
    for r in csv.DictReader(f):
        if r["arr_delay"]:
            months.setdefault(int(r["month"]), {}).setdefault(r["origin"], []).append(int(r["arr_delay"]))

counter = """const fs=require('node:fs'), e=require('js-tiktoken').getEncoding('o200k_base');
console.log(JSON.parse(fs.readFileSync(0,'utf8')).reduce((n,s)=>n+e.encode(s).length,0));"""
for width in (1, 5, 15, 30, 60):
    bodies, answers = [], []
    def send(value):
        body = json.dumps(value, separators=(",", ":")) + "\n"
        bodies.append(body)
        return json.loads(body)
    for month, sites in sorted(months.items()):
        coarse = Counter()
        for rows in sites.values():
            coarse.update(dict(send(sorted(Counter(x//width for x in rows).items()))))
        rank = (95*sum(coarse.values()) + 99)//100
        for bucket, count in sorted(coarse.items()):
            if rank <= count:
                break
            rank -= count
        if width == 1:
            answer = bucket
        else:
            fine = Counter()
            for rows in sites.values():
                target = send(bucket)
                fine.update(dict(send(sorted(Counter(x for x in rows if x//width == target).items()))))
            for answer, count in sorted(fine.items()):
                if rank <= count:
                    break
                rank -= count
        truth = sorted(x for rows in sites.values() for x in rows)
        assert answer == truth[(95*len(truth)+99)//100-1]
        answers.append(answer)
    tokens = subprocess.check_output(["node","-e",counter], input=json.dumps(bodies), text=True)
    print(width, len(bodies), tokens.strip(), answers)
```

### Which delay questions survive a missing airport detail reply?

After collecting all bucket counts in the preceding percentile study, withhold one airport's exact within-bucket histogram. There are 36 outages per width (three airports times twelve months). To bound the residual one-based rank, assign that airport's known number of missing observations first to the bottom and then to the top of the target bucket. Both assignments preserve every received count, so these bounds are attainable for integer-minute delays.

| Bucket width (minutes) | Exact percentiles out of 36 | Settled “over 60 minutes?” out of 36 | Widest interval (upper minus lower, minutes) |
| ---: | ---: | ---: | ---: |
| 5 | 12 | 36 | 3 |
| 15 | 6 | 36 | 9 |
| 30 | 6 | 36 | 25 |
| 60 | 0 | 34 | 50 |

For September at width 30, losing any one detailed reply leaves a range of 57 through 59 minutes. The full-data answer is 58. All three partial reports suffice to answer the threshold question. At width 5 the coordinator also gets twelve exact percentiles, compared with six at width 30, at the higher healthy-run message cost shown above.

Append this block to the preceding replay:

```python
for width in (5, 15, 30, 60):
    spans, exact, settled = [], 0, 0
    for month, sites in sorted(months.items()):
        coarse = {a: Counter(x//width for x in rows) for a, rows in sites.items()}
        totals = sum(coarse.values(), Counter())
        rank = (95*sum(totals.values())+99)//100
        for bucket, count in sorted(totals.items()):
            if rank <= count:
                break
            rank -= count
        low, high = bucket*width, (bucket+1)*width-1
        full = sorted(x for rows in sites.values() for x in rows)
        truth = full[(95*len(full)+99)//100-1]
        for offline in sorted(sites):
            missing = coarse[offline][bucket]
            received = sorted(x for a, rows in sites.items() if a != offline
                              for x in rows if low <= x <= high)
            lower = low if rank <= missing else received[rank-missing-1]
            upper = received[rank-1] if rank <= len(received) else high
            assert lower <= truth <= upper
            exact += lower == upper
            settled += lower > 60 or upper <= 60
            spans.append(upper-lower)
            if width == 30 and month == 9:
                print(offline, lower, upper, truth)
    print(width, exact, settled, max(spans), sum(spans))
```

### Can the first airport replies settle the 60-minute threshold?

For a strict threshold on integer-minute delays, 60 belongs on the lower side and 61 on the upper side. Shifting the bucket origin from 0 to 1 puts an edge at 61 for each width below. Once all three initial reports arrive, summing the counts in buckets ending at or below 60 answers the question for any flight distribution. The 95th percentile exceeds 60 if that sum is smaller than the nearest rank.

| Width | Months settled at origin 0 / 1 | Initial body tokens at origin 0 / 1 |
| ---: | ---: | ---: |
| 5 | 12 / 12 | 12,380 / 12,313 |
| 15 | 12 / 12 | 5,066 / 5,028 |
| 30 | 8 / 12 | 2,881 / 2,879 |
| 60 | 5 / 12 | 1,718 / 1,718 |

All rows used 36 initial replies. For this single question, the smaller assignment is to send only the local sample size and count at or below 60. Those 36 replies used **252 body tokens** and settled all twelve months. The aligned histogram also supports later questions at other bucket edges. These counts assume the workers already know the assignment, encoding and threshold.

Append this block to the two-stage percentile replay:

```python
for width in (5, 15, 30, 60):
    for offset in (0, 1):
        bodies, unresolved = [], []
        for month, sites in sorted(months.items()):
            combined = Counter()
            for rows in sites.values():
                local = Counter((x-offset)//width for x in rows)
                msg = json.dumps(sorted(local.items()), separators=(",", ":")) + "\n"
                bodies.append(msg)
                combined.update(dict(json.loads(msg)))
            n = sum(combined.values())
            rank = (95*n+99)//100
            certain_le = sum(c for k, c in combined.items() if offset+(k+1)*width-1 <= 60)
            possible_le = sum(c for k, c in combined.items() if offset+k*width <= 60)
            if certain_le < rank <= possible_le:
                unresolved.append(month)
            else:
                truth = sorted(x for rows in sites.values() for x in rows)[rank-1]
                assert (possible_le < rank) == (truth > 60)
        tokens = subprocess.check_output(["node", "-e", counter], input=json.dumps(bodies), text=True)
        print(width, offset, unresolved, tokens.strip())

bodies = []
for sites in months.values():
    size = at_most = 0
    for rows in sites.values():
        msg = json.dumps([len(rows), sum(x <= 60 for x in rows)], separators=(",", ":")) + "\n"
        bodies.append(msg)
        n, c = json.loads(msg)
        size += n
        at_most += c
    rank = (95*size+99)//100
    assert (at_most < rank) == (sorted(x for w in sites.values() for x in w)[rank-1] > 60)
print(subprocess.check_output(["node", "-e", counter], input=json.dumps(bodies), text=True).strip())
```

### Can a live worker explain a one-rank percentile boundary?

A synthetic six-row airport handoff gave January and February the same count of 95 arrivals at or below 60 minutes. January had 100 observations and February had 101. Groq served one tool-backed assignment on openai/gpt-oss-120b. The worker correctly reported nearest ranks 95 and 96, concluded that only February exceeded the threshold, and cited all six rows. The attempt recorded five requests, 3,081 input tokens and 828 output tokens. This is one correctness trial with no matched baseline. [Task, worker answer, source lines and usage](bench/receipts/airport-percentile-threshold.json)

### Can airport workers report a daily fleet size without sending every aircraft ID?

Count each nonblank tail number once per origin and scheduled date in the pinned 2013 flights CSV. An aircraft can appear at several origins on the same day. Adding the three local fleet sizes overstated the citywide union on all 365 dates, by 6,173 aircraft-days in total. The largest overcount was 27 on July 14. These are scheduled records with known tail numbers.

For a retrospective analysis, a coordinator with an authoritative annual tail-to-origin inventory can identify aircraft exclusive to each site. In this snapshot, 1,193 of 4,043 tails appeared at just one origin. Send each airport its own exclusive roster once. Each daily reply then carries a count of exclusive tails and the list of other tails. The coordinator adds the counts and takes the union of the remaining IDs. That recovered all 365 daily fleet sizes.

Sending all daily IDs cost 1,071,554 body tokens in 1,095 replies. Exclusive rosters cost 4,908 tokens in three setup messages and daily replies cost 930,724, totaling 935,632. Both use compact JSON with a final LF and js-tiktoken 1.0.21 o200k_base. The comparison charges roster delivery and assumes the coordinator already has the annual inventory. Acquiring it from workers would add traffic. A tail newly seen at a second airport can invalidate an old exclusivity decision, so use the roster for its declared snapshot.

Run with the pinned CSV path as the first argument and the tokenizer available to Node:

```python
import csv, json, subprocess, sys
from collections import defaultdict

daily = defaultdict(lambda: defaultdict(set))
origins = defaultdict(set)
with open(sys.argv[1], newline="", encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        tail, airport = row["tailnum"], row["origin"]
        if tail:
            origins[tail].add(airport)
            daily[(int(row["month"]), int(row["day"]))][airport].add(tail)

errors, bodies = [], defaultdict(list)
def send(mode, value):
    body = json.dumps(value, separators=(",", ":")) + "\n"
    bodies[mode].append(body)
    return json.loads(body)

exclusive = {}
for airport in sorted(set.union(*origins.values())):
    exclusive[airport] = set(send("setup", sorted(t for t, s in origins.items() if s == {airport})))

for day, sites in sorted(daily.items()):
    truth = len(set.union(*sites.values()))
    errors.append((sum(map(len, sites.values()))-truth, day))
    full, shared = set(), set()
    singles = 0
    for airport, tails in sorted(sites.items()):
        full.update(send("all IDs", sorted(tails)))
        cross = sorted(tails - exclusive[airport])
        count, ids = send("split", [len(tails)-len(cross), cross])
        singles += count
        shared.update(ids)
    assert len(full) == singles + len(shared) == truth

print(len(origins), sum(len(s)==1 for s in origins.values()), len(errors),
      sum(e>0 for e,d in errors), sum(e for e,d in errors), max(e for e,d in errors))
peak = max(e for e, d in errors)
print([d for e, d in errors if e == peak])
counter = """const e=require('js-tiktoken').getEncoding('o200k_base');
for(const [k,v] of Object.entries(JSON.parse(require('fs').readFileSync(0,'utf8'))))
  console.log(k,v.length,v.reduce((n,s)=>n+e.encode(s).length,0));"""
subprocess.run(["node","-e",counter], input=json.dumps(bodies), text=True, check=True)
```

### Which fourth provider best protects the three-provider research shortlist?

For the fixed shortlist `alibaba-token-plan`, `gitlab` and `kilo`, the best single reserve in the bundled December 9 catalog was `scnet-token-plan`. The original three cover 62 distinct model keys when healthy and as few as 38 after one loss. With that reserve available, losing GitLab leaves 57 keys. Losing any one of the other three leaves 62.

Across all 595,665 four-provider choices, the largest worst-case coverage after any single loss was 57. Exactly two choices attained it: GitLab, Kilo and SCNet Token Plan together with either Alibaba Token Plan catalog ID. The score treats each catalog ID as one failure unit. Shared infrastructure, credentials or quotas could take multiple IDs offline together. Coverage here counts catalog keys and does not establish that any listed service accepts a free tool call.

Run offline from the package root:

```python
import json
from itertools import combinations
from pathlib import Path

report = json.loads(Path("bench/receipts/models-dev-shortlist-2026-12-09.json").read_text())
models = {p["catalogProviderId"]: set(p["models"]) for p in report["leads"]}
trios = {t: len(set.union(*(models[p] for p in t))) for t in combinations(sorted(models), 3)}
best = fixed_best = -1
winners, fixed = [], []
primary = {"alibaba-token-plan", "gitlab", "kilo"}
for four in combinations(sorted(models), 4):
    score = min(trios[t] for t in combinations(four, 3))
    if score > best:
        best, winners = score, []
    if score == best:
        winners.append(four)
    if primary.issubset(four):
        if score > fixed_best:
            fixed_best, fixed = score, []
        if score == fixed_best:
            fixed.append(next(p for p in four if p not in primary))
print(best, len(winners), winners[0])
print(fixed_best, fixed)
print([(p,trios[tuple(q for q in winners[0] if q != p)]) for p in winners[0]])
assert (best, len(winners), fixed_best, fixed) == (57, 2, 57, ["scnet-token-plan"])
```

### How many exact model keys have a backup after any one catalog ID is lost?

Both four-provider shortlists in the preceding study contain 81 distinct keys. Every key appears in exactly one of the four catalogs. Thus at least 57 keys remain after each loss, but **zero specific keys** survive every possible single-provider loss. A task pinned to a particular model key needs that key listed by at least two members.

Counting keys listed by two or more members across all 595,665 quartets produced a unique maximum: `alibaba-token-plan`, `alibaba-token-plan-cn`, `amd`, and `amd-tokenlab` listed 29 distinct keys and duplicated 26. This is a shortlist for researching alternate listings. Matching catalog keys alone cannot establish equivalent model versions, working credentials or independent infrastructure.

Append to the preceding offline replay:

```python
keys = sorted(set.union(*models.values()))
masks = {p: sum(1 << i for i, k in enumerate(keys) if k in v) for p, v in models.items()}
def coverage_with_backup(providers):
    seen = duplicated = 0
    for p in providers:
        duplicated |= seen & masks[p]
        seen |= masks[p]
    return duplicated.bit_count(), seen.bit_count()

best_count, tied = -1, []
for four in combinations(sorted(models), 4):
    duplicate, total = coverage_with_backup(four)
    if duplicate > best_count:
        best_count, tied = duplicate, []
    if duplicate == best_count:
        tied.append((four, total))
print("breadth winners:", [coverage_with_backup(four) for four in winners])
print("backup winners:", best_count, tied)
assert [coverage_with_backup(four) for four in winners] == [(0, 81), (0, 81)]
assert best_count == 26 and len(tied) == 1 and tied[0][1] == 29
for four in [winners[0], tied[0][0]]:
    survivors = [set.union(*(models[q] for q in four if q != p)) for p in four]
    assert len(set.intersection(*survivors)) == coverage_with_backup(four)[0]
```

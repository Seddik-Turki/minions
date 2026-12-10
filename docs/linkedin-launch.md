# LinkedIn launch draft

Before posting, replace the bracketed link with the public checkout that contains the demo. On December 8 at 16:58 UTC, anonymous requests to the repository API, launch branch page and raw launch README each returned HTTP 404. The locally verified launch revision is `d6446a46`. Its checkout and extracted npm package replayed the 70.5% combined reduction. The local remote-tracking reference last recorded `6e5dfc63`; signed-out checks could not establish the current remote head. The separate direct-read comparison in the post used 48,067 versus 49,280 tokens and appears in the research checkout. Open the final link signed out and run the replay from that revision.

## Three-day launch plan for the maintainer

1. **Before the post**, open the intended checkout signed out and run its build-log replay. Use the repository About description to tell a coding-agent user what they get. "Free subagents for Claude Code and Codex that investigate files and return cited findings." Suggested topics include `claude-code`, `codex`, `mcp` and `ai-agents`. Record the starting star count and date. [GitHub repository topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics)
2. **On launch day**, show the missing icon and its source line, then the token comparison. Link directly to the checkout containing the replay. Ask people who try it which task they would delegate and where setup first stopped.
3. **After launch**, compare the star count at 24 hours and seven days with the baseline. In Insights > Traffic, check unique visitors, clones and referring sites. Treat these as separate signals. A clone does not establish a successful delegation. Check the Today and This week views before claiming a Trending appearance. If listed, record the date, time window and any language filter. [Repository traffic](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository) | [GitHub Trending](https://github.com/trending)

Attach the [build-log pilot image](../assets/build-log-pilot-linkedin.png) to the post. Suggested alt text: In one Claude Code build-log pilot, both answers found all three issues. The native run used 169,836 host tokens. Minions used 50,118 host and worker tokens combined, including retries. Billing was unmeasured.

To show the separate direct-read baseline from the research checkout, run `node bin/free-sidekick.mjs benchmarks read "BENCHMARK.md#direct-parent-read-versus-free-delegation"`. The table gives host and worker counts and both scoring rules for the stage-exit finding.

### Offline rehearsal from the launch branch

To give a tester the exact committed launch demo before the public link is ready, build a bundle from the local launch branch. From the maintainer checkout, run:

```sh
git bundle create minions-launch.bundle refs/heads/codex/launch-build-log-replay
git bundle list-heads minions-launch.bundle refs/heads/codex/launch-build-log-replay
```

Give the tester the bundle and the commit printed by the second command. From the directory containing the bundle, the tester can run:

```sh
git clone --branch codex/launch-build-log-replay --single-branch minions-launch.bundle minions-launch
git -C minions-launch rev-parse HEAD
```

Compare the printed commit with the maintainer's commit, then run `node minions-launch/bin/free-sidekick.mjs demo --build-log-pilot`. A fresh bundle clone at `5de55517a2d89305b39a74a321e17d9ea09cdec3` reproduced 50,118 versus 169,836 tokens, including worker usage. At local launch commit `5626fe8f`, fresh clones with `core.autocrlf=true` and `false` each packed 52 files byte-identical to their Git blobs. Both extracted packages replayed the 70.5% combined result. Use this revision or a verified successor for packaging. The bundle carries committed history for its branch. Testing the public LinkedIn link still requires a signed-out check of the URL shared in the post.

The offline tester package built from `d6446a46` also passed a registration check with separate empty Claude Code and Codex projects and profiles on Windows. Both project paths contained spaces. With no provider credentials and fetch disabled, `install --host HOST --fallback FreeOnly` wrote a project registration. A test client launched the exact command and arguments from Claude's `.mcp.json` and Codex's `.codex/config.toml`. Each server completed MCP initialization as `free-sidekick` version `0.3.0` and listed four tools, including `delegate`. Host sign-in, project trust and a live worker invocation remain part of the attended trial.

The installed host CLIs behaved differently before project approval. In fresh Windows Git projects and isolated profiles, Claude Code 2.1.332 listed no Minions entry before setup. After setup, `claude mcp list` showed the expected command as pending approval and directed the tester to run `claude`. Codex CLI 0.173.0-alpha.4.1 returned `[]` from `codex mcp list --json` both before and after project setup, exit 0 and no trust warning. Both observations repeated on a second pair of clean projects. For an attended check, open the same project in the host, review any approval or trust prompt, and look for the delegation tool in that session. An empty Codex CLI listing by itself does not diagnose a bad registration.

## Launch priorities

1. Verify the public reader journey on the exact release URL. From signed-out GitHub and clean Claude Code and Codex projects, clone, replay the pilot, connect a free route with the tester's consent, and complete one tool-backed delegation with a cited answer. Record the release SHA and host versions.
2. Before making a typical-savings or quality claim, repeat matched direct, native and Minions runs across log reading, code edits and research. Freeze the rubric first. Report host and worker tokens including failed attempts, answer correctness, citation accuracy and elapsed time. Keep failures in the denominator.
3. Verify the discovery command on the release checkout. Keep fresh provider leads, verified free terms, and a successful tool-backed probe distinguishable. Demonstrate one local tool-capable model on the release as well. On 2026-12-08 the packed research checkout passed a keyless preview from an empty Windows profile. Eleven unauthenticated metadata GETs yielded ten eligible discovery-only model IDs and no lookup errors. The preview selected `google/gemma-4-26b-a4b-it:free` for seed 7 and left the profile empty. A scored delegation on the launch release still needs its own receipt. A separate live control in the research checkout used the same seed on two configured routes. NVIDIA Nemotron read the four-line fixture and returned the correct job ID in two requests (1,837 input and 362 output tokens). Groq GPT-OSS-120B ended with HTTP 400 and no scored answer (one recorded request, 311 input and 37 output tokens, usage incomplete). The discovered OpenRouter model still needs a scored run with an account.
4. Keep the usage panel's estimated input tokens kept out of context separate from measured savings against a baseline. For a general savings report, define a comparable baseline, show both totals and leave unmatched runs unscored.
5. Before publishing an aggregate free-quota figure, record each provider's official terms, unit, shared account limits, renewal period and verification date. Separate signup credits and request-only limits from renewable token quotas.

### Effort estimates for the launch decision

These are planning estimates for one maintainer with the release checkout and working provider access. Waiting for account approval, quota resets, downloads or the repository visibility decision adds calendar time.

| Priority | Deliverable | Estimated hands-on effort | Evidence needed |
|---|---|---|---|
| Before sharing the link | Rehearse installation and delegation from the published revision | 2–4 hours after the URL is accessible | A signed-out reader opens the checkout. One clean Claude Code project and one clean Codex project each produce a verified file-read receipt. |
| Before demonstrating local or newly discovered workers | Verify one local model and one hosted discovery path | 2–4 hours with the local model downloaded | Record the serving model, actual tool call and checked result for each route. |
| Before advertising typical savings or quality | Run a first matched evaluation across both hosts | 2–4 working days | Three task types, three workflows and three repeats on each host give 54 planned runs. Save the inputs, usage, failures and scored answers. Report the observed range for these tasks. |
| Before demonstrating matched usage | Verify `usage compare PAIRED-SUMMARIES.json` on the published release | Verified offline at launch commit `d4b2c995`; allow 15 minutes to repeat from the final public checkout | Check both run totals, signed difference and initial prompt match against the same pair of transcript summaries. |
| Before making a model-selection claim across tasks | Extend reviewed probes beyond the seeded log fixture | 3–5 working days for a first evaluation on two additional task types | Verify capability and correctness separately on held-out examples. Keep the sample size and exact model ID with each result. |

The existing build-log replay already supports the scoped 70.5% claim. A ten-billion-token figure needs provider-by-provider evidence that the same user can actually access the counted renewable allowances. The discovery catalog includes several units and access conditions, so an aggregate of its listings has no defensible delivery date as a user entitlement.

## Launch questions and evidence

| Reader question | Answer supported by the research checkout |
|---|---|
| Is the 70% saving real? | Yes, for one saved Claude Code build-log comparison against a native subagent. The native workflow used 169,836 recorded tokens. Minions used 50,118 including worker attempts, a 70.5% reduction. Both answers found all three issues. The same task had a separate direct-read comparison: direct inspection used 48,067 tokens and Minions used 49,280 (2.5% more). Run `node bin/free-sidekick.mjs demo --build-log-pilot --json` in the research checkout to see both comparisons. Billing and plan credits were unmeasured. |
| Has Claude Code been tested? | Yes. A separate request-trace study ran 54 Claude Code sessions on one host model across three log fixtures. Direct reading, Minions installed with the host free to choose, and explicitly requested delegation each passed 17 of 18 strict checks. The host chose local tools on all 18 choice runs. NVIDIA Nemotron 3 Ultra served all 18 explicit delegations, six per fixture. This study compares host workflows with one observed worker model. Explicit delegation used 2,513,983 combined tokens across its 18 runs, versus 1,252,673 in the choice runs. The saved answer objects support rescoring citation content. The recorded strict verdict also captures whether the original answer was raw JSON. [54-run receipt](../bench/receipts/matched-direct-vs-minions-2026-11-29.json) |
| Does Minions keep the main agent's context smaller? | A worker can read a long log and return the relevant lines. In the 54-session Claude Code study, seven of the 16 strict-pass pairs against direct inspection had complete parent tool-traffic measurements on both sides. Delegation returned fewer bytes of tool-result text in five of those seven pairs (103,443 bytes pooled versus 314,900 for direct inspection). Against the host choosing its own tools, delegation returned more bytes in all seven measurable strict-pass pairs (103,443 versus 1,835). All 36 direct and host-choice sessions had complete traffic measurements. Eleven of the 18 explicit delegations had incomplete measurements, including nine strict-pass pairs per comparison. Their recorded byte subtotals still bound the result: delegation returned fewer bytes in at least five and at most twelve of the 16 pairs against direct inspection, and at most one of the 16 against host choice. [Coverage calculation](../BENCHMARK.md#can-incomplete-tool-traffic-still-rule-out-a-smaller-parent-context) These counts measure text returned by tools to the parent. To reproduce them, add `--tool-result-bytes` to the matched `pairs --token-deltas` replay below and read `baselineTotals[].toolResultBytes`. They do not measure the full context window or establish that a model reasons better. [Saved sessions](../bench/receipts/matched-direct-vs-minions-2026-11-29.json) |
| Can quality or speed drop? | Yes, quality varied. A second Minions build-log answer missed the stage exit and misquoted a timestamp. On speed, the published build-log pair took 17.0 seconds with Minions and 29.9 seconds with the native subagent. In the separate 54-session log study, explicit delegation took longer than direct inspection in all 16 pairs where both passed strict grading. The extra time ranged from 3.7 to 21.0 seconds (median 10.2). These timings cover three fixtures on one host model. |
| Can I draw on 10 billion free tokens each month? | The launch catalog at `5de55517` lists 12 provider entries and establishes no combined monthly token allowance. An OpenRouter account with zero purchased credits normally has 50 free-model requests per day across those models. Cloudflare Workers AI allocates 10,000 Neurons per day, with different conversion rates by model and by input versus output. Adding either figure as tokens would misstate what a user receives. Minions can use eligible free routes within each account's limits. [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits) and [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/). |
| Can it discover providers? | On launch revision `5de55517`, run `node bin/free-sidekick.mjs providers refresh` to fetch the models.dev catalog, then `node bin/free-sidekick.mjs providers changes` to read the saved differences offline. In a fixture replay a new provider/model pair appeared on the second refresh and disappeared from the additions list on the unchanged third refresh. A catalog listing is a lead. Confirm free terms, account eligibility and a working route before offering it to a user. The multi-source `providers scout --due --summary` workflow is available in the research checkout. |
| Can it use my local model? | Ollama, LM Studio and llama.cpp have local routes for tool-capable models. An offline test of the packed launch commit `5de55517` checked each runtime's selection path. Ollama required local-weight metadata and advertised tool support. LM Studio and llama.cpp required a listed model to return the requested tool call with the correct marker. All three accepted their positive fixture and rejected their negative fixture. A real local inference receipt is still pending. Run `connect local --runtime <runtime> --model <model-id>` on the demo machine. Keep the resulting `worker.provider`, `worker.model`, `verified`, `servedAttemptTools` and available `servedAttemptUsage` together. A file-read demonstration should show `read_file` in that serving attempt. For subsequent tasks, set `onlyRoute: "local"` to keep delegation on connected local runtimes. If all of them fail or none is connected, the task returns `unavailable`. Set `onlyRoute` to the runtime ID to require a specific runtime. |
| Can it learn what a newly listed model is good at? | Yes, for tasks it has evidence about. In a separate replay of saved probes on two matched log fixtures, Groq GPT-OSS-120B and NVIDIA Nemotron 3 Ultra each answered both correctly. Those results leave the models tied on accuracy for the two fixtures. In the research checkout, the host can run `node bin/free-sidekick.mjs probe --unreviewed-openrouter --check log --fixture-seed 0 --preview` before connecting an OpenRouter account. The preview reads the public catalog and local review history, names one eligible model that lacks a review for that seed, and sends zero chat requests. On December 8, 2026, a keyless research-checkout preview for search coverage (seed 7) found ten discovery-only candidates and selected `google/gemma-4-26b-a4b-it:free`. A second run allowed only public model-catalog GETs and observed eleven requests, zero catalog errors and empty project and profile directories afterward. The selected model still needs a scored inference run to establish its performance on this task. With a configured account, the host can run the returned `probeInvocation` to test that exact model. The probe rechecks eligibility, uses provider quota for inference, and records a quality verdict when it can score the answer. Ordinary delegation records whether the call completed. Judging answer quality takes a scored probe or an explicit review. In an offline trial, a newcomer passed eight seeded log checks and the control model missed all eight. After restart, automatic log routing chose the newcomer and text routing still chose the control. The separate `qualify-logs` report summarizes the panel. Routing weighs task-specific reviews alongside task fit, completion history and current load. |
| What if a provider updates a model under the same ID? | Run fresh scored probes and use `capabilities qualify-logs PROVIDER MODEL 2 --since UTC_TIMESTAMP` with the update time to judge the new version on log tasks. The cutoff applies to the qualification report. In the research checkout, rerunning a seeded log check replaces that seed's quality vote before routing considers its 20 most recent votes. For example, two passes followed by a failure on one seed contribute one failed vote. Other seeds and ordinary reviews can still carry evidence from before the update. The host must initiate fresh checks or record reviews to establish how the updated model performs. In an offline comparison, launch revision `5de55517` counted that repeated-seed history as two accepted votes out of three. The research checkout counted zero out of one. With three distinct seeds, both counted two out of three. The repeat-handling change is pending release. |
| Does it show my savings? | On launch revision `5de55517`, run `node bin/free-sidekick.mjs usage --since 7d`. It reports worker input and output tokens when available and flags attempts with incomplete usage. For measured captures, it totals original minus replacement bytes, divides by four and rounds once. For example, 4,000 bytes removed corresponds to an estimated 1,000 parent input tokens. The opt-in capture hook supplies the byte records. The dollar equivalent requires a user-supplied input price. In the research checkout, the matched request-trace replay’s `--token-deltas` option compares completed, equally correct runs of the same fixture and repeat and reports measured savings or increases against the chosen baseline. An ordinary delegation alone cannot establish how many tokens your alternative workflow would have used. |

From a clean export of launch commit `d4b2c995`, the bundled summarizer and `usage compare` reproduced both comparisons from the four original Claude Code streams. Requiring a prompt match exited 1 with empty stdout for both pairs because the streams lack the initial prompt digest. These are two separately paired Minions runs from the same day.

| Baseline | Baseline tokens | Minions host + worker | Baseline minus Minions | Percent of baseline |
|---|---:|---:|---:|---:|
| Native subagent | 169,836 | 48,091 + 2,027 | +119,718 | +70.49% |
| Direct parent read | 48,067 | 48,182 + 1,098 | −1,213 | −2.52% |

Positive means fewer recorded tokens with Minions. All four streams reported zero cache reads and zero cache creation, so the cache-inclusive differences were identical. The comparator returned `initialUserTextMatch: null` for both pairs. The streams alone could not verify equal initial user text. The benchmark harness and log fixture provide the task context, and the saved answers provide the evidence for grading. A reader with the checkout can use `demo --build-log-pilot` for the bundled pilot replay. [Pilot receipt and direct-read comparison](../build-log-pilot.json)

The original build-log streams also show why the 70.5% figure should stay labeled as token usage. The native workflow returned 2,575 bytes of tool text to the parent over six replies. Its largest reply was 1,074 bytes. The paired Minions run returned one 2,139-byte reply. Delegation reduced total tool text by 436 bytes while increasing the largest reply by 1,065 bytes. In the separate pair, a direct read returned 523 bytes and Minions returned 1,451. These UTF-8 counts cover visible parent tool results and exclude child-only results. They cannot establish how much text was retained at a model call.

### Does returning less text save tokens?

In the seven measurable strict-pass pairs against direct inspection, five delegations returned less tool output to Claude. Four of those five also used fewer combined host and worker tokens. The exception was repeat 6 of the small log fixture. A direct file read returned 21,122 bytes and used 71,231 tokens. With delegation, Claude called the worker and then searched the log. Its tools returned only 675 bytes, but the host used 109,408 tokens and the worker used 4,231, totaling 113,639. The host recorded 89,199 cache-read tokens on that run versus 46,839 on the direct run. The replay below exposes the two measurements side by side for each repeat when run with `--tool-result-bytes`. [Saved sessions](../bench/receipts/matched-direct-vs-minions-2026-11-29.json)

For a question about keeping context clean, the saved sessions also bound the largest individual tool reply. Against direct reading, five of seven complete pairs had a provably smaller largest reply with delegation. Against Claude choosing its own tools, all seven complete pairs had a larger one. Each comparison had nine more strict-pass pairs with incomplete traffic. These figures describe text returned by tools. Measuring peak context would require knowing which messages Claude retained together. [Peak-reply replay](../BENCHMARK.md#how-large-was-the-largest-tool-reply-the-parent-had-to-read)

### Suggested reply if someone asks whether 70.5% is typical

That number came from one build-log pilot against a native subagent. We also tested three log fixtures over 54 Claude Code sessions. In the 16 matched comparisons where both explicit delegation and direct inspection passed the citation check, delegation used fewer combined host and worker tokens six times. It took longer in all 16. Among the six runs that saved tokens, delegation added 3.7 to 9.8 seconds (median 7.7). With a five-second allowance for extra time, only one of the 16 pairs both saved tokens and met that allowance. In the research checkout, replay each matched pair with `node bench/matched-direct-vs-minions.mjs pairs --receipts bench/receipts/matched-direct-vs-minions-2026-11-29.json --expected-repeats 6 --verify-fixtures --token-deltas --elapsed-deltas`. Positive `extraElapsedMs` means delegation took longer. For a known error string, I’d have the main agent search first. I’d use a worker when it can investigate a larger file and bring back a few lines worth checking.

From the research checkout, replay the saved sessions offline. The JSON includes the counts and pooled token totals for each baseline:

```sh
node bin/free-sidekick.mjs demo --matched-logs --json
```

Read the `direct` entry under `baselineTotals`. Of the 16 strict-pass pairs, six used fewer combined tokens with delegation and ten used more. Across those pairs, delegation used 2,245,562 combined tokens versus 1,965,965 for direct inspection (14.2% more). Each side also passed once when the other side failed. The [full-queue calculation](../BENCHMARK.md#how-many-tokens-did-each-workflow-spend-per-accepted-answer) includes those failed attempts.

## When someone asks what else they can delegate

A second example is a two-file code review. A retry timer was receiving microseconds where the scheduler expected milliseconds. The free worker returned the filename, line number, original line and replacement. Its proposal matched the direct parent read. Applying it to a temporary copy gave the scheduler 25 milliseconds and preserved the helper's conversion to 25,000 microseconds for callers that needed it.

In that trial the direct read used 72,803 recorded tokens. Minions used 51,137 including the worker. Each approach ran once. The build-log and timer examples give readers two concrete tasks where they can judge the trade-off themselves. [Saved edit proposals and usage](../retry-edit-pilot.json) | [Verification and run conditions](../BENCHMARK.md#structured-code-edit)

## How much did the workflow change the timer result?

The saved edits all passed the same two checks in the comparisons below. The scheduler received 25 milliseconds and the helper still returned 25,000 microseconds. The totals include reported host and worker input and output tokens.

| Host | Comparison workflow | Comparison tokens | Minions tokens | Change with Minions |
|---|---|---:|---:|---:|
| Claude Code | Direct file read | 72,803 | 51,137 | 29.8% fewer |
| Claude Code | Native subagent | 173,669 | 51,137 | 70.6% fewer |
| Codex | Direct file read | 200,820 | 131,190 | 34.7% fewer |
| Codex | Numbered source lines supplied in the prompt | 13,026 | 131,190 | 907.1% more |

The Codex inline run started with the numbered source already in the prompt. Its total excludes the work of finding and preparing those lines. In the delegated Codex run, one worker proposed a change that would have left the scheduler at 25,000 milliseconds. The final host edit passed. These comparisons show why both the starting information and the checked result belong beside any savings figure. Each row uses a single saved run for the comparison workflow.

Replay the proposals and all four same-outcome comparisons with `node bin/free-sidekick.mjs demo --timer-pilot` from the research checkout. [Claude Code receipt](../retry-edit-pilot.json) · [Codex receipt](../codex-retry-edit-pilot.json)

## Post

I built Minions so I can ask Claude Code or Codex “Which build step actually failed?” My main agent can hand the log to a worker, get back the relevant lines, and check the answer itself. The worker can use a free provider account I connect or a tool-capable model running on my own machine.

In one Claude Code build-log pilot, both workflows found the missing pause.svg icon on line 7, the failed asset-manifest stage on line 8, and the skipped packaging step on line 10. The native subagent workflow used 169,836 recorded tokens, including two reads by the parent. Minions used 50,118, including 2,027 worker tokens. That's 70.5% fewer tokens for this pair. We didn't measure billing or plan credits.

Would I delegate that particular log? It's 11 lines. In a separate comparison, reading it directly took 48,067 tokens. A second Minions run took 49,280 and misquoted a timestamp. Across 54 Claude Code sessions, direct inspection and explicit delegation each passed strict answer and citation checks in 17 of 18 runs. In the 16 matched pairs where both passed, delegation saved tokens in six, used 14.2% more tokens overall, and took longer in all 16.

I'd use it when I want a second agent to investigate a file and bring back evidence I can inspect. A scored check or a review from the main agent helps Minions choose a worker for similar tasks.

You can replay both comparisons offline with Node.js 22 or newer.

node bin/free-sidekick.mjs demo --build-log-pilot
node bin/free-sidekick.mjs demo --trace-study

[Public checkout link]

If Minions helps on one of your tasks, a GitHub star helps others find it. I’d love to hear what you handed off and whether it was worth it.

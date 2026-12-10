# LinkedIn launch draft

## Post

I built Minions to teach Claude Code and Codex how to hand work to free models. For example, the main agent can give a worker a build log and ask which stage failed. The worker reads the log and returns the answer with the lines that support it. The main agent checks those lines and decides what to fix.

I tried it on a build that broke because `assets/icons/pause.svg` was missing. In one Claude Code comparison, both approaches found the missing file, the failed asset-manifest stage and the skipped packaging step. The native subagent run used 169,836 host tokens and the parent read the log twice. Minions used 50,118 tokens including its worker and retries. That’s 70.5% fewer recorded tokens in that pilot. We didn’t measure billing.

What if Claude just opened the file? In a second comparison on the same 11-line log, a direct read used 48,067 tokens. Minions used 49,280 (2.5% more) and missed the stage exit. It also misquoted the timestamp on the skipped step.

We also ran 54 Claude Code sessions on three log tasks. Direct inspection, letting Claude choose its tools, and explicit delegation each passed the answer and citation checks in 17 of 18 sessions. In the 16 matched pairs where direct inspection and delegation both passed, delegation used fewer tokens six times. It used 14.2% more tokens across those pairs and took longer in all 16. For a quick lookup I’d let Claude search. For a longer investigation I’d give the worker a clear question and ask for evidence I can check.

You can connect a hosted free provider or use a tool-capable model on your own machine. If a new model appears on OpenRouter, you can ask Minions to test it on a sample task. It remembers the result when choosing a worker for similar tasks. To see whether delegating helped on your own project, compare the recorded host and worker tokens with a baseline run.

## Before publishing

December 10 launch check on the former work repository. The checkout link below now points to the personal repository. Signed-out requests to the repository homepage, GitHub repository API and exact checkout below each returned HTTP 404. The public community-directory link returned HTTP 200 in the same check. All 301 release tests passed in a clean export of the linked revision, including the tokenizer test. Both offline demos also passed from a fresh install of its tarball. Recheck public access before including the setup invitation. [Locally tested checkout](https://github.com/Seddik-Turki/minions/tree/ae48d1039c8535e945ea24c74fee180bf00a05aa)

The post above is ready to copy while the checkout is private or unavailable. To include setup instructions, first verify that both the tested commit URL and the README setup link open while signed out. Then append this invitation followed by the exact tested commit URL.

Open your project in Claude Code or Codex, paste the Minions repository link below, and ask: "Use Minions in this project. Follow the README at the revision I supplied. Set up free workers only and show me one verified tool-backed delegation." To check the numbers first, ask it to replay the saved build-log pilot and the 54-session trace study. Both demos run offline without a provider key.

Clone from the public repository into a fresh directory and check out the commit in the post URL. Confirm that `git rev-parse HEAD` matches that commit, then replay these two commands offline with Node.js 22 or newer.

```sh
node bin/free-sidekick.mjs demo --build-log-pilot
node bin/free-sidekick.mjs demo --trace-study
```

The build-log figure compares one saved run per approach through a free gateway. A separate direct-read comparison on the same log used 48,067 tokens for the direct read and 49,280 for Minions. [Build-log receipt](../build-log-pilot.json) · [54-session receipt](../bench/receipts/matched-direct-vs-minions-2026-11-29.json)

## Answers for readers

**How well has this been tested on Claude Code?** The build-log pilot showed a 70.5% reduction in recorded tokens against a native child plus two parent reads. In a separate 54-session study across three log fixtures, each approach passed strict grading in 17 of 18 runs. Delegation used 14.2% more combined tokens overall across the 16 passing pairs matched to direct inspection and took longer in all 16. The best choice depends on the task and how the parent would otherwise handle it. [Pilot receipt](../build-log-pilot.json) / [Matched study](../bench/receipts/matched-direct-vs-minions-2026-11-29.json)

**What happened on Codex?** We gave Codex a small timer bug. With Minions, its first delegation produced a comment. After Codex asked specifically for the timer fix, the next worker proposed the correct edit on line 4. The run used 131,190 recorded tokens across host and workers, including both delegations. The receipt gives no separate host-token price for the correction. The native-subagent run reported 200,820 host tokens and did not itemize its child separately. Supplying both numbered files directly to Codex produced the same correct edit in 13,026 tokens with zero tool calls. Each configuration ran once. For a small file the host can already see, supplying line numbers was the cheapest verified option in this trial. [Codex run receipts](../codex-retry-edit-pilot.json)

**What stays out of the main conversation?** A worker can read the full log and send the host selected lines and a finding. The host still spends tokens on the assignment, the reply and checking the evidence. In the trace study, delegation returned more tool-result text to the parent in at least 15 of 16 passing pairs compared with letting the host choose its own tools. Peak context size was unmeasured. The usage panel estimates how much captured text stayed out. For a measured token difference, compare two runs of the same task and include worker usage. [Usage commands](../README.md#check-your-minions-usage)

**How can I see my own token savings?** Open `/sidekick-usage` in Claude Code or `$sidekick-usage` in Codex for worker usage and an estimate of captured text kept out of the host conversation. To measure a difference, run the same task in two fresh sessions with the same host and model, once using your usual workflow and once using Minions. The offline `usage compare` command combines host and worker usage. A positive cache-inclusive percentage means fewer recorded tokens with Minions, a negative percentage means more, and a missing percentage means the comparison could not establish a rate. [Comparison command and input files](../README.md#check-your-minions-usage)

**Can it find providers and learn which model fits a task?** Yes, within the catalogs you monitor. Start a catalog watch to surface provider candidates. For eligible OpenRouter models, a running probe watch can test a newly listed model on a sample task and save its grade for future routing. It runs for the number of cycles and chat requests you specify. The grade applies to the tested kind of task. If a provider updates a model under the same name, you can request fresh probes from the update date. Connecting a new provider still requires checking its free terms, configuring access and verifying a tool call. [Provider discovery](../README.md#find-and-monitor-external-provider-leads)

**Can I use a local model?** Yes. In recorded Windows trials, Qwen2.5-1.5B-Instruct used the file-reading tool on Ollama, LM Studio and llama.cpp. Connecting a local model makes it eligible alongside your hosted workers. To keep a particular worker request on your machine, ask your agent to delegate with `onlyRoute: "local"`. If every local runtime is unavailable, Minions reports that outcome. Your Claude Code or Codex host still uses its configured model. [Local trial results](MANUAL.md#verified-local-tool-calls)

**How many free tokens do I get?** Each provider sets the allowance for your account. Some publish token limits, others count requests or credits, and some require a paid plan. We have no verified monthly total of 10 billion model tokens available to a user. For example, Vercel lists $5 a month in free AI Gateway credit for eligible models. How many tokens that buys depends on the model and the mix of input and output. A directory entry can help you find an offer. Check the provider's terms before counting it. [Vercel pricing](https://vercel.com/docs/ai-gateway/pricing) / [Community directory](https://github.com/12britz/awesome-free-models)

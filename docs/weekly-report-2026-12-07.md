# Minions weekly report, December 1–7, 2026

Through December 7 at 08:28 Tunis time, the development branch added two demos people can run offline, expanded provider discovery, and shipped local tools for preparing and checking worker assignments. The [branch comparison](https://github.com/seddik-degla-ai/minions/compare/5483d191...fe41e491) covers 3,014 commits, 499 changed files and 224 added files under `bench/receipts`. These figures describe branch activity. Publication of a release is a separate milestone.

## What users can try

| Use case | What changed |
| --- | --- |
| Diagnose a failed build | `node bin/free-sidekick.mjs demo` replays a saved NVIDIA worker answer offline. A user who runs the live demo can save the receipt and use `demo --verify-findings` to check the cache retry, missing icon, failed stage and skipped stage against four original log lines. [Saved receipt](../bench/receipts/bundled-demo-stdio.json) |
| Compare research answers | `node bin/free-sidekick.mjs demo --research` shows what happened when a single worker answered two dataset questions together and when workers answered separately. The reader can inspect the cited paragraphs and both answers. [Paired trial](../bench/receipts/qasper-two-datasets.json) |
| Investigate a free route | The scout surfaces OmniRoute claims by exact model ID, including the provider, source and check date. In a pinned NVIDIA comparison, 14 of 16 directory model IDs appeared in the inventory. Availability for a particular account and tool-calling support still require a probe. [Inventory receipt](../bench/receipts/omniroute-nvidia-listing-check.json) |
| Prepare a bounded data task | The CSV planner can keep records together and budget for the transmitted line endings. On a 3,619-row BGL export, CRLF conversion pushed 14 of 15 reused ranges over 4,096 bytes. Planning for CRLF produced 16 packets, the largest 4,094 bytes. [Planner](../bench/locate-csv-records.py) · [Hourly data](../demo/bgl-hourly-counts.csv) |
| Review a source citation after an upgrade | The Python lookup can narrow repeated quotes to the same class or function. Across 27 pip wheels, definition names and neighboring lines resolved 1,142 of 1,181 ambiguous moved statement citations in comparisons with unchanged syntax trees. [Lookup](../bench/compare-diagnostic-lines.py) |
| Choose a CI performance investigation | The JUnit timing tool now ranks cumulative case seconds by suite, class or test and retains tied leaders. In one fixture, the suite with the slowest case accumulated 72.422 seconds, while a different suite accumulated 141.597. [Timing tool](../bench/survey-junit-timings.py) |

## What the savings evidence supports

The clearest launch example remains the build-log pilot. With the same three checks passing in both runs, Claude Code used 48,091 host tokens with Minions and 169,836 with a native subagent, a 72% reduction in that comparison. Each arm ran once. The Minions worker attempts used another 2,027 tokens, for 50,118 combined and a 70.5% reduction. The native parent read the log twice and its child read it once. The Minions parent made one delegation call. A separate local-search study found that directly searching for known evidence could use fewer host tokens than delegation. Neither experiment measured a change in billed credits. [Build-log pilot](../build-log-pilot.json) · [Workflow comparisons](../README.md#what-the-benchmarks-show)

The two-paper trial measures a different cost. Grouping used 965 worker tokens across two requests. Separate runs used 1,459 across four requests. Both approaches named both datasets. Only the grouped answer gave both full passage IDs. Host usage was unmeasured. [Research receipt](../bench/receipts/qasper-two-datasets.json)

## Launch readiness

The offline build-log demo gives a visitor something to verify before configuring a provider. The open onboarding check is an attended run in each supported host, starting with a clean project and the repository link and ending with a real tool-backed answer and verified citations. Record the first point where a tester needs help. That result will say more about readiness for a public launch than the commit count.

On December 7, an anonymous request to the Minions repository API returned HTTP 404. The same check returned 200 for the public GitHub Docs repository and for GitHub's daily and weekly Trending pages. The current tester branch can be shared with authorized testers. A public launch needs a repository URL that a signed-out visitor can open. Once a public URL is available, try the copyable setup prompt from that URL in a fresh project and verify the receipt before promoting it. [GitHub discovery guide](https://docs.github.com/en/get-started/exploring-projects-on-github/finding-ways-to-contribute-to-open-source-on-github)

At the morning check, the remote default branch was `master` at `6aae05d5`. It contained the pilot receipt. The offline command `node bin/free-sidekick.mjs demo --build-log-pilot` was available on the remote launch branch at `6e5dfc63` and absent from the default branch's CLI. For the LinkedIn post, verify the exact linked revision and demo command together. The local development branch was 82 commits ahead of its remote, and the local launch branch was eight ahead of its remote.

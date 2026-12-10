# Engineering tasks for read-only workers

## First research pass, November 29, 2026

These candidates use artifacts the parent can collect locally. Send synthetic or approved excerpts to a worker. A known identifier that resolves with one local search belongs with the parent.

| Area | Question for the worker | Parent check |
| --- | --- | --- |
| CI retry triage | Across several failed and retried cases, which outcomes changed for the same revision, test and browser? | Join the records on all three keys. Check each cited pair. A passing retry leaves root cause open. [Playwright tracing](https://playwright.dev/docs/trace-viewer), [pytest flaky tests](https://docs.pytest.org/en/stable/how-to/flaky.html) |
| Distributed traces | Which parent and child spans support a proposed service handoff across multiple exported traces? | Check trace and parent-span IDs. Treat gaps in sampling as missing evidence. [OpenTelemetry traces](https://opentelemetry.io/docs/concepts/signals/traces/) |
| Database query plans | Across several before/after plan pairs, where did an access path change? | Check SCAN/SEARCH and index names in each plan. Use execution measurements for latency claims. SQLite warns that its plan display can change between releases. [SQLite query plans](https://www.sqlite.org/eqp.html) |
| Consumer/provider contracts | Which consumer, provider version and interaction explain an unsuccessful release check? | Read the exact verification result. Leave the deploy decision to the broker's deterministic check. [Pact deployment matrix](https://docs.pact.io/pact_broker/can_i_deploy) |
| Container resource diagnosis | Which resource settings and observed termination reasons justify further investigation? | Match pod, container and revision. Compare memory limits with termination events and keep CPU throttling separate. [Kubernetes resource management](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/) |

### CI retry triage

A Gemini worker compared five rows containing two revisions, two browsers and two test names. It correctly paired the WebKit checkout failure and passing retry at revision aa5 (rows 1 and 3) and left the cause unresolved. The parent checked the keys and outcomes against the fixture. The gemini-lite route served gemini-3.5-flash-lite, made two requests, used 706 input and 149 output tokens, and completed in 1.94 seconds.

This is a capability check on one short example. A savings benchmark needs multiple large artifacts, a local deterministic join as the baseline, matched answer scoring, parent and worker token counts, and wall time. Measure whether the worker helps interpret distinct failure signatures after the join.

### SQLite plan comparison

Node 24.19 generated seven real EXPLAIN QUERY PLAN rows from an empty in-memory tickets table, before and after adding an index on (owner, opened). The owner-filtered query ordered by opened switched from a scan and temporary sort to a covering-index search. The primary-key lookup and the filter on opened alone kept their original plans. This fixture contains no execution timings.

Two independent gemini-lite delegations each read the same rows with two requests. The first returned the correct changes, controls and citations, then predicted a significant latency decrease without measurements (702 input and 355 output tokens, 2.17 s). A second prompt explicitly required unmeasured latency and row pairs. It respected the timing rule and identified both controls but omitted the removed sort and all line numbers (714 input and 97 output tokens, 1.71 s). Both were served by gemini-3.5-flash-lite. Neither answer satisfied the full checklist. For small inputs a parent-side diff is sufficient. For a batch, compute additions and removals locally before delegating interpretation, and retain the diff for verification. These two runs give no savings estimate.

## Release engineering and review

| Artifact | Bounded worker assignment | How the parent checks it |
| --- | --- | --- |
| Nested package differences | Group a diffoscope report by archive member and explain which differences recur. | Compare the cited member paths and bytes. Use a second build to test a proposed cause. [diffoscope](https://diffoscope.org/) |
| Protocol schema changes | Group Buf findings by consumer-facing change and cite the affected field and rule. | Keep the checker result, baseline revision and rule category with each explanation. [Buf breaking checks](https://buf.build/docs/breaking/) |
| Rust API changes | Draft migration notes from several semver findings across crates. | Verify the exact public item against the baseline and candidate API and compile the example. [cargo-semver-checks](https://github.com/obi1kenobi/cargo-semver-checks) |
| Documentation preview | Inspect several changed rendered pages for instructions whose meaning changed. | Compare both rendered passages and run the affected instruction on a fixture. [Read the Docs visual diff](https://docs.readthedocs.com/platform/stable/visual-diff.html) |
| Accessibility audit | Group repeated automated findings by component and suggest a short manual reproduction. | Use the scanner for counts and check the interaction with keyboard or assistive technology. Human evaluation remains necessary. [W3C evaluation tools](https://www.w3.org/WAI/test-evaluate/tools/selecting/) |

These are research candidates. Their tools supply the underlying evidence. A cost or quality advantage for delegation requires a comparison against using those tools directly.

### Contract verification matrix trial

The [nine-row synthetic fixture](../bench/fixtures/contract-matrix.json) includes a candidate provider, three deployed consumers, two plausible version mismatches and one superseded success. The rows are simplified teaching data. For a real release, use the broker's result for the exact candidate and target environment. [Pact deployment matrix](https://docs.pact.io/pact_broker/can_i_deploy)

Two independent gemini-3.5-flash-lite calls on the gemini-lite route each read the same rows using two requests. The prose answer returned the three correct status labels but invented provider versions orders@4 and orders@3 (750 input and 229 output tokens, 2.20 s). The structured answer preserved the candidate provider but substituted a successful mobile@5 verification for the deployed mobile@4, whose verification was missing (814 input and 200 output tokens, 1.84 s). Neither run satisfied the exact consumer/provider pairs and statuses. No parent-token comparison was performed.

Use the broker to select the deployed versions and their verification statuses. A worker can then explain a selected failure, citing its interaction and field. Score any candidate release explanation on the version pair as well as the verdict. The fixture contains the second prompt and expected rows for replay. Supply only the prompt and input rows to the worker and reserve the expected rows for the parent.

### Explaining one selected failure

Three synthetic trials narrowed the assignment to a single failed verification. Each input contained a version pair on row 1, an expected field type on row 2 and the observed type on row 3. The same prompt asked for a one-sentence explanation and citations. All three Gemini Lite answers preserved the parties, field, and expected and actual types. Two cited rows 1–3. The third cited rows 2 and 3 and left the version pair without its source. None identified an underlying implementation cause. The [inputs and receipts](../bench/receipts/selected-contract-failures.json) include the prompt and unedited answers.

The gemini-lite route used two requests per case, 1,966 input and 219 output tokens in total. These new fixtures are simpler than the deployment matrix. The scores describe this narrower task and do not establish a causal improvement from changing the prompt. For these exact three-field records, a deterministic sentence template can produce the same explanation without inference. Reserve a worker trial for failure reports that actually require interpretation.

### Next domain to investigate: tabular data releases

Published tables often have machine-readable field types, missing-value markers and keys. A possible worker job is drafting migration notes for a data consumer after a local schema comparison, using exact field names, changed constraints and cited rows. Compute the schema diff locally and preserve the distinction between physical missing-value markers and logical types. Compare the resulting prose to a templated changelog before claiming added value. [Frictionless Table Schema](https://specs.frictionlessdata.io/table-schema/) and [W3C tabular data model](https://www.w3.org/TR/tabular-data-model/)

### Schema migration trial

Four synthetic consumers read the same release. Invoice must preserve leading zeros in identifiers, retention must exclude a newly recognized missing marker, chart must accept the extended score range, and archive copies bytes without interpreting them. Each answer had to identify the consumer, classify the required action and cite every relevant row. The parent also checked the recommendations against those requirements.

Gemini Lite returned all four decisions and citation sets correctly and supplied an appropriate recommendation for each. Its receipt reported 785 input and 244 output tokens. The pinned Groq route returned request_rejected with no answer and reported 4,883 input and 281 output tokens across its attempt. These are different outcomes: the Groq run supplies availability evidence and no answer-quality measurement.

An exact-token local join scored 3/4 because the consumer said “scores” and the release said “score.” A version that recognizes a trailing plural s scored 4/4 using zero model tokens. The baseline uses three fixture-specific terms and produces decisions and references only. Gemini also produced readable migration advice, which the automated score does not measure. This fixture therefore establishes no advantage on the scored task. A stronger test would use previously unseen fields, paraphrased consumers and a baseline that also generates advice.

Replay the frozen results with the [offline schema migration scorer](../bench/score-schema-migration.mjs) using `node bench/score-schema-migration.mjs`. The [fixture and receipts](../bench/receipts/schema-migration.json) contain the original answers, including the unsuccessful route. Replay makes no network requests.

### Localization release review

A changed plural selector tells a reviewer which message branches to inspect. Judging the displayed wording also requires the old and new translations, the whole message and its context. ICU supports exact numeric selectors, category selectors and an other fallback. Locale and cardinal versus ordinal rules affect which branch a count reaches. [ICU message formatting](https://unicode-org.github.io/icu/userguide/format_parse/messages/) and [CLDR plural rules](https://cldr.unicode.org/index/cldr-spec/plural-rules)

The [local scorer](../bench/score-plural-review.mjs) generated 27 before/after comparisons across Polish, Arabic, English and Japanese using Node 24.19 and ICU 78.3. This models a zero-offset subset with an exact-number override. It does not parse arbitrary ICU messages. Two sampled selectors changed, Polish cardinal 22 and English ordinal 22. Arabic 11 kept its exact-number override, and Japanese never selected the removed one branch in the sample.

Gemini Lite identified both changed rows and no extra changes. It added an extra element to each requested tuple and labelled wording correct despite receiving no translated text. The strict replay therefore exits 1, reproducing the recorded model failure. The gemini-lite route made two requests and reported 1,057 input and 133 output tokens in 1.59 seconds. [Original prompt, input and answer](../bench/receipts/plural-review.json)

For localization QA, compute the affected branches with the application's formatter and representative values. A useful worker assignment would compare the two rendered messages for each selected case and flag candidate wording problems for a fluent reviewer. This experiment tested only selector data and provides no evidence that a worker can judge those translations.

### Rendered localization messages

Eight synthetic French, Spanish and German UI cases supplied the English intent and both rendered messages. Before running the workers, four rows were marked as meaning changes, three as harmless paraphrases and one as unchanged. Reviewers can replay the comparison from the [fixture, labels and original answers](../bench/receipts/rendered-message-review.json).

| Method | Correct flags | False flags | Missed changes |
| --- | ---: | ---: | ---: |
| Every changed string | 4 | 3 | 0 |
| Gemini Lite | 4 | 0 | 0 |

The gemini-lite route identified deletion versus retention, private versus shared visibility, saved versus unsaved state, and a changed number of attempts. Its four reasons matched the supplied messages. The receipt reported 884 input and 127 output tokens. The pinned oc-nemotron route was rate limited and supplied no answer. Its attempt reported 6,626 input and 28 output tokens. Availability and answer quality should be reported separately.

A candidate workflow is to diff rendered strings locally, delegate the changed pairs with their source intent, and give the flagged pairs and reasons to a fluent reviewer. This small authored sample tests obvious meaning changes. It has no independent translator labels, regional variants, or parent-token comparison. Treat this as triage for human review.

### Independent expert ratings on English-to-German news

The [WMT MQM human evaluation dataset](https://github.com/google/wmt-mqm-human-evaluation/tree/29acd6999aaea3586378c9dcb58d8cc4820cede3) supplies expert annotations for translations. The [sampler](../bench/sample-mqm.mjs) selects six short segments where every rater recorded a major accuracy error and six where every rater recorded no error. Each segment has at least three distinct raters. Selection uses a fixed hash order, distinct sources and a pinned file checksum. Passing --inputs emits source and target only with anonymous row numbers. Model identities, error-span markup and human labels were withheld from the worker.

| Presentation | Expert-positive flagged | Expert-negative flagged | Expert-positive missed |
| --- | ---: | ---: | ---: |
| Initial order | 6/6 | 1/6 | 0/6 |
| Same segments shuffled and renumbered | 5/6 | 0/6 | 1/6 |

Both calls used gemini-lite (gemini-3.5-flash-lite), with two requests each. The first used 1,315 input and 47 output tokens and the second used 1,320 and 37. Each agreed on 11/12 verdicts but made a different error. Calling a worker twice on the same twelve segments does not double the sample size. Report both runs when presenting the result. [Frozen predictions, source keys and counts](../bench/receipts/wmt-mqm-ende-review.json)

This strengthens the case for candidate triage using real human labels. It tests a balanced subset of short, unanimously rated news translations. Production UI copy, ambiguous cases and naturally occurring error rates need separate evidence. The benchmark is public, so training exposure is unknown. No parent-token baseline was measured.

### Spark log template grouping

The [Loghub Spark sample](https://github.com/logpai/loghub/tree/dd61d0952749ee7963bde24220d1be5ede023033/Spark) supplies 2,000 records with event template labels. One trial drew three records from each of eight recurring event types, shuffled them, and sent only numbered message bodies. Every pair of records with the same ground-truth label should land in one group. A wrong merge groups distinct labels, while a missed pair splits a shared label.

| Method | Records scored | Correct same-event pairs | Wrong merges | Missed pairs |
| --- | ---: | ---: | ---: | ---: |
| Gemini Lite | 24 | 22 | 0 | 2 |
| Normalize numbers locally | 24 | 22 | 0 | 2 |
| Normalize numbers and byte units locally | 24 | 24 | 0 | 0 |
| Normalize numbers locally | 2,000 | 250,783 | 0 | 3,095 |
| Normalize numbers and byte units locally | 2,000 | 251,103 | 0 | 2,775 |

Gemini and the first baseline made exactly the same split. A memory-storage event used bytes for one small object and kilobytes for the others. A size-unit rule added after seeing that failure recovered both pairs in the sample. Across the full file it recovered 320 additional pairs with zero observed wrong merges. The sample is included in the full file. This is an in-corpus check, and frequent events dominate pair counts. The worker was tested only on the 24-record sample. The gemini-lite route used two requests, 1,239 input tokens and 131 output tokens.

For repeated machine-generated records, group locally before asking a worker to interpret unfamiliar groups. Normalization is for grouping only. Retain original quantities, units and source locations for incident diagnosis. Replay using Python 3.9+ and the pinned CSV with `python bench/score-log-groups.py <csv-path>`. [Receipt and source line IDs](../bench/receipts/spark-event-groups.json)

### Cross-system check of the fixed grouping rule

Applied the same two rules to all sixteen [Loghub 2k structured corpora at the pinned revision](https://github.com/logpai/loghub/tree/dd61d0952749ee7963bde24220d1be5ede023033). Each system was scored independently against its own EventId labels. The 15 systems held out from rule development contributed 30,000 records. The added byte-unit rule recovered 413 same-template pairs on Proxifier. It produced identical pair counts on the other 14 held-out systems. Neither rule joined distinct labeled templates on these samples. The held-out evaluation used local code and made zero model calls.

This supports normalizing byte units when finding representatives of repeated storage or transfer messages. It provides little reason to add unit handling for other logs. Both rules still split some labeled groups, and grouping strips values that can matter to an incident. Use original records to verify any diagnosis. The [log scorer](../bench/score-log-groups.py) can replay all 32,000 records, including Spark, with `python bench/score-log-groups.py --collection DIRECTORY` when the directory contains the sixteen pinned CSV files. [Per-system counts](../bench/receipts/loghub-cross-system.json)

### Comparing possible duplicate issue reports

Similar titles can reverse which operation caused the failure. The [PAWS benchmark by Zhang, Yuan and Baldridge](https://github.com/google-research-datasets/paws) motivated this test of word overlap and direction. The public PAWS archive returned access denied during this run. This trial uses twelve original Minions-like pairs with labels assigned before the call. It supplies no PAWS benchmark result or evidence about confirmed duplicates in GitHub.

Six pairs describe the same observable symptom. Six change a precondition, platform, timing or direction. Gemini Lite selected three pairs. All three matched the authored labels, and three other matching pairs were missed. At the same three-candidate review budget, ranking by Jaccard overlap of lowercase word sets selected three reversed symptoms and no matches. This is a deliberately adversarial comparison, not an evaluation of GitHub search. The worker used 1,029 input and 37 output tokens across two requests. [Frozen fixture and predictions](../bench/receipts/duplicate-symptoms.json)

Use a search result as a candidate. Compare the affected operation, prerequisites, observed result and direction against both reports. Even a close symptom match leaves shared root cause uncertain. An omitted candidate does not establish that the issue is new.

### Visible confirmation-dialog wording

A screenshot-only review can compare the outcome described to a user with the label on the primary action. The [GOV.UK Design System button guidance](https://design-system.service.gov.uk/components/button/) describes how button text helps users understand what an action does.

Two independent vision routes inspected the same [four synthetic dialogs](../bench/fixtures/dialog-review.png). Both identified B, where the body promises to keep the file and the button says “Delete file”, and C, where the body promises to discard edits and the button says “Save changes”. Both quoted the two bodies and buttons exactly and left the archive and publish controls unflagged. Gemini Lite used 1,191 input and 81 output tokens. Groq Vision served qwen/qwen3.8-27b and used 1,925 input and 82 output tokens. [Exact task, expected results and worker answers](../bench/receipts/dialog-review.json)

This tests visible wording in a single clear, English-language synthetic image. If an accessible text snapshot already supplies the button and body together, use that for a direct check. For screenshot-only review, have the worker quote both strings and identify the panel so the parent can inspect the relevant pixels. Determining what happens on click still requires a behavior test. No live app was operated and no comparison of parent tokens was measured.

### Duplicate candidates with maintainer evidence

Two explicit maintainer comments establish directed duplicate links in the GitHub CLI repository: [plaintext credential storage](https://github.com/cli/cli/issues/12418#issuecomment-3719904657) and [gitignore template retrieval](https://github.com/cli/cli/issues/15047#issuecomment-6916728407). The live ranking trial used the first report. The public API rate limit interrupted collection of topical alternatives for the second.

Given only the plaintext-storage report title and five keyring-related titles, Gemini Lite picked the wrong issue (#12442) in the first order and the maintainer-linked issue (#8954) after rotation. The first response also had text outside its JSON block. Each call used two requests, 706 input tokens, and respectively 75 and 62 output tokens. A lowercase word-set Jaccard baseline ranked #8954 first in either order. These are two presentations of one report. Its target was included by construction. The trial measures neither discovery recall nor performance across repositories. Other candidates were alternatives to the recorded closure target, without expert nonduplicate labels. [Candidate titles, closure links, orders and original responses](../bench/receipts/github-duplicate-ranking.json)

When reviewing a candidate, return the issue number and the two symptom excerpts that justify it. Verify the excerpts against both issue bodies. A title-only ranking is insufficient evidence to suppress a new report.

### How much evidence reaches the parent for a known request ID?

A synthetic 4,000-line build log contained two records for one named request. Attempt 1 failed with a temporary file lock and attempt 2 completed. The comparison measures the UTF-8 size of the full file, the two line-numbered results of a local exact-ID search, and the MCP tool's compact response text. It excludes request envelopes, instructions, tool schemas and parent reasoning. It models a direct reader returning the entire file; a host may page or truncate its read.

| Evidence supplied | UTF-8 bytes | Evidence available to check |
| --- | ---: | --- |
| Entire log | 202,910 | All 4,000 records |
| Exact-ID search | 152 | Both original records and line numbers |
| Compact Gemini Lite receipt, frozen repeat | 702 | A correct answer and both exact source lines |

A first live run returned 833 bytes with the same accurate conclusions and citations. The saved repeat used four worker requests, 7,194 input tokens and 160 output tokens. Both runs processed a file by path, so the parent did not first paste the raw log. For this known request ID, a local search returned sufficient evidence in fewer bytes than either worker receipt. These are tool-output bytes, not measured parent tokens or billed savings.

[Run the comparison](../bench/compare-log-context.mjs) with Node 22+. Its default mode generates the local baselines without network access. Pass --live to send the synthetic file through the pinned gemini-lite route. [Frozen receipt](../bench/receipts/log-context-bytes.json)

### CI release timing

A seven-job synthetic workflow had two branches feeding release and an unrelated long-running analytics job. Three scenarios changed only the integration duration. The model assumes unlimited runners, successful jobs, fixed durations, and immediate starts once dependencies finish. Real queueing and retries need separate evidence. [GitHub Actions job dependencies](https://docs.github.com/en/actions/using-jobs/using-jobs-in-a-workflow)

| Scenario | Calculated release finish (minutes) | Worker prediction |
| --- | ---: | ---: |
| Base | 25 | 27 |
| Faster integration tests | 22 | 25 |
| Lint and integration branches tie | 22 | 26 |

The base integration reduction from nine minutes to five saves three minutes overall because lint becomes limiting. A fresh Gemini Lite call given the calculated results correctly explained that gain and identified lint. At the tie, shortening only one branch-specific job leaves the other branch limiting. Shortening a shared stage such as checkout or release can still improve both paths. The worker's explanation used generic time units because the second input omitted the unit label. Include units with derived evidence.

Use the workflow graph or scheduler timestamps locally to identify critical paths. For a review spanning many workflows, a worker can draft an explanation from calculated scenarios and evidence about queueing or retries. For three short result rows, a template or direct parent explanation suffices. Both live calls used gemini-lite. The first used 811 input and 195 output tokens. The second call's usage and original answer are in the [receipt](../bench/receipts/ci-release-timing.json). Run the [offline scorer](../bench/score-ci-timing.mjs) to reproduce all three finish times.

### Screenshot review and accessible names

A local headless Edge session rendered three versions of the same Save changes button. All three captured PNGs had the same SHA-256 digest in that session. The browser accessibility tree reported three different results: Save changes, Save changes to draft and Delete draft. The third name omits the visible label. The second includes it, demonstrating why an exact string equality check would flag a legitimate extension for this criterion. [W3C guidance on Label in Name](https://www.w3.org/WAI/WCAG22/Understanding/label-in-name.html)

A Gemini Lite vision worker received only the [screenshot](../bench/fixtures/save-button.png) and was asked to mark inaccessible information unknown. It correctly read the visible text but also asserted that the computed name was Save changes. The same pixels corresponded to all three names. To verify this property, inspect the accessibility tree alongside the rendered control. A screenshot can support visible-copy review, and a browser or assistive-technology test can establish other behavior separately. [Browser observations and worker receipt](../bench/receipts/accessible-name-review.json)

Replay the [browser experiment](../bench/compare-accessible-names.mjs) with Node and an explicit Chromium-family executable path. It creates an isolated temporary profile and communicates over a local debugging pipe. Hashes can differ between browser versions and rendering environments. Compare the three hashes within one run.

### Suggesting destinations for broken documentation links

A link checker establishes that a destination is broken. Choosing a replacement also requires knowing what the reader is trying to do. [Sphinx link checking](https://www.sphinx-doc.org/en/master/usage/builders/index.html#sphinx.builders.linkcheck.CheckExternalLinksBuilder)

Six synthetic broken references supplied the surrounding reader intent and eight candidate paths with short page summaries. Five had a valid replacement. The sixth requested a billing operation absent from the catalog. Some candidates reused an old filename while describing a different operation.

| Method | Correct decisions (including abstention) | Wrong destinations | Missed replacements |
| --- | ---: | ---: | ---: |
| Unique matching basename, otherwise abstain | 1/6 | 3 | 2 |
| Highest unique positive word-set overlap between intent and summary | 2/6 | 1 | 3 |
| Gemini Lite with intent and summaries | 6/6 | 0 | 0 |

The overlap comparison used lowercase alphabetic tokens with common function words excluded and Jaccard similarity. In a second presentation, candidate order was reversed and the correct credential-rotation page was withdrawn. Gemini Lite then returned no replacement for that operation and retained the other five correct decisions. Both trials used the same authored intents. These results do not establish accuracy on unrelated documentation or parent-token savings. [Inputs, labels, local predictions and both original answers](../bench/receipts/doc-link-review.json)

For a real migration, use redirects and version-control rename history first. Give a worker the remaining broken links with surrounding intent and a bounded set of candidate headings and passages. Before editing, verify the actual destination, anchor and documented operation. Escalate an unsupported operation to the documentation owner.

### Published chapter redirects in the Rust Book

A pinned Rust Book configuration declared 22 redirects. All 22 target pages appeared in the 111-page Markdown inventory extracted from its table of contents. No target included a fragment. Looking up the declared mapping gives the intended destination directly, without a worker call. This check verifies inventory membership; it does not request each deployed URL. [Redirect declarations](https://github.com/rust-lang/book/blob/c976903459e37407cfa6964530ea3469957b3549/book.toml) and [chapter inventory](https://github.com/rust-lang/book/blob/c976903459e37407cfa6964530ea3469957b3549/src/SUMMARY.md)

Exact basenames recovered 0/22. Removing the book's chapter and section number prefix from both old and current basenames produced a unique match to the declared target in 22/22 cases. This rule was chosen after inspecting the naming convention. It validates a local shortcut for this revision, without establishing accuracy for renamed topics, split pages or other books. The earlier synthetic worker result supplies no reason to spend inference on these documented moves.

Replay with Python 3.11+ and the two pinned files using the [redirect scorer](../bench/score-book-redirects.py). The [receipt](../bench/receipts/rust-book-redirects.json) includes the input hashes, counts and unmatched candidates.

### Translation triage on 96 additional expert-rated segments

The [WMT sampler](../bench/sample-mqm.mjs) with --expanded excludes the twelve pilot source sentences, accepts segments up to 360 characters per side, and selects 48 unanimous major-accuracy errors and 48 unanimous clean translations from the same pinned English-to-German news corpus. It orders them by a separate presentation hash, then assigns numeric IDs. Only IDs and sentence pairs were sent. The model received the original pilot prompt across eight independent batches of twelve. These are different source sentences from the pilot but come from the same public benchmark.

Gemini Lite completed every batch. It flagged 31 segments, of which 30 had a major accuracy error (96.8% precision in this balanced sample). It found 30 of 48 major errors (62.5% recall), missing 18. The other 47 clean translations passed. A reviewer who inspected only flagged rows would therefore overlook more than a third of the expert-positive cases. The pilot's 11/12 agreement should not be used to forecast recall on a larger workload. Production prevalence, selection of unanimously rated examples, possible public training exposure, and the news domain limit generalization to UI copy.

Use the flags to order review. Sample unflagged text and review consequential messages independently. The inference calls used the pinned gemini-lite route. The [receipt](../bench/receipts/mqm-holdout.json) stores the dataset keys, labels, per-batch answers and observed usage. The [offline scorer](../bench/score-mqm-holdout.mjs) checks batch membership and counts malformed or incomplete runs separately.

### A digit-mismatch check alongside expert-rated translation triage

The local rule compares multisets of ASCII digit runs in the English source and German target. It retains multiplicity and ignores order. It cannot interpret spelled-out numbers, locale-specific formatting or the meaning of a number in context.

On the 96-segment holdout it flagged nothing, so combining it with the worker recovered none of the 18 missed major errors. To check whether the result depended on sample size, we ran the same rule on all eligible distinct sources up to 360 characters from the pinned dataset: 708 unanimously rated translations, including 169 with digits on at least one side. The rule flagged eight expert-clean translations and zero of the 84 expert-positive translations. These labels measure major accuracy errors across the whole sentence. They do not identify which errors specifically involve quantities. The larger set overlaps the holdout and is restricted to unanimous ratings.

For this English-to-German news task, adding raw digit differences to the review queue increased or preserved workload without recovering a major error. A product-specific invariant such as preserving a literal order identifier would need its own labels and evaluation. Replay the combined holdout comparison with `node bench/score-mqm-holdout.mjs <pinned-tsv>` and the larger local audit with `node bench/sample-mqm.mjs <pinned-tsv> --audit-digits`. Both use the original public TSV and no inference calls.

### Choosing a regression test to run first

A free worker saw six synthetic retry-scheduling test cases with their inputs and expected delays, plus five independent change descriptions. For each change it picked one test. All six tests passed the original implementation. Executing all six against each altered implementation established that exactly one test detected each change. The worker picked that test first in all five cases. Running the first listed test every time detected zero. Running the whole suite detected all five.

The inventory exposed the boundary values directly, and one worker answered all five questions in one call. This supports trying a worker for test ordering when a larger inventory takes time to inspect. It does not establish performance on a real repository, justify skipping the remaining suite, or measure parent token savings. For six fast tests like these, running them all locally already gives a definitive answer.

The [worker receipt](../bench/receipts/test-selection.json) records the exact input, answer and token counts. Run the [offline scorer](../bench/score-test-selection.mjs) with `node bench/score-test-selection.mjs` to reproduce the detection matrix.

### Choosing tests from a public project's test names

The same free worker route received the names of all 66 tests in [CPython v3.13.0's textwrap suite](https://github.com/python/cpython/blob/v3.13.0/Lib/test/test_textwrap.py) and descriptions of five independent, deliberately introduced changes. It saw neither test bodies nor execution results. All 66 tests passed on the pinned original. The full suite detected all five changes. The worker's first pick detected two, for hyphen splitting and sentence spacing. It missed custom tab width, trailing whitespace removal, and whitespace replacement. For trailing whitespace alone, 26 other tests detected the change.

This was one batch on one module with hand-selected changes. A suggestive test name provides weak evidence of coverage. Run quick suites locally. When an expensive suite warrants prioritization, give the worker test bodies or coverage evidence and run the selected tests before drawing conclusions. The benefit of those extra inputs still needs measurement.

The [receipt](../bench/receipts/cpython-test-selection.json) includes the exact inventory, picks and source hashes. To replay the [scorer](../bench/score-cpython-test-selection.py), put the pinned upstream files Lib/textwrap.py and Lib/test/test_textwrap.py together in one directory and run `python bench/score-cpython-test-selection.py <directory>`.

### Using line coverage to select regression tests

On the same five CPython changes, tracing each original test narrowed each candidate list from 66 tests to 41–49. Across all five changes, running every test that executed the changed line would run 225 of 330 test invocations and retain every observed failure. This counts invocations. Coverage collection and differences in test duration are outside that figure. Running just the first covering test in source order detected one of five changes.

The first coverage-assisted worker run also picked a detecting test once. An inventory formatting error marked three long-word tests as having no coverage. A second call with all 66 identifiers checked against the runtime inventory reached its tool-round limit without a selection. These trials cannot establish whether coverage improves worker ranking. When current per-test coverage is already available, use the covering set as an early feedback batch and keep full-suite verification. A passing first pick alone gave little assurance here.

The [receipt](../bench/receipts/cpython-test-coverage.json) records both inputs, both outcomes and the per-change comparison. Add `--coverage` to the CPython scorer command above to reproduce the local candidates.

### Checking a release manifest for missing products

Compare this release’s artifact list with the last release before publishing. Account for approved product renames first, then inspect any artifact left out of the new list.

Claude Code proposed a test with similarly named builds. Codex constructed two synthetic 40-row manifests with one version bump, an approved rename, and a missing product whose name prefixes a new musl build. Comparing exact name/version pairs flagged three old entries. Applying the declared rename and comparing product names across versions identified the sole omission, core-linux-x64.

The worker reported the approved rename as missing and missed the omission. It used 8,076 input and 142 output tokens on one gemini-lite trial. Use a local set difference when product identity and aliases are explicit. Inferring an undocumented rename from filenames alone would require additional release evidence. The [receipt](../bench/receipts/release-manifest.json) contains both manifests, the release contract, both local outputs, and the worker answer. Host token usage was unmeasured.

### Routing support tickets to an intent queue

A free worker assigned six possible intent labels to 24 public BANKING77 tickets in one batch. The six queues cover declined or pending card payments, cash withdrawals and transfers. Each queue contributed three training examples and four held-out tickets selected by text hash. The worker saw the training labels and returned one label per numbered ticket in order. Two local nearest-neighbor rules used the same examples.

| Method | Correct out of 24 | Macro-F1 |
| --- | ---: | ---: |
| Gemini Lite | 9 | 0.353 |
| Word-set overlap | 10 | 0.394 |
| Binary TF-IDF cosine | 10 | 0.396 |

The worker missed all four pending-transfer tickets. This batch gives little support for automatic routing. Four tickets per class, public data potentially seen during training, and positional answers limit interpretation. Use human-reviewed labels to evaluate the actual queues before routing real tickets. Parent tokens and costs were unmeasured.

Download train.csv and test.csv from the [pinned public dataset](https://github.com/PolyAI-LDN/task-specific-datasets/tree/57ec275d8078af65b7731c2a98be812d844a6d6b/banking_data). Run the [scorer](../bench/score-banking-intents.py) with the data directory and [receipt](../bench/receipts/banking-intents.json) as its two arguments to replay all three confusion matrices.

### Checking ticket IDs in batched routing

On the original 24 tickets, the [worker returning ticket IDs](../bench/receipts/banking-intents-keyed.json) got all 24 correct. The positional run got nine. On a disjoint set of 24 drawn from the next four held-out examples per class by hash, both the [positional worker](../bench/receipts/banking-second-ordered.json) and the [worker returning IDs](../bench/receipts/banking-second-keyed.json) got 21 correct. Both assigned three declined transfers to the declined card payment queue. The local overlap and TF-IDF rules scored 11 and 12 respectively on this second set.

Return a stable input ID with each classification. This lets the parent detect missing, duplicate or unknown rows and join out-of-order answers. Complete ID coverage does not establish label accuracy. Each format ran once per sample, so the first sample's improvement cannot be attributed to IDs alone. Trial costs for the parent remain unmeasured. Replay the second sample by adding `--second` to the scorer command and passing its matching receipt.

### Comparing a worker against a trained local ticket router

If a team has historical labels, evaluate a local classifier trained on those records before paying the parent cost of delegation. On the six BANKING77 queues above, we reserved the first eight test tickets per queue for the earlier experiments. Of the remaining 192, four shared an identical normalized word set with a training ticket and were excluded. Paraphrase overlap is still possible.

On the remaining 188 tickets, the same binary TF-IDF nearest-neighbor rule got 92 correct with 18 training examples and 153 correct with all 909 distinct labeled examples from those queues. Macro-F1 rose from 0.475 to 0.814. A paired percentile bootstrap across tickets within each queue gave a 95% interval of +0.250 to +0.426 for the change. Both models learned vocabulary and weights from their own training inputs. Their tie rule uses the first training example by text hash, and neither encountered a best-score tie across labels.

This result measures the effect of supplying more labeled examples on these six queues. The free worker was evaluated on the earlier 48 tickets only. Replay the [local scorer](../bench/score-banking-training.py) with the pinned banking_data directory as its only argument. The [receipt](../bench/receipts/banking-training.json) includes input checksums and per-queue confusion matrices.

### Comparing free workers and local fallback on the same 188 tickets

On the six-queue BANKING77 holdout above, Gemini Lite with 18 labeled examples correctly classified 174 of 188 tickets after one batch was resubmitted (macro-F1 0.924). The local router trained on 909 examples scored 153 (0.814). The worker alone was correct on 32 tickets and the local router alone on 11. The original public texts may be familiar to the model. This comparison covers six queues and one route.

Seven of eight first-pass batches returned complete ticket IDs. A provider HTTP 429 interrupted the final 20-ticket batch. On the 168 returned tickets, the worker scored 155 and the trained router 136. Using the local router immediately for the 20 missing tickets yielded 172 correct overall. Retrying the batch on the pinned route yielded two further correct answers overall. Use separate figures for first-pass coverage, fallback quality and eventual accuracy when evaluating a queue.

Replay by passing `--worker bench/receipts/banking-worker-holdout.json` to the training scorer, and add `--retry` for eventual results. The [worker receipt](../bench/receipts/banking-worker-holdout.json) records stable IDs, labels, reported usage and retry attempts. Some provider usage is incomplete. Host token savings were unmeasured.

### Delegating a fixed budget of uncertain tickets

When quota is limited, which support tickets should a local model handle, and which should it send to a worker? In this trial we kept three quarters of the tickets local and used the worker for the quarter where the classifier was least confident.

The trained local classifier ranked all 188 tickets by the gap between the best cosine matches from two distinct queues. We selected the 47 smallest gaps, breaking ties by ticket hash. Using the earlier worker receipts for those 47 and local predictions elsewhere scored 163/188. A uniform 47-ticket selection would average 158.25 correct given the same frozen answers. Its exact chance of scoring at least 163 was 6.24%. The rule has only been tested on this one holdout.

A fresh trial sent only those 47 tickets to gemini-lite in two batches. Every requested ID returned exactly once. The worker scored 40/47 where the local router scored 30/47, correcting 14 local errors and introducing four. The combined score was again 163/188 (86.7%), between local-only (153) and the earlier all-worker run after retry (174). The two live batches reported 3,519 input and 1,065 output worker tokens. Parent usage was unmeasured.

Replay with the training scorer, the pinned data directory and `--worker bench/receipts/banking-selective-live.json --selected`. The [live receipt](../bench/receipts/banking-selective-live.json) records the selected IDs, answers and usage. To reproduce the uniform-selection comparison, pass the full holdout receipt and `--retry` instead.

### Replicating the delegation budget on six other ticket queues

Before scoring, we took the six previously unused BANKING77 queue names with the lowest SHA-256 hashes. The earlier sampling and exact token-set exclusion rules left 184 tickets. The trained local router correctly classified 178. Substituting the worker's answers on the 46 tickets with the smallest local confidence margins corrected three and introduced zero errors, for 181 correct. Substituting worker answers on a single seeded uniform sample of 46 gave 179 correct. The two policies shared 16 tickets. The same worker answers were used wherever they overlapped.

This was a live comparison on the union of 76 tickets. All 76 IDs returned once. Its usage covers both policies together. One random sample and two net additional correct answers offer limited evidence about which selection rule is better. The local-only score leaves just six errors to recover. This is a separate set of queues in the same public corpus.

Run the training scorer with the pinned data directory and `--new-queues --comparison --worker bench/receipts/banking-new-queues.json` to replay both policies. The [receipt](../bench/receipts/banking-new-queues.json) records the four batches and reported usage.

### Checking Python callers after an API signature change

Given eight synthetic signature changes and two existing calls per change, a gemini-lite worker identified all seven calls that would fail argument binding. It also flagged four of the nine calls Python accepted. For example, after renaming timeout to limit and adding **kw, the old timeout keyword still binds through **kw. Another accepted call passed two positional values after the parameters swapped order. These are real behavioral review questions even though binding succeeds.

When the signatures and concrete arguments are available, run inspect.signature(fn).bind(*args, **kwargs) locally for each call. The [offline scorer](../bench/score-call-binding.py) verifies every call against both original and revised signatures without invoking either body. Use behavioral tests to check where the values go, the effect of a changed default, or what an implementation does with extra keywords. Wrappers, unavailable runtime arguments and callables without inspectable signatures limit this approach.

The [worker receipt](../bench/receipts/python-call-binding.json) retains all inputs and predictions. Replay with `python bench/score-call-binding.py`. One batch used 1,265 input and 191 output worker tokens. This experiment scored argument binding only.

### Transcribing a screenshot with grouped table headers

When a table is available only as an image, ask a vision worker for a record per row and give each field its complete header path. Two eight-row synthetic screenshots repeated Read and Write beneath Before and After. Each screenshot included eight blank cells and three explicit zeros. On both pages gemini-lite reproduced every service name, field and value, including the distinction between null and the printed string 0.0. Its two responses matched all 64 cells exactly.

This result covers one clean layout with different values and blank positions. For consequential quantities, verify the values against the original table. Scans, cropped headers and crowded layouts need separate evaluation. When a structured original is available, read its values directly.

The [first image](../bench/fixtures/grouped-table-1.png), [second image](../bench/fixtures/grouped-table-2.png) and [receipt](../bench/receipts/grouped-tables.json) are packaged. Run the [offline scorer](../bench/score-grouped-tables.py) with `python bench/score-grouped-tables.py` to check the image hashes and replay each cell comparison. The two calls used 2,354 input and 920 output worker tokens in total. Parent savings and performance against local OCR were unmeasured.

### Reading small tilted table screenshots

We halved both dimensions of the two clean table fixtures, rotated them two degrees, blurred them slightly and JPEG-compressed them at quality 35 before saving lossless copies for the worker. With the same transcription prompt, gemini-lite again matched 64/64 cells, including all 48 printed values. The two calls reported 2,354 input and 920 output tokens.

A local Tesseract.js sparse-text pass on the unprocessed pixels matched 64/64 clean cells. On the degraded images it matched 16/64, all blanks, and missed every printed value. The baseline maps recognized word centers to known cell geometry, including the tilt. Blank cells can score correctly when OCR extracts nothing, so report printed values separately. Deskewing or enlarging the image before recognition could improve OCR; this comparison covers one OCR configuration and two synthetic pages.

Replay both recorded methods with `python bench/score-grouped-tables.py --degraded`. The [receipt](../bench/receipts/grouped-tables-degraded.json) records the worker results and OCR cell values for the [first](../bench/fixtures/grouped-table-degraded-1.png) and [second](../bench/fixtures/grouped-table-degraded-2.png) images. To rerun [local OCR](../bench/read-table-ocr.mjs), install tesseract.js@6.0.1 and @tesseract.js-data/eng@1.0.0 together in a temporary directory, then pass that directory to the script with Node. OCR runs locally after installation.

### Enlarging and straightening a small table before OCR

Reusing the same two degraded pages, we kept the OCR engine, sparse-text setting and cell boundaries fixed. We enlarged each dimension threefold with Lanczos resampling, reversed the known two-degree tilt, or applied both steps in that order.

| Local OCR input | Exact printed values out of 48 | Correct blanks out of 16 |
| --- | ---: | ---: |
| Clean reference | 48 | 16 |
| Degraded input | 0 | 16 |
| Enlarged | 26 | 16 |
| Straightened | 0 | 16 |
| Enlarged then straightened | 29 | 16 |

Enlargement recovered 26 printed values. Straightening after enlargement recovered three more in aggregate. Decimal points still disappeared in some outputs, so a populated cell alone is insufficient verification. The previous vision calls read all 48 values on these same degraded images. Both OCR and deskewing had access to the fixture geometry. Other fonts, scan artifacts and unknown skew angles need separate checks.

Run the table scorer with `--prepare-ocr <temp-directory>` to create all six input images with Pillow. Pass the temporary directory as the second argument to the local OCR script, after its dependency directory. The original degraded-page [receipt](../bench/receipts/grouped-tables-degraded.json) now includes all five OCR variants for offline replay.

### Answering release questions when the notes are silent

When a release note mentions a similar feature, can a worker distinguish documented behavior from an unsupported inference? We asked the same eight questions against two synthetic snapshots. Each fact appeared in exactly one snapshot. Both retained nearby facts, such as retention for local traces when the question asked about exported traces.

Gemini Lite returned the exact answer and correct numbered line on all eight supported questions. It returned null for both answer and citation on all eight unsupported questions. A local rule ranking lines by shared words put the correct line first for seven of eight supported questions. That rule always returns a line and cannot establish when the notes are silent.

For bounded release questions, ask for an exact value, a source line and an explicit unknown option. Verify the cited line covers the requested feature and version. These snapshots had only 12 lines, alternating supported questions and literal answer strings. The trial covers extracting a stated fact from the supplied version. It did not measure parent cost or performance on long release histories.

The [receipt](../bench/receipts/release-questions.json) includes both snapshots and raw answers. Run the [offline scorer](../bench/score-release-questions.mjs) with `node bench/score-release-questions.mjs`. The two calls reported 1,876 input and 247 output worker tokens.

### Answering version-specific questions across a longer release history

The eight release questions above were repeated on two 500-line synthetic histories. Each had four current facts, eight conflicting older facts, nearby current entries about similar features, and filler. Facts were shuffled to different depths. Asked to inspect each whole file, both gemini-lite workers exhausted their tool-round budget and returned no answers. The failed attempts reported 51,002 input and 558 output tokens altogether.

Filtering locally to the requested version and shared question words produced 11 candidate lines per history, retaining all eight supporting lines across the pair. Workers reading those excerpts returned all eight supported values correctly and abstained on seven of eight unsupported questions. The incorrect answer took retention for local traces as evidence for exported traces. All eight supported answers cited the correct *excerpt position*, but none supplied the original file line requested by the prompt. The filtered attempts reported 3,885 input and 303 output tokens. Ranking current lines by word overlap alone put the correct line first on six of eight supported questions.

When delegating an excerpt, have the worker cite excerpt positions explicitly. Keep the mapping to original lines in the parent, and verify that each cited line covers the requested version and feature. A search that drops all matching words can omit evidence, so this filter cannot generally prove absence.

The [replay script](../bench/score-release-history.mjs) regenerates both histories from the first release-question fixture and checks the input hashes. Run it with no flags for the whole-file arm, with `--extract` to inspect candidates, or with `--filtered` to score the [recorded answers](../bench/receipts/release-history.json). Source token savings for the parent were unmeasured.

### Resolving citations from filtered excerpts

We repeated the 500-line release-history task with the same two 11-row excerpts. Each worker saw only excerpt row numbers. The parent kept the mapping to the original file lines. All eight supported answers and their mapped source lines were correct, compared with zero correct original-line citations when the earlier prompt exposed both numbering systems. The two mapped trials used 2,064 input and 247 output worker tokens.

Seven of eight unsupported questions again received an unknown answer. For exported trace retention, one worker quoted a valid row that described local traces. A valid citation locates the passage; checking its subject remains essential. This was one run per fixture and prompt. Replay the [receipt](../bench/receipts/release-history.json) with `node bench/score-release-history.mjs --mapped`.

### Finding an iterator API from a behavior description

A developer may know what a stream should do without knowing which library function implements it. We gave gemini-lite ten behavior descriptions and the names and docstrings of the 20 public itertools callables in Python 3.12.14. The worker returned one name per task. Examples included skipping just an opening run of values, removing matching values anywhere, and preserving a short final batch.

The worker chose a passing callable on 10/10 tasks. A local distinct-word overlap search ranked it first on 0/10 and a binary TF-IDF cosine search on 1/10. For each task the scorer supplied fixed arguments to every candidate and bounded output consumption. Exactly one candidate produced the expected result. This verifies function selection for these examples. The worker did not construct the arguments. The questions were hand-written, and itertools may already be familiar to the model. Neither lookup latency nor parent token savings was measured.

Give a worker a bounded inventory and a behavior description when the identifier is unknown. Before using its recommendation, run an example that distinguishes nearby alternatives, such as a matching item after a nonmatching one. The [receipt](../bench/receipts/iterator-selection.json) includes the full inventory and all predictions. Replay the [scorer](../bench/score-iterator-selection.py) with Python 3.12.14. The single batch reported 5,529 input and 174 output worker tokens.

### Finding API functions with names or descriptions alone

We repeated the same ten iterator tasks on the same free route with two changes to the inventory. One worker saw just the 20 public itertools names in shuffled order. The other saw docstrings with each public callable name replaced by an opaque ID, including occurrences inside examples. Both selected a passing callable on all ten tasks. The names-only call reported 809 input and 135 output tokens. The masked-documentation call reported 6,944 input and 220 output tokens.

For these familiar APIs, supplying the full documentation had no observed selection benefit. The masked arm also shows the worker could recover the ID mapping from descriptions. This comparison used one call per arm and a public library that may be in the model's training data. It leaves performance on unfamiliar, version-specific APIs open. Validate the pick in the installed version before integrating it.

Replay the [paired receipt](../bench/receipts/iterator-controls.json) with `python bench/score-iterator-selection.py --controls`. Use `--controls-input` to print the blinded inventory.

### Selecting an unfamiliar operation from version-specific documentation

Two synthetic releases exposed the same eight opaque function names. Every name changed meaning between the releases. Each worker received only its release's documentation and eight plain-language requests, including distinguishing deduplication over an entire stream from collapsing adjacent equal readings. It supplied operation IDs without seeing the test input or expected outputs.

Gemini Lite selected the passing operation for all eight requests in each release. Reusing the first release's eight picks unchanged would fail all eight in the second. The scorer checked that exactly one operation produced each expected result on the fixed test sequence. This supports giving a worker the installed version's contract when names alone are ambiguous. The catalog was small, all contracts were accurate, and the supplied test arguments were already correct. This trial measures selection, without establishing parent savings or correctness over arbitrary inputs.

Replay with `node bench/score-versioned-api.mjs`. The [scorer](../bench/score-versioned-api.mjs) verifies a hash of each blinded inventory before executing the [recorded picks](../bench/receipts/versioned-api.json). The two workers reported 2,278 input and 201 output tokens combined.

### Filtering stale contracts out of migration documentation

Two synthetic migration snapshots contained all eight release-1 contracts and four installed release-2 contracts. The missing current contracts differed between snapshots. Each operation name had changed meaning, so an old entry was poor evidence for the installed version. Both workers received eight requests and could explicitly mark an answer unknown.

| Inputs supplied to gemini-lite | Correct executable choice and citation | Correct unknown answers | Worker input / output tokens |
| --- | ---: | ---: | ---: |
| Both releases | 7/8 | 3/8 | 8,752 / 329 |
| Installed release only | 8/8 | 8/8 | 2,539 / 234 |

Local filtering retained the original row IDs and the same questions. One filtered reply had a stray period before its JSON fence; the scorer reports that format defect separately and scores the fenced payload. These short snapshots used explicit release labels. Real migration notes can describe ranges of applicable versions or inheritance, which need their own rules. Use the installed-version contract when available and verify consequential calls with an executable example.

The [receipt](../bench/receipts/api-migration.json) records raw replies and input hashes. Replay both arms with `node bench/score-versioned-api.mjs --migration`, adding `--filtered` for the second arm.

### Reconstructing parent links across exported traces

In a ten-row synthetic span export, three traces reused span IDs, one child preceded its parent in the file, and two parent spans were missing. The gemini-lite worker returned the right direct parent or unknown for two of five requested child rows and included one unrequested row. One child was reported as its own parent.

For this record format, index each row by (trace ID, span ID), then resolve each child using (trace ID, parent span ID). A missing key means the parent is absent from this export. The local join resolved all three present parents and both missing entries regardless of row order. Use the resulting links when asking a worker a harder question about service behavior.

The [receipt](../bench/receipts/trace-parentage.json) records the fixture, column values in region/trace/span/parent/service order, and the raw worker reply. Run the [scorer](../bench/score-trace-parentage.mjs) to replay the comparison. One call used 758 input and 74 output worker tokens.

### Comparing container restarts across two status snapshots

Two synthetic Kubernetes exports included a replacement pod with the same name and a different UID, a newly added sidecar, reordered containers, and a running service whose previous termination reason was OOMKilled. Asked for the current state, current reason, previous termination reason and restart-count difference, gemini-lite reproduced all five later container rows exactly. It used 8,054 input and 219 output tokens. A local projection and join on pod UID plus container name produced the same answer.

Use the local join for these fields. Mark the restart difference unknown when there is no matching earlier container. Read the current state and last termination separately. A single recorded termination reason cannot explain every intervening restart. This trial covers regular container statuses and increasing or unchanged matched counters; it measures neither root cause nor parent savings. [Kubernetes pod lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)

The [receipt](../bench/receipts/container-restarts.json) includes both snapshots. Run the [offline scorer](../bench/score-container-restarts.mjs) to compare the recorded answer with the local join.

### Reading a single benchmark receipt field

For a known field path, the parent can request just that field from the local MCP server. Four Claude Code Sonnet sessions answered the same batch-status question from either the full receipt or its status field. Full receipt inputs were 12,231 host tokens per turn. Field-only inputs were 2,974 per turn. All four returned the correct status in six output tokens. These totals include cache reads and writes. The harness supplied the MCP response directly, so the test isolates the evidence payload and excludes host tool discovery, retrieval turns and the cost of figuring out which field to request.

The [receipt](../bench/receipts/receipt-host-input.json) includes cache categories, run order and returned answers. The [live benchmark](../bench/measure-receipt-host.mjs) uses four signed-in Claude Code turns.

The follow-up used Claude Code's actual MCP reader. Each of four sessions discovered the reader, opened its assigned URI once, and returned the correct answer. Reading one known field used 13,376 host input tokens per session; the full receipt used 24,931. The [tool-backed receipt](../bench/receipts/receipt-host-mcp.json) records each call. The host was given the URI in both arms. Replay the live benchmark with `--mcp`.

With only the base receipt URI and generic lookup instructions, two Claude Code sessions read the outline before selecting a batch or its status. They used 18,757 and 18,401 host input tokens versus 24,943 in each full-read control. All four answers were correct. Selective lookups took one additional turn and generated more output. The [discovery receipt](../bench/receipts/receipt-host-discovery.json) lists the actual URIs. Replay with `--discover`.

When the user prompt prescribed no lookup strategy, two plain-project sessions read the whole receipt. Two sessions with a project note describing the available formats chose the outline and one batch. All answered correctly. The note arm averaged 19,494 host input tokens versus 24,976, took an extra turn and generated more output. The [neutral-prompt receipt](../bench/receipts/receipt-host-neutral.json) includes the project note and observed tool calls. Replay with `--neutral`.

### Checking normal-text contrast near the threshold

A synthetic screenshot contained 12 opaque foreground and background pairs with identical normal-sized text. On a forced pass/fail judgment at 4.5:1, gemini-lite classified 10/12 correctly from the image, flagging two passing samples. A separate worker given the exact hex colors scored 11/12 and accepted one failing sample. For example, gray text on white passed at #767676 and failed at #777777. The image worker flagged both.

Use a worker to identify text worth inspecting. For an actual contrast decision, compute the ratio from the effective color pair and compare the unrounded value to the applicable threshold. This trial covers one screenshot with opaque, uniform backgrounds and a fixed normal-text threshold. Gradients, transparency, component states and exemptions need separate evaluation. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

The [image](../bench/fixtures/text-contrast.png), [receipt](../bench/receipts/text-contrast.json) and [offline scorer](../bench/score-text-contrast.py) are packaged. The image call reported 1,206 input and 104 output tokens. The color-only call reported 817 input and 126 output tokens.

### Importing CSV records with quoted fields and embedded newlines

On the 12 public fixtures in [CSV Spectrum 2.0.0](https://www.npmjs.com/package/csv-spectrum/v/2.0.0), Python's `csv.DictReader` with `newline=''` and a single gemini-lite batch each matched 11 published JSON references exactly. The cases covered quoted commas, empty strings, embedded quotes, CRLF and LF inside fields, and Unicode. Both preserved the leading zero in a postal code.

Both missed the same published reference. Its expected output for `location_coordinates.csv` uses a single object where the task requests an array and supplies a different phone number from the CSV. Both methods preserved the input number. The worker independently dropped two characters in the coordinate value. The remaining 11 fixtures matched for both methods. This comparison surfaced the reference inconsistency during scoring.

For a known CSV dialect, parse the original bytes locally and keep string values until a schema calls for conversion. A failed reference comparison merits checking the source cell before changing an importer. The worker batch used 1,034 input and 842 output tokens. Host savings and other dialects were unmeasured. [Per-fixture scores](../bench/receipts/csv-spectrum.json)

### Mapping unfamiliar column names during an import

A synthetic order schema had six possible destinations. Four source headers matched after case and separator normalization, six had intended synonyms, and six were ambiguous or unrelated. Both local methods recovered the four direct matches and abstained on the rest (10/16 correct). The second method also checked whether exactly one destination name and description contained every source token.

A gemini-lite worker given a JSON schema and a conservative matching prompt abstained on every header (6/16). Its repeat had a network failure. With numbered headers, destination definitions and an explicit instruction to match synonyms, two fresh calls scored 16/16 and 15/16. The latter assigned “Town” to the delivery city even though the billing city was equally plausible. Presentation and instructions changed together. These hand-authored examples share vocabulary with the destination definitions, and all trials reused the same headers.

Resolve known names locally. For unfamiliar terms, use a worker to propose candidates for review. Before approving a mapping like “Town”, find a source definition or request clarification. Across three completed calls the route reported 2,552 input and 290 output tokens. Usage for the failed request was incomplete. Parent savings and accuracy on independently collected exports remain unmeasured. [Worker receipts](../bench/receipts/schema-headers.json) and [offline scorer](../bench/score-schema-headers.py).

### Applying a published metadata crosswalk

We selected 15 MARC field codes from the Library of Congress mapping to unqualified Dublin Core. A worker received the version, section and codes. A second call on the same route also received a short paraphrase of the applicable rules. Each answer was scored on the entire set of elements for each field, ignoring letter case and element order. [Published mapping, section II](https://www.loc.gov/marc/marc2dc.html)

With codes alone, gemini-lite matched 8/15 fields. With the notes it matched 13/15. Even with notes it assigned Description to 530 despite an explicit exception, and dropped the broad Description match for 534$t. Two selected fields match both a range and a more specific row. If a local policy keeps only the specific Source element for both, the respective scores are 8/15 and 13/15. The published introduction leaves some choices to the implementing institution.

For imports governed by a published crosswalk, apply the versioned rules locally and document precedence for overlapping rows. A worker can explain an unexpected mapping from the matching rules. These two calls measure agreement on selected fields, with no evaluation of whole records, other crosswalks or host savings. Together they used 1,815 input and 407 output tokens. [Field-level predictions and expected mappings](../bench/receipts/marc-crosswalk.json)

### Reviewing which jobs a GitHub Actions matrix creates

A gemini-lite worker expanded four static matrices adapted from GitHub's documented rules. It returned the correct number of jobs in each case, but only three complete matrices matched. It correctly handled an include-only matrix and a partial exclusion followed by an explicit add-back. In the overlapping-include case it invented a version field for two standalone jobs. Across all four cases, 11 of the 13 returned job objects matched exactly. [GitHub's worked examples](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations)

When given the standalone-include rule and asked to correct just that case, the worker fixed the two standalone jobs but removed original fields from the other two. Its follow-up still matched only two of four jobs. When reviewing a CI change, check the complete matrix objects, including previously correct entries. Compare actual run metadata when the matrix depends on runtime inputs. This trial scored static predictions against the documented semantics and did not execute workflows or measure parent-token savings.

The initial batch used 759 input and 280 output tokens. The follow-up used 1,535 input and 122 output tokens. [Matrices, expected jobs and both worker replies](../bench/receipts/actions-matrix.json)

In a fresh call on the difficult matrix, the parent supplied only the two disputed jobs with stable IDs, the original matrix and the standalone-include rule. The worker returned both requested IDs and their correct values. Merging those replacements with the two previously verified jobs produced 4/4 correct. The expected answer was used to select the disputed rows. This tests repair after error localization, and the difference from the full-answer follow-up also includes starting a fresh call. The repair used 740 input and 76 output tokens. The receipt above includes the inputs, response and merged result. Replay all three scores with the [offline matrix scorer](../bench/score-actions-matrix.py) using `python bench/score-actions-matrix.py`.

### Finding evidence in meeting transcripts

For the first three specific questions in the first alphabetically listed QMSum test meeting (Bed003), we divided 1,029 turns into nonoverlapping windows of eight. Local search ranked windows by inverse document frequency of shared query words. A gemini-lite worker saw the top three windows in transcript order and could select one or abstain. The human annotations and the local ranks were withheld. A hit required any overlap with a human-marked turn range. [QMSum dataset](https://github.com/Yale-LILY/QMSum)

Local first choices hit 0/3. The shortlist contained an annotated window for two questions. The worker selected one of those windows for the belief-network question and abstained on the other two questions, including one with an annotated window available. Reranking therefore recovered one of two reachable misses and hit 1/3 overall. It could not recover the passage omitted by retrieval. A window can overlap the annotation without containing enough evidence to answer the question. This trial measures retrieval only.

The three calls reported 4,579 input and 59 output worker tokens in total. No parent savings were measured. The [receipt](../bench/receipts/qmsum-retrieval.json) contains the selected IDs and outcomes. The [replay script](../bench/score-qmsum-retrieval.py) downloads the pinned public transcript and checks the candidate ranks and overlaps with `python bench/score-qmsum-retrieval.py`.

### How often a meeting passage reaches the worker shortlist

We applied the pilot's unchanged lexical ranking to every specific question in the pinned QMSum test directory. All 244 questions from 35 meetings had reference turn ranges. The first eight-turn window overlapped a reference for 120 questions (49.2%). The three-window shortlist contained an overlap for 179 (73.4%). Uniform sampling within each meeting would yield an expected 29.2 first hits and 71.1 shortlist hits in total, accounting for each question's annotated span lengths and sampling windows without replacement.

A perfect reranker could recover at most 59 additional hits while preserving the 120 existing first hits. For 65 questions the worker would need different candidates. An actual reranker can also displace a correct first hit. This full-split measurement used local retrieval only and scores any overlap, even a single turn. Replay with `python bench/score-qmsum-retrieval.py --full-test`. The [per-meeting counts](../bench/receipts/qmsum-test-retrieval.json) identify the exact data revision.

### Checking worker reranking across six other meetings

We excluded the pilot meeting, selected six test filenames by SHA-256 order, then selected one question per meeting by hashing its filename and question index. Selection did not use the annotations. Each gemini-lite call received three local candidates in transcript order. We accepted only an exact candidate start ID and kept the first local result on abstention or invalid output.

Local search found a marked passage first for 3/6 questions. The worker made four valid selections, recovering two misses and preserving two hits. One abstention fell back to a local miss. One malformed reply fell back to a local hit. The combined result was 5/6, with two gains and zero losses. The remaining question had no marked passage among the three candidates. An overlap can cover just one turn, and one query per selected meeting gives a small sample. The six calls used 8,465 input and 121 output worker tokens. [Selection details, candidate IDs and paired results](../bench/receipts/qmsum-six-meetings.json)

### Comparing local passage retrieval before delegation

On the same 244 questions and eight-turn windows, BM25 (k1 = 1.2, b = 0.75) ranked a marked passage first for 126 questions, versus 120 with binary term overlap weighted by inverse document frequency. That net gain of six comprised 21 gains and 15 losses. At three windows the counts were 184 versus 179, comprising 15 gains and 10 losses. Both methods used the same tokens, speaker labels and chronological tie break.

Reciprocal-rank fusion of the two top-three lists (constant 60, earliest window breaks ties) also returned three windows. It reached 185 questions, recovering nine BM25 misses and displacing eight hits. The difference was 0.4 percentage points, with a 95% percentile interval of −3.5 to +4.4 points from 5,000 whole-meeting bootstrap resamples. The one-question gain gives little reason to prefer fusion on a new meeting. The three-window limit fixes passage count, while the text length of selected windows can vary. These local comparisons measure overlap with a marked passage and use no worker calls. [Per-meeting paired counts](../bench/receipts/qmsum-test-retrieval.json)

### Does a retrieved meeting passage support the answer?

We audited both questions where worker reranking recovered an annotated passage in the six-meeting trial. A fresh Claude Code session saw the question, reference answer and two eight-turn passages with turn numbers. We alternated passage order and withheld the retrieval method. Against the reference facts, Claude rated both local first choices as supplying none and both worker choices as partial. We checked the cited turns in the pinned transcripts. This was a model-assisted review of two selected gains, with no estimate of average answer quality.

In TS3011d, turns 229–230 cover the voice-control learning difficulty and the basic controls. Turn 232, immediately beyond the selected window, supplies the remaining point about advanced users. In Bed008, turns 683–685 cover the belief-network computation. The next eight turns add a proposed averaging method but still leave parts of the reference answer unsupported. When a relevant passage ends during an explanation, inspect the continuation and verify each material claim before summarizing the meeting. [Blinded passage judgments and turn IDs](../bench/receipts/qmsum-passage-sufficiency.json)

### How much meeting evidence would the parent read?

Across the six paired questions, reading all three candidates would expose 27,407 bytes of serialized passages. Reading only the first local result would expose 9,795 bytes. Reading the worker's selected passage (or the local fallback) would expose 10,051 bytes. Adding the next eight turns to each worker selection or fallback raised that to 18,509 bytes. All four figures use the same compact UTF-8 JSON representation. They exclude prompts, tool envelopes, worker receipts and model tokenization.

The worker policy used 256 more passage bytes than reading the first local result, while covering marked passages on five questions versus three. Against a parent reading all three, the same policy reduced passage bytes by 17,356. This comparison assumes the shortlist can be generated and handed to the worker without the parent reading it first. For an actual run, stage the candidates in an approved workspace file, pass its path to the worker, then read the selected source turns. These are reconstructed payload sizes and reference overlaps. Host usage and complete-answer quality would require matched sessions. [Per-question byte counts](../bench/receipts/qmsum-evidence-bytes.json) can be reproduced with `python bench/score-qmsum-retrieval.py --evidence-bytes`.

### Answering a meeting question after passage selection

Six fresh, tool-disabled Claude Code sessions answered the two questions where worker reranking had recovered a marked passage. Each question was run once with the first local passage, the previously selected worker passage and all three candidates. Session order was reversed for the second question. The same prompt requested a cited answer from the supplied evidence. Host input, including cached reads and writes, totaled 6,567 tokens with local first, 6,528 with worker selection and 7,897 with all three. The worker choices were replayed. Live delegation, verification turns and worker usage are outside those host counts.

The one-passage worker arm used 1,369 fewer host input tokens than the all-passages arm. The answers differed in substance. For probability computation, the selected passage supported the belief-network formulation. The all-passages answer also explained the proposed voting calculation from turn 694. For remote-control usability, the one-passage answer captured the disagreement about voice recognition and basic controls; the all-passages answer added views on advanced features. Both local-first answers acknowledged missing evidence. These two selected recoveries do not establish equivalent answer quality or net savings for a live delegation. [Six session answers and usage](../bench/receipts/qmsum-host-answers.json) · [Host runner](../bench/measure-qmsum-host.py)

### Resolving formatting settings for a repository path

We tested three EditorConfig properties across eight synthetic paths with overlapping glob rules, a nested configuration and a separate root. The Python core resolved different line endings for `src/main.ts` and `src/deep/main.ts`. The vendor root left all requested settings unspecified for a nested TypeScript file. [EditorConfig specification](https://spec.editorconfig.org/)

Two gemini-lite calls supplied with the configuration through terminal input returned insufficient-evidence messages. A file-backed call returned four of eight paths and zero complete property maps. Its receipt recorded overview tool calls. These results combine input inspection and rule interpretation; they do not isolate either cause. Across all three calls the route reported 10,438 input and 778 output tokens.

For a formatting discrepancy, run the core against the exact file path before asking a worker to explain the relevant rules. A resolved map tells you which settings reached the editor integration. To check the visible result, verify how the editor or formatter applies them. The [fixture](../bench/fixtures/editorconfig-cases.txt), [worker replies](../bench/receipts/editorconfig-paths.json) and [scorer](../bench/score-editorconfig.py) are packaged. Run `python bench/score-editorconfig.py` to compare the replies with the checksum-pinned Python core in a temporary directory.

The HTTP worker now offers only the full read on its first tool round for one plain `.txt` file of up to 9,000 characters and 80 lines, when there are no images or requested edits. Previously it could choose sampled overviews first. Two fresh runs on the same fixture each used one read and matched 7/8 complete maps. Both still wrongly applied CRLF to `src/generated/code.ts`. Each reported 1,002 input and 348 output tokens. This is one fixture on one route. The reference core remains the authority for resolved settings.

### Finding an approved decision in a short Markdown handoff

A 48-line synthetic handoff contained a proposal, the approved decision on line 24 and a later suggestion. Identical Markdown and plain-text copies went to gemini-lite in reversed order across two pairs. Both Markdown calls sampled overviews and incorrectly reported that the subject was absent (5,431 and 7,175 input tokens). Both plain-text calls read the file, identified the condition and owner, and cited line 24 (1,300 input tokens each).

We extended the existing first-round read rule to short Markdown files and repeated the same four calls. All four used a full read and returned the approved decision, owner, condition and source line. Repeated calls on one route and fixture provide a regression example. In normal work a known project or feature name can also be searched locally. [Fixture and all eight worker receipts](../bench/receipts/handoff-read.json) · [Live replay](../bench/measure-handoff-read.mjs)

On an 81-line variant, four live gemini-lite calls used overview, search and read in sequence. The two plain requests used 3,589 input tokens each; adding an explicit verification instruction used 3,613 each. All four returned the correct fields and line 24. Two further calls instructed to search the literal project name first each used one search and 951 input tokens. Their answers matched the same expected fields and line. For an already-delegated task, giving a known search string can avoid a preliminary survey. For a single known-name lookup, a parent can search locally. This one-route comparison measured worker usage only. [Six live receipts](../bench/receipts/handoff-boundary.json) can be replayed with `--boundary` and `--targeted` on the handoff runner.

### Explaining why Git ignores a file

A gemini-lite worker predicted eight of nine Git ignore verdicts correctly from synthetic patterns, paths and tracked status. It incorrectly included `cache/report.csv`: excluding `cache/` prevents Git from descending into it to re-include a child. By contrast, `build/*` leaves the parent traversable, so a subsequent exception for `build/manifest.json` works. The [Git ignore documentation](https://git-scm.com/docs/gitignore) explains this directory rule.

Check each path locally with `git check-ignore -q -- <path>`, then use `git check-ignore -v -- <path>` for the matching rule. A negated pattern can appear in verbose output for an included file. Keep the current index state when investigating tracked files. With verbose records and a numbered excerpt, the worker identified both patterns but cited terminal lines 4 and 7 instead of source lines 3 and 6. With only the two Git records and an explicit request for source coordinates, it cited both lines correctly but still missed the restriction on re-including a child of an excluded parent. Verify both the original coordinates and the explanation.

The three calls used 2,091 input and 274 output worker tokens. Replay the nine Git results with `python bench/score-git-ignore.py`. The [fixture and receipts](../bench/receipts/git-ignore.json) and [reference runner](../bench/score-git-ignore.py) ship with the package.

We repeated the 81-line task with Groq's `openai/gpt-oss-120b` route, with native fallback disabled. Both targeted requests cited the correct decision on line 24 (2,504 and 1,069 worker input tokens). The first plain request also answered correctly (4,879 input tokens). The next two verification requests and the final plain request were unavailable after rate limits. Their receipts contain partial usage. This fixed request order and the missing answers preclude a balanced comparison. The [sanitized Groq receipts](../bench/receipts/handoff-groq.json) retain every request and its attempts. To run the same sequence, use `--route=groq --targeted` followed by `--route=groq --boundary`.

### Checking which pytest cases a CI filter selects

For five combinations of name and marker filters, gemini-lite predicted three complete node-ID sets correctly. The two misses involved a class-level slow marker. The worker omitted the inherited case from a slow-only selection, then included it under a filter excluding slow tests. Pytest 8.4.2 collection reported the exact IDs in both cases. Use the project environment and its actual filters with `pytest --collect-only -q` to establish the selection before investigating why a case is absent. Collection imports project modules; this trial used a disposable synthetic project with external plugins disabled.

The worker reported 946 input and 164 output tokens. The [fixture and receipt](../bench/receipts/pytest-collection.json) and [replay script](../bench/score-pytest-collection.py) cover parametrized IDs, module and class marks, and an empty selection. [Pytest marker documentation](https://docs.pytest.org/en/stable/example/markers.html)

### Checking the contents of an npm release

On a synthetic package with a files allowlist, explicit main and bin entries, and two ignore files, npm 11.17.0 listed seven paths. A gemini-lite worker predicted all seven and added one extra, `dist/.npmignore`. Given npm's actual list, a second call correctly described the observed omission but attributed it to a general exclusion of dotfiles. A control adding `dist/.visible-to-npm` brought the pack list to eight paths, disproving that explanation for this package.

Use `npm pack --dry-run --ignore-scripts --offline --json` to inspect files in the current prepared tree. Packages that generate release files in lifecycle scripts need a separate check of the prepared artifact. Delegate an explanation after obtaining the list, and use a small counterexample to check a proposed general rule. [npm package files documentation](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#files)

The prediction used 8,346 input and 2,026 output worker tokens. The explanation used 714 input and 97 output. [Synthetic fixture and receipts](../bench/receipts/npm-packlist.json) · [Offline replay](../bench/score-npm-packlist.mjs)

### Triaging Maven Surefire retries

A Maven build can report several attempts for a single JUnit test. When reviewing a build after rerunning failed tests, count the final outcome of each testcase once. A test that eventually passed can still include the stack trace from its first attempt.

When a failing test changes from an error to an assertion failure on retry, Surefire retains the initial failure type. A flaky test that later passes can still have several recorded exceptions. Read each testcase's direct child elements and keep the class name with the method name when comparing reports. [Maven Surefire retry report format](https://maven.apache.org/components/surefire/maven-surefire-plugin/examples/rerun-failing-tests.html)

On a six-case synthetic report, Gemini Flash Lite classified all six outcomes and identified both persistent failures, including their original types. It supplied zero of six requested report line numbers. For a short report, parse the XML locally. When delegating a larger collection, pass numbered report excerpts and verify the cited testcase elements before opening tickets. This trial measured classification on one report. It did not measure host token savings. [Fixture and worker results](../bench/receipts/surefire-retries.json)

In a follow-up, two fresh gemini-lite workers received the same question specifying that the opening testsuite was XML line 1. One received raw XML and the other received numbered lines. Both returned all six statuses and all six report lines correctly. The raw input used 829 worker input tokens and the numbered input used 853. Each generated 76 output tokens. Specify whether citations refer to the report or the application source. On this eight-line fixture, adding visible numbers provided no observed accuracy gain.

On a 500-test synthetic report, a worker searching the whole file identified three of the four exceptional outcomes and cited each correctly. It missed the flaky pass. Given four XML-parser-selected lines, a second worker identified all four outcomes but cited excerpt positions 1–4 instead of report lines 81, 266, 320 and 453. A third call received the four XML elements as JSON with an explicit originalXmlLine field. It quoted XML in place of numeric citations and reversed the failure and error labels for two cases.

The whole-file run used 18,442 worker input tokens. The two excerpt runs used 766 and 868. For automated triage, preserve the parser’s case identifiers, outcome types and source locations through to the final report. A worker can explain selected failures when interpretation is needed. These three single runs measure worker usage only. [500-test fixture](../bench/fixtures/surefire-large.xml) · [Inputs, answers and scores](../bench/receipts/surefire-large.json) · [Offline XML replay](../bench/score-surefire.py)

In a fresh Claude Code project, Sonnet 5.5 was explicitly asked to use the installed Minions skill to triage this report. It invoked the skill, used local search and made no worker call. Shell permission denials limited the available parsing methods. Its table correctly identified all four exceptional cases and their XML lines, but the introduction claimed five exceptional cases. The run took 30.8 seconds. This single run tests the host’s observed choice with an explicit skill request. It does not isolate the skill’s effect or establish savings. [Host tool trace, answer and usage](../bench/receipts/surefire-host.json)

### Checking whether a release contains a backport

Two commits can share a commit message while introducing different changes. To check which fix reached a stable branch, compare the patches and inspect the current tree. Run `git cherry -v release topic` to check patch equivalence in history. A minus sign means an equivalent patch appeared on the release branch. To find out whether a later change removed the file, check the release tree with `git ls-tree -r --name-only release`. If the file still exists and its behavior matters, inspect its contents and run the relevant test. [Git cherry documentation](https://git-scm.com/docs/git-cherry)

In a synthetic three-commit trial, the release retained one cherry-pick, omitted a second commit with the same subject, and reverted a third cherry-pick. The history-only worker claimed the omitted patch had landed. Another worker given Git’s patch markers and the actual release tree omitted the second topic commit and misread the minus sign for the reverted patch. Both workers used gemini-lite. Preserve the commit list and Git’s classifications when delegating interpretation of a release. This trial did not measure parent usage. [Worker answers and Git output](../bench/receipts/backport.json) · [Disposable Git replay](../bench/score-backport.py)

### Checking recurring calendar invitations across daylight-saving changes

A weekly 9 a.m. New York meeting moved from 14:00 UTC to 13:00 UTC in the synthetic event. One cancellation removed the March 16 meeting, and a separately added 9:30 a.m. meeting on March 24 fell at 13:30 UTC. A gemini-lite worker returned all four remaining starts in order, identified the excluded occurrence, and correctly explained why the cancellation did not extend the rule’s count. The request used 807 input and 278 output worker tokens. The offline replay checked the answer using python-dateutil and IANA timezone data.

For a batch of invitations, expand recurrence rules and exceptions locally before asking a worker to explain the schedule to a reader. This single-event trial covers one named zone and one weekly rule. It leaves ambiguous local times, rescheduled instances and custom timezone definitions untested. [iCalendar recurrence rules](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.8.5.3) · [Synthetic event and worker answer](../bench/receipts/calendar-recurrence.json) · [Offline replay](../bench/score-calendar-recurrence.py)

### Explaining a drop in the combined build pass rate

In a synthetic release dashboard, Alpha improved from 90% to 95% and Beta from 20% to 30%. The combined pass rate fell from 83% to 43% as Beta’s share of builds grew from 10% to 80%. At the old queue shares, the new pass rates would have yielded 88.5%. That comparison explains how the aggregate moved. To determine why more builds went to Beta, the release team would need routing or workload evidence.

Three gemini-lite calls drafted updates. Given raw counts, the worker computed the rates correctly but described Alpha’s improvement as a decline before correcting itself in the same bullet. Given verified rates and shares, another worker described the trend correctly but left the operational cause unaddressed. With an explicit request to distinguish the arithmetic from the assignment decision, a third worker correctly marked that cause unknown. Its statement that the shift accounted for the change “entirely” needs qualification because the within-queue improvements offset part of the decrease. Compute rates locally, give the worker the intended audience, and check both the wording and any causal claim before sharing its explanation. These single runs measure answer quality on one dataset. [Inputs, answers and worker usage](../bench/receipts/build-pass-mix.json)

### Reviewing text alternatives for a reused icon

The same checkmark appeared in a synthetic icon-only approval button, a visibly labelled button, a status cell, and beside visible status text. A fifth case supplied only the asset name. The appropriate alternatives were an action label, an empty string, a status description, an empty string, and a request for usage context respectively. The embedding control and neighbouring text determine which information the image contributes. [W3C WAI alt decision tree](https://www.w3.org/WAI/tutorials/images/decision-tree/)

On the initial six-line capture, Gemini Flash Lite reported insufficient evidence and Groq returned unknown for every case. Both receipts recorded a file read. With an explicit instruction to read through the final case, a fresh Gemini worker returned all five expected answers. It made six read calls and used 4,340 input and 185 output tokens. For a repository-wide review, supply each embedding site with its visible label and intended action, then check the suggestions in the rendered interface. This trial tested recommendations from markup and stated intent. Screen-reader output and parent savings remain unmeasured. [Cases, worker replies and usage](../bench/receipts/contextual-alt.json)

A later request trace showed why one worker asked for more evidence. Gemini received all six lines and then requested an unprovided file named meanings.txt. In a fresh run, replacing “Use only the supplied meanings” with a sentence identifying the HTML and parenthetical notes as evidence yielded all five expected values in two requests (729 input and 65 output tokens). A separate experimental reminder in the runtime returned no answer and was removed. These individual runs establish what happened on this fixture only.

### Explaining why pip skipped a release

A synthetic index offered four wheels with different Python requirements, release stages and yank status. Gemini Flash Lite predicted four of five pip selections correctly. It correctly distinguished Python 3.12 from 3.13 and handled an explicit prerelease flag. It incorrectly claimed the yanked 1.9 release could never be selected. With an exact pin, pip 26.2.2 selected 1.9 and warned about the yank. With the wildcard pin in the same environment it selected 1.8. The worker used 804 input and 189 output tokens.

For a dependency review, reproduce the selection with the intended interpreter, index and flags. Give the worker the selected version, warning and constraints to explain. The replay uses a temporary file index, synthetic wheels and dry runs. Real dependencies with build steps or platform-specific wheels introduce additional choices. [Python packaging guidance on yanked files](https://packaging.python.org/en/latest/specifications/file-yanking/) · [Worker predictions and observed selections](../bench/receipts/pip-selection.json) · [Offline replay](../bench/score-pip-selection.py)

In a support-answer trial, two workers received the selected versions and pip’s yank reason. Each correctly left the affected filenames unknown. Although the task described dry runs, Gemini said version 1.9 had installed and Groq attributed the lack of installation to the yank. A fresh Gemini call with the execution mode and zero installations stated inside the capture correctly attributed the outcome to the dry run. Include the command mode alongside a resolver report when asking a worker what changed on disk. The receipt preserves all three answers and the replay checks the selected releases, yank flags and warning text.

### Screening a Python environment before an interpreter migration

An offline survey checked the declared Python constraints for all 33 distinct installed package name/version pairs in one bundled environment. Five explicitly excluded Python 3.10.0 and three omitted the field. At each of 3.11.0, 3.12.0, 3.13.0 and 3.14.0, 30 admitted the target and the same three lacked a declaration. These are metadata checks on the sampled releases. A migration still needs artifact availability, dependency resolution and runtime testing on the target platform.

A Gemini Flash Lite worker received a separate synthetic 47-package table with the same pattern. It identified all four tied targets and correctly said the evidence proved zero successful installations. Its phrase “4 missing packages” was imprecise: four packages lacked a metadata field. Keep those packages in the migration inventory. Only the synthetic table went to the worker. The survey script requires Python and packaging and prints counts for the environment where it runs. [Survey and worker response](../bench/receipts/python-metadata-survey.json) · [Local survey](../bench/survey-python-metadata.py)

### Checking Unicode collisions before importing identifiers

Two identifier strings can become equal after normalization. For example, NFC maps the Kelvin sign to the ordinary letter K. NFKC also maps a nonbreaking space to an ordinary space. Run the intended normalization on the original strings, retain record IDs and report the groups it would merge. A matching normalized key alone cannot establish that two business records represent the same entity. [Unicode normalization specification](https://www.unicode.org/reports/tr15/)

In eight synthetic pairs, Gemini Flash Lite returned numbered keys instead of the supplied A–H IDs. Strict ID scoring therefore matched zero of eight. Interpreted in the original order, six labels were correct. It missed the Kelvin and nonbreaking-space cases and correctly cautioned against automatic record merges. The worker used 832 input and 202 output tokens. An offline scan of all 1,112,064 Unicode scalar values using Python’s Unicode 15.0.0 database found that NFC changed 1,120 single-scalar inputs and NFKC changed 4,928. These counts describe individual code points, not a collision rate in any dataset. [Cases and answer](../bench/receipts/unicode-identifiers.json) · [Offline replay and survey](../bench/score-unicode-identifiers.py)

In a follow-up, the parent computed the two equality flags and assigned eight nonsequential record IDs. Two fresh Gemini workers each selected the four compatibility-only IDs in the correct order. One received a tab-separated table (708 input tokens), the other a JSON array (778). Each used 55 output tokens. Both wrapped the requested array in a Markdown fence, so a strict JSON decoder rejected the raw responses. The offline replay checks both the original response format and the IDs after removing a single enclosing fence. A local filter produced the same ID list without a model call. This comparison tests whether IDs survive the handoff when another step genuinely needs worker interpretation.

### Parsing worker replies that request JSON only

Nine stored answers from different benchmark topics had an explicit JSON-only request next to the answer. One parsed directly as the requested array or object. Seven parsed after removing one enclosing Markdown JSON fence. One returned prose about insufficient evidence. This retrospective sample excludes the Unicode identifier trial that motivated the check. The counts describe these saved answers and do not estimate a provider-wide rate.

A parent that accepts fenced JSON can recover a single enclosing block, then validate the complete value, expected fields and record IDs. A prose refusal needs its own handling. Parsing a valid structure establishes nothing about the correctness of its contents. The [offline replay](../bench/score-json-envelopes.mjs) lists all nine source receipts and classifies their stored answers without calling a model.

### Checking a pooled latency target from service dashboards

Two services each reported 100 requests. Their nearest-rank p95s were 10 ms and 100 ms. Could the combined p95 meet a 60 ms target? Both free workers correctly answered that the summaries were insufficient. Neither supplied the requested pair of valid counterexamples. Groq’s examples changed the second service’s p95 to 50 and 80 ms. Gemini changed sample counts or placed the 95th request at the wrong latency.

An offline replay holds Alpha at 100 requests of 10 ms. With 94 Beta requests at 10 ms and six at 100 ms, the pooled 190th request took 10 ms. With all 100 Beta requests at 100 ms, it took 100 ms. Both service summaries stayed identical. For this threshold question, count requests at or below 60 ms across both services and check whether the count reaches 190. Preserve the measurement window and use compatible histogram buckets when working from metrics. Give workers the verified counts when drafting an incident update. [Prometheus histogram guidance](https://prometheus.io/docs/practices/histograms/) · [Inputs and worker answers](../bench/receipts/pooled-latency.json) · [Offline replay](../bench/score-pooled-latency.mjs)

A follow-up compared five 200-request windows using cumulative histogram buckets. With a 60 ms bucket, exactly 190 qualifying requests passed and 189 failed. Without that bucket, one window allowed 183–195 qualifying requests and remained undecidable. Two others were decisive from the adjacent buckets alone: at least 192 qualified in one, and at most 188 in the other. The replay constructs request traces at both extremes and checks every bound.

Given raw service counts, Gemini Flash Lite eventually reported all five outcomes correctly, but its opening list marked all five as passing. It used 816 input and 1,196 output tokens. Given the locally computed bounds, a fresh worker reported all five outcomes and bounds consistently in 747 input and 322 output tokens. For an incident summary, compute the bounds locally and verify every stated outcome against the threshold. This was one call per input format and did not measure parent usage.

### Reviewing a migration guide against the current CLI reference

A search for the removed flag in a synthetic eight-row migration guide matched four draft rows. Three were valid explanations of old or rejected syntax. The fourth was a current command that needed an edit. Search also missed a JSON example relying on a filename extension and a prose claim about format inference. Before delegating a documentation audit, identify the applicable version and keep the reference next to the examples. Review the proposed replacement as well as the cited row.

Gemini Flash Lite identified all three problematic IDs on the first capture and corrected both commands, but repeated the erroneous prose with a caveat. Groq returned HTTP 400 on its pinned route. After the reference explicitly ruled out extension-based inference, another Gemini call reported insufficient evidence on the terminal input. Given that same text as a source file, a fresh Gemini call correctly fixed the flag and prose but missed the command that needed an explicit JSON format. This small trial supports using a worker to propose edits for review. It does not establish exhaustive coverage or savings. [Synthetic reference and draft](../bench/fixtures/loom-migration.txt) · [Worker replies and usage](../bench/receipts/migration-guide-review.json)

### Resolving configuration precedence from a written policy

Claude Code proposed testing whether a worker could trace effective settings across configuration layers. In a synthetic five-layer fixture, Gemini Flash Lite correctly returned nine settings with their values, winning layers and source lines. It handled null fallthrough and explicit zero, false and empty-string values. It omitted the tenth setting, whose file-layer assignment the policy explicitly ignored. A local key-set comparison detected the omission. Asked for that setting alone, the same worker correctly identified the default value and line.

The initial call used 808 input and 151 output worker tokens. The follow-up used 1,276 input and 45 output tokens, so a shorter reply still carried a context cost. Where the application provides an effective-config command, use its output. When only a prose policy exists, supply the ordered layers and compare every returned key against the expected inventory before accepting the explanation. This trial used invented labels and measured no parent savings. [Fixture and worker replies](../bench/receipts/config-precedence.json) · [Offline replay](../bench/score-config-precedence.mjs)

### Checking subtitle timing and editorial duration rules

A seven-cue WebVTT subtitles fixture combined timing constraints with an editorial minimum of 750 ms for positive-duration cues. Gemini Flash Lite identified all three violations: a 749 ms caption, a cue that started 50 ms before the preceding cue’s start, and a zero-duration cue. It also flagged a valid overlap as a start-order violation, even though the timestamps it cited increased from 0 to 1,500 ms. The 750 ms boundary case correctly passed. The worker used 981 input and 246 output tokens.

Check timestamps locally in file order, retain the cue IDs, and distinguish the track format from project-specific duration rules. An editor can then review the flagged dialogue in its surrounding scene. This fixture tested timing only. Dialogue quality and audio synchronization require other evidence. [WebVTT specification](https://www.w3.org/TR/webvtt1/) · [Fixture and worker answer](../bench/receipts/subtitle-timing.json) · [Offline replay](../bench/score-subtitle-timing.mjs)

### Reviewing caption edits for changes in meaning

For subtitle revisions, an editor may need to distinguish a paraphrase from a change in what the speaker said. A literal text comparison flagged all eight aligned captions in a synthetic transcript. Four differences changed the meaning or the speaker: fifteen became fifty, the speaker changed from Jo to Bo, a lamp turning off became a lamp turning on, and a possibility became a certainty. Four other edits preserved the meaning, including “half past ten” becoming “10:30.”

Given the approved text and proposed caption side by side, both Gemini Flash Lite and Groq returned exactly the four intended cue IDs in order. Gemini used 828 input and 47 output tokens. Groq used 3,277 input and 604 output tokens. For caption revisions, align cue IDs and filter unchanged text locally, then ask the worker to flag semantic changes for an editor. Each route saw the same eight authored examples once. This measured agreement with those labels, without audio, independent human ratings or a host-token baseline. [Fixture and worker answers](../bench/receipts/subtitle-meaning.json) · [Offline scoring](../bench/score-subtitle-meaning.mjs)

Claude Code independently wrote and labelled a second set of 16 captions. The workers received the same review question and the two texts for each cue, with labels withheld. Gemini flagged all eight intended changes and two of the eight intended paraphrases. It treated “the new vendor is cheaper than the old one” and the equivalent reversed comparison as different. It also flagged “not all of the tests passed” versus “some of the tests failed”; that label assumes the tests had binary outcomes. The first eight-cue result therefore overstated precision on this second authored sample. Groq returned HTTP 400 without a final answer, so its holdout accuracy is unknown. Gemini used 1,130 input and 83 output tokens; Groq reported partial usage. The receipt and offline scorer include both attempts.

A paired Claude Code pilot on those same 16 cues favored direct review. In two fresh Sonnet 5.5 sessions with Minions installed, the direct reviewer used 60,262 host tokens in 4.4 seconds. The reviewer instructed to delegate to Gemini Flash Lite also read the file and used 95,015 host tokens in 12.0 seconds. Both final ID lists matched all 16 labels, and both replies included extra prose despite the JSON-only request. Host totals include cache reads and writes. Claude's list-price estimates were $0.0589 and $0.0707 respectively. For a short aligned caption sheet that the parent will verify in full, read it directly. This was one direct-first pair on synthetic text. Larger batches and audio review remain untested. [Paired prompts, replies and usage](../bench/receipts/subtitle-meaning.json)

### Counting release contributors with Git mailmap

Eight synthetic author records included an uppercase alias and three names using the same mailbox. Two names mapped to individual addresses. The third retained the shared address. Gemini Flash Lite returned all five canonical email counts in one trial, using 809 input and 85 output tokens. Running `git check-mailmap --stdin` and grouping its output reproduced every count locally. For release attribution, apply the repository mailmap before aggregating. The result counts mapped addresses. Linking two unmapped addresses to one person requires additional evidence. [Git mailmap rules](https://git-scm.com/docs/gitmailmap) · [Fixture and worker answer](../bench/receipts/git-mailmap.json) · [Replay against Git](../bench/score-git-mailmap.mjs)

### Finding visually confusable catalog IDs

Two user IDs can look alike even when their Unicode strings remain different after normalization. To screen a catalog, compute an ICU confusable skeleton for each ID and group equal skeletons for review. Keep the original IDs and record the ICU version because its mappings can change between releases. A match flags a pair for human inspection before any merge. [ICU skeleton comparison](https://unicode-org.github.io/icu-docs/apidoc/released/icu4c/uspoof_8h.html)

Windows ICU 72.1.0.4 flagged six of ten synthetic catalog pairs. NFC equality found two of those six. Asked to predict the ICU matches from the raw IDs, Gemini Flash Lite identified one and added no false positives (714 input and 30 output tokens). It missed the Latin/Cyrillic letter pair, zero versus capital O, and a case where one letter matched a two-letter sequence. Run the local comparison for screening. The pilot measured agreement with ICU on these examples; human judgments and parent-token usage were unmeasured. [Fixture and worker reply](../bench/receipts/icu-lookalikes.json) · [Windows ICU replay](../bench/score-icu-lookalikes.py)

### Screening sentence edits for changed meaning on PAWS-Wiki

Two Gemini Flash Lite workers reviewed 24 consecutive test pairs from the human-labeled PAWS-Wiki final split in batches of twelve. Each received the text and row IDs with labels withheld. Their combined predictions matched 21/24 labels. They accepted two changed pairs as equivalent and flagged one genuine paraphrase as changed. A local rule that predicted equivalence when both sentences contained the same sorted lowercased words, including repetitions, matched 12/24. Each class accounted for half the sample. [PAWS dataset by Zhang, Baldridge and He](https://github.com/google-research-datasets/paws)

For an editor prioritizing possible changes, the worker caught ten of twelve changes and flagged eleven pairs for review. Two changes remained among the thirteen it accepted. Across both calls the worker used 2,712 input and 314 output tokens. These public Wikipedia pairs test word order and meaning. The contiguous sample, possible model exposure to the benchmark and absence of a matched host run limit conclusions about production editing or savings. Recompute the scores offline or pass `--verify-source` to check the saved labels and baseline against the public mirror. [IDs, labels and worker replies](../bench/receipts/paws-meaning.json) · [Scoring and source check](../bench/score-paws-meaning.mjs)

A replication used the same prompt and model on eight additional 12-pair batches, starting at offset 319 and spaced 1,000 rows apart. Gemini matched 80/96 labels. It caught 39 of 49 meaning changes and flagged six of 47 paraphrases. Reviewing only its 45 flags would leave ten changes among the 51 accepted pairs. The word-multiset rule matched 46/96, and always predicting a change matched 49/96. The eight calls used 10,931 input and 1,260 output tokens. This systematic sample broadens coverage within the same public dataset. It provides no independent measure of caption quality or time saved by editors. Replay with `--replication --verify-source`. [Replication IDs, labels and replies](../bench/receipts/paws-meaning-replication.json)

### Giving accepted sentence edits a second review

We sent the 51 pairs Gemini accepted in the PAWS replication to fresh workers on the same gemini-lite route, reversing the sentences and regrouping the pairs. Workers saw neither the first decision nor the label. Flagging a pair whenever either pass detected a change recovered four of the ten previously missed changes and added six false alarms. Across the original 96 pairs, the review queue grew from 45 to 55 and contained 43 of the 49 changes, up from 39. Overall agreement fell from 80/96 to 78/96. A second pass may suit an editor willing to inspect ten more pairs to find four additional changes. Six changes still went unflagged.

One 12-pair batch returned positional numbers instead of source IDs. The scorer rejected that batch. A fresh retry listing the expected IDs produced a valid mapping. The second pass used 7,710 input and 814 output tokens including the invalid call and retry. The trial combines order reversal, regrouping, and another model draw; it cannot attribute the result to reversal alone. Human review time remains unmeasured. [Second-pass answers and retry](../bench/receipts/paws-second-review.json) · [Replay against the first pass](../bench/score-paws-second-review.mjs)

### Finding documentation pull requests for a release digest

For 37 merged scikit-learn pull requests, a local rule that selected titles beginning with the word DOC agreed with the observed Documentation label on 36. Gemini Flash Lite made exactly the same predictions in two batches. Both found 12 of the 13 labeled pull requests, with zero extra flags. Both missed a maintenance-prefixed change that added members to the contributor experience team. The skill batch validator accepted all 37 source IDs. The calls used 2,078 input and 496 output tokens. [Missed pull request](https://github.com/scikit-learn/scikit-learn/pull/34931)

For a retrospective digest, query the repository labels directly when available. When only these titles were supplied, delegation added no classification accuracy over the prefix rule. The sample excludes recurring lock-file updates and reflects one snapshot of one project. Labels can change, and the task measured agreement with that snapshot, without independent editorial ratings or parent-token measurement. [Frozen titles, labels and answers](../bench/receipts/pr-documentation-label.json) · [Replay with the shipped validator](../bench/score-pr-documentation.mjs)

### Checking whether documentation title conventions transfer across projects

A snapshot covered 300 merged PRs from five projects after excluding recurring lock-file updates. The DOC title-prefix rule found all six documentation-labeled PRs in scikit-learn, four of five in pandas, seven of ten in NumPy, five of nine in Matplotlib and thirteen of twenty in SciPy. It flagged six additional PRs across those projects. Each project used its own documentation label names.

SciPy had the most missed labels, so we sent its 64 titles to Gemini Flash Lite in four batches with labels withheld. The worker matched 61/64 labels versus 57/64 for the prefix rule. It found seventeen of twenty documentation PRs and added no false alarms. The three misses were implementation or release titles. The four calls used 4,132 input and 884 output tokens. Selecting SciPy after inspecting the prefix results limits generalization. Worker performance on the other projects and parent-token savings were unmeasured. [Snapshot and worker replies](../bench/receipts/pr-documentation-cross-project.json) · [Replay with --cross-project](../bench/score-pr-documentation.mjs)

Claude Code then supplied a generic title rule in a fresh tool-free session without receiving the sampled titles or labels. Its fixed expression matches common documentation terms anywhere in a title. Across the 300 PRs, it found 46/50 labeled PRs with eleven false positives, versus 35/50 with six false positives for the prefix. On SciPy it made exactly the same 64 decisions as Gemini, including the same three misses. On scikit-learn it introduced three false positives. Use a local title rule suited to the repository when labels are unavailable. These results establish no advantage for a worker over the broader rule on SciPy. The replay includes the exact expression.

The two local rules disagreed on 16 of the 300 PRs. A single Gemini Flash Lite call received only those titles and repository names, with labels withheld. Keeping the local decisions for the other 284 gave 286/300 correct versus 285/300 for the broader rule alone. Both found 46 of the 50 documentation PRs. Delegation removed one false positive, leaving ten. The extra call used 1,174 input and 314 output tokens. On this snapshot, disagreement filtering reduced the worker input to 16 titles, but yielded little improvement over local classification. This is a retrospective test on the same snapshot; it does not measure parent tokens or editor time.

### Checking summaries for unsupported claims

Two free workers compared six drafts each with their source article using the human-annotated RAGTruth test split. One article covered national parks and the other an entertainment performance. Each worker saw the source and drafts without labels. A draft counted as flagged by annotators if any span was marked. Gemini Flash Lite caught two of the four annotated drafts and flagged one of the eight unmarked drafts. Overall agreement was 9/12, versus 8/12 for accepting every draft. The two calls used 2,579 input and 182 output tokens.

Treat the flags as a review queue. Two annotated drafts remained among the nine the workers accepted. The two articles were chosen for brevity and subject matter; their twelve drafts share sources and cannot establish a general error rate. This pilot scored draft-level decisions. It did not verify exact offending spans or measure host savings. To check the frozen labels, pass the pinned dataset's response.jsonl to the replay. [RAGTruth dataset and annotation schema](https://github.com/ParticleMedia/RAGTruth/tree/c103204b9ce28d6bbad859304bf30de72b8ed8fe) · [Worker receipts](../bench/receipts/ragtruth-summary.json) · [Replay](../bench/score-ragtruth-summary.mjs)

### Screening summaries for numbers absent from the source

Across the entire pinned RAGTruth summary test split (900 drafts from 150 articles), 204 drafts had a human-marked span. A local rule queued each draft containing a digit-written number absent from its article, ignoring thousands separators. Among the 229 queued drafts, 66 had an annotation (28.8%, compared with 22.7% over all drafts). The remaining 163 had no annotation. The rule missed 138 of the 204 annotated drafts.

Only 25 of the 66 flagged and annotated drafts had a novel numeric token within an annotated span. This token overlap can guide a reviewer to a passage. A number can be legitimately reformatted or derived, and a draft can assign a number already in the article to the wrong subject. Use this rule to suggest numeric passages to inspect. It cannot clear the remaining drafts for publication. The Gemini pilot above covered two articles; its scores cannot be compared directly with this full-split result.

Download source_info.jsonl and response.jsonl from the pinned dataset directory and pass their containing directory to the survey. It checks both SHA-256 digests before scoring. [Pinned dataset](https://github.com/ParticleMedia/RAGTruth/tree/c103204b9ce28d6bbad859304bf30de72b8ed8fe/dataset) · [Offline survey](../bench/survey-ragtruth-numbers.mjs)

### Locating unsupported words inside a summary

Fresh Gemini Flash Lite workers reviewed the same twelve RAGTruth drafts and returned one exact draft quote per suspected error, or null. All three returned quotes occurred exactly once in their respective drafts. Two overlapped a human-marked span, neither reproduced the exact marked boundaries, and one came from an unmarked draft. Two of the four annotated drafts received null. Both detected drafts were also caught in the earlier binary trial, although the extra flag moved to a different draft.

An editor can jump directly to a verified quote and inspect the article for support. Its presence proves only that the draft contains those words. The two calls used 2,679 input and 191 output tokens. The replay checks the pinned response file, source IDs, and annotated text against the original character offsets. Give it the path to response.jsonl. [Worker quotes](../bench/receipts/ragtruth-quotes.json) · [Character-span replay](../bench/score-ragtruth-quotes.py)

On the twelve drafts reviewed by both methods, the numeric rule flagged all four annotated drafts and none of the eight unmarked drafts. The binary worker added one false alarm and found no additional annotated drafts. The perfect numeric result on these two articles contrasts with 66/204 annotated drafts detected on the full split. Append `--matched` to the numeric survey to see the IDs in each queue.

A fresh Claude Code Sonnet 5.5 pair reviewed the six national-park drafts. Direct review scored 4/6 (one missed marked draft and one extra flag) in 6.7 seconds with 60,569 host tokens. The parent using a verified Gemini Flash Lite worker scored 5/6 (both marked drafts found, one extra flag) in 16.1 seconds with 158,828 host tokens. Host totals include cache reads and writes. CLI list-price estimates were $0.0104 and $0.0336. The delegated workflow included tool discovery and two shell calls. An initial setup attempt had no enabled Gemini route and the parent answered directly; both initial runs are retained in the receipt and excluded from the connected comparison. One pair with different cache states establishes neither equal-quality savings nor a repeatable accuracy gain. [Host prompts, tool names and usage](../bench/receipts/ragtruth-host-pair.json)

With the same two inputs and binary prompt, the pinned NVIDIA Nemotron route caught three of four annotated drafts, raised one false alarm and scored 10/12. Gemini Flash Lite had scored 9/12. The two models agreed on eleven drafts. NVIDIA used 2,790 input and 2,974 output tokens across the two completed reads. Separate pins to OpenCode DeepSeek and OpenCode Nemotron returned free-usage limits or local cooldowns. Groq also produced no completed answer (rate limiting and a rejected request). Their available attempt usage is retained in the binary receipt. Treat these as observations from one run per route and source; only completed answers have accuracy scores.

### Reading values and differences from chart images

Gemini Flash Lite answered six human-authored ChartQA test questions about three public charts. Five answers exactly matched the dataset strings. For the sixth, it returned 6% where the answer was 6. The two green bars showed 29% and 23%, a difference of six percentage points. Ask for the unit explicitly when chart answers feed into reports. The scorer preserves the distinction. It uses strict answer strings, without a numeric tolerance. [ChartQA dataset mirror](https://huggingface.co/datasets/HuggingFaceM4/ChartQA)

The worker saw only each chart image and its two questions. Three calls used 3,603 input and 84 output tokens. The initial staging attempt used an internal directory and failed locally before provider inference. The successful trial used public benchmark fixture paths. The receipt records the dataset rows, image hashes, answers and usage. The six rows cover only three images, and no parent-token baseline was measured. [Frozen receipt](../bench/receipts/chartqa-pilot.json) · [Offline scorer](../bench/score-chartqa.mjs)

A second trial requested the bar labels, displayed numbers and chart unit, leaving arithmetic to the host. The three fresh Gemini calls reproduced all 21 label/value pairs and all three units on visual inspection. Local counts, comparisons and subtraction then matched the six reference answers. The gap between 29% and 23% was six percentage points. The transcription calls used 3,633 input and 238 output tokens versus 3,603 and 84 for direct answers. The receipt preserves the raw replies and visually verified values. These are the same three images, and the local calculations were written for the six known questions. This demonstrates a reproducible workflow on those images; general chart accuracy and parent savings remain unmeasured.

The authors also publish per-chart CSVs. A filename join at a pinned revision found a CSV for every one of the 1,250 human test questions (625 distinct charts). The six pilot questions matched the original question text, labels and chart IDs. The three CSVs reproduced all 21 visually checked operands. This verifies filenames across the split and table contents for the pilot only. For the green-bar question, the CSV names the series and the chart legend supplies the color mapping. Where a source table is available, read it locally for values and consult the image for visual encodings the table omits. Run `python bench/survey-chartqa-tables.py` with network access to repeat the coverage and operand checks. [Author-provided tables](https://github.com/vis-nlp/ChartQA/tree/044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test/tables)

Color words from a fixed 13-term vocabulary occurred in 204/1,250 questions across 170 charts. This is a wording count. Two further examples illustrate why a matching CSV filename does not establish completeness. Gemini Flash Lite mapped all three requested color/series associations correctly. In chart 1366 the China/More CSV cell was NaN, while the image clearly printed 17. A targeted image read returned 17; the three green values (17, 19, 29) average to 21.7 rounded to one decimal, while the dataset label is 21.6. For chart 1392, interpreting the question as the ratio of the green and blue series minima gives 58/24 = 2.4167; the supplied label is 1.216666667. Preserve the question interpretation, operands and source disagreement when reporting either result. The three image calls used 3,523 input and 41 output tokens. [Legend and cell reads](../bench/receipts/chartqa-legends.json)

A systematic sample took every tenth CSV in the sorted list of 625 human-test chart filenames. Eight of the 63 sampled tables contained explicit missing markers. All 46 markers were NaN, across 831 expected cells after the first column. Every row had the width declared by its header. These counts cover markers and widths; a table without either issue can still contain an inaccurate value.

For the first affected table in filename order, the Georgia series begins after 1991. Its 1991 CSV cell was NaN and visual inspection found no point or printed value for that year. Asked for an exact printed value or null, Gemini Flash Lite returned null (1,189 input tokens, one output token). Preserve an absent observation when the image provides no value. Run the table survey with `--sample-cells` to replay the sampling rule and inspect its findings. [Source chart](https://github.com/vis-nlp/ChartQA/blob/044eabfc306abfe9340c5741f0093aefc5973d06/ChartQA%20Dataset/test/png/04960398003706.png)

The full survey covered all 625 human-test tables. Across 7,959 expected cells after the first column, 71 tables contained 290 explicit missing-value markers, all NaN. Every row matched its header width. These checks cannot detect omitted rows or columns, or establish which missing cells have a value visible in the image. Run `python bench/survey-chartqa-tables.py --all-cells` to reproduce the counts.

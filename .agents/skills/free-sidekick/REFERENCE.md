# free-sidekick reference

Read this only when you need a detail the short skill does not cover.

## Finding measured use cases

Read `sidekick://benchmarks/search/dataset%20card` to find benchmark titles containing those words, or browse ten topics at a time with `sidekick://benchmarks/page/1` and follow `next`. The full index is available at `sidekick://benchmarks`. When the words can occur separately in the section body, use `sidekick://benchmarks/related/Astropy%20journal%20DOI`. It returns the total and up to ten topics, favoring titles that match more query words. For additional matches start at `sidekick://benchmarks/related-page/1/worker%20cache%20tokens` and follow the returned `next` URI. For an exact package name, diagnostic or phrase inside the text, use `sidekick://benchmarks/find/p-map` or `sidekick://benchmarks/find/TS7016`. For a broad phrase, start with `sidekick://benchmarks/find-page/1/worker`. It returns the total, up to ten matching topics in document order and a `next` URI when more are available. The lookup ignores case and preserves punctuation. Percent-encode the query as one URI segment. Open the returned topic URI for its method and limits. Read a linked replay URI to inspect the exact packaged script as text. Append `/outline` to its receipt URI to see the byte size and available fields. Use `/outline/%2Fruns` for the length of a nested runs array without loading its records. Append `/value/%2Fexpected%2FB%2F0` to read just the first element of `expected.B` when that field exists. For a known row field, append `/records/0/%2Fruns/arm/%22direct%22` to find indices of runs whose arm is the string "direct". Follow `nextStart` in place of 0 for more matches, then use the value URI for each needed field. Open the base URI for the full receipt.

For literature screening, group repeated DOI values locally. For distinct DOIs with matching titles, check the update-to field as well as relation. Record a correction notice and its target separately, preserving direction and source. If neither record declares a link, leave their publication relationship open. For a batch of explicit notice and target identifiers, look up both directions locally. When a worker reviews ambiguous evidence, require one keyed decision per pair and verify each label against the evidence after validating the IDs.

For a failed tool call, inspect the full attempt receipt (`compact: false`). `toolFailureCounts` gives counts by category for each attempt with tool failures, and `lastToolFailure` identifies the latest category. For example, `invalid_search_limit` means the worker requested a limit outside the supported integer range of 1–30. Older receipts may carry only a total or the latest category. Check the final attempt outcome because a worker can correct a failed read on its next call.

## Reviewing research papers

For a research question spanning multiple passages, ask the worker to cite the evidence for each part. If a shortlist leaves a claim unsupported, widen the search or give the worker the full relevant sections. Check that the selected passages jointly support the answer. If a caption identifies a figure or table but omits the requested value, supply the actual page or image to a vision worker and check its cited row, column or axis. Carry the paper ID and passage IDs when reusing a research answer across tasks. Identical questions can have different answers in different papers. When adjacent excerpts overlap or two questions use the same paper, send each shared passage once with its paper and source coordinates. When a request is close to the worker's limit, count the rendered question, passage IDs and text with the model's tokenizer if available before dropping passages. Bytes divided by four is a rough estimate. Allow room for instructions, tools, history and each answer. List the allowed IDs for each question and ask for separate citations or an explicit insufficient-evidence answer. Verify each answer against its own list. For an abstention, state the missing fact and the scope searched. Cite any factual explanation; list inspected passage IDs separately when the caller needs a coverage record. [Paper-review benchmarks](sidekick://benchmarks/topics/finding-supporting-paragraphs-across-a-research-paper)

## Pooling multiple tests across research batches

When a study specifies Benjamini-Hochberg (BH) across one hypothesis family, keep that family intact through the final calculation. Assign disjoint batches and a stable ID to each test. Have a local parser return the number of valid tests in each batch and every ID and exact raw p-value at or below the target false discovery rate. Resolve missing or invalid values according to the study protocol before counting. If a worker must extract values from prose or a table, ask for the source location of each value and verify the extraction against the original.

Before pooling, check every expected batch arrived once and all candidate IDs are unique. Add the batch counts to obtain the family size. Sort candidates by p-value and take the largest rank whose p-value is at most the target rate times rank divided by family size. Select through that rank, or return an empty set when no rank qualifies. A missing batch leaves the pooled result unverified, even when all received batches have zero candidates. A later analysis at a higher target rate requires recovering the newly eligible rows. Use the full input when every adjusted p-value is requested. [Multiple-testing replay and worker check](sidekick://benchmarks/topics/combining-multiple-testing-results-across-research-batches)

## Investigating a delayed CI gate

Read a short gate definition locally to count prerequisites and identify allowed failures. In a one-pair Claude Code trial on a 32-line gate, the delegated parent read the file again and used more host tokens. To investigate a delay, obtain the job timestamps for that run and attempt. If many logs remain, ask a worker to trace one dependency chain with exact job names, outcomes and times. When a prepared local query is available and a worker trial is still warranted, set `maxRouteAttempts: 1` and `nativeFallback: false` to bound failover before running the query locally. The limit counts started route attempts per turn; each attempt can make multiple model requests. Check the delegate tool schema exposed by the open chat. If it lacks `maxRouteAttempts` and a single-route trial is appropriate, use `onlyRoute` with one eligible route ID and set `nativeFallback: false`. A pinned trial gives up automatic route selection. If the host lacks both controls, use the local query. Verify the finish order locally.

For an exact count of distinct entities across two alert categories, compute their overlap locally if identifiers must stay private. Share the two category counts and the intersection count; the union is their sum minus the intersection. With counts alone, report a range from the larger category count to the smaller of their sum and the known fleet size. Use the fleet cap only when both categories refer to that same fleet and time window. For three categories, their total distinct count equals the sum of the three category sizes minus the three inclusive pair intersections plus the triple intersection. If that last count is unknown, check which totals the constraints allow before claiming a unique answer.

For daily alerts, distinguish active IDs from IDs first observed during the archive. If the source is partitioned, merge the earliest recorded date per ID locally before ranking first appearances. Count each ID once per date for the active ranking. Keep raw IDs local when private and share dated aggregate counts only if interpretation needs a worker. State the archive window when reporting first appearances.

For a Python suppression inventory, include both .py implementation files and .pyi stubs within the requested scope. Count test fixtures separately when the question concerns shipped interfaces. Parse each relevant member locally with the target Python version and `ast.parse(source, type_comments=True)`. A literal search can miss `# type:ignore[code]` and count matching strings or ordinary comments. Compare directive lines in both revisions, then send a worker only the disputed lines and enough surrounding code to identify the affected statement. Check the worker's interpretation against the source before reporting a change in typing behavior. To verify a candidate fix against noisy checker output, run both versions with the same paths and settings. Compare full diagnostic lines with occurrence counts, including notes. Give the worker the added and removed lines for interpretation; check for shifted source locations if the edit added or removed lines.

For a missing CI artifact, filter the attempt's jobs by caller name and retain the upload step outcome. Compare against the complete artifact inventory for the run. Verify pagination, run ID and attempt before drawing conclusions from an absent name. When these few records answer the question, read them locally. A successful upload step with an empty-match policy of `ignore` still needs log evidence to explain the absence.

## Auditing identifier lookup migrations

Pin the runtime and Unicode version, normalization order, and lookup scope. Compute old and proposed keys locally for each stable record ID. Within each language or tenant, compare the sets of distinct ID pairs that share a key. Report how many labels changed separately from how many pairs started or stopped matching. If the global pair set stays equal, check whether a previously matching pair gained a match in another scope. Give a worker the specific differing rows when the cause still needs interpretation.

For an import that stores one record per derived key, replay the same input in source and reverse order. Compare the committed key-to-record-ID mappings and check the transaction outcome. Matching row counts can hide a different surviving record at the same key. [Coordinate import replay](sidekick://benchmarks/topics/checking-a-coordinate-export-before-using-it-as-a-database-key)

Use the [Unicode case-folding replay](sidekick://benchmarks/topics/auditing-unicode-identifier-collisions-before-a-migration) for scalar rules and synthetic examples. Use the [multilingual place-name replay](sidekick://benchmarks/topics/checking-multilingual-place-names-against-the-migration) for the grouped comparison on actual labels.

## Checking report format compatibility

When a release changes a report version, search the downstream reader for the version check and the fields it consumes. Generate reports with both producer versions using the same input, then run the reader on each. Record whether it accepted the report and whether it returned the expected values. If the real reader is unavailable, name the operation your fixture exercises and leave other consumers unverified.

For release archives with different checksums, run `python bench/compare-zip-builds.py BEFORE.zip AFTER.zip` locally. If the question is which contents changed despite equal compressed sizes, add `--same-size-examples 3`. Use the returned member path and one-based occurrence to select evidence for a follow-up.

When a wheel review names only a filename, run `python bench/survey-pip-vendoring.py FILE.whl --find-member BASENAME` to identify candidate paths. An entry index locates a member within that archive. To establish a content change, compare the digests for the intended path in both releases or obtain the original change record. Run `python bench/survey-pip-vendoring.py BEFORE.whl --compare-member AFTER.whl BASENAME` for the per-path comparison. An ambiguous result retains all duplicate entries and their digests for inspection. [Wheel comparison trials](sidekick://benchmarks/topics/which-copy-of-a-file-changed-between-two-wheels)

For an incomplete pip self-download migration report, use `python bench/compare-pip-downloads.py BEFORE.json AFTER.json`. Add `--release-note` for a local text summary with the confirmed failures and rerun list. Quote the minimum and maximum in `lostBaselinePasses` directly. The maximum already includes confirmed losses. Rerun the IDs in `lostBaselinePasses.missingAfter` to settle the count for the originally passing cohort.

For a large release diff, compare file contents locally and give the worker the changed producer and reader excerpts. Ask it to identify the expression that could fail and an input that would demonstrate the failure. A small version-only diff and an available reader usually need just the local replay. In the [pip wheel study](sidekick://benchmarks/topics/identifying-bundled-dependencies-in-a-pip-wheel), the same package-name and version lookup worked across both report formats.

## Checking whether a CLI command works across releases

For a command added or renamed between releases, check the help entry and run the requested operation against each pinned distribution. Confirm the executable or module comes from the intended installation. Use the same inputs, an isolated configuration and a scratch output directory. Record the exit code and check the returned value. For example, the pip wheel replay checks that `cache dir` prints the configured path. A zero exit alone would miss a command that returned a different directory.

If you already have a small registration diff, read it locally. For a broad diff, narrow it to the handler and registration changes before giving a worker a question. Ask which behavior the excerpts establish and which offline command would test the remaining claim. Report the versions and operations you actually exercised.

## Schema migration reviews

If a local join has already reduced a migration to a handful of evidence rows, answer the claims directly and cite those rows. In five matched Claude Code pairs on the MDN migration, both arms identified all four unknowns in every repeat, and delegation used more host tokens in every pair.

Record the old and target dialects and validator versions. Run the project’s existing cases locally first. If they leave a disputed rewrite unresolved, give a worker the two schemas and the intended behavior. Ask for a concrete input and its predicted result under each schema. Execute that input against the original, the rewrite and each suggested repair. Report any disagreement with the exact input, dialect and observed verdict. The local benchmark search for `schema%20dialect%20migration` leads to the tuple example and its four checked outcomes.

### Diagnosing format validation differences

Reproduce the same schema and input under each environment. Record the dialect, validator version, checker passed to the validator, and whether the format name is present in that checker's registry. Preserve the actual verdict from each run. When the registry differs, compare the installed optional dependencies. If you delegate the explanation, include the exact membership expression and its result so the worker can distinguish a missing key from a key whose value is false.

The local benchmark receipt exposes the rejected format names separately for the [base installation](sidekick://benchmarks/receipts/schema-format-environments.json/value/%2Fprofiles%2Fbase%2FrejectedFormats) and the [installation with duration support](sidekick://benchmarks/receipts/schema-format-environments.json/value/%2Fprofiles%2Fduration%2FrejectedFormats). Read those two fields to identify which verdict changed.

## Inputs

For an unfamiliar JSON object, `read_json_value` with `keyStart: 0` returns up to 20 key names and its total field count. Use the empty pointer for the document root. Follow `nextKeyStart` to see later names. A null slot marks a name too long to preview. Escape slashes and tildes in discovered names when building the next pointer.

For a known field in a supplied `.json` report, give the worker its JSON Pointer, such as `/jobs/317/status`. Its `read_json_value` tool reads that field locally and returns the exact scalar, the number of entries in a container, or the encoded length of an oversized scalar. Verify the pointer against the source report. When the field paths and a local selector are already available, run that selector directly. In two raw-manifest host pairs it returned all four requested values with fewer host tokens than delegation. When a report supplies an ID instead of an array index, use `find_json_records` on the array and ID field. Preserve all matching indices, follow `nextStart` for additional pages, then read the needed fields for each attempt. Duplicate ID fields in examined rows make the search ambiguous. Duplicate metadata fields outside the lookup can still be inspected in the raw source.

- `files`: workspace-relative paths. Save long command output to a log first and pass the log path.
- `terminalOutput`: a short raw capture (CR progress lines are kept as separate records).
- `images`: up to three PNG/JPEG paths; a vision model is chosen automatically.
- `publicDocs`: up to three public GitHub file or repository URLs; add `#L10-L20` to expose only those lines. When a table row changes meaning by section, include the heading in the range and ask the worker to cite both the heading and the row. With the full tool set, `discover_docs` finds document paths in a repository. For release comparisons, set `revision` separately for each release and keep the returned commit URLs with the evidence. If the listing is truncated, narrow it with `directory`. For software citation research, check for CITATION.cff or CITATION.bib at the requested release. If neither exists, search the release documentation for the project’s citation instructions. For a preferred title and journal DOI, search the citation block locally first. Both Astropy host comparisons used fewer host tokens that way. Pass both the release label and commit URL when delegating. Check the preferred citation's title and journal DOI separately from the software and preprint identifiers.
- `requestKey`: Choose one key per assignment. If the initial response is lost, resend the same task, inputs, route options and key in the same MCP process. You can omit `background` on the retry and set `compact: false` to receive the full receipt for the original job. Reuse works while the job is retained. Completed handles expire after 15 minutes and can be evicted earlier at the 128-job limit. Use a fresh key to rerun after inputs change.

### Locating workspace reports

In full tool mode, use list_workspace to find reports in an authorized directory by filename. If the result is truncated, pass nextAfter as after with the same directory and query. Select specific file paths for delegation.

### Comparing Python type stubs with runtime behavior

Use line-anchored .pyi and .py links from the same release for a declaration and its implementation. For disputed call shapes, run the same expressions through the named type checker and the pinned runtime. Include a valid call and a call the checker should reject. Keep diagnostics, exceptions and deprecation warnings distinct. When triaging migration call sites, include the enclosing assertion and its line number. A call inside an expected-error or expected-warning test can be intentional.

### Reading public Python source excerpts

For a public Python implementation question, supply the relevant GitHub .py link with a line anchor in publicDocs. The worker reads the selected passage with original line numbers. Verify cited ranges that the compact receipt did not quote.

### Finding failed trials in a nested JSON report

If a local filter can answer the question, run it in the checkout. When a worker is already investigating a supplied report, it can locate failures with `find_json_records` using `pointer: "/runs"`, `fieldPointer: "/score/passed"` and `literal: "false"`. The literal is JSON text for boolean false. Use `field` for a literal member name or `fieldPointer` for a path relative to the row. Follow `nextStart` when counting every match.

For a match at index 26, ask the worker to read both `/runs/26/score/passed` and `/runs/26/name` with `read_json_value`. Check the file, both field pointers and their scalar values in `jsonEvidence` before reporting which named trial failed. The pointer `/runs/26` identifies the entire row. If another program consumes the answer as JSON, validate the answer format separately from the evidence.

### Conflicting JSON fields

If a report may contain repeated names, check the raw object before using a scalar lookup as evidence. A structured lookup that encounters a repeated member on its path or inside its selected value reports ambiguity. Read the raw lines to inspect each occurrence. A local parser that preserves member pairs can find repeated decoded names, including Unicode escapes, within each object. Give a worker the matching raw records when their meaning needs interpretation, and verify a source line for each conflicting value.

### Reading SARIF lint reports

For SARIF lint reports, a local filter can match a known rule ID directly. When a worker needs findings as evidence for a broader question, supply the original .sarif file. Match ruleId in each relevant /runs/N/results array and read the matching artifact URIs and source regions. An artifact startLine identifies a line in the analyzed file. Cite the report entry separately using its JSON Pointer.

## Captured command output

For a structured CSV with Loghub columns, run `python bench/survey-loghub-levels.py REPORT.csv --event-id ID` from the Minions checkout. It counts exact matches within that file and returns source LineIds and short previews for up to three distinct messages. Use the count directly for a frequency question. To find frequent IDs first, use `--top-events N`. This ranking accepts a CSV containing only EventId. Check `omittedAtCutoff` before describing the list as exhaustive at its final frequency. For a file-wide ranking, count the full file before selecting excerpts for a worker. An excerpt can have a different leading event. For interpretation, send only the relevant examples permitted for sharing.

For a redacted event export, add `--by-level` to `--event-id ID` to count recorded levels and get their first and last LineIds without sharing message bodies. For an incident-status question, give the worker the target incident ID and ask for the latest explicit state transition and its source line. A later INFO message, a scheduled retry or another incident's resolution leaves recovery unknown. Check for a later reopening before reporting a resolution.

When parallel workers receive consecutive log chunks, a timestamp can occur in several chunks. For peak-rate questions, sum each timestamp’s partial counts before ranking. Keep original row ranges so the parent can retrieve a complete burst. For a verified time-sorted log and a question asking only for the earliest peak, each chunk can return at most three timestamp/count pairs: its distinct boundary seconds and its earliest largest interior group. Aggregate these locally.
With a known capture ID, read `sidekick://workspace/captures/id/<id>` or run `free-sidekick captures show <id> --workspace <project>` for its retained stream paths and byte counts. If you lose a receipt, read the MCP resource `sidekick://workspace/captures` or run `free-sidekick captures list --workspace <project>` to find retained stdout and stderr paths. If the list is truncated, follow the returned `next` URI over MCP, or pass the last listed ID with `--before <id>` on the CLI. When you know the job ID or failure signature, search the relevant stream for that marker.

When the opt-in capture hook is installed, a large Bash or PowerShell result is replaced by a short receipt:

```text
[minions capture] 182344 bytes of stdout and 9120 bytes of stderr in local capture.
stdout: minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stdout
stderr: minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stderr
```

Pass the relevant stream paths unchanged in `files`. For example, when test names are in stdout and diagnostics are in stderr, ask for the evidence linking them.

```json
{"task": "Which test is marked failed in stdout? If stderr names that test, cite the diagnostic as well. Cite file and line for each finding.",
 "files": ["minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stdout",
           "minions-captures/2026-11-28T10-15-02-117Z-3f9a1c2b7d4e.stderr"]}
```

Check the answer against `sourceLines`. Separate streams preserve line order within each file. To order writes across streams, check for a shared monotonic write sequence or distinct timestamps taken at the writes from the same monotonic clock. A wall clock can step backward between writes. Without a bound on clock adjustments, different wall times alone cannot settle the order. Per-stream counters and equal rounded times also leave the order unknown. Captures are unredacted. Share only authorized files, keep secrets local, and use `confidential: true` for approved private code.

For a single terminal capture, a numbered citation such as `【4†L4】` refers to source 4 and line 4. Only source 1 identifies that capture. If the receipt reports `unknownNumberedSourceCitations`, check the claimed row in the local capture. Cite the row after verifying its actual text.

Claude Code may instead keep a short preview and write the full result to its own file, named in `persistedOutputPath`. That file is outside the workspace, so `delegate.files` cannot read it, and the hook leaves it untouched. Read a narrow range with the host's file tool, or ask the user before copying it into the workspace.

For fixed-format logs, search the record heading with enough trailing context to include the entire record. Check the format before assuming a fixed number of lines. For a regression claimed to pass under a unittest filter, verify the executed test IDs. A bare method name can match several cases, and a wildcard can match none. When reviewing snapshot or CLI test failures, send the outer runner verdict and the labeled expected/actual diff. A diagnostic copied from the expected section can describe a passing comparison.

A failing command can skip the hook entirely. If you need its full output, redirect the first run to a fresh workspace file, for example `npm test > build.log 2>&1`. This preserves the command’s exit status. An existing failure may already have a usable log.

## Validating a classification batch


For a file batch, use repository-relative paths as IDs. Include the repository or revision when the same path appears in multiple inputs. A basename such as `composer.json` can identify dozens of different files. Save the expected source IDs and allowed labels before delegation, for example `{"ids":["Q-07","Q-02"],"labels":["delivered","pending"]}`. Ask for a JSON array of two-element pairs, each containing an exact source ID string and its label. This representation preserves duplicate IDs for detection. Numeric labels must preserve their decimal value through JSON output. Use strings for higher-precision labels. Save the worker's answer text in a separate file.

Before sending a generated batch, run `node <path-to-validate-batch.mjs> --check-spec spec.json` locally (substitute the installed script path below). It checks the same ID and label rules as reply validation and prints counts of unique source IDs and allowed labels. An invalid spec exits with status 1.

When several rules apply to one fixture, assign a unique ID to each fixture/rule pair before delegation (for example, F1/5effbb and F1/aizyf1). Keep a local mapping to the original fixture and rule. Require JSON without inline comments. Even a complete mapping can contain a wrong verdict; check cases where the rules differ against independent evidence.

From the project root after a project installation, run `node .agents/skills/free-sidekick/validate-batch.mjs spec.json reply.txt` in Codex or `node .claude/skills/free-sidekick/validate-batch.mjs spec.json reply.txt` in Claude Code. For other installation scopes, pass the path to validate-batch.mjs beside this reference and keep the two input paths relative to your working directory. It accepts plain JSON or one enclosing JSON fence, checks every source ID and label, and prints the pairs in source order. For a JSON-only contract, put `--strict-json` first (including before `--score` or `--merge`). This parses the entire decoded label document and rejects Markdown fences and surrounding prose. Use `-` in one reply position to read the worker’s answer from stdin, including when merging or scoring. For example, pipe the answer text into `node validate-batch.mjs --score spec.json key.json -`. Use `./-` for a reply file literally named `-`. An invalid reply exits with status 1. If the sole error is missing IDs, keep the original reply and ask a worker for just those IDs. Run the same validator with `--merge spec.json reply.txt retry.txt` to validate the complete set. Each ID must occur exactly once across all replies. For malformed JSON or other mapping errors, retry the affected batch or inspect the source locally. A passing result verifies the structure. Check label accuracy against the source separately. With an independently prepared answer key of [ID, label] pairs, run `--score spec.json key.json reply.txt` (append retry files if needed). Both key and replies must cover every ID once. The JSON report lists total, correct and mismatches in source order. Exit 0 means all labels match, 2 means valid labels disagree with the key, and 1 indicates an invalid input. Keep the answer key local when assigning the task. For selective classification, set `abstainLabel` in the spec to one allowed label and use `--score-selective spec.json key.json reply.txt`. Every key row needs a substantive reference label. The report lists abstentions separately from wrong answers, gives coverage and accuracy among answered rows as fractions, and returns null accuracy when all rows abstain. Exit 2 includes any abstention or wrong answer.

For a binary package support question, run the resolver for the requested target. If you delegate the explanation, include the selection rule, matching artifacts and source archives. An empty filtered list supports an absence claim only for the target and artifact types the selection covered.

For a missing runtime asset, compare tracked paths with the packed inventory. Install the exact tarball in a fresh consumer, import the entry point and invoke the operation that loads the asset. Check nested ignore rules when a listed directory ships only some files.

For a missing package export, compare the exact archive with the same standalone release. Ask the worker which consumer would exercise the missing file. Verify JavaScript execution and strict type checking separately, including a deliberately wrong type as a control.

For a named GitHub Actions job, use a targeted YAML read or run `python bench/survey-workflow-needs.py REPO REV --job WORKFLOW_PATH JOB_ID` from the Minions checkout with PyYAML installed. The lookup returns the matrix, condition, prerequisites and reusable workflow target. Follow the target at its referenced revision for configured step commands. For a known remote action, use `--action OWNER/REPO` on the policy survey to locate every exact declaration, including uniform references. When reviewing action upgrades, compare the declared references separately from the commit hashes recorded for each run. An unresolved historical tag leaves the commit comparison open. [Action reference example](sidekick://benchmarks/topics/do-ci-workflows-specify-the-same-action-reference) For a tolerated failure, inspect later checks and their conditions in the called job before explaining the caller result. With a source tarball, `python bench/survey-workflow-error-policy.py ARCHIVE --caller WORKFLOW_FILE JOB_ID` returns the direct target and its policy declarations for one caller. Use the workflow filename, such as `build.yml`. For actual executions, inspect the requested run and attempt's jobs or logs. A successful prerequisite can still produce an output that skips the caller.

When triaging a CI matrix, filter to the requested run and attempt locally. Keep failed job IDs, names and failed step numbers. Check whether a failed job summarizes prerequisites before handing its log to a worker. If the job failed with no step marked failed, inspect the check run's annotations via the job's check_run_url. Distinguish the reported failure mode from possible underlying causes. A cancellation timestamp alone cannot establish the trigger.

For a strict pytest XPASS, search the test ID locally. Before proposing to remove its expected-failure marker, check the condition, exception filter and strictness setting against the actual CI environment. Give a worker the marker and relevant matrix rows if their interaction needs investigation. Ask for the predicted exit code by job ID after the proposed change. Replay those jobs and compare each prediction, including jobs that were green before the change.

For a snapshot migration, group identical before/after outputs locally and keep the IDs in each group. Give the worker one example per distinct change plus separate counts of entities and test cases. Preserve whitespace and Unicode escapes when the rendered difference matters.

For a Git change inventory, parse NUL-delimited status records locally with the intended rename threshold. Give a worker both commit IDs, the threshold, and separate counts of status records and affected paths. To establish who moved a file or why, inspect the relevant commits. For a suspected missing backport, check patch equivalence and release ancestry. Verify the behavior at the release itself with a focused probe. Give a worker the observed outputs and expected result when asking it to interpret the probe; an exit code can miss an empty result.

For a release digest, check which labels the project actually uses for documentation. Preserve the PR number and repository when filtering across projects. For title-only classification, compare the worker with a local keyword rule on previously labeled rows. Across 300 PRs, handing only the 16 disputed titles to Gemini improved agreement from 285 to 286 and found no additional documentation PRs.

For meaning changes in sentence edits, use worker flags to prioritize editorial review. In the 96-pair PAWS trial the first pass missed ten changes; reviewing the accepted pairs again caught four of them and added six false alarms. If every missed change matters, plan verification for accepted rows too.

For chart questions, look for a source table linked by chart ID. Use its values for local counts and arithmetic. Check the image legend when the question identifies a series by color. For image-only inputs, request labeled values and units, verify the operands, and compute differences locally.

### How to pool F1 scores across folds

When comparing classifiers across disjoint evaluation batches, confirm whether the study asks for a pooled score or a mean across batches. If a classifier can abstain, calculate coverage (answered / eligible) and accuracy among answered (correct / answered) locally. With zero answers, report conditional accuracy as undefined. Verify displayed percentages against the fractions before handing the report to a worker. For pooled macro-F1, collect per-class true positives, false positives and false negatives for each model and batch. Verify the evaluated IDs cover the same examples once per model. Sum counts by class before computing F1 locally, then average over the specified label set using the study's zero-denominator policy. Even equal batch sizes can give different model winners under the two metrics. [Worked classifier comparison](sidekick://benchmarks/topics/selecting-a-classifier-across-evaluation-batches) For disjoint held-out folds, combine confusion matrices by matching the class labels and their order. Repeated cross-validation can produce several predictions per example. Preserve the repeat and fold IDs and specify whether the reported unit is a prediction, an example or a repeat.

For a claim about unseen participants, audit the split before interpreting the score. Join training and test manifests on participant ID locally. Report both the number of shared people and the number of affected test rows. A worker can review split documentation or explain the counts using a public or synthetic summary. Keep private participant identifiers local. When two models share test examples, compare them within each participant before summarizing. State whether the average weights people or windows equally. Include wins, ties and losses alongside the mean when the question is how many people benefited. [Participant overlap replay](sidekick://benchmarks/topics/can-a-held-out-activity-window-come-from-a-training-participant)

## Checking spreadsheet formula results

For a disputed spreadsheet value, extract the workbook, sheet, cell address, formula and stored result locally. From a Minions checkout, `python bench/survey-formula-caches.py REPORT.xlsx --cells "Sheet Name" A1 B1` returns only the requested cell records from a standard XLSX worksheet. From a project with a local npm install, use `python node_modules/free-sidekick/bench/survey-formula-caches.py REPORT.xlsx --cells "Sheet Name" A1 B1`. For a global install, find the package directory under `npm root -g` and use its `free-sidekick/bench/survey-formula-caches.py`. Request known addresses on the same sheet together in one call. When the sheet is unknown, use `--error-sheets` to locate worksheets containing stored errors. For a count on a named sheet, use `--errors "Sheet Name"`. It reports totals with and without a formula element, up to five example addresses, and how many examples were omitted. To locate a particular error, add `--error-code "#REF!"`; counts and examples then cover only exact matches. For shared and inline strings, use `text` for the label. A shared-string cell also retains its table index in `rawValue`. The output omits display formatting. For a shared or array formula, inspect the master cell address and range. The returned formula text belongs to the master. Relative references in a shared formula depend on the position of the requested cell. Include the referenced input cells when they are needed to verify the calculation. If the worker lacks a referenced value, ask it to identify that dependency and leave the result open. Check its citations against the source cells. For a current calculated value, recalculate in the intended spreadsheet application. [Formula-cache trial](sidekick://benchmarks/topics/does-a-spreadsheet-formula-really-evaluate-to-the-stored-zero)

## Reviewing a dependency upgrade

Identify the versions actually loaded and the command that fails. For an argument mismatch across packages, give the worker the caller and the method reached at runtime, including any downstream override. Label each excerpt with its package, version and source line. Ask which package owns the incompatible call and which exact version pair the evidence supports. Check the proposed pair against the declared dependency ranges and run the affected command. A passing version pair supports that pair; broader version recommendations need their own evidence.

### Counting migration regressions

Join the baseline and target runs locally by case or release ID. Check for duplicate IDs and list cases seen in only one run. Count new failures among previously passing pairs, grouping them by the first failing stage. Keep already-failing cases visible when the failure moves to an earlier stage. Give a worker the grouped IDs and the relevant diagnostics when you need an explanation. Check its examples against the original pair. [Python migration replay](sidekick://benchmarks/topics/does-an-eligible-wheel-actually-start-on-the-target-interpreter)

### Checking changes to Python exports

Diff the two releases' `__all__` declarations locally, then search the consumer for the changed names and star imports from the affected module. If many call sites remain, give a worker the old and new declarations, the attribute definitions, and the consumer excerpts. Ask which expression changes value or raises an exception, with a line for each claim. Check whether the caller already binds the name before a star import. Removing a name from the export list can leave an earlier binding in place and silently change the result. Check explicit imports and qualified access against the module attribute itself. Replay disputed cases in fresh namespaces for each version.

### Diagnosing a missing Python wheel

Pin the release, installer version, interpreter, ABI and platform. For a yanked release, check the index flag, optional reason and exact version constraint. An empty yank reason still marks a withdrawal. Verify availability with a resolver dry run. Query binary-only and source-only candidates separately. For an upgrade, test the exact proposed pin. If it fails, quote the proposed wheel’s filename and declared Python requirement alongside the deployment interpreter. An unpinned success can select an older release. Check the Python requirement on the selected file. When comparing local wheel origins, inspect direct_url.json locally. For an artifact-identity question, give the worker the filename and digest comparison; the source URI can include the full workstation path. A missing declaration leaves compatibility unknown; a successful download establishes candidate selection. Read a short candidate summary directly, even when comparing two targets. In the five-line pip benchmark, verifying the delegated answer took a parent read in both trials. For verbose logs, search for the candidate filename and the source-policy diagnostic first. Verify claims about all compatible tags with pip debug for the exact target. Consider a worker when a larger diagnostic log still needs investigation. To verify a candidate wheel, check its digest and install it in a fresh environment on the target. Confirm the import came from that environment and exercise one relevant operation. A listed source archive still needs its own build and import check. For generated launcher differences, get the installer version from the build log or environment. The installed INSTALLER file may record only its name. For bundled Windows executables, inspect the PE machine header to identify the architecture. If two launchers target the same architecture, check the PE subsystem to distinguish console and GUI variants. Verify an execution claim by invoking the installed launcher on the target. [Startup and download comparison](sidekick://benchmarks/topics/why-can-pip-print-its-version-while-the-download-command-fails)

## Investigating CSV imports

Use a CSV parser on the original stream to filter records by field value. Keep the record ID and its physical source line span when preparing evidence for a worker. A quoted field can span multiple lines or contain text that resembles another record. Check a cited record against its parsed fields before including it in the answer. For a suspected import regression, compare field values through the original and transformed inputs, including embedded line endings.

## Reviewing localized text

For compiled gettext catalogs, compare the shipped translations and plural-selection metadata with a rebuild. Run actual message lookups at zero, ordinary counts, and boundaries named in the rule. Different indices can select the same translated text. Compute counts locally, then give a worker the disputed message, locale, counts, selected indices and returned strings if interpretation needs more context.

For quantity messages, run plural selection with the configured locale, precision and runtime. Include decimals near rounding boundaries and relevant large values. Check the resolved language and exact key alongside rendered text. Matching output can hide a change in fallback, and an explicit zero key can override the cardinal category. Check wording against the translation requirement.

Check format placeholders locally. For messages with multiple people, compare who performs and receives each action in both languages. A correct translation can reverse the order of the names. Ask the worker to identify the roles and cite the disputed message IDs. In a translation comparison, a changed name, number or unit can identify a passage worth inspecting. Account for locale-specific formatting and check the surrounding meaning. Two candidates can each contain a different error.

For a short pair the parent can resolve from the source, read it directly. When a batch needs language review, give the worker stable IDs, the source text, the candidates and any relevant UI context. Ask it to quote the disputed wording and explain how the action, quantity or referent changes. Preserve both defects when neither candidate is faithful. Before overriding a choice, identify the source phrase that justifies the change. Use the batch validator above for ID coverage.

## Choosing models
- Omit `prefer` normally; the router matches modality, task fit, recent success and cooldowns, and fails over on its own.
- `prefer: "<id>"` tries a route first and lets other providers take over; `onlyRoute: "<id>"` uses only that route, disables failover and native fallback, and returns `unavailable` with a reason if it cannot run.
- For an answer that matters, start two background workers on different models, or repeat with `excludeModels` set to the first `served.model`.
- `confidential: true` limits the work to providers documented not to train on free-tier inputs (fewer models).
- MODELS.md lists every model's strengths, limits and provider policies.

## Edits and follow-ups
- `proposeEdit: true` (optionally `editFile`) returns `proposedEdit` {file, line, before, after}. Check `before` against the current line and test before applying.
- `follow_up` with `delegationId`, `afterTurn` (the returned turn) and a new `task` reuses the same inputs; the worker sees its previous answer.

## Checking cited line ranges

If `sourceLinesTruncated` is true, the receipt budget omitted additional matched rows. In a six-row receipt, explicit citation starts take priority over extra rows from short ranges. Check the rows returned before treating a whole range as verified. On a long citation, `line` and `citedEndLine` identify the span and `text` quotes the starting row. A `leadingRange` on the first supplied row gives the cited and supplied bounds when a citation starts before the excerpt. Other citations crossing the same start appear in `additionalLeadingRanges` and share the supplied bounds. A true `leadingRangesTruncated` means more distinct ranges were cited. Check any omitted range needed to verify the claim.

## Receipts and status

For structured report lookups, compare the answer with `jsonEvidence` in the receipt. Each entry names the supplied file and JSON Pointer. Its `scalarJson` contains the serialized value read by the serving worker's tool, including the original spelling of a number. Up to six short scalar reads are included. A true `jsonEvidenceTruncated` means an otherwise successful scalar read exceeded a tool or receipt limit. For filenames and other exact identifiers, decode the matching `scalarJson` value or read the missing pointer locally before using it in a command.

For long single-line output, ask the worker to cite the search hit as `file:line:column`. When the hit is beyond the initial preview, `sourceLines[].column` gives the one-based UTF-16 column where the quoted window starts. Check the value in that window. A plain line citation still gives the beginning of the record. For a paper question, use ranked passages as candidates. Ask the worker to report insufficient evidence when the passages match the topic but omit the requested fact. For a research passage, verify that the preview contains the claimed quantity and its unit or qualifier. If it ends earlier, open the cited paragraph at its original coordinates or request a column-targeted quote.

When grading a cited answer against multiple human annotations, keep each annotator's answer and evidence together. Compare the worker's citations with each complete reference set for the same answer. Pooling passages across annotators can create a set nobody selected. If no set matches exactly, read the cited passages and check whether they establish the answer before recording an incorrect review.
- Results are compact by default (answer, served model, attempt count). Set `compact: false` on `delegate` or `wait_many` for the full receipt. For HTTP workers, `httpAttempts` counts chat requests attempted, including failed rounds. The existing `requests` count tracks model responses accepted for usage accounting. CLI workers and older receipts can omit `httpAttempts`. For a worker using the built-in search tool, `partialSearches` counts successful calls that omitted additional matches. Zero means every successful search fit its result limit. An absent field means the count is unavailable. Use provider-reported limits to check remaining quota.
- `sourceLines` quote cited lines from the supplied logs, local source files and public documents. For GitHub line-range inputs, line numbers refer to the original document. For release comparisons, ask for a pinned URL with every citation so the receipt can identify the revision. A single public document also supports a labeled line range followed by one matching backtick-quoted source line per line. When a cited range starts inside the input and extends beyond it, its start entry includes `partialRange` with the cited and supplied end lines. Compare each claim with the quoted text.
- `review_answer` with `accepted`/`incorrect` after you verified an answer improves future routing.
- Before choosing a worker for a specific task, read `sidekick://session/capabilities` to compare enabled models, cooldowns and recent results by task kind. An absent task history means Minions has no recorded evidence for that model on that task. When present, `capabilityNotes` gives the source and recording time of the latest observation for each capability.
- To record a capability change from the default tool set, run `free-sidekick capabilities note <route-id> <capability> supported|unsupported --source <official-provider-url> --workspace <project>` from the host shell. Verify the provider documentation first. An unsupported capability excludes the route from tasks that require it. A supported note restores eligibility within the capabilities the harness implements.
- With `SIDEKICK_TOOLS=full`: `capabilities` (models, cooldowns, history), `session_usage` (worker tokens, quota headers), `cancel`, `list_workspace`, `discover_openrouter`, `remember_capability`.

## Status codes
- `completed`: use the answer after checking its evidence.
- `native_fallback`: every free model failed; use your native subagent once if the user's cost preference allows, otherwise do it yourself.
- `unavailable`: see `reasonCode` (`time_budget`, `no_routes_configured`, `no_confidential_route`, `capability_mismatch`, `retry_after_reset`); report `reason`/`retryAt`, do not loop.
- On an unavailable pinned route, inspect `attemptReason`. An `output_limit` means the provider exhausted the answer budget. Request fewer findings or finish locally. An `empty_answer` means the response contained no final answer text. Check the recorded tools before assuming the worker missed the source.
- `needs_input`: supply the missing artifact or continue without the worker.

## Connecting a provider

When the user asks for setup, run the installed `free-sidekick` command for their stated preference. From a checkout use `node bin/free-sidekick.mjs` in place of `free-sidekick`.

After the first verified worker, or when asked to expand coverage, run `free-sidekick providers coverage --workspace <project>`. Report this computer’s configured providers and missing setup. Offer a short list suited to the user’s tasks. For each chosen provider, confirm current free eligibility and overage behavior, guide private credential entry and verify a synthetic exact-route tool call. Separate configured, verified and quota-exhausted routes. A worker quota pays for delegated work only. Keep quotas in their original units and distinguish trials from renewable allowances.

- No preference: `connect --workspace <project>` tries any configured worker.
- Keyless hosted models through an installed OpenCode CLI: `connect opencode --workspace <project>`. It tries only OpenCode's free routes. Add `--model <route-id>` (for example `oc-deepseek`) for one route.
- OpenRouter: `connect openrouter --workspace <project>`. The user approves access in the browser.
- Local runtimes (Ollama, LM Studio, llama.cpp): `connect local --workspace <project>`. Add `--runtime ollama|lmstudio|llamacpp` and `--model <id>` for an explicitly requested runtime or model. For offline-only delegation, read `sidekick://reference/local-runtimes/keeping-a-task-on-the-laptop`. Before loading a model or investigating an unlisted runtime, follow **Local runtimes** in REFERENCE.md.

If `connect opencode` reports that the CLI is missing or disabled, or no route passes, report that to the user. Do not switch to OpenRouter or any other sign-in without their agreement. Browser consent belongs to the user. Report the model and verified tool result. Existing installations can delegate directly.

When the user asks to discover a provider or adapt to a change, lead the investigation. Use your host's web search as well as the shared catalog. A request to research covers public lookups. Use the scope of consent already given for account access, probes and routing. Follow **Provider research and integration** in REFERENCE.md for the inspection command, evidence to collect, and how to handle a provider the catalog has never seen.

## Provider research and integration

When a catalog changes a display name, compare the provider and exact API ID across the two observations. If both match, keep the route ID. If the new name mentions deprecation, check the provider’s official retirement date and whether it offers a replacement before proposing a migration.

When the model is still listed, check `free-sidekick providers leads quotas --source mnfst` for changed per-model quota claims. Compare each unit and reset window separately. For a parallel batch, budget the requests and metered tokens per worker turn against each available allowance. Treat shared provider limits as a single budget. A lower request limit can coincide with a higher token allowance. When the account tier or listed units change, carry both original claims into verification. Check the observation dates and confirm current limits with the provider before using the route.

If a model disappears, read `sidekick://providers/leads/mnfst/replacements` or run `free-sidekick providers leads replacements --source mnfst` for the latest saved comparison. Check the observation dates and stale flag. A null candidate list means there is no comparison yet. An empty list means that comparison found no same-name candidate. Use the full changes report when investigating other changes. The exact-model lookup reports recent removals per source and distinguishes a missing model from a missing provider listing. Compare the two observation dates and check the stale flag. Even a nonempty candidate list can cover only part of a provider’s inventory change. If the question names a missing worker, check its exact ID in the source diff. Keep both exact IDs for each candidate. Preserve provider namespaces and suffixes when looking up models. A short name may be a valid ID for a different provider. A catalog may copy the same limits and modalities to the new ID. Confirm the new ID and free tier with the provider, then use a synthetic tool-backed probe under the existing consent rules before routing work to it. Check the served provider and model in the probe receipt. A catalog reviewer can successfully read evidence using its own tools while the replacement model remains untested.

For a signup question about named models, use exact-model lookup locally for each ID. Preserve each source, provider, `cardRequired` value and verification date. A missing card claim stays unknown even when another source or a similar model ID has a definite answer. Use dated no-card claims to choose which official signup terms to check first.

Read `free-sidekick providers leads credits` or `sidekick://providers/leads/free-llm-com/credits` for the saved catalog’s credit wording, including offers from already catalogued providers. For an exhaustive list of recurring offers, also search the credit text locally for cadence wording such as “every” and shorthand such as “/month”. Check whether a daily allowance ends with a finite trial. A worker can cite each returned row correctly and still miss a qualifying offer. [Recurring credit wording trial](sidekick://benchmarks/topics/which-catalog-offers-explicitly-describe-recurring-credits)

When a route hits a quota, check whether the proposed replacement shares that allowance. Exact-model lookup preserves the source's per-model wording in `rateLimit` and provider-level wording in `providerRateLimit`. A shared daily allowance can appear on several model rows. When a claim includes `unassignedGroupLimits`, verify that the requested model belongs to the named group before applying its quota. Count it once when the source identifies the pool. If membership is unclear, leave remaining capacity unknown and check the account's quota page or observed reset before promising a handoff.

When reviewing a worker shortlist, check the evidence behind each claim. A catalog row can justify investigating a model. For account cost, check the applicable tier and overage settings. For tool support, inspect a successful tool call from the exact route and model. Keep either result unknown when its evidence is missing, even if the worker labels it confirmed.

1. Start from the user's constraint, such as zero spend, no API key, vision, or a specific data policy. For screenshot tasks, read `sidekick://providers/free/vision` for exact model IDs with advertised image input. Read `sidekick://providers/free` for general catalog leads, or read `sidekick://providers/changes` for the last saved comparison. Use the changed fields and their previous and current values to focus your research. The CLI equivalent is `free-sidekick providers changes`. Use `providers refresh` when current catalog data is needed. From a checkout, use `node bin/free-sidekick.mjs` for the CLI.
2. Run `free-sidekick providers scout --due` during onboarding, after eligible routes are exhausted, or from a user-approved scheduled host task. Each public source is checked at most once per 24 hours in due mode. Check each source's `signupChanges` before reusing earlier signup guidance. Verify a reported phone or card requirement with the provider. Look for first-time registration instructions. A sign-in option for existing accounts establishes only how those accounts can return. For example, the directory lists phone verification for AMD Radeon Cloud China, while the [AMD registration instructions](https://developer.amd.com.cn/register) describe a choice of phone or email. Use `--refresh` for an immediate check, or omit flags to read offline. Review uncatalogued listings, dated additions or removals in the changelog, and repository search hits. For removal notices, use `free-sidekick providers announcements model_removed` or `free-sidekick providers announcements provider_removed`. Match the event category to its subject and read `directoryDescription` for the named gateway, plan and stated basis. If the directory says a gateway removed a model, check that gateway’s offer for that model. If an administrator cites community reports, record who made the claim and verify it on the provider’s official page. Leave unspecified scope unknown. A repository hit can be unrelated to inference. Verify the provider identity and official offer. Use the parent host's web search to find additional leads. Search for the required feature together with “free API tier” or “keyless inference”. Include providers with daily quotas: their standard token prices can exclude them from a zero-price catalog. Follow leads to the provider's own pricing, API reference, model list and data-use terms. If web access is unavailable, identify that gap and give the user the evidence available locally.
3. Read the MCP resource `sidekick://providers/inspect/<id>` for a named lead, for example `sidekick://providers/inspect/groq`. In a terminal, `free-sidekick providers inspect <id>` gives the same report; add `--offline` to use only the saved catalog. An absent ID is a valid research result. Check the provider and model identifiers, API protocol, tool calling, supported inputs, authentication, quota/reset, overage behavior and treatment of submitted data. Classify the offer as a renewable free allowance, one-time trial credit, or paid access. Check payment-method requirements and what happens at expiry. Save a public finding with `free-sidekick providers note <id> --source <official-https-url> --checked-at YYYY-MM-DD --claim "finding"`. Include uncertainties in the claim. Later sessions can read it with `providers inspect <id> --offline` or the provider dossier MCP resource. Keep account details and credentials out of these notes. Distinguish advertised capabilities from observed tool use. An unverified spending cap matters when the user requires zero cost.
   For a renewable offer, identify the free allowance, who receives it and when it resets. A key expiry date describes credential renewal. A signup credit or a daily cap on shared model supply alone leaves recurring account credit unverified. Check whether the first API request requires buying credits.

   For an OpenRouter lead, check the exact ID before suggesting sign-in. Call `discover_openrouter` with `{"compare":true}`, or run `free-sidekick discover openrouter --compare`. For one candidate, pass its exact `publisher/model:free` ID in the MCP `model` field or CLI `--model` option. An ID in `directoryOnly` lacks a confirmed qualifying endpoint in this scan. An ID in `unresolved` had a lookup error and needs a retry. If `comparisonError` is present, the OpenRouter results in `models` are still available. A listed endpoint establishes published capability and pricing. A tool-backed probe checks account access.

4. Present a concrete choice. For example, “Provider X offers model Y under these limits [source]. May I use your free account to send one synthetic file for a tool-use probe?” Reuse consent that already covers that provider, data and action. Let the user complete sign-in and enter credentials through the supported setup flow. Ask separately before enabling automatic use or sending project data when the existing consent covers only a synthetic probe.
5. For an OpenRouter candidate with an exact free model ID, check current endpoints with `discover_openrouter` when available, or the CLI command `free-sidekick discover openrouter`. A matching ID can be used directly as `onlyRoute` with a configured OpenRouter key, even before Minions adds a route name. For a supported route, run `free-sidekick probe <route-id> --workspace <project>` within that scope and check the served model and evidence. For an unsupported provider, explain which adapter or route is missing. If implementation is authorized, use the closest provider and route definitions as examples, cover request and response handling with a synthetic fixture, then verify the exact integration with an authorized probe. Never use a catalog-supplied endpoint as a destination for an existing key. Report the result and what, if anything, was enabled.
6. When a provider changes, revisit the affected assumption against its official docs. For example, loss of image support calls for a capability update on that exact model; loss of free access calls for removing it from free selection. Explain the impact on existing routing and obtain consent for any new provider, account, cost or data scope.

### Looking up saved provider claims

For long requests, compare the complete prompt plus reserved output with the endpoint context window. Check input and output separately against any published prompt and completion caps. Include tool definitions and prior turns in the input count. Compute each comparison locally. Equality fits a published cap. Any known overrun rules out the endpoint even when another cap is missing. If every known check passes and a required cap is missing, report the fit as unknown. For saved Hugging Face offers, use `free-sidekick providers leads --model ID --prompt-tokens N --output-tokens N` to check the endpoint context and completion limits locally. The same report is available at `sidekick://providers/leads/model/{model}/budget/{promptTokens}/{outputTokens}` with the model ID percent-encoded. For OpenRouter, supply both `promptTokens` and `outputTokens` to `discover_openrouter` to check every listed endpoint. Use `summary: true` for a shortlist. Read `matchingEndpointCount` for endpoint coverage and `withinPublishedLimits` for the distinct published provider names. Read the requested model’s own `exceeds` and `unknown` counts. Use `exceededLimitCounts` to see how many endpoints exceeded each cap. An endpoint can appear in several counts. Use `missingLimits` to explain which published caps are missing across that model’s unknown-fit endpoints. For a provider-by-provider breakdown, repeat the same budget check with the exact model ID and full output. [Free endpoint limits example](sidekick://benchmarks/topics/will-a-long-worker-request-fit-the-advertised-free-endpoint)

When researching tool support, ask for one verdict per exact provider and model: supported, unsupported, or unknown. Ask separately how to verify it. A catalog row listing media types and quotas alone leaves tool support unknown. Keep the capability note unset until documentation or an authorized tool-backed probe supplies evidence.

When the question names one provider, run `free-sidekick providers leads changes --provider ID` or read `sidekick://providers/leads/provider/{id}/changes` to check its latest change in each saved source. If the question also names a catalog, add `--source ID` to read only that source. Compare source dates before interpreting disagreements. For a catalog-wide sweep, read the changes for each source once. A loop over providers repeats source metadata.

When asked what changed in free model quotas, read `sidekick://providers/leads/mnfst/changes` or run `free-sidekick providers leads changes --source mnfst`. This compares the last two successful observations offline. If the user wants current listings, run `free-sidekick providers sources refresh --source mnfst` first. A first snapshot establishes a baseline. For reported provider status and model counts, use the source `open-free-llm-api`.

A removal establishes only that a listing disappeared from that source. Verify changes to access, price or quota against official terms and local observations. Record confirmed findings with `providers note`. Obtain consent before creating accounts, entering keys, enabling routes or sharing project data. If a refresh fails, check `lastFailure.observedAt` and the last successful `observedAt` before relying on its rows.

Before repeating provider research, consult the dated findings at `sidekick://providers/research` or run `free-sidekick providers research`. To find providers outside the curated catalog, run `free-sidekick providers leads --uncatalogued` or read `sidekick://providers/leads/uncatalogued`. Follow a candidate’s comparison URI for its source claims. When the user names a model, look up its exact ID with `free-sidekick providers leads --model ID` to find provider candidates. When switching providers for the same ID, recheck the capabilities the task needs and the allowance on the destination account. To compare one provider across saved sources, run `free-sidekick providers leads --provider groq` or read `sidekick://providers/leads/provider/groq`. Each source retains its own dates, model scope and quota claims. For a survey of the entire catalog, read each saved source once and group the rows locally.

## Local runtimes

Minions has named local routes for three runtimes. Each serves one selected model, uses the harness that hosted workers use, and receives requests only on a loopback origin. `ollama` is the first route; `lmstudio` and `llamacpp` use the same OpenAI-compatible chat endpoint.

| Route ID | Runtime | Default origin | Model list | Model setting | Origin setting | Official docs |
|---|---|---|---|---|---|---|
| `ollama` | Ollama | `http://127.0.0.1:11434` | `/api/tags`, checked with `/api/show` | `SIDEKICK_OLLAMA_MODEL` | none | https://docs.ollama.com/capabilities/tool-calling |
| `lmstudio` | LM Studio local server | `http://127.0.0.1:1234` | `/v1/models` | `SIDEKICK_LMSTUDIO_MODEL` | `SIDEKICK_LMSTUDIO_URL` | https://lmstudio.ai/docs/developer/openai-compat/tools |
| `llamacpp` | `llama-server` from llama.cpp | `http://127.0.0.1:8080` | `/v1/models` | `SIDEKICK_LLAMACPP_MODEL` | `SIDEKICK_LLAMACPP_URL` | https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md |

### Connecting a local model

Commands, from a checkout as `node bin/free-sidekick.mjs`:

- `local list --runtime lmstudio|llamacpp|ollama` lists the models the runtime reports. It sends no inference request.
- `local use <model> --runtime <runtime>` sends one synthetic function-calling request to LM Studio or llama.cpp. For Ollama it checks installed weights and advertised tool support; use `probe ollama` for a live read. It saves the selection only if the model answers with the requested tool call. A model that is not listed, replies in text, or is refused by the runtime is not saved.
- `connect local --workspace <project> [--runtime <runtime>] [--model <id>]` checks a named runtime, or each runtime in turn when none is named. `--model` is exact: with `--runtime` it names that runtime's model, and without `--runtime` it is the original Ollama flag, so it never selects a model of another runtime. A named model that is missing or fails is reported, and no other model is tried. Without `--model`, discovery tries at most three listed non-embedding models of LM Studio or llama.cpp. It then runs a real delegation that reads a verification code, and registers the project only after a verified receipt names that runtime and model.
- `probe <route-id>` repeats the delegation check. `doctor` shows why a selected runtime is not connected.

Startup only checks that the runtime lists the selected model; it runs no inference, so a model load cannot delay MCP initialization. The evidence gate is the tool-use probe. `local use` and `connect local` run it before saving anything, and LM Studio and llama.cpp routes run it once per process before the first request that would send them task data (the catalog shows `toolProbe: pending` until then). A model that fails the probe receives nothing, the route is withdrawn, `doctor` shows why, and Minions checks again after 30 seconds. Every local request has one deadline that covers the response body, so a runtime that sends headers and stalls times out. The probe limit is 30 seconds (`SIDEKICK_LOCAL_PROBE_MS`).

### Keeping a task on the laptop

For a local screenshot task, check the selected route's effective capabilities for `vision`. Minions can recognize vision on Ollama models that also advertise tools. The current LM Studio and llama.cpp integrations establish text tool use only, even for a model whose name mentions vision. If local image support is unavailable, report that to the user before considering a hosted worker.

Before sending private files, verify that the runtime itself runs inference locally and has cloud forwarding disabled. For Ollama, a loopback API can serve cloud models. For a local-only setup, set `OLLAMA_NO_CLOUD=1` in the Ollama server environment with the user's agreement, restart Ollama, and check its startup log for `Ollama cloud disabled: true`. This server setting also disables Ollama web search. [Ollama local FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) Fallback behavior is explicit. An ordinary delegation, with no `onlyRoute`, may try a connected local route among the others and may fail over to a hosted route or the native fallback. Use `onlyRoute: "local"` when the work must stay on this machine: it accepts any connected local route, fails over only among them, and never contacts a hosted provider, OpenRouter discovery or a native subagent. `onlyRoute: "lmstudio"` (or another route ID) pins one runtime with no failover. If nothing local is connected, or every local route fails, the result is `unavailable` with the reason; report that to the user and do not retry elsewhere without their agreement. Selections persist: the model and loopback origin saved by `local use` or `connect local` are read by every later session, including an aliased llama.cpp model ID, and `local off` clears them.

### Identifying a runtime Minions does not know

1. **Trigger.** Start when the user names a local runtime, asks for private or offline inference, or asks you to find what is installed. For a named runtime, check that runtime first. For a general discovery request, use `local list --runtime <runtime>` for the three known runtimes and check installed CLI names or the local configuration for others. Use the documented loopback endpoints.
2. **Official source.** Find the runtime's own documentation or repository through its project site. A search result, a catalog row or a model card is a lead, not evidence. Record the default port and bind address, the HTTP protocol, how tool calling is switched on, the model-list endpoint and whether it can forward requests to a remote service. Examples: llama.cpp tool calls depend on the server's chat template (`--jinja` in older builds), LM Studio lists downloaded models and loads one when it is first requested, and Ollama tags such as `-cloud` run on a remote service and are refused.
3. **Protocol and port.** Minions supports runtimes that serve OpenAI-compatible `POST /v1/chat/completions` with `tools` and return `tool_calls`. A runtime with only a native protocol needs an adapter. Take the port from the official documentation or the local runtime configuration.
4. **Scope.** Requests go only to `http://127.0.0.1:<port>`, `localhost` or `[::1]` (no path, credentials, TLS or redirect). A different address, even a LAN host the user trusts, is refused by design. If the runtime listens on another interface, say that the exposure belongs to the user's setup and that Minions still connects over loopback.
5. **Model availability.** List installed models with `local list`. Ask which model to use and prefer a small instruction-tuned model with documented tool support. Embedding models do not apply. The runtime may take a long time or a lot of memory to load a model.
6. **Consent.** Starting a runtime, downloading a model, loading it into memory and changing a saved selection need the user's agreement. Using a model that is already running is covered by their request to use local inference. Project data stays on the machine only when the runtime itself is local, so confirm it has no cloud or proxy setting before sending private files. `confidential: true` does not make a remote-backed model local.
7. **Verification.** Run `local use`, then `connect local --runtime`, then check the receipt's `served.provider` and `served.model`. Open a project delegation with a short synthetic log and compare the cited line with the log. Report the route, the outcome, the failed step and any usage the receipt shows. Never report a runtime as connected from a model list, a port that answers, or a capability claim in the model's metadata.
8. **Memory.** Minions saves only the model name and a loopback origin in `~/.free-sidekick/settings.json`. `local off --runtime <runtime>` clears the model. Save an observed capability, such as a missing tool call on a specific model, with `capabilities note <route-id> <capability> supported|unsupported --source <official-https-url>`. Save public findings about a runtime with `providers note`. Keep prompts, file contents and project names out of notes.
9. **A runtime with no route.** Adding one is a code change in `local-runtimes.mjs`: its ID, default loopback origin, model-list shape and the shared tool-use probe, plus tests that use an independent loopback HTTP fixture. Do it only when the user authorizes the change. Report the missing adapter if they do not.

## Reporting a Minions problem

Use this when Minions itself is at fault: a route that fails for a reason the receipt does not explain, a setup step that does not work as documented, a misleading or missing receipt field, or a defect the user asks you to report. Do not report the user's own project, a provider's rate limit or quota (those are expected), or anything you have not investigated. Never file on your own: every issue needs the user's explicit agreement to its exact text.

### Investigate first

1. Reproduce with the smallest synthetic input, such as a five-line fake log, never the user's files. Run `free-sidekick doctor --workspace <project>` for setup problems.
2. For an existing delegation, run `free-sidekick feedback evidence <delegation-id> --workspace <project>` to extract a local preview of route IDs, outcomes, reason codes and request counts. Read the receipt: `status`, `reasonCode`, each attempt's route, model and reason code, and `sourceLines`. Check whether REFERENCE.md, MODELS.md or the docs already describe this as a known limit.
3. Decide the area (`delegation`, `providers`, `capture`, `usage`, `install`, `docs`, `other`) and write a proposed fix only if you can name the cause. A suggestion is welcome. A guess presented as fact is not.
4. Look for an existing report before drafting: `free-sidekick feedback submit` and the preview's search link both check, but a quick look at open issues saves the user a step.

### What goes in a report

Safe: Minions and Node versions, platform, host, route IDs, status and reason codes, counts, timings, capture IDs, and short log lines that contain no private data. Never include: API keys, tokens, account IDs, prompts or task text, file contents, capture bodies, absolute paths, usernames, emails, or anything from the user's project beyond a short synthetic reproduction. `feedback preview` redacts keys, tokens, URL credentials and queries, emails, the user's name, and absolute paths, but it cannot recognise private prose. Read what you pass in.

### Preview, consent, submit

1. Write the fields to a JSON file in the OS temp folder, not the project, with `title`, `summary`, optional `expected`, `evidence`, `fix`, `area` and `host`. Run `free-sidekick feedback preview --input <file> --workspace <project>`. From a checkout use `node bin/free-sidekick.mjs`.
2. Show the user the preview exactly as printed: destination repository, title, body, what was redacted and the consent token. Do not summarize it. Ask one yes-or-no question about filing this issue. If they want changes, edit the fields and preview again, because any change produces a new token.
3. Only after a clear yes, submit in this order:
   - **Host GitHub tool.** If the host already has a GitHub connector or tool, search the repository's issues for the report key and the title words first. If nothing matches, create the issue with the previewed title and body unchanged, then run `free-sidekick feedback record --consent <token> --url <issue URL>`.
   - **GitHub CLI.** Otherwise run `free-sidekick feedback submit --consent <token>`. It uses `gh` when installed and signed in, checks the local record and GitHub for duplicates, and creates the issue.
   - **Browser.** Without `gh`, `submit` prints a prefilled issue link. Give it to the user. They review the form, tick the confirmation box and press Submit, so you never click it for them or enter credentials. Afterwards run `record` with the issue URL they report.
4. A repeated `submit` for the same token files nothing. Exit code 2 means a possible duplicate: show the matches and suggest adding to that issue. Rerun with `--allow-duplicate` only if the user says this is a different problem.
5. Report the issue URL. Do not add labels or assignees, comment on other people's issues, or file again for the same problem in this session.

If the repository returns 404 the reporter lacks access, which for an invited beta means accepting the repository invitation. Guide them to do that signed in, and keep the preview text for when it works. In a non-interactive run there is nobody to consent, so print the preview and stop.

## Dependency license inventories

For dependency license inventories, look up individual identifiers locally in the pinned license and exception catalogs. Preserve the field role and deprecation flag. Resolve custom references from the supplied inventory. A worker can explain ambiguous rows using those facts and the original declaration. For an upgrade, run the same expressions against both pinned validators and keep the unchanged failures as controls. In one Groq trial the first answer missed both persistent failures. A row-by-row follow-up classified all five expressions correctly but substituted nonbreaking hyphens in the identifiers. Copy exact expressions from the verified rows. [Validator upgrade trial](sidekick://benchmarks/topics/checking-whether-expression-validation-catches-deprecated-ids/diagnosing-a-validator-upgrade-from-a-catalog-diff)

## Release contributor counts

For release contributor counts, pin the commit range and mailmap, verify history coverage and count author pairs locally. When delegating release-note wording, share aggregate figures and specify which roles the count includes. Commit counts, distinct identities and unique people measure different things.

For a successful GitHub Actions job with an optional failing check, look up the step ID in the exported steps context. First check the workflow for an explicit step ID. If it has only a display name, use the matching job log to look for execution evidence. If the label repeats inside the job, use the run attempt and neighboring steps to identify the occurrence. Even the same command may run after different builds. When several runs reuse a step name, match both the run ID and the complete step ID. Check the actual fields on that row before accepting a worker verdict. Cite its `outcome` for the result before step-level `continue-on-error` and its `conclusion` for the result after the policy. If the export contains only a successful conclusion and permits failures, the underlying result remains unknown. For an aggregate failure-rate claim, count each run once and keep missing outcomes in the denominator. Compare the confirmed and maximum possible failure counts to the requested threshold. At an exact boundary, “at least” and “more than” can yield different verdicts. [Green job example](sidekick://benchmarks/topics/did-lint-fail-in-a-green-github-actions-job) and [failure-rate replay](sidekick://benchmarks/topics/did-lint-fail-in-at-least-half-of-the-green-github-actions-runs)

## CI test retries

For Maven Surefire XML, count testcase elements, final outcomes and retry elements locally. Compare the declared suite totals with the observed cases. For retry comparisons, extract the XML tag, exception class, assertion message and first test-class frame. Name the column being compared and count distinct observed values locally. Send excerpts to a worker when the remaining question needs interpretation. When combining reports, preserve each testcase occurrence and its source file. Compare file digests and logical case keys separately. Execution counts need run or shard provenance. The whole build verdict needs build-level evidence. If recovered tests coincide with a failed Maven job, inspect the effective `surefire.failOnFlakeCount`, the runner's cumulative flake count and the final Maven status. A positive threshold triggers at equality. Zero disables this check. For Surefire retry timing, a recovered testcase reports the successful attempt's duration. An exhausted testcase reports the first attempt's duration. Obtain per-attempt timings before estimating time spent retrying.

### Explaining a Playwright exit after retries

From the Minions checkout, run `node bench/read-playwright-report.mjs REPORT.json` on a Playwright JSON report. The output keeps case counts, runner error count and cases other than ordinary expected passes. When the runner error count is positive, append `--runner-error 0` to read the first message and source location. The index is zero-based. A global setup failure can leave all case counts at zero. Keep each project ID with the source test and preserve repeated occurrences when comparing matrix jobs. Pair each relevant case's expected status and outcome with its ordered attempt statuses. An expected failure can pass on every attempt and make the job fail. When the report shows flaky cases and zero unexpected cases, check the runner exit code, invocation and effective `failOnFlakyTests` setting before attributing the exit to a recovered retry. If CI policy evidence is missing, report the case outcomes and leave the reason for the exit open. [Playwright retry experiment](sidekick://benchmarks/topics/why-playwright-ci-can-fail-after-a-retry-passes)

### Finding slow tests in JUnit reports

From the Minions checkout, run `python bench/survey-junit-timings.py --report results.xml` for unqualified JUnit XML. The command returns the slowest timed cases with one-based suite and case indexes. If the user only needs the maximum duration or tie count, add `--summary` and read the result directly. `casesAtMaximum` counts timed cases only. A value of 1 establishes a unique overall winner only when `overallRanking` is `unique`. Add `--exclude-skipped` when the question excludes cases marked skipped. For a count of recorded durations on failing cases, use `--report results.xml --failure-times`. It counts positive, zero, missing and invalid times separately for unqualified testcase children of unqualified testsuites with a direct failure or error element. For a recorded-zero fraction among valid timings, divide zero by positive plus zero. If there are no valid timings, the fraction is undefined. Report recorded zeros as such. An inference about actual instantaneous execution requires independent timing evidence. Check `outsideSuiteLayout` for testcase elements the parser could not rank. Return all occurrences tied at the cutoff and count missing or invalid durations separately. If timing coverage is partial, describe the result as the slowest *timed* case. For a root-cause question, send the worker only the selected cases and relevant diagnostics. Read `overallRanking` for the local verdict (`unique`, `tied`, `unknown` or `no_cases`). When any case is missing, invalid or outside the supported layout, the overall winner is unknown. Verify any worker claim about an overall tie against those counts.

### Missing failures in JUnit dashboards

From the Minions checkout, run `python bench/survey-junit-duplicates.py --report PATH_TO_JUNIT_XML` to emit one UTF-8 JSON line per testcase failure or error. Suite and case indexes retain occurrence identity. To choose among long diagnostics, add `--index`, then use `--case SUITE CASE` on the same report with the same retry setting. If you already know the positions, go straight to the case. If only one case has diagnostics and you need its details, read the rows directly. Requesting its index first adds bytes and a second command. For Surefire retry investigations, add `--include-retries` and inspect each diagnostic kind. Read both the message attribute and the diagnostic body. Either can contain the only explanation. For diagnostics with child elements, read the ordered `parts` for the stack trace, stdout and stderr. The top-level `text` holds leading text, and a part can carry trailing text in `tail`. A flakyFailure or flakyError records a failed attempt on a case that later passed. Read short output directly. For a large report, select the relevant rows for a worker and verify its finding against the XML. Check stderr for partial coverage. When the helper reports unvisited testcase elements, inspect their XML layout before interpreting an empty or partial list. For converted reports, trace a failure by suite and case identity back to the original report. Distinct cases can share a message, and conversion can drop source line numbers. Suite-level logs and counters can also record problems. When dashboard totals disagree with case details, run `python bench/check-junit-counters.py results.xml` and cite the declared count, affected cases and diagnostic count for the same leaf suite. For the reason a specific test was skipped, run `python bench/survey-junit-duplicates.py --report results.xml --skipped-only`. Quote the recorded explanation or say the cause is unknown. To audit suite skip totals, run `python bench/check-junit-counters.py results.xml --skips`. A null declared count means the suite supplied no numeric skip total. When a leaf suite also declares disabled tests, use the disabledDeclarations entry to report the disabled attribute, skipped attribute and number of cases with a skipped element separately. Adding the counters can double-count cases. Identify the producer's counting rule before deriving a combined total.

When a dashboard and raw report disagree, group testcase records locally by class and name within the report and preserve their order. Compare outcomes for repeated identities. For a public GitHub XML artifact, pass a blob or raw URL with a line range such as #L54-L55 in publicDocs. The worker receives those lines as text with their original coordinates. For converted reports, give a worker the matching records from both the original and converted files with their coordinates if interpreting the difference takes a broad read. Check the job exit status separately.

### TAP report triage

For a TAP report, check the runner exit status and parse the report locally. A line such as `not ok 1001` identifies test point 1001. Inspect its TODO directive and the test plan before counting failures. If the parser flags a structural problem, send the worker the diagnostic and the relevant plan and result lines. If the exit status is missing, report the parser's verdict and leave the job outcome unknown. [Public parser fixtures](sidekick://benchmarks/search/malformed%20report) and [Node runner replay](sidekick://benchmarks/find/replay-tap-todo.py)

### Can we combine these coverage reports?

Check the source revision or file digest, the measured file paths, and whether every job collected statement or branch coverage. For matching sources, combine executed line identities per file and count their union against the common executable lines. Counts or percentages alone leave the overlap unknown. For branch coverage, compare the executed source-to-destination line pairs as well. A single run enabling every mode can cover all the same statements while skipping branches that separate runs exercised.

Run the coverage tool locally for this calculation. If interpreting many job reports needs a worker, send the relevant revisions, paths, missing lines and missing branches with their job IDs. Ask the worker to cite which job supplies each disputed line or branch. If the revisions differ, rerun against the target revision before claiming coverage there. [Coverage merge replay](sidekick://benchmarks/topics/combining-line-coverage-from-overlapping-shards)

### Python unittest matrix coverage

A successful method can iterate over an empty matrix. For an exact case count, check a loop counter or complete case-level result events. In a flat subtest matrix, collect skips as well as successes, failures and errors. Keep the count unknown if the run reports only method totals. [Subtest coverage replay](sidekick://benchmarks/search/passing%20unittest%20summary)

## Release rollback reviews

For rollback questions, collect revert subjects and target mentions locally. Compare commit IDs before adding counts from different searches. Give a worker the grouped evidence when release-note wording needs review. Verify the patch or deployment separately if the question concerns an actual rollback.

## Reviewing Git push options

For `push.pushOption`, collect the actual push flags and the ordered values from `git config --show-scope --get-all push.pushOption`. Preserve empty entries. If the command supplies explicit push options, their order determines what is sent. Otherwise, a higher-priority empty configuration entry can clear inherited options. Use the local receiver replay to check synthetic settings; share only the option values needed for the question. [Receiver replay and worker trial](sidekick://benchmarks/search/configured%20options%20receiver)

## Repository language inventories

For language shares, collect classifications and byte sizes for the files in scope. Extension counts alone can identify candidates. When files share a content hash, retain their paths and applicable overrides before reusing a language label. For ambiguous cases give the worker the filename, relevant content and applicable repository overrides, and check its reasoning against classifier output. For a batch, require the original file ID, a label or unknown, and one exact substring per excerpt. Validate IDs before joining results to files, then check each quoted clue against its source row.

## Reviewing Python import origins

For a dependency inventory, look up the exact package file in the installed distributions' file lists. Several distributions can contribute to one top-level namespace. For a runtime issue, obtain the module origin in the affected interpreter and compare it with the installed file location. A project copy can take precedence. Share the minimal path evidence with a worker if the discrepancy still needs interpretation. [Runtime import comparison](sidekick://benchmarks/search/python%20application%20actually%20import)

### Conditional Python dependencies

For a resolver conflict, collect the exact version pin, selected extras and target marker environment. Keep each active requirement and its version constraint, even when several rows name the same distribution. Check the resolver verdict with the original selection and with the disputed extra removed before attributing the conflict. [Marker and resolver comparison](sidekick://benchmarks/search/python%20dependency%20requirements)

## Package inventories

Count lockfile locations, distinct package names and name/version pairs locally before delegating an inventory claim for review. Include the scope with the counts. For claims about shipped dependencies, inspect package manifests inside the exact published archive.

For a case-collision review, scan the ZIP member index locally, including directory prefixes. Give the worker the full candidate paths, their original spellings and their member positions. Identical basenames in different directories can be legitimate. When the claim concerns surviving file contents, inspect the original payloads and verify extraction order on the target volume. [Wheel inventory and extraction replay](sidekick://benchmarks/topics/can-a-wheel-s-file-listing-hide-case-only-path-differences)

### Verifying npm package versions

For a release inventory, read the version at the exact manifest path in the tarball. For a CommonJS runtime question, resolve the installed specifier from the actual caller and check the returned path. If a manifest subpath is blocked, walking up from the entry point can stop at a nested build manifest. Compare its path with the package root before using its version. A declared name can resolve to a different installed copy, and package exports can block a manifest lookup even when the file shipped. If a worker reviews an ambiguous case, include the caller, installed name, expected path and observed resolution or error. [Archive-wide lookup results](sidekick://benchmarks/search/commonjs%20lookup)

## Combining CI line coverage

Match the source revision, file identities and executable lines across shards. For separate checkouts, inspect the paths retained after combining. Two absolute paths can leave one source file split into two partial records. Record paths relative to a consistent project root when the source and revision match. Compute the union of covered file/line pairs locally. When a dashboard retains only percentages or counts, ask which overlaps are known before reporting a combined percentage. Use a worker to review disputed interpretations after collecting the line sets or bounds.

## Selecting cases for worker review

On a labeled validation set, count how many local errors fall inside the subset you would send. Every error outside that subset survives even a perfect worker review. Compare decisions by item ID and report errors corrected and introduced separately. For unlabeled data, sample some cases where the rules agree before estimating the benefit of disagreement-only review. When predicting PR labels, distinguish a changed documentation file from the project assigning a documentation label. Release notes often accompany implementation changes.

## Reviewing held-out evaluation data

Decide what should be unseen at evaluation time. If the same fixture is labeled under several rules, assign its fixture ID to one partition and score each rule/fixture pair separately. Count held-out rows whose fixture occurs in development and report the fraction with its denominator. Exact ID checks can miss similar content stored under different IDs.

Count held-out examples by rule and expected outcome, including zero counts. Before claiming a worker detects failures for a rule, check that the evaluation includes failures for that rule. If the interpretation is disputed, give the worker the counts and the proposed claim. Verify its numerator, denominator and cited rows locally before publishing.

## Attributing CI errors across retries

Match the run or attempt ID and stage on the diagnostic to the failed exit. Buffered stderr may appear after the next attempt starts. When only the exit is recorded for the requested attempt, cite it and ask for that attempt's stderr. Read collector headers as definitions of scope. For a claim that an error occurred, quote an event row with the matching attempt, stage and severity. If none matches, complete coverage supports absence within that scope. With dropped records, emission remains unknown. An exit code alone leaves the cause unknown. [Paired retry evidence](sidekick://benchmarks/topics/can-the-first-project-prompt-distinguish-a-failed-stage-from-its-cause)

## Counting matching log lines

When a worker already has the logs, ask it to call `search_text` with the literal and `countOnly: true`. It returns `matchingLines` and `scannedLines` for the supplied inputs. Verify the worker's answer against the receipt's `countEvidence`. Each entry records the literal, file scope, range arguments and tool totals. For a count scoped to one GitHub line-range excerpt, `scannedRange` gives the inclusive original line numbers checked. Limit any absence claim to that range. A null file means all supplied inputs. Counts include each supplied copy of a row. When excerpts from the same download share lines, a combined count carries `overlappingInputs: true`. Use disjoint ranges for unique source-line totals. If `countEvidenceTruncated` is true, the receipt omitted one or more entries. For the total number of non-overlapping occurrences, use `countOccurrences: true`. Its receipt includes `occurrences` alongside the matching and scanned line counts. A line containing the marker twice contributes one matching line and two occurrences. For a field value such as a severity column, set `fieldNumber` to its one-based position. Spaces and tabs delimit fields. The receipt counts exact, case-sensitive field matches and reports rows missing the field in `missingFieldLines`, included in `scannedLines`. Check whether the header layout varies. A shorter header can put a message word in the requested column while `missingFieldLines` stays zero. Use a format-aware parser for mixed layouts. If the requested value must occur verbatim and matches only a few rows, count matching lines across the input and inspect every candidate in its header context. Compare the number of distinct candidate rows examined with `matchingLines` before claiming an exhaustive count. On one input, request `sampleLimit` from 1 to 6 to include matching source line numbers in scan order. When `sampleLines.length` equals `matchingLines`, the list covers every matching row. For ordinary paged terminal searches, a full attempt receipt includes up to 12 `terminalSearchPages`. Within an attempt, the same query number denotes the same literal. A null start line uses the scan direction’s default. A non-null `nextLine` is the inclusive continuation. Check whether a later page for that query followed it. If `terminalSearchPagesTruncated` is true, later calls were omitted. For a per-file breakdown, name the file on each call. A starting line is inclusive, and `reverse: true` scans toward the beginning. For an explanation of a match, run an ordinary search for its citation.

## Ranking alert reach across workers

Assign whole UTC hours to workers when ranking hours by distinct reporting IDs. Ask for the hour, its distinct-ID count, its peak distinct count in one second and the time of that peak. If workers split an hour, the same ID may appear in several slices. With counts alone, report bounds from the largest slice count to the sum. For two slices with a known overlap, subtract that overlap from the sum. For an exact count across arbitrary slices, merge ID sets or recompute by whole hour. [Full-archive comparison](sidekick://benchmarks/topics/which-hour-reached-the-most-nodes-and-which-had-the-sharpest-alert-burst)

For a threshold over any 60 consecutive seconds, assign each window to the worker that owns its end second and include the preceding 59 seconds at the partition boundary. Ask for the distinct-ID count and both endpoints of the winning window. Check whether a clock-minute bucket would change the alert decision. [Rolling-window replay](sidekick://benchmarks/topics/would-a-clock-minute-summary-trigger-the-same-fleet-alert-as-a-rolling-minute)

## Investigating a node that stopped alerting

When several alerts share a timestamp, retain their original order. For a gap between grouped seconds, ask the worker for `[elapsedSeconds, earlierGroupLastRow, laterGroupFirstRow]`. Verify both row numbers: equal timestamps can give the right duration with the wrong source record.

Check the archive coverage, the node ID at both endpoints, and which event types the query included. Search for other records from that ID inside the interval. A single same-node record disproves silence across the whole interval. To establish downtime, request independent evidence such as a power monitor and report only the interval it covers. Activity on a neighboring node cannot establish the target's status.

## Checking a gap between log records

Preserve both original rows. Calculate the elapsed seconds from epoch fields or timestamps with explicit UTC offsets. Equal local times can be half an hour apart across an offset change. Apply the exact threshold operator to the result: a gap of 1,800 seconds clears a “greater than 1,800” check, while 1,801 triggers it. Cite the policy as well as both timestamps. For terminal captures, request the literal form `<terminal>:N` so older installations can attach the original rows too. If the log supplies only local times in a repeated hour, report the ambiguity.

## Investigating a recurring job at a clock change

Collect the local schedule, IANA timezone, scheduler version and gap/overlap settings. Enumerate the matching UTC instants locally, then query the configured scheduler for its next two times. If the second timestamp repeats the first, query again at the first instant and one second later to locate the boundary.

To investigate an actual skipped or duplicated job, match scheduled instants with dispatch records and job or attempt IDs. A worker can review a large execution log for those IDs and cite the matching lines. With only schedule calculations, report which times the scheduler returned and leave the execution count open.

## Reviewing a normalized lookup key

Build the old and proposed indexes with the same source records and the insertion order used by the application. Query both with the original labels and compare the returned record IDs. Count shared keys, overwritten records and queries that changed result separately. If insertion order can vary, replay an alternate order. To estimate how often users encounter a changed result, weight the affected queries by observed usage.

## Reviewing aggregate-rate claims

Calculate crude rates from summed numerators and denominators. For a comparison under a common mix, apply the same explicit group weights to each set of within-group rates. For a short table, do the arithmetic locally. If the interpretation is disputed, give the worker the verified rates, weights and study design, and ask which claims those observations support.

## Reviewing percentile targets with missing measurements

Specify the population, percentile convention and threshold. For nearest-rank p95, count records at or below the target and compare with the required rank. If unknown records are included in the denominator, compute the verdict with all unknowns below the target and again with all above it. When these differ, report how many unknown records would have to meet the target. A worker can explain the bounds from those counts.

## Reviewing a data join

For keep-first or keep-last deduplication split across workers, attach the global position from the requested input order to each candidate. Have the parent select the minimum or maximum position per key locally and carry its record ID and value together. Worker replies can arrive out of order.

For a place-name join, count how many source records match each proposed key before attaching observations. Narrow an ambiguous name by country and region when available. If multiple records survive, return their stable IDs and ask for a distinguishing field. [Gazetteer replay](sidekick://benchmarks/topics/resolving-ambiguous-place-names-in-a-gazetteer)

State which input rows must survive. Count input rows with zero, one and multiple matches for each candidate key. Verify the proposed join type against those counts. To check whether two keys match the same records, compare the matched row identifiers for each input row. For a short SQL contract with a known key, generate the join directly and check it locally. A large validation dataset can still fit a small generation task. For a proposed SQL correction, ask for a counterexample and execute both expressions on that input. In a six-expression week-key review, the worker flagged two equivalent implementations as faulty.

When a merge duplicates records, group each input by the proposed key locally. For a key appearing L times on the left and R times on the right, an inner equality join produces L x R pairs in that group. Check repeated placeholders and keys merged by normalization. If their meaning needs investigation, send the worker the identity rule and one group's source IDs from each side. Ask which pairs the proposed key adds and which intended pairs dropping that group would lose. Compare its answer with the actual ID pairs, then check unmatched IDs across the full dataset in the direction the application consumes. [Shared placeholder in map layers](sidekick://benchmarks/topics/matching-natural-earth-features-across-map-scales) · [Normalized display keys](sidekick://benchmarks/topics/checking-the-number-of-matches-after-normalizing-join-keys)

When a child row determines whether its parent contributes to a total, identify qualifying parent IDs first. Check the sum against those parent records. Two different parents can have equal measure values. For a worker-written query, supply the schema, dialect, matching rule and empty-result behavior. Run a fixture with repeated children, equal-valued parents and a near match excluded by the rule. In the SQLite label study, both candidate queries agreed on 190,632 labels, but a lowercase prefix separated them on five places. [Join totals](sidekick://benchmarks/topics/auditing-totals-after-joining-multilingual-labels) · [SQL repair fixture](sidekick://benchmarks/topics/testing-the-sql-repair-with-a-distinguishing-fixture)

## Reviewing ranked and paginated results

Establish whether top N means exactly N records, all records tied at the boundary, or the first N distinct scores. Apply the eligibility filter before ranking. Keep the score alone in the ranking window when equal scores must share a rank. Use a stable ID for the final display order. Check membership by ID at a tied cutoff. [Top-N replay](sidekick://benchmarks/topics/reviewing-a-top-n-report-with-tied-values)

When a report uses a ranking to identify a labeled record, check the label directly. For example, to compare the largest city with the capital, keep every city tied for largest and compare their IDs with all capital-flagged IDs in the same group. Count groups missing a flag separately. Return the totals and the disputed records with their IDs so the parent can verify the finding in a few lines. [City and capital replay](sidekick://benchmarks/topics/checking-whether-the-largest-listed-city-is-the-flagged-capital)

For a paginated source, compare the ordered IDs against an unpaged result from the same snapshot if available. Exercise a tie across a page boundary using the actual sort directions. If scores can change between reads, check whether the source provides a fixed snapshot. A scan can return the expected number of rows while repeating one ID and omitting another. For a disputed continuation query, give the worker the sort keys, last cursor and a few adjacent rows. Execute its proposed predicate and verify the next IDs. [Tied cursor replay](sidekick://benchmarks/topics/auditing-a-ranked-api-cursor-for-missing-records) · [Changing-source replay](sidekick://benchmarks/topics/auditing-a-cursor-while-the-source-changes)

## Triaging browser text-contrast findings

Check simple threshold comparisons locally. For a batch with disputed exceptions, give the worker stable row IDs, the exact rule being tested, measured contrast ratios, computed font size and weight, visibility, and the control's enabled state. For backgrounds that vary behind the text, include the measurement coverage. A single passing pixel leaves the rest unresolved.

Ask for one verdict per row and the observation that supports it. Keep an out-of-scope result distinct from a pass: SVG text, for example, lies outside ACT rule afw4f7 for HTML text nodes. Recheck exceptions against the rule and return incomplete measurements to the browser for inspection. The published trials measured classification quality on supplied facts. Host-token savings remain unmeasured.

## Checking accessible button names

For ACT rule 97a4e1, inspect exposed button roles and their computed accessible names in the browser. Check the DOM input type to exclude image buttons from this rule. Record each remaining button with an empty name. An enabled, focusable button can retain its button role despite an explicit role of none. Inspect the computed role before dismissing a finding.

One headless Edge replay matched all 17 published fixture outcomes. A worker reading blinded HTML matched 16/17 on its completed attempt. If a worker helps explain a disputed result, give it the observed role, name and relevant DOM attributes, then verify its explanation against the inspected element. Other rules and browsers need their own checks.

## Resolving Node package entry points

For Node package entry points, run `import.meta.resolve` or `require.resolve` from the consumer with its actual Node version and condition flags. Give the worker the resolved path and ordered export map if the result still needs explanation.

## Checking performance claims

For performance reviews, ask for the observed change and the line containing comparable measurements. Report missing timings as unknown. A plan change or a target speedup alone supports no claim about measured latency.

## Checking documentation claims

When reviewing a documentation claim, check what the cited passage establishes about the named objects and process. Different file hashes establish a byte-level difference. Two scans can still depict the same object. If the passage leaves both answers possible, report unknown.

### Reviewing generated documentation changes

Compare published files by path and content hash locally. If many pages appear to differ only in a version label or heading ID, reproduce those exact edits and verify the resulting bytes against the new files. Give a worker the remaining passages and ask which behavior claims need a runtime check. Keep removed IDs in scope when reviewing links. [Generated documentation comparison](sidekick://benchmarks/search/generated%20documentation%20pages)

### Reviewing HTML entity decoding

For a parser migration, identify where the input comes from: raw HTML, a quoted attribute, a text node, or text already returned by a parser. Test the same reference in the original context and in the proposed decoder. Include a semicolon-terminated control and an unterminated spelling followed by an ASCII letter, digit or equals sign. Give the worker the exact input spellings and ask it to predict both values. Compare those predictions with the parser output. [Named character reference replay](sidekick://benchmarks/search/reviewing%20html%20entity%20decoding)

### Extracting syntax-highlighted code

Extract a code block by concatenating its text nodes in document order with their existing whitespace. Check the result before adding separators or decoding entities again. For Python examples that parse independently, compare syntax trees with source locations excluded and compare changed literal values against the original. Keep incomplete fragments and interactive transcripts separate from standalone parse failures. Give a worker one changed example when its behavioral effect needs interpretation. Verify its proposed check fails on the altered extraction and passes on the original. [Code extraction replay](sidekick://benchmarks/search/preserving%20code%20across%20syntax-highlighting%20spans)

### Checking documentation discoverability

For each new page, collect incoming links separately from its outgoing links. Resolve each link from the referring page, then look up the decoded fragment among IDs and named anchors on that destination page. An anchor on a third page can mask a broken link if the audit pools anchors across the site. Run the corpus check locally and give a worker the referring URL, resolved destination and unmatched fragment when a failure needs interpretation. [Fragment lookup replay](sidekick://benchmarks/search/fragment%20lookup%20scope) Give a worker the added and removed references, their direction, and which link forms were checked. Claims about external bookmarks or deployed navigation need evidence from those sources. [Incoming link audit](sidekick://benchmarks/search/new%20documentation%20page%20discoverable)

### Checking platform availability

For a named API, search the documentation for that symbol locally. Read the availability declaration and its indented paragraphs together. A minimum OS version can apply to an interface while particular operations require a newer kernel. In a compatibility matrix, keep the symbol, declared minimum, qualification and original line range together. Delegate ambiguous passages in batches if they need interpretation. Leave an operation-specific minimum unknown when the documentation gives no number. [CPython availability survey](sidekick://benchmarks/search/reviewing%20platform%20availability)

### Reviewing repeated issues in release notes

Group entries locally by release and issue number, keeping each distinct body, its section and original lines. When several entries share a key, ask a worker which changes each passage describes and verify its citations before merging them. Identical issue numbers can cover changes to different parts of the release. [CPython release-note survey](sidekick://benchmarks/search/deduplicate%20notes%20by%20issue)

## Reviewing context-manager cleanup

For context-manager cleanup, follow ownership from construction through exit. Verify wrapper state, underlying resource usability, output finalization and exception propagation independently. Include caller-supplied resources when the API accepts them. [Resource ownership replay](sidekick://benchmarks/topics/checking-resource-ownership-after-a-context-manager-exits)

## Reviewing mutable-default warnings

For mutable-default warnings, ask which object is mutated and when the function is defined. Check repeated calls on the same instance and a fresh instance. Ask for the expected output under the stated contract, then compare it with the observed output locally before acting on a fix recommendation. Copying a mapping, caching a class and counting within one enclosing operation have different consequences. [Mutable-default survey and controls](sidekick://benchmarks/topics/reviewing-python-mutable-default-warnings)

## Reviewing email attachments

For email attachment handoffs, inventory MIME parts locally and distinguish inline assets from deliverable files. Keep the MIME path and type for unnamed or duplicate filenames. Check external-body references and parser defects before concluding that a file arrived or is missing. When the wording needs interpretation, give the worker only the authorized body excerpts and corresponding filenames. Verify each claim about which version arrived or was promised against the same message. [Attachment triage and corpus replay](sidekick://benchmarks/topics/email-attachment-handoff)

## Checking Git ignore rules

For known untracked paths, use Git to check ignore status and retrieve the rule with verbose output. A verbose match can be a negated pattern. Inspect ancestor directory exclusions before changing an exception. If the question concerns already tracked files, check index membership separately. For inventories, pass the candidate paths to `git check-ignore --no-index --verbose --non-matching -z --stdin` and parse four NUL-delimited fields per path. Keep explicit exceptions separate from paths with no matching rule. [Template survey and replay](sidekick://benchmarks/topics/checking-ignore-rules-for-a-repository-inventory)

## Reviewing Git line endings

Use `git ls-files --eol` for the index, current working file and attributes. Keep a predicted fresh checkout separate from the observed working bytes. If the distinction affects an edit, verify checkout bytes using a separate temporary destination. For release archives, compare the shipped member bytes with their tree blobs and record the archive-generation settings. Line-ending conversion and revision substitution can both change bytes while preserving paths. [Line-ending replay](sidekick://benchmarks/topics/reviewing-git-line-ending-policy-across-checkouts)

## Reviewing clean merges

Run the same behavior check on the merge base, both parents and the merged result. Compare individual check IDs and diagnostics across states. A red parent can mask a different failure introduced on merge. Confirm that each relevant check actually ran. When the interaction needs interpretation, give the worker the relevant changes, the contract and the four outcomes. Check any proposed fix against the contract boundary. [Clean merge replay](sidekick://benchmarks/topics/reviewing-behavior-after-a-clean-merge)

## Reviewing trace latency

Group spans by trace and parent, clip direct-child intervals to the parent window, and compute their union locally. Use the packaged survey-span-overlap.py replay with --file on a local OTLP JSON export to select parent IDs and interval totals. Use --top N to bound the handoff by the largest excess of summed child duration over covered wall time. Keep the total overlappingParents count with the selected rows. Share only the authorized evidence needed to explain the overlap. Report missing parent windows separately. Even when every observed parent link resolves, qualify the result as coverage of the supplied spans. Uncovered wall time needs additional evidence before it can be attributed to processing or waits. Claims about latency improvements require dependency evidence or measurement. [Span overlap replay](sidekick://benchmarks/topics/interpreting-overlapping-trace-spans)

For SQLite foreign-key diagnostics, give the worker the output column names. Check which child column failed by matching the constraint ID to the ID in `foreign_key_list`. Count violations separately from affected rows. When a child table uses `WITHOUT ROWID`, recover distinct affected primary keys locally if the user needs an exact impact count. For a local report, run `python bench/survey-sqlite-fk-impact.py --database PATH --table TABLE` from the Minions installation (Python with SQLite 3.37+). The command opens the database read-only. For a rowid table it counts distinct offending row IDs locally and returns equal lower and upper bounds. For a WITHOUT ROWID table it derives bounds from the violation counts. If a range is enough, the host can report it directly. Share the aggregate only when interpretation warrants delegation. The affected-row count must be at least the largest count and at most the smaller of the table size and the sum. [Migration diagnostic example](sidekick://benchmarks/topics/counting-affected-rows-from-sqlite-foreign-key-diagnostics)

## Reviewing SQLite access paths

When both plan lines are already in context, read them directly. In one matched host pair explicit delegation increased total host tokens and missed the standalone JSON requirement. Check whether the plan reports SCAN or SEARCH as well as whether the index covers the query. Verify the ordered rows under the actual data-format contract before recommending a predicate rewrite. Include imported boundary values and compare record IDs in both directions, since equal counts can hide a swapped record. If the predicate must stay intact, test whether an expression index serves it. A shorter plan or fewer progress callbacks alone cannot establish elapsed-time speedup. [Range-search replay](sidekick://benchmarks/topics/distinguishing-covering-index-scans-from-range-searches)

## Reviewing response decoder selection

For a response decoder mismatch, trace the parsed media type through the dispatch predicate locally. For a broader investigation, give the worker the chosen handler, message framing and cited response excerpt. [JSON dispatch survey](sidekick://benchmarks/topics/reviewing-json-response-dispatch)

## Finding release boundaries in package artifacts

To find an earlier study from a question, use `free-sidekick benchmarks suggest "why did the Python wheel download grow"` or read `sidekick://benchmarks/suggest/{question}` with the question percent-encoded. Check whether the title addresses the operation the user asked about. For example, a scheduling guide about clock changes may miss evidence needed to order two logged events during a repeated hour. If a full index is already in context from an earlier lookup, reuse its titles and URIs for subsequent questions.

For the same content-only question across many releases, hash the relevant files locally. Send one representative per distinct payload and keep a map back to every release and path for citations. Reuse an answer only when the question and relevant context also match. Imports, callers, and installed behavior can change around identical source files.

When sizing a cache for repeated full-file reviews, use source bytes on hits and state the denominator. If a worker selects the smallest qualifying capacity from a table, report it as the smallest tested value. An exact minimum needs a replay at the boundary and the preceding capacity. [Review cache replay](sidekick://benchmarks/topics/identifying-bundled-dependencies-in-a-pip-wheel/how-much-source-does-a-bounded-review-cache-cover)

For a wheel download-size regression, compute signed changes in compressed member bytes by component and measure ZIP overhead separately. Reconcile their sum to the change in wheel size. Give the worker the largest gains and losses only if the explanation still needs investigation.

For a ZIP directory inventory, include explicit empty directories and all ancestor directories implied by member paths. Deduplicate within each archive and exclude the root. [Directory inventory replay](sidekick://benchmarks/topics/why-can-a-wheel-contain-directories-with-zero-zip-directory-entries)

For an npm download-size target, pack a baseline and the exact proposed combination of files with the same tool settings. Verify the archive member lists and compare the tarball sizes locally. If only individual removal sizes were measured, the combined saving is unknown. [Joint removal replay](sidekick://benchmarks/topics/how-many-download-bytes-does-removing-two-files-together-save-from-an-npm-tarball)

For download growth attributed to duplicate files, compare repeated members’ compressed sizes within each release. Check which paths consumers require before proposing a removal. [Duplicate payload replay](sidekick://benchmarks/topics/measuring-duplicate-file-contents-in-wheel-download-growth)

For a claim about bundled package code, inspect the actual wheel members and version evidence from that release. Dependency metadata describes resolver requirements. When delegating interpretation, include the release on every excerpt so the worker can attribute each version. [Pip wheel inventory](sidekick://benchmarks/topics/identifying-bundled-dependencies-in-a-pip-wheel)

For release-boundary questions, report the last observed presence and first observed absence. If the user needs the exact release, enumerate intervening versions from the registry and check their artifacts. Distinguish when a feature stopped being the default from when its implementation stopped shipping.

## Reviewing numeric ID filters across runtimes

For a log importer migration, give the worker the original field strings, the exact patterns and flags, and the source and target runtime versions. Ask which row IDs each filter accepts. Include an ASCII digit, a non-ASCII decimal digit, a superscript digit and a mixed alphanumeric ID. Replay the actual validation and conversion separately in each runtime. Preserve the original spellings when the field is an identifier, since converting to integers can merge distinct IDs such as `042` and `42`. For Python, check whether the caller uses `isdecimal()`, `isdigit()` or `isnumeric()` before `int()`. [Cross-runtime digit filter replay](sidekick://benchmarks/topics/will-a-numeric-id-filter-keep-the-same-logs-after-a-runtime-migration)

## Reviewing Python identifier renames

For Python rename reviews, resolve identifier spellings with the parser and binding scope with the compiler's symbol tables, preserve their original source spans, and check string-key lookups separately. [Identifier rename replay](sidekick://benchmarks/topics/reviewing-python-identifier-renames)

## Reviewing duplicate Python methods

For duplicate Python methods, run `python bench/survey-python-identifiers.py --repeated-methods FILE` from the Minions checkout to locate repeated declarations and their decorators. Answer exact method-name and line inventories directly from that index. Read the returned definition spans for body-level questions. Check for property accessors and overload signatures before proposing removal. [Repeated method survey](sidekick://benchmarks/topics/can-an-earlier-same-name-method-be-removed)

## Checking Python runtime imports

For a Python runtime dependency review, include the enclosing guard and its binding with the import. Look for other imports of the same module before inferring runtime behavior. [Type-checking import survey](sidekick://benchmarks/topics/is-a-python-import-used-only-for-type-checking)

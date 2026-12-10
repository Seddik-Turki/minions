# Reassigning work after a worker goes offline

Use this guide when each case belongs to one worker and the coordinator must redistribute unfinished cases after losing that worker. The replay uses aircraft IDs as cases and flight rows as units of work.

- **Only the roster is available.** Rendezvous hashing ranks the workers for each case. If the owner disappears, hand that case to the next worker in its ranking. Every surviving owner keeps its cases.
- **The coordinator has per-case estimates.** Freeze surviving assignments, count the estimated load already on each survivor, then place displaced cases from heaviest to lightest on the least-loaded survivor. In 88 monthly outages, previous-month counts lowered the busiest survivor's actual row count in 85 cases compared with the next hash choice. They increased it in three.
- **A worker reply has a hard size limit.** Give each block a month and starting position in a shared ordered roster. The recipient can request a missing block and restore replies in any order. With 256 aircraft per compressed block, the largest of 142 reply bodies cost 181 tokens with o200k_base. Reserve additional space for any tool or message framing.

Workload choice matters. In the Blue Gene/L log replay, using the previous month's counts beat the next hash choice in 40 of 40 tagged-row outages and 21 of 40 all-row outages. Counting nodes alone beat previous-month counts in 24 of the 40 all-row outages. Reproduce both workloads with `python bench/replay-bgl-recovery.py BGL.zip` from the package.

Before switching rules after one outage replay, score that choice on a later month. In the BGL all-row workload, the previous month's winning rule gave the lowest peak in only 3 of 32 subsequent outages. Add `--previous-winner` to the BGL replay to inspect the decisions.

## Sizing shared calls for retries

Count the assignments that must return to the queue if a whole call fails. If the coordinator must recover from any two failed calls, add the sizes of the two largest calls. For example, a queue with four free slots can absorb any two calls of two assignments each. Count only calls that can be outstanding together. If one worker can lose several calls at once, add up the assignments exposed to that worker outage.

For QASPER figures, `--shared-figure-calls 2` fits this four-slot limit across the 205 planned calls. Save each assignment's paper ID, full question ID and one-based batch number before dispatch. Keep verified answers from a partial reply and retry each missing batch with `python bench/plan-qasper-figure-batches.py ARCHIVE --retry-figure-batch PAPER_ID QUESTION_ID BATCH_NUMBER`. The replacement packet contains that batch's question and image roster. Interpret image offsets against the replacement packet.

## Counting changes across consecutive log slices

Give each worker a numbered range of physical lines from the same log. Specify which records qualify and how to extract the tag. Ask for the slice number, its counts of ordered tag changes, and its first and last qualifying tag. A worker that finishes with no qualifying records must return an explicit empty result.

Merge in slice order. Add each slice's local counts once. When the previous nonempty slice ends with a different tag from the next one's first tag, count that transition once. Carry the last tag across confirmed empty slices. At a missing reply, clear the last tag and report the counts as lower bounds. For example, if the left slice ends in A and the right starts in B, a confirmed empty middle slice establishes A to B. A timed-out middle slice could contain C, giving A to C and C to B instead.

Retry the missing slice by number. Replace its missing entry and recompute the merge from the saved replies, including both boundaries. In the Blue Gene/L replay, treating a timeout as empty invented a tag pair absent from the entire log in six of 48 single-slice outages.

## Checking a streak across consecutive assignments

Give each worker a contiguous slice of a shared order. Agree on tie-breaking and how to treat blank values. Ask for the slice length, leading streak, trailing streak, and longest streak within the slice. Process replies in assignment order. At each slice, compare the best length so far with the internal maximum and the previous trailing streak plus this leading streak. If the entire slice qualifies, extend the trailing streak by its length. Otherwise use its reported trailing streak. An empty slice preserves the carry.

When a reply is missing and its slice length is known, compute the peak twice, treating every missing position as failing and then as qualifying. For a threshold K, a lower bound of at least K confirms the alert and an upper bound below K clears it. Otherwise request the missing summary. If the host needs evidence for a streak crossing a boundary, request the matching suffix and prefix row IDs from their owners using the original order.

From the Minions package root, run `python bench/check-streak-summaries.py slices.json --threshold 20`. Supply a JSON array in assignment order with a four-integer row for each completed slice and a single-element row `[size]` for each missing reply. Include every slice exactly once. The checker rejects impossible individual summaries and returns lower and upper peak lengths plus a threshold verdict. The coordinator supplies the order and slice sizes.

When replies arrive out of order, use `python bench/check-streak-summaries.py replies.json --roster assignments.json --threshold 20`. Give each assignment a unique string ID. Write `[ID,size]` rows in source order to the assignments file and `[ID,size,leading,trailing,peak]` rows to the replies file in any order. Omitted IDs retain their assigned length as missing evidence. Duplicate IDs, foreign IDs and size mismatches produce an error. Add `--retry-ids` to list missing assignments that could contribute to a threshold-length streak. A settled verdict returns an empty list. After each retry, rerun the checker because the remaining list can shrink. When trying to rule out an alert, one way to choose the first request is to try an all-clear summary for each candidate and pick the one that lowers the upper bound furthest. Use `--next-retry` with the roster to compute this choice. It returns `nextRetryId`, breaks ties in roster order, and returns null for a settled verdict. Use the real reply to decide the verdict.

## Deciding whether a total reaches a threshold

Use this when workers own disjoint partitions and the parent needs a yes/no answer such as “Do at least 200 scheduled flights lack arrival delays?” Start with the expected partition IDs and a verified row count for each on the same snapshot. Each row can contribute at most one match. Ask for the partition ID and its exact match count. Check the ID and that the count is a whole number between zero and the partition size. When partition names recur, include the reporting period and snapshot in the assignment ID and have the worker return that ID unchanged. Count each partition once, including after retries; resolve conflicting replies before relying on that partition.

The lower bound is the sum of verified match counts. The upper bound is that sum plus the row counts of all outstanding partitions, including timeouts. Answer yes when the lower bound reaches the threshold and no when the upper bound is strictly below it. For example, 143 confirmed matches with 57 rows outstanding leaves 200 possible. At a threshold of 200, that still needs a reply.

Run `python bench/check-partition-threshold.py --threshold 200 roster.json replies.json` from the Minions package. Supply JSON arrays of pairs, for example `[["A",150],["B",57]]` for partition sizes and `[["A",143]]` for received counts from the same snapshot. The result gives bounds 143 through 200 and asks whether B has at least 57 matches. Supply additional reply files to update the verdict. Identical retry counts are counted once. For a percentage target, use `--percent 40` in place of `--threshold` and supply exact partition populations. The report includes the denominator and the minimum whole count needed.

When response rounds matter, send a first group in parallel and hold the rest until the bounds require them. Across eleven monthly flight audits at a threshold of 200, asking the three busiest destinations first and keeping two in reserve took 19 rounds and 49 replies. Asking one at a time took 49 rounds and the same 49 replies. If next month's assignments also require exact counts for each destination, track which counts are still missing after settling the threshold.

## Finding a global leader from partial counts

Assign disjoint shards of the same snapshot. Ask each worker for its shard ID, its top tags with exact counts, and the largest count among omitted tags (zero if complete). Settle local ties in alphabetical order. A tag can win globally without appearing in any worker's top slot. For example, one shard reports A with 3 and another reports B with 3. If each omitted C with 2, C wins with 4.

For each reported tag, sum its reported counts for a lower bound. For an upper bound, add the omission bound from each shard that omitted it. A completely unseen tag can reach the sum of all omission bounds. Certify a sole winner only when its lower bound strictly exceeds every rival's upper bound, including the unseen bound. Then ask only the workers that omitted the winner with a positive bound for its count. When the bounds overlap, request the omitted counts and keep every tag tied for first in the reconstructed totals.

If a worker times out, its independently known total row count gives an upper bound on any missing tag count. Keep the result unresolved when the surviving evidence cannot settle it. Recovering the winner's identity can still leave its exact count unknown.

Replay this with `python bench/replay-bgl-tag-leaders.py BGL.zip --workers-per-month 5 --round-robin --top-tags 2 --resolve-ambiguous`. On six months of Blue Gene/L logs, two tags per worker gave six exact winners and counts in 872 message-body tokens. One tag cost 1,146 because August needed a larger follow-up.

### Refining rounded scores in parallel

When the task asks which candidate leads on the sum of nonnegative shard scores, have each worker round its contributions down at an agreed precision. Keep each candidate whose total could still tie or beat the largest lower bound. Include candidates omitted from every reply if zero-valued rows were suppressed. Ask for another decimal digit only for the remaining candidates, with zeros explicit in follow-ups.

For example, suppose all workers reported whole scores and some have since supplied tenths. In tenths, a whole-only contribution has less than 10 units of unreported score and a refined contribution has less than 1. With 8 whole-only workers and 2 refined workers, a rival's exact score is strictly below its lower bound plus 82 tenths. A lead of exactly 82 tenths therefore settles that comparison. Apply the bound to every rival. If uncertainty persists at the finest available precision, request exact contributions to resolve ties.

Check the bounds after each parallel group returns. On 177 airport-week assignments, querying one weekly worker at a time required up to 10 follow-up rounds in one month. Querying all weeks at one airport together cut that maximum to 2 for 155 additional message-body tokens across the year. Querying every airport together took 1 round for another 465 tokens. All three schedules recovered the same 12 monthly winners. These counts assume concurrent workers and exclude elapsed time.

## Finding a pooled percentile with one detail reply missing

For a nearest-rank percentile over disjoint rows, agree on the units, missing-value rule and bucket boundaries. Ask each worker for counts per bucket. Sum those counts, locate the bucket containing the requested rank, then subtract the count in earlier buckets. Ask only workers with positive counts in the target bucket for exact value frequencies there. Check that each reply stays inside the bucket and totals its previously reported count. Use the remaining one-based rank to select the exact value from the merged frequencies.

If a worker goes offline after sending its bucket counts, retain its count in the target bucket. For integer values, place all its missing entries at the lowest possible value of that bucket and compute the rank. Repeat at the highest possible value. Equal results certify the percentile. Otherwise report both bounds until the missing detail arrives. For example, in the 60 through 89 minute bucket, suppose the received values are 62, 62 and 80 and one entry is missing. The second value must be 62. The third can range from 62 to 80. These bounds require complete first-round counts from every worker.

## Ranking groups by distinct IDs

Choose the ownership key from the question. To find which alert tag reached the most distinct nodes in a month, count each (month, tag, node ID) once. Date shards can contain the same node: if two days report nodes A and B, then B and C, their counts of two each represent three distinct nodes across the days.

- **When you control the split**, assign every occurrence of a node ID to the same worker. Each worker returns its distinct-node count per month and tag. Sum those counts across workers and keep all tags tied for first. Agree on the snapshot, ID comparison and treatment of missing IDs before assigning rows.
- **When workers already own dates**, ask each for its complete per-tag distinct counts. For each tag, the largest daily count bounds its monthly reach from below and the sum bounds it from above. Request the node sets for every tag whose upper bound reaches the largest lower bound. Union by node ID separately for each candidate, then compare exact counts. Keeping equality preserves possible ties.

In the six-month BGL replay, the second method needed node IDs for 16 of 99 month/tag combinations. The first method returned 318 worker/tag counts with five workers. If starting from date shards, those small final replies also required moving 48,162 deduplicated node/tag pairs under hash ownership. Account for this transfer when choosing a layout. Reproduce the counts with `python bench/replay-bgl-node-owners.py BGL.zip --workers 5 --transfers`. [Pinned Blue Gene/L archive](https://zenodo.org/records/8196385)

### When a worker has sent counts and its ID lists are missing

For each group, union the IDs from the surviving workers. If that union has V IDs and the missing worker reported M distinct IDs, the full count lies between max(V, M) and V + M. Keep every group whose upper bound reaches the largest lower bound. If either set is empty, the upper bound is already exact.

When the worker reconnects, use the saved counts to choose the direction separately for each remaining group. If its list is shorter, ask for its IDs and compute the union locally. If the coordinator's list is shorter, send those IDs and ask how many also occur in the worker's set. Subtract that overlap from V + M. Batch the requests and identify each group and snapshot so the same ID rules apply on both ends.

In 36 simulated airport outages, sending the shorter list (requesting the worker's IDs on ties) cost 192,794 request and reply tokens across 234 candidate destinations. Always requesting the worker's IDs cost 199,583. Always sending the coordinator's IDs cost 347,649. List length is a planning estimate when ID widths or encodings differ. The measured tradeoff is in the aircraft recovery exchange in `BENCHMARK.md`.

### Reporting a top-k list while a worker is missing

For a report that includes ties, rank is one plus the number of groups with a strictly larger count. Start with the count interval for every group in the complete roster. To bound one group's best rank, count rivals whose lower bound exceeds its upper bound and add one. For its worst rank, count rivals whose upper bound exceeds its lower bound and add one.

- A worst rank of k or better guarantees a place. A best rank worse than k rules the group out. Mark the remaining groups pending.
- If every place is settled but member ranks still vary, report the members alphabetically and label their order unresolved. Only give an exact count when its count bounds agree.
- When the worker returns and exact counts are requested, query groups with the highest current upper bounds first. Update the kth-largest lower bound after each batch. Stop once every unresolved upper bound is strictly below it. Keep equality eligible for a tie.

In 30 simulated Blue Gene/L shard outages, this rule settled top-three membership in 22 and every member's rank in eight. August had four tags in its top three because of a tie. The full replay is in `BENCHMARK.md` under "Can four log workers certify the three alert tags that reached the most nodes?"

## Ranking rates from disjoint shards

Ask each worker for the event count and the eligible row count for each group, using the same snapshot and event definition. Sum both columns across workers. Apply the minimum row count to the pooled denominator, then rank by the pooled fraction with ties. Weighting every worker's percentage equally gives a small shard the same influence as a large one. In the flights replay this changed the monthly top three in eight of twelve months.

If complete count tables fit the handoff, each worker can send its table once. With tight first-reply limits and S complete disjoint shards, workers can instead nominate groups with at least ceil(T / S) local rows, where T is the positive global minimum. If every shard falls below that cutoff, the group cannot have T rows in total. For each nominated group, collect counts from the remaining shards before deciding eligibility or ranking. Treat an omitted group as zero only when the worker's complete reply guarantees that meaning.

For 100 flights across three airports, the safe local cutoff was 34. The follow-up recovered all 648 eligible destination-months, but its smallest tested exchange cost 16,383 tokens versus 15,944 for complete tables. Measure requests as well as replies when choosing the handoff. See the flight-rate nomination replay in `BENCHMARK.md`.

## Run the study

Read the Python source through the MCP resource `sidekick://replays/aircraft-recovery.py` or use `bench/replay-aircraft-recovery.py` from the package. Save the pinned CSV locally as `flights.csv`. The replay verifies its SHA-256 before producing any results. [Pinned nycflights13 export](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv)

| Command from the package root | Result |
| --- | --- |
| `python bench/replay-aircraft-recovery.py flights.csv` | Compare three assignment policies across eight single-worker outages. |
| `python bench/replay-aircraft-recovery.py flights.csv --prior-month` | Compare forecast and actual peak row loads across 88 outages. |
| `python bench/replay-aircraft-recovery.py flights.csv --history-packets` | Export the eleven monthly workload histories for the token counters in `BENCHMARK.md`. |

These simulations measure assigned rows and serialized reply bodies. Worker speed, provider billing and elapsed recovery time require a live comparison.

## Resuming a sequence of roster updates

Keep the last applied revision alongside the roster. When a worker returns additions and removals, check that the update starts from that revision before applying it. For consecutive monthly packets, compare the target month with the expected next month. If an update is missing, fetch it and apply the updates in order, or request the complete current roster. Save the resulting roster and its revision together.

In the flights replay, skipping one monthly update left 28 of 30 rosters incorrect after the next update. In 14 of those cases, every requested removal existed and every addition was new. Those checks alone cannot establish that the worker and coordinator started from the same roster.

## Resuming a bounded scan

When a worker exhausts its inspection allowance, have it report the group, the input snapshot, the row ordering and the number of consecutive rows it verified. Mark the group pending until a worker supplies a witness or exhausts the roster. A replacement worker can skip that prefix if it has the same snapshot and ordering, including the tie-break. If a reply is lost, resume from the last acknowledged position. A changed roster or ordering requires a fresh scan.

State whether any matching row is sufficient or the parent needs the earliest in source order. For an existence check, a worker with indexed rows can start at either end. A match settles the group. To certify the earliest match, also verify every preceding row. In the pinned flights audit, scanning backward found a blank arrival delay on all 967 affected airport-days, but returned the earliest blank on only 196.

For a scan from both ends, record the group length and counts of consecutive rows checked from the front and from the back. For example, after checking rows 1, 2, 9 and 10 of a ten-row group with no match, report two front and two back. The replacement inspects rows 3 through 8. Treat the group as clear only when the verified ranges cover it. For scans with gaps inside either range, pass the actual verified intervals.

## Carrying release findings forward

For a byte-local check, carry a verified finding or clear verdict forward when the content digest and check definition match. An unchanged file that nobody inspected stays pending. A changed file that previously had a finding also stays pending, with the prior finding available to prioritize its review. Calculate the lower bound from confirmed affected paths and the upper bound by adding pending paths. Keep review priority separate from those counts.

If the worker retains verified findings across releases and each finding uses one slot, check the current manifest against the resident digests before sending source. Keep current findings first. When the current release leaves slots unused, keep older verified findings there, largest source first. A file that returns after a gap can then reuse its finding under the same check definition. Use the new release and path when reporting it.

Before counting worker verdicts, write a JSON specification with an ordered list of assigned path strings in `ids` and permitted verdicts in `labels` (for example, finding, clear and pending). Run `node validate-batch.mjs --strict-json SPEC.json REPLY.txt` from this skill directory. Use the validated pairs on stdout after exit 0. Missing, repeated or foreign IDs require a corrected reply. Validate the evidence for each verdict separately.

If the assignment file may change between dispatch and recovery, record its SHA-256 at dispatch (for example, with `sha256sum SPEC.json`). Prefix later validator commands with `--expect-spec-sha256 HEX`, before any other flags. This checks the exact file bytes, including roster order and line endings, before reading replies. When the same paths recur across releases, include the release identifier in each source ID before dispatch. Preserve those IDs on return. In the 27-wheel pip replay, bare paths allowed stale replies to pass all 26 upgrade checks, including 11 upgrades where a verdict had changed.

For a reply with missing IDs or invalid verdict labels, run `node validate-batch.mjs --strict-json --plan-retry SPEC.json REPLY.txt`. Save the returned `kept` array as KEPT.json and ask the worker to answer only `retryIds`. If that list is empty, use the kept rows. Otherwise run `node validate-batch.mjs --strict-json --merge SPEC.json KEPT.json RETRY.json` before calculating totals. For several workers, pass all complete reply files to --plan-retry. If the retry is a valid JSON array with some IDs missing, run `node validate-batch.mjs --strict-json --plan-retry SPEC.json KEPT.json RETRY.json`. If the retry uses JSON Lines, pass the original JSON Lines replies separately as shown below. The JSON Lines retry planner rejects a nonempty array-format KEPT.json. To reuse kept rows there, write each pair on its own line with a final LF. A repeated or foreign ID fails planning. A truncated JSON file also fails with empty stdout. Omit that file and plan from the other complete replies, using an empty JSON array if none survived. This schedules every unconfirmed ID again.

For a trailing-whitespace audit with a complete previous report, run `python bench/plan-zip-whitespace-audit.py OLD.whl NEW.whl --members "pip/*.py" > SPEC.json` from the Minions package. The output is a batch specification for new and changed current paths. For each omitted current path matching the glob, reuse its previous same-path verdict and line citations. The comparison normalizes CRLF to LF and preserves trailing spaces and blank lines. Use the current release ID when validating replies. With an incomplete prior audit, add `--previous-reply OLD-REVIEW.jsonl` for each available reply. Each must begin with a compact release header naming the previous archive filename. A header alone records zero completed paths. The queue includes every current path lacking a reusable verdict. For a budget-limited audit, save the unreviewed IDs in queue order as `{"release":"OLD.whl","members":"pip/*.py","ids":[...]}` and pass that file with `--previous-pending FILE` on the next upgrade. Surviving pending IDs come first, followed by other pending paths alphabetically. With this flag alone, the list must include every unresolved previous path. When the prior coverage is uncertain, also supply the verified previous replies.

For a whole-file source budget, add `--max-source-bytes N` to the ZIP planner. Dispatch the returned `spec`. Its `sourceBytes` total covers uncompressed file bodies. Files that exceed the remaining allowance stay in `deferred.ids` while smaller files can still fit. After all assigned reviews complete, save `deferred` for the next upgrade's `--previous-pending`. If any assignment fails, retain those unresolved IDs as well. The saved `members` pattern records the previous audit scope. Widening the next pattern queues newly in-scope files even when their bytes are unchanged. Older packets without `members` assume the same pattern on both releases. Keep the generated `inventorySha256` when saving the queue. On resume it checks the selected paths and their CRLF-normalized contents, allowing equivalent repacks of the previous archive. Legacy packets without this field receive no content check.

When a file exceeds the entire assignment budget, split it at line boundaries if the check can be made one line at a time. If a single line exceeds the cap, raise the allowance or handle that line separately. For each packet, keep the release, member path, first source line and line count with the assignment. Ask the worker to number the first supplied source line as 1. Check each returned line number against the packet's line count, then open the original member at `first source line + packet line - 1` to verify the evidence. For example, if the packet starts at source line 136, its line 306 refers to source line 441. Both lines 306 and 441 can contain the same defect. Mark the file clear only after every packet has a verified clear verdict.

To identify a release once per worker reply, ask for a first line serialized as compact JSON, such as `{"release":"pip-20.2"}`, followed by LF and the ordinary verdict lines. Run `node validate-batch.mjs --plan-jsonl-retry --expect-release pip-20.2 SPEC.json FIRST.jsonl SECOND.jsonl`. Each file must carry its own header. A truncated header confirms zero rows in retry mode. A complete stale header rejects the entire plan. For complete replies, use `--validate-jsonl --expect-release pip-20.2`. Pass the same `--expect-release ID` immediately after `--plan-jsonl-batches` or `--plan-jsonl-token-batches` to include the compact header and its LF in every batch budget.

For a worker whose response may be cut off, agree on UTF-8 JSON Lines before dispatch. Ask for one compact [ID, verdict] pair per line, with LF after every pair including the last. Before choosing a byte cap, run `node validate-batch.mjs --jsonl-row-budget SPEC.json`. Its `maxRowBytes` includes the LF and covers the largest permitted ID/verdict pair using compact JavaScript JSON serialization in UTF-8. A worker using different escapes, whitespace or CRLF can need more bytes. For o200k_base, run `node validate-batch.mjs --plan-jsonl-token-batches SPEC.json TOKENS` from a directory with `js-tiktoken@1.0.21` installed. For a model using cl100k_base, append `cl100k_base` after TOKENS. Check the encoding in the returned plan. The planner sums the largest separately encoded row for each assigned ID in `plannedReplyTokens`; leave room for any additional output. For a provider output-token cap, measure representative complete replies with the serving model's tokenizer. In the flight audit replay, a 4,096-byte plan yielded replies as large as 1,780 o200k_base tokens against a 1,024-token budget. To assign consecutive batches, run `node validate-batch.mjs --plan-jsonl-batches SPEC.json BYTES`. For each batch, send `ids.slice(start, endExclusive)` with the original labels. The reported `maxReplyBytes` covers every allowed verdict in that batch. If the pending IDs stay identical after an interrupted retry, check the cap before retrying again. Run `node validate-batch.mjs --plan-jsonl-retry SPEC.json REPLY.jsonl`. The planner retains complete lines with allowed verdicts and retries unconfirmed IDs. It ignores the final unterminated line even when it looks complete. A malformed terminated line, repeated ID or foreign ID rejects the plan. If a second reply is interrupted, pass both files separately: `node validate-batch.mjs --plan-jsonl-retry SPEC.json FIRST.jsonl SECOND.jsonl`. Each file has its own last confirmed newline. Concatenating the files can join an incomplete row to the next reply. When a terminated row had an invalid verdict, save only the previous plan's `kept` rows as JSON Lines (one pair plus LF per row) before combining them with corrected replies, since repeating an ID rejects the plan. Use the ordinary array-based merge with the resulting kept rows and a retry reply in array format.

For a delegate result with `providerTextLength`, write `answer.slice(0, providerTextLength)` to the reply file. The offset counts JavaScript UTF-16 code units. This preserves the provider text through its last newline and excludes the appended output-limit notice. Otherwise write the answer as received. Avoid trimming or appending a newline when saving partial replies.

When the host has a complete UTF-8 JSON Lines reply, run `node validate-batch.mjs --validate-jsonl SPEC.json REPLY.jsonl`. It parses the final pair at EOF with or without a trailing LF and requires exactly one permitted verdict for every assigned ID. For an interrupted response or uncertain completion, use `--plan-jsonl-retry` on the preserved provider text.

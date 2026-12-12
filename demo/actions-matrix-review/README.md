# Review CI coverage after a matrix change

A PR author says, “We still run four jobs, so coverage is unchanged.” Check that claim against the two synthetic GitHub Actions workflows in this directory. Each job selects a runner, installs a Node version and prints its version. A planned job gives evidence about configuration only. To establish what actually ran, inspect the corresponding Actions run.

### Try it from the repository root

```text
Review demo/actions-matrix-review/before.yml and after.yml in the same directory. Build a table keyed by runner and Node version. Start with the original combinations, apply excludes, and for each include say which original rows it can update or why it adds a row. Use the job's continue-on-error expression to mark which failures can fail the workflow. Use Minions to draft a short review comment from the checked table. Verify every count before presenting it. Cite the lines that drive the change and identify one question for the PR author.
```

### Check the result

| Runner | Node | Before | After |
| --- | --- | --- | --- |
| Ubuntu | 22 | Blocking | Blocking |
| Ubuntu | 24 | Blocking | Blocking |
| Windows | 22 | Blocking | Removed |
| Windows | 24 | Blocking | Allowed to fail |
| Ubuntu | 26 | Absent | Allowed to fail |

Both revisions define **four planned jobs**. The number whose failure can fail the workflow drops **from four to two**. Ask whether Windows on Node 22 still needs coverage and whether a failure on the remaining Windows job should block the workflow.

The axes on lines 8–9 are identical in both files. In `after.yml`, lines 10–12 remove Windows 22. Lines 14–16 add a field to the original Windows 24 combination. Counting that entry as a fifth job double-counts Windows 24. Lines 17–19 add Ubuntu 26 because Node 26 is outside the original axis. Line 20 allows both experimental rows to fail. The unchanged `fail-fast: false` governs cancellation of sibling jobs. Repository branch-protection settings are a separate input. [GitHub Actions matrix examples and failure handling](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations)
### Check a recorded run

For a real PR, first match the run's head SHA to the revision under review. Fetch one attempt at a time. The checkout helper reads public job metadata with Python 3 and the GitHub REST API. Supply the exact step name, or omit the filter to see every reported step.

```sh
python demo/actions-matrix-review/attempt.py Seddik-Turki/minions 48909752324 1 --step "Run npm run test:package"
```

This independent example uses the repository's own three-OS workflow at `4a9dc4ed`. The package test succeeded on Ubuntu. GitHub recorded it as skipped on macOS and Windows, where the preceding `npm test` step failed. Those two package-test outcomes remain unknown for this attempt. [Recorded run](https://github.com/Seddik-Turki/minions/actions/runs/48909752324/attempts/1)

Give Minions the resulting JSON and ask which OS jobs supply passing evidence for the selected step. Verify the answer against each step's conclusion. An empty steps array means the filter found no matching record. Preserve that distinction from an explicit `skipped` conclusion or a step whose conclusion is still null. For a rerun, compare separate attempt reports and identify the source attempt for each result. Job display names can be customized; check the workflow at the reported SHA before mapping a name to a matrix row. [GitHub workflow jobs API](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt)
If a draft attributes the failed job to the skipped package test, rerun the helper without the step filter. Identify the earlier failing step by number. Determining which assertion or process failed inside that step requires its log.

### Which failed step finished first?

```sh
python demo/actions-matrix-review/attempt.py Seddik-Turki/minions 48909752324 1 --timeline --step "Run npm test"
```

Compare the failed steps’ `completedAt` values within this attempt. The macOS step ended at 01:00:36 UTC and the Windows step ended at 01:02:32 UTC. Both recorded failures warrant a log check. A null timestamp leaves the ordering unknown, and equal timestamps leave a tie. [Recorded run](https://github.com/Seddik-Turki/minions/actions/runs/48909752324/attempts/1)

For an attempt with cancelled jobs, ask Minions to list the observed failure and cancellation times and identify what could explain their order. A job’s completion time records when it ended. Establishing why it was cancelled also requires checking the workflow’s fail-fast and continue-on-error settings at the run’s SHA and looking for a cancellation message. [GitHub matrix failure handling](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations#handling-failures)

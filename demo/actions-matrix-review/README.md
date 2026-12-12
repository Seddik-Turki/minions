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

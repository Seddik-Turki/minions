# Locate failures in a saved TAP report

From this directory in a Minions checkout, run:

```sh
npm ci --ignore-scripts
node report.mjs /path/to/results.tap
```

The helper reads a UTF-8 report locally using the pinned tap-parser dependency. Each failing assertion has its subtest path and original one-based line number when available. A TODO or SKIP on a closing test point excludes the assertions in that subtest. Check the reported state for a bailout or plan error before treating the failure list as complete. Process exit zero means a summary was produced, including for a failed test run.

For a diagnosis, inspect the named line and nearby diagnostics in the original report. You can also run `free-sidekick triage results.tap --local` from the project with a configured local worker.

[Subtests and directives in the TAP 14 specification](https://testanything.org/tap-version-14-specification.html)

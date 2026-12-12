# Locate failures in a saved TAP report

From this directory in a Minions checkout, run:

```sh
npm ci --ignore-scripts
node report.mjs /path/to/results.tap
```

The helper reads a UTF-8 report locally using the pinned tap-parser dependency. Each failing assertion has its subtest path and original one-based line number when available. A TODO or SKIP on a closing test point excludes the assertions in that subtest. Check the reported state for a bailout or plan error before treating the failure list as complete. Process exit zero means a summary was produced, including for a failed test run.

For a diagnosis, inspect the named line and nearby diagnostics in the original report. You can also run `free-sidekick triage results.tap --local` from the project with a configured local worker.

[Subtests and directives in the TAP 14 specification](https://testanything.org/tap-version-14-specification.html)

## Review a green retry

Run `node demo/tap-failures/retry-scope.mjs` from the checkout with Node 24.19.0. The example creates a temporary project, records each test body that executes, and runs the same test file three times.

| Invocation | Bodies executed | Result |
|---|---|---|
| Initial run with a new retry-state file | Configuration and service | Service fails |
| Retry with the same state after fixing the service and breaking configuration | Service only | TAP reports both tests passed |
| Full run on the same inputs, without retry state | Configuration and service | Configuration fails |

The retry on Node 24.19.0 reported two passes and zero skips. Even a named `ok` row can carry a result from a previous attempt. For a CI review, give Minions the command line and the initial and retry summaries. Ask which failure was retested and whether the job ran the full suite after the change. When that evidence is missing, run the suite once without retry state before reporting a full pass. [Node test runner documentation](https://nodejs.org/docs/latest-v24.x/api/test.html)

When a reviewer needs to explain the result, give the worker the three JSON rows printed by the replay. Ask: “For each test, give its initial outcome, whether its body ran on retry, and its outcome on the full run. Cite the rows. Which failure is new?” Check the answer against this table before using it in a release decision.

| Test | Initial | Executed on retry | Full |
|---|---|---|---|
| Configuration | Passed | No | Failed |
| Service | Failed | Yes, passed | Passed |

In one trial using only the three rows, Groq GPT-OSS-120B read the capture, cited all three rows correctly and recommended holding the release. Its phrase “configuration test still fails” misstated the sequence: configuration passed initially and first failed on the full run. The tool receipt recorded two requests, 871 input tokens and 568 output tokens. The table above comes directly from the local trace.

One follow-up trial used the per-test question above with the same three input rows and the same Groq model. It got all six table cells right and identified configuration as the new failure. The answer referred to rows 1, 2 and 3, but the receipt had no structured `sourceLines`. We checked each claim against the local replay. This trial used two requests, 831 input tokens and 915 output tokens. Each prompt was tried once on this fixture.

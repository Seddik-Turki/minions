# Find the build that broke a Go test package

A single dependency that fails to compile can produce several package failures in CI. Capture stdout from one invocation of `go test -json ./...` in a file, keep stderr and the exit status, then run:

```sh
python demo/go-test-failures/report.py results.jsonl
```

Look up each package failure's `failedBuild` in `builds[].importPath`. Open the original report at its `outputLines` to see the compiler diagnostics. Keep bracketed test variants in build IDs intact. For an assertion failure, `testFailures` gives the package, test or subtest name and original event line. Parent tests and package totals can also report failure for the same assertion.

The index contains observed events, so an empty list alone cannot establish that a run finished or passed. Older toolchains and plain-text build diagnostics can leave the build identity unknown. If you use a Minions worker to explain the failure, provide the relevant diagnostic excerpt and the failing source, and verify its explanation against both. Generating the index requires only Python.

Go's upstream regression covers failures in the test package, an imported dependency, a package load, an import cycle and vet. [Go 1.24 regression fixture](https://github.com/golang/go/blob/go1.24.0/src/cmd/go/testdata/script/test_json_build.txt) · [Test event fields](https://pkg.go.dev/cmd/test2json) · [Build event fields](https://pkg.go.dev/cmd/go/internal/help#HelpBuildJSON)

## Did the intended test run?

A typo in a CI job's `-run` filter can produce a successful package result even when Go ran zero matching tests. Save the report from a single invocation and check for the exact package import path and test name. For a subtest, include the full name, such as `TestFormat/json`.

```sh
go test -count=1 -json -run '^TestFormat$' . > results.jsonl
python demo/go-test-failures/report.py results.jsonl --expect-test example.test/filter TestFormat
```

Preserve the Go command's exit status as a separate CI check. The helper prints the matching event lines and exits 0 only for one or more complete run/pass pairs for that test. Exit 3 means the expected pass evidence is missing, including a skipped, failed or unfinished run. An unrelated failing test can still fail the overall job. Use `-count=1` when the job requires a fresh execution.

In a Go 1.24 fixture, both `-run '^TestFormat$'` and the typo `-run '^TestFromat$'` exited 0. Only the first report contained the named test's run and pass events. For a CI review, give Minions the expected-test result and the workflow's filter to check whether they refer to the same test.

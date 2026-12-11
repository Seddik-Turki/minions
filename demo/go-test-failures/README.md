# Find the build that broke a Go test package

A single dependency that fails to compile can produce several package failures in CI. Capture stdout from one invocation of `go test -json ./...` in a file, keep stderr and the exit status, then run:

```sh
python demo/go-test-failures/report.py results.jsonl
```

Look up each package failure's `failedBuild` in `builds[].importPath`. Open the original report at its `outputLines` to see the compiler diagnostics. Keep bracketed test variants in build IDs intact. For an assertion failure, `testFailures` gives the package, test or subtest name and original event line. Parent tests and package totals can also report failure for the same assertion.

The index contains observed events, so an empty list alone cannot establish that a run finished or passed. Older toolchains and plain-text build diagnostics can leave the build identity unknown. If you use a Minions worker to explain the failure, provide the relevant diagnostic excerpt and the failing source, and verify its explanation against both. Generating the index requires only Python.

Go's upstream regression covers failures in the test package, an imported dependency, a package load, an import cycle and vet. [Go 1.24 regression fixture](https://github.com/golang/go/blob/go1.24.0/src/cmd/go/testdata/script/test_json_build.txt) · [Test event fields](https://pkg.go.dev/cmd/test2json) · [Build event fields](https://pkg.go.dev/cmd/go/internal/help#HelpBuildJSON)

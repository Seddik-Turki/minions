# Minions setup and examples

[Quickstart](#quickstart) · [Free Claude Code](#free-claude-code) · [Terminal setup](#terminal-setup) · [Models](skills/free-sidekick/MODELS.md) · [Manual](docs/MANUAL.md) · [Benchmarks](BENCHMARK.md)

## Quickstart

### Ask your coding agent

Open your project in Codex or Claude Code, sign in to the host if prompted, and paste:

```text
Use Minions in this project. Set it up with free workers and show me one verified delegation.
https://github.com/Seddik-Turki/minions
```

You’ll need Node.js 22+ and access to a free worker. A working setup ends with your agent naming the worker that handled the task and showing you evidence from the project.

<details>
<summary>Setup instructions for the coding agent</summary>

1. Keep the absolute path to the user’s project and check for Git and Node.js 22+. Reuse a known Minions checkout if it contains `bin/free-sidekick.mjs` and its origin is `github.com/Seddik-Turki/minions` (HTTPS or SSH). Otherwise choose a new, stable directory outside the project and clone the public repository there with `git -c credential.helper= clone https://github.com/Seddik-Turki/minions.git "<checkout-directory>"`. The project registration uses this directory on future launches. If cloning fails, report the Git error before proceeding to worker setup.
2. From the checkout, run `node bin/free-sidekick.mjs connect --workspace "<project>" --host codex --fallback FreeOnly`. In Claude Code use `--host claude`. Substitute the actual project path. If the user requested a particular provider, use its documented connection mode from the start.
3. If the probe fails, use its reason and `doctor --workspace "<project>"` to choose the next step. Reuse a working free route when available. When no worker is configured, ask whether the user wants guided setup. Offer keyless OpenCode when enabled ([installation guide](https://opencode.ai/docs/), with CLI compatibility checked by `connect opencode`), an NVIDIA Build hosted endpoint for prototyping, OpenRouter browser consent, Cloudflare Workers Free, a free-tier key from Groq or Google AI Studio, a [Z.AI free Flash model](https://docs.z.ai/guides/overview/pricing), a [Cerebras trial](https://www.cerebras.ai/pricing) with a payment method, a [Cohere trial key](https://docs.cohere.com/docs/going-live) for noncommercial prototyping, or a local worker. Wait for their choice and walk them through that provider one step at a time. The diagnostic includes the signup links, private key-entry commands and the command to resume verification. For OpenCode, OpenRouter or a local runtime, use the matching `setupCommands` entry after the user chooses. It keeps the same workspace, host and fallback policy. Each entry supplies the executable, arguments and working directory. Guide the user through any provider consent. For example, after they choose OpenRouter, rerun the same command with `connect openrouter` and keep the command running. Give the user the printed link to open on the same computer. Once they approve, collect the result from that same process. For a manually issued key, show the official signup page and use the private terminal prompt from `keys set <provider>`. After private key entry, run that provider's resume command. It uses `connect nvidia`, `connect groq`, `connect gemini`, `connect zai`, `connect cloudflare`, `connect cerebras` or `connect cohere-direct` and verifies a tool-backed read from the chosen provider before registering the host.
4. Check the connection receipt for `verified: true`, the serving provider and model, and the current host in `registeredHosts`. If the delegation tool is missing after registration, report the successful connection probe and ask the user to reopen the project. Claude Code may then ask for approval to start the project MCP server. Let the user review the `free-sidekick` entry in `.mcp.json` and decide whether to allow it. If Codex reports “Untrusted project-local configuration is disabled,” explain that it skipped the project’s MCP registration and let the user decide whether to trust the folder. Once the delegation tool is visible, run the active-chat check below from the user’s project and follow its prompt before reporting success.

</details>

### Verify delegation from the active chat

In the active chat, ask **“Verify Minions in this project.”** Have the host call `verify_workspace` with the project’s absolute path. For any local worker, pass `local: true`. To verify a specific runtime, pass its ID, for example `runtime: "docker-model-runner"`. The server checks the workspace, delegates a read of a temporary synthetic file, verifies line 2, and removes the file. The host may ask permission to run the tool. Review the requested workspace and runtime in that prompt. Verification completes when the tool returns `sessionDelegation: "verified"` with the workspace, provider, model, and delegation ID.

If the tool is unavailable or you want to verify the full receipt independently, run this from the project directory:

```sh
free-sidekick session-check
```

If you installed from a checkout, use `node "/path/to/minions/bin/free-sidekick.mjs" session-check`. Paste the printed prompt into the host chat you want to check. It asks the worker to read one newly created synthetic file, then asks the host to pass the full delegation receipt to the local verifier. The prompt contains the filename and keeps the random line value out of chat until the worker reads it.

To check a local worker, run `free-sidekick session-check --local`. Its prompt sets `onlyRoute` to `local`. The verifier checks every recorded attempt, so a hosted attempt followed by a successful local read leaves the challenge unverified.

If you need to verify a particular runtime, use `free-sidekick session-check --runtime docker-model-runner` (also accepts `ollama`, `lmstudio`, or `llamacpp`). Paste its prompt in the host chat. Every recorded worker attempt must use the selected runtime for this challenge to pass.

A verified result names the serving provider and model and removes the temporary file. A mismatched receipt exits with code 3 and leaves the file available for a retry. If you abandon the check, remove the named file. This checks the receipt supplied by the host against this workspace. Use the host’s tool activity to confirm which chat made the call.

### Check what Claude Code can see

After `connect` verifies a worker, run this from the project directory with the same Minions installation you used for setup:

```sh
claude mcp get free-sidekick | free-sidekick host-status claude
```

From a checkout, replace `free-sidekick` after the pipe with `node /path/to/minions/bin/free-sidekick.mjs`. The result says whether Claude Code is waiting for your approval (`pending-approval`), was told not to use Minions (`rejected` or `disabled`), could not start it or load its tools (`connection-failed`), starts a different installation or folder (`different-launcher`), printed nothing (`no-report`), or lists this installation. Exit code 3 means the entry needs attention, and `nextCheck` gives the next step. The command prints none of the server's settings. For an approved server, `claude mcp get` starts Minions briefly to check the connection. This check covers project installs. The plugin’s server is named `plugin:free-sidekick:free-sidekick`, so check it with `/mcp` instead. To finish, ask “Verify Minions in this project” in Claude Code.

### Check what Codex can see

After `connect` verifies a worker, run the following from the project directory, using the same Minions installation you used for setup:

```sh
codex mcp list --json | free-sidekick host-status codex
```

If you cloned Minions for setup, replace `free-sidekick` in the pipeline with `node /path/to/minions/bin/free-sidekick.mjs`. This local check reports whether Codex lists the exact project launcher, the launcher without a fixed workspace, a different launcher, a disabled entry, or no entry. Exit code 3 means the entry needs attention. The result includes a next step and leaves `sessionDelegation` unchecked. To finish setup, ask Minions in the active Codex chat to read a synthetic file through a worker and verify the line it returns.

### Terminal setup

Run these commands in a terminal opened in a Minions checkout (clone it as shown in [Project install](#project-install-for-codex-or-claude-code)). Pass your project folder in quotes, for example `"/home/you/projects/my app"` or `"C:\Users\you\projects\my app"`.

- `node bin/free-sidekick.mjs connect --workspace "/path/to/your/project"` tests an available worker and registers it with both hosts.
- For a first hosted worker, `node bin/free-sidekick.mjs connect openrouter --workspace "/path/to/your/project"` prints a browser authorization link and waits for approval. Minions handles the key exchange and verifies a free model can use a tool. To choose a model before signing in, run `node bin/free-sidekick.mjs discover openrouter --offline` and pass an exact `publisher/model:free` ID to `connect openrouter --model`. Setup checks syntax before authorization and rechecks availability against the live catalog. If the probe stops with eligible models still untried, its diagnostic names the next one. Its `retry` object gives your agent the executable, arguments and working directory to resume with the same registration settings. Each run checks the available request budget.
- With an OpenCode CLI that lists `--standalone` in `opencode run --help`, `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` tests only its built-in free routes and needs no key. Minions saves the verified executable path so a separately launched host can find it. Later delegations can still use other configured workers.
- On a fresh profile, plain `connect` checks Ollama, LM Studio, llama.cpp and Docker Model Runner for a running local worker. To require a local worker, run `node bin/free-sidekick.mjs connect local --workspace "/path/to/your/project"`. Add `--runtime ollama|lmstudio|llamacpp|docker-model-runner` to choose one.

Use `--workspace` to register a project. For user-wide Codex registration, use `--scope user --host codex`. With neither `--workspace` nor `--scope`, `connect` only tests a worker. `install` (below) registers the project without testing a worker. Registration records the Node executable and the checkout location so desktop hosts can launch Minions with a different PATH. Rerun `install` if either path moves. When you re-register, leave out `--fallback` to keep the project's saved fallback choice; passing it replaces that choice. Saved credentials and model settings are reused across projects.

After the first verified delegation, check provider coverage on this machine and tell the user which additional providers they can connect. Offer private setup for the providers they choose.

A Mistral account can create a Studio API key even when its organization has no free model requests. On a new Free mode organization, HTTP 402 with Mistral code 2314 means the organization lacks API usage. Rotating the key inherits the same billing settings. If you already have Codestral access, confirm the API quota and billing tier in your organization before using it with Minions. [Mistral API usage and limits](https://docs.mistral.ai/admin/billing-usage/usage-limits)

## Automatic worker fallback

Leave routing open or set `prefer` to try a specific worker first. After a timeout or rate limit Minions tries a different eligible free provider before another model from the affected provider. If all have failed, it favors fewer failures, then the least recent failure. The original time budget, privacy filters and capability requirements still apply.

Use `onlyRoute` to pin a worker. Use `nativeFallback: false` to return `unavailable` when free routes run out. Inspect `attempts` with `compact: false` to see the failure and the serving provider. This protects worker delegations. The FCC parent has its own limits.

## Delegate an implementation

Give each worker a target, a contract and a way to check success. For the [retry example](README.md#try-a-real-assignment), give your lead agent this brief.

> Assign the implementation and regression tests to separate Minions. Attempt 1 waits the base delay, then each retry doubles up to the cap. Inputs must be safe integers, with attempt at least 1 and nonnegative base and cap. Reject invalid inputs with RangeError. A zero base must stay zero even for huge attempt numbers. Review the two proposals, apply them, then run the tests.

For an existing implementation, the lead can call `delegate` with these arguments.

```json
{
  "task": "Implement delay(attempt, base, cap). Double from the base starting at attempt 1 and clamp to cap. Handle huge attempts and zero base. Require safe integers, positive attempt and nonnegative base and cap. Throw RangeError otherwise.",
  "files": ["retry.js"],
  "editFile": "retry.js",
  "proposeEdit": "block",
  "background": true,
  "nativeFallback": false
}
```

Give the second worker the same contract and the existing test file as its edit target. Collect the IDs with `wait_many`. If a file does not exist yet, request its contents as text. The lead creates it after review.

A block proposal includes `file`, inclusive `line` and `endLine`, `before` and `after`. Minions checks the original lines against the snapshot. Blocks use LF separators and allow up to 16,384 characters per side. Use `follow_up` with `proposeEdit: "block"` to request revisions. Workers cannot write to your project or run its tests directly.

Before applying a line or block, run `free-sidekick check-edit retry.js < receipt.json` from the project root with the exact file name in the proposal. Supply the JSON receipt or its `proposedEdit` object. A match (exit 0) covers only the specified lines. If they changed (exit 3), request a fresh proposal. Invalid input or an unreadable file exits 1. This command never applies edits.

Use `free-sidekick check-edit retry.js --preview < receipt.json` to review the result locally. Only a current proposal returns a `preview` field containing the **entire** updated UTF-8 file. Keep that output private. An empty replacement leaves a blank line.

Once you have reviewed the change, run `free-sidekick apply-edit retry.js < receipt.json` to apply it atomically (preserving BOM, line endings, trailing newline state and file mode). Add `--dry-run` to verify the byte delta without modifying the file. Stale proposals exit 3 without writing; invalid input, symlinks and paths outside the project exit 1. For parallel worker proposals across one or more files, pass a JSON array (or `{"edits":[...]}`) to `free-sidekick apply-edits [--dry-run] < proposals.json`: every hunk is validated upfront, overlapping line ranges are rejected, and hunks within a file apply bottom-to-top.

### Apply a reviewed proposal with Git

From the project root, export a patch for a current proposal. Use a new output file and inspect it before applying. These commands use Bash or cmd.exe redirection.

```sh
free-sidekick check-edit retry.js --patch < receipt.json > review.patch
git -c core.autocrlf=false apply --check review.patch
git -c core.autocrlf=false apply review.patch
```

Stop on any error. Export again if the file changes because Git can relocate a hunk. The patch includes up to three surrounding lines on either side. Keep it local. Only the last command changes the target. Check the diff and run the project tests.

**One live trial.** OpenCode DeepSeek V4.1 Flash Free read a synthetic three-line retry function and returned a replacement. The reviewed function passed 13 Node assertions, including the first attempt, clamping, zero base and invalid arguments. The worker reported 21,201 input tokens, 214 output tokens and zero cost for that successful assignment. This trial covered the implementation. The lead supplied and ran the assertions.

## Free Claude Code

With a configured Minions worker, run `node bin/free-sidekick.mjs fcc --workspace "/path/to/project"`.
This starts the installed `fcc-claude` launcher with Minions as the only external MCP server for this session.
Use `--dry-run` to inspect the launcher and arguments offline. Minions checks PATH first, then the configured uv tool directory or its default. If the launcher is null, check `uv tool dir --bin` and add the directory containing `fcc-claude` to PATH.
The session disables native worker fallback even if the project allows it. It does not change saved settings.
By default the parent uses your FCC model and billing configuration. Check free eligibility and clear fallback models before starting.

### Recover a worker answer after a parent rate limit

With a Z.ai key already configured in FCC or in `ZAI_API_KEY`, run `free-sidekick fcc --free-parent --workspace .`. This starts a separate local FCC server with GLM-4.7-Flash and a single GLM-4.5-Flash backup. It requests an 8,192-token output limit for compatibility. Check [Z.ai pricing](https://docs.z.ai/guides/overview/pricing) before use. Both models share one provider and can be limited together.

The launcher prints a temporary results directory. If you close the terminal, run `free-sidekick fcc --results --workspace .` to find saved sessions for that workspace, newest first. It lists session paths, result IDs, counts and last modification times in Unix milliseconds without reading answers or launching FCC.

Run `free-sidekick fcc --result latest` to print the most recently modified receipt as private JSON. For a specific turn, replace `latest` with an ID from `--results`. Both commands run offline.

Use `--result latest-edit` to skip newer review comments. Add `--file` with the exact filename from the proposal to narrow the search. To preview the most recent change to `retry.js` without writing it, run

```sh
free-sidekick fcc --result latest-edit --file retry.js | free-sidekick check-edit retry.js --preview
```

The lookup stops on an unreadable or ambiguous receipt. It uses modification time, so check the proposed lines against the working file before applying.

To recover code and tests together, copy up to 32 IDs from a single session in `fcc --results`. Replace the placeholders below. Only selected edits are exported, in the requested order. Keep the file private and review it before applying.

```sh
free-sidekick fcc --edits ID1,ID2 > proposals.json
free-sidekick apply-edits --dry-run < proposals.json
```

A missing, duplicate, mixed-session or review-only ID stops the export without printing a partial batch. Use a fresh output filename because shell redirection can truncate an existing file.

Older releases used unlabelled folders that cannot be matched to a workspace. Each completed delegation turn saves one JSON file with its answer, serving model and any proposed edit before the parent gets the result. If the parent still fails, open that file locally or feed it to `check-edit` instead of repeating the assignment. Treat the files as private source material and delete them after review. Temporary files may be cleared by the OS. This does not restore an entire Claude conversation.

Ask **“Verify Minions in this project.”** Review the `verify_workspace` permission request. A successful check names the workspace, worker and delegation ID. If no worker is available, see [terminal setup](#terminal-setup).

### Persistent project setup

Use this option to keep other MCP servers available.

We tested [Free Claude Code](https://github.com/Alishahryar1/free-claude-code) with NVIDIA Nemotron Ultra as both the parent and the Minions worker. The worker read a random marker from a test file and the parent returned the exact marker and delegation ID.

1. In Free Claude Code, configure a tool-capable model with free access and leave the fallback list empty. Check the provider’s billing settings.
2. From a separate Minions checkout, run these commands for an [NVIDIA Build](https://build.nvidia.com/explore/discover) worker. Enter your key at the private prompt.

   ```sh
   node bin/free-sidekick.mjs keys set nvidia
   node bin/free-sidekick.mjs connect nvidia --model nemotron --workspace "/path/to/your/project" --host claude --fallback FreeOnly
   ```

3. Start `fcc-claude` in your project, approve the `free-sidekick` server and ask it to delegate a test file read. Check the citation against the file. `FreeOnly` applies to Minions workers. Free Claude Code controls the parent model separately.

## <img src="assets/mission-icon.jpg" width="38" alt=""> Send the crew

> The build failed after the timer change. Send one sidekick to find the first error in the build log and another to trace the timer units. While they work, check the caller. Bring back the lines that explain the failure.

The orchestrator gives each worker a bounded task and the files it needs. It can start several with `delegate({ background: true, ... })` and collect the first finished results with `wait_many`. Each server supports **eight active workers at a time**. As workers finish, the parent can send more missions, subject to provider quotas.

This keeps raw logs, screenshots and intermediate searches in worker sessions. The parent sees a finding it can check, leaving more context for the decisions that depend on earlier work.


To try a recorded example before connecting a provider, run `node bin/free-sidekick.mjs demo --build-log-pilot` from this checkout. It prints the saved answers, the lines you can check them against, and the token counts for both the native-subagent and direct-read comparisons. The replay runs offline. Add `--json` for a machine-readable receipt.

Hosted workers use the provider's free allowance. Local workers use your hardware. Your main Claude Code or Codex session uses its usual plan.

After setup, run `free-sidekick triage build.log` from your project to diagnose a failed CI job. The command shares that log with an eligible worker and prints a diagnosis, a quote checked against the cited log line, the suggested next check, and which model served it. The worker interprets the evidence. Use `--local` to keep the log on your machine. Run it from a checkout with `node /path/to/minions/bin/free-sidekick.mjs triage build.log` from the directory containing your log.

For a GitHub Actions matrix, first locate the failed job and step in the specific run attempt. In [this three-OS run](https://github.com/Seddik-Turki/minions/actions/runs/48854618285/attempts/1), Linux and macOS passed. On Windows, `npm test` failed and the package test was skipped. The job list establishes where to look. The failed-step log is needed to identify the test or assertion.

```powershell
$attempt = Invoke-RestMethod 'https://api.github.com/repos/Seddik-Turki/minions/actions/runs/48854618285/attempts/1/jobs'
$attempt.jobs | Select-Object name, conclusion, id, @{Name='failedSteps'; Expression={($_.steps | Where-Object conclusion -eq 'failure').name -join ', '}}
```

For a recent run with retained logs, substitute its failed job ID in `gh run view --job JOB_ID --log-failed` from that repository, save the output to `build.log`, and run `free-sidekick triage build.log --local`. If logs have expired, report the failed step and leave the cause open. For cancelled siblings, check the workflow at the run's commit before attributing the cancellation to matrix fail-fast. [GitHub CLI run inspection](https://cli.github.com/manual/gh_run_view) · [GitHub matrix failure handling](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations)

For a Python requirements change, [compare two pip dry-run reports](https://github.com/Seddik-Turki/minions/tree/master/demo/pip-plan-review) to see which packages changed version or became explicitly requested.

For an npm release, [test the CLI from its packed tarball](https://github.com/Seddik-Turki/minions/tree/master/demo/npm-pack-review). The fixture passes in both source checkouts, but one installed package is missing the helper its CLI imports.

For a CI workflow change, [review an Actions matrix](https://github.com/Seddik-Turki/minions/tree/master/demo/actions-matrix-review) where the planned job count stays at four while Windows loses its last blocking check.

For a Go CI job where several packages fail to build, the [Go test report helper](https://github.com/Seddik-Turki/minions/tree/master/demo/go-test-failures) connects each package failure to the build ID and compiler output lines in the original JSONL report.

To list actionable failing assertions and their physical line numbers before involving a model, use the [local TAP report helper](https://github.com/Seddik-Turki/minions/tree/master/demo/tap-failures).

### Diagnose an empty pytest selection

For CI reports that label an expected failure as skipped or show an unexpected pass as an ordinary pass, see the [six-case pytest and JUnit replay](https://github.com/Seddik-Turki/minions/tree/master/demo/pytest-outcomes).

Keep the pytest command, its summary and its own process exit code together in the CI log. In a pytest 9.2.0 fixture, two jobs returned exit 5 for different reasons:

| Captured result | What the evidence establishes | First check |
| --- | --- | --- |
| `no tests ran`, exit 5 | Discovery yielded no runnable tests in this invocation. A test can still exist in a file outside the default naming pattern. | From the same working directory, compare `python -m pytest --collect-only -q tests/` with collection of the expected file by its explicit path. |
| `2 deselected`, exit 5, with `-k deploy` | The filter excluded both discovered items. | Collect the same target with and without the filter and compare the node IDs. |
| `1 skipped`, exit 0 | Pytest reported a skip. The process status alone cannot establish that the test body ran. | Use `-rs` to see the skip reason. |
| `1 failed`, exit 1, with an assertion traceback | A test ran and failed. | Inspect the failing assertion and its values. |

For a long report, run `free-sidekick triage pytest.log --local` and check the worker's cited line against the summary before changing a test. A real run over a directory containing `checks.py` printed `no tests ran`; explicitly collecting that file found `checks.py::test_exists`. [pytest exit codes](https://docs.pytest.org/en/stable/reference/exit-codes.html) · [pytest discovery conventions](https://docs.pytest.org/en/stable/explanation/goodpractices.html#conventions-for-python-test-discovery)

**Why did unittest report zero tests?** In a CPython 3.12.16 replay, two runs printed `Ran 0 tests` and needed different fixes. Give Minions the verbose report (including stderr) and the runner's exit code. Ask it to cite the final summary and any fixture skip before recommending a change.

| Report from `python -m unittest discover -v` | First check |
|---|---|
| `NO TESTS RAN`, exit 5 | Check the start directory and filename pattern. In the replay, default discovery missed `checks_cache.py`; adding `-p "checks_*.py"` ran its one test. |
| `setUpClass ... skipped 'fixture unavailable'`, then `OK (skipped=1)`, exit 0 | Discovery reached the class. Inspect the prerequisite named in the skip reason. Its test body never ran. |

[Python 3.12 unittest discovery](https://docs.python.org/3.12/library/unittest.html#test-discovery) · [unittest exit status](https://docs.python.org/3.12/library/unittest.html#unittest.main)

**Capture the log and preserve the CI result.** If a Bash step pipes pytest output through `tee`, a successful log write can mask a failed test run when `pipefail` is off. In GitHub Actions, specifying `shell: bash` enables `pipefail`. To record both exit codes and preserve pytest's code even if writing the log also fails, use this as the step body:

```bash
set -o pipefail
status=(0 0)
python -m pytest 2>&1 | tee pytest.log || status=("${PIPESTATUS[@]}")
printf 'pytest=%s tee=%s\n' "${status[@]}" >&2
if (( status[0] != 0 )); then exit "${status[0]}"; fi
exit "${status[1]}"
```

Keep your CI job's original pytest arguments on the `python -m pytest` line. Use the step output to check both codes before handing `pytest.log` to Minions. For example, `pytest=5 tee=0` preserves the collection result and gives you a log to inspect. With `pytest=0 tee=1`, investigate the log destination first. [GitHub Actions shell behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell)

**Did every required npm workspace run tests?** A monorepo CI job can run `npm run test --workspaces --if-present` and exit 0 when only some workspaces define a test script. From the same checkout, use `npm pkg get name scripts.test --workspaces --json` to list each workspace and its declared script without executing it. Give Minions that inventory, the CI log, and the list of workspaces required by the job. Ask it to cite the script declaration and the matching execution evidence for each required workspace; flag any missing evidence for review.

In a two-workspace replay on npm 11.17.0, the inventory listed both `api` and `ui`. Only `api` had a test script and wrote its execution marker. The combined run exited 0; `npm run test --workspace ui` exited 1 for the missing script. After adding a failing test script to `ui`, the combined run executed both scripts and exited 1 even with `--if-present`. [npm run documentation](https://docs.npmjs.com/cli/v11/commands/npm-run/#if-present)

**Did the named Node test run?** On Node 24.19.0, a misspelled test-name filter produced exit 0 and a TAP summary of one pass. The passing row named only the file, `ok 1 - billing.test.mjs`. Correcting the filter selected the failing assertion and produced `not ok 1 - refund total` with exit 1. When reviewing a targeted CI run, ask Minions to cite the row for the intended test and check its directives. If the report only names the file, check the filter against the declared test name before signing off. [Node test-name filtering](https://nodejs.org/docs/latest-v24.x/api/test.html#filtering-tests-by-name) · [Run the three-case replay](https://github.com/Seddik-Turki/minions/blob/master/demo/tap-failures/replay-name-filter.mjs)

For a green retry, also check whether CI used `--test-rerun-failures`. A named pass can come from a previous attempt. The [retry replay](https://github.com/Seddik-Turki/minions/blob/master/demo/tap-failures/README.md#review-a-green-retry) shows a retry reporting two passes while only one test body ran.

For a saved [Test Anything Protocol](https://testanything.org/) report, run `free-sidekick triage results.tap --local`. It asks a local worker for one actionable finding with the original line number. Check whether a cited `not ok` line has a `TODO` or `SKIP` directive before treating it as the cause of the failed job. The CLI verifies the quote; the worker interprets its meaning.

Try the [CI log recipe](https://github.com/Seddik-Turki/minions/tree/master/demo/ci-first-error) offline, or fork Minions to adapt it to your CI.

### Explain why a dependency is in a bundle

Give a worker the importing source locations and asset records from a Webpack build, then ask for a short PR comment. The [bundle-review walkthrough](https://github.com/Seddik-Turki/minions/tree/master/demo/bundle-review) includes a worker bundle and a multiple-entrypoint build where changing one import leaves two other inclusion reasons.

### Use Docker Model Runner as a local worker

Enable host TCP access in Docker Model Runner and make a tool-capable model available. From your project, list the model IDs, then connect the one you want:

```sh
free-sidekick local list --runtime docker-model-runner
free-sidekick connect local --runtime docker-model-runner --model <installed-model-id> --workspace . --host codex --fallback FreeOnly
```

Use `--host claude` for Claude Code. Minions checks for a tool call and verifies a worker read before registering the project. To keep a delegation on Docker Model Runner, use `onlyRoute: "docker-model-runner"`. [Docker host TCP setup](https://docs.docker.com/ai/model-runner/api-reference/#request-from-the-host-using-tcp)

### See what Minions knows about your workers

Run `free-sidekick capabilities show` from your project, or pass `--workspace DIR`. The JSON report groups configured models by provider. Each model lists its capabilities and availability. After attempts or reviews, its `performance` field shows the recorded results by task. Use those observations when choosing a worker for a similar job. A model can have a listed capability before its first recorded result. Minions reads the workspace history when present, otherwise your user history. An explicit `SIDEKICK_MEMORY` path takes precedence.

Once you have checked a worker's answer against the source, use its delegation ID to record the outcome:

```sh
free-sidekick review-answer DELEGATION_ID 1 accepted
```

Use `incorrect` for a wrong answer. Turn 1 is the original answer; use the follow-up turn number when reviewing a revision. Recording a verdict again with a different outcome updates how that turn is scored. Each turn contributes one reviewed result, including when two hosts submit feedback concurrently. The latest recorded verdict wins. The command uses the same history as `capabilities show` and runs without a provider connection.

### Find a possible duplicate issue

Save an incoming report and one to five search results as separate text files in your project. Include the explanation or resolution in each candidate when available.

```sh
free-sidekick match-issue incoming.md issues/143.md issues/268.md
```

Minions asks a worker whether the same explanation or fix applies. A recommendation includes the selected filename and checked quotes from both files. If the evidence is insufficient, the worker can return `candidate: null` and a question for the reporter. Review the reasoning before linking or closing the issue. Add `--local` to keep all reports on a local worker.

### Review which issues a fix covers

Before merging a PR with several closing references, ask Minions to compare each reproduction with the candidate build’s test evidence. The [issue closure exercise](https://github.com/Seddik-Turki/minions/tree/master/demo/issue-closure) includes a copyable host prompt and three cases you can check by hand.

When a regression bisect ends with several candidates, give Minions the test observations and `git bisect log`. Ask which revisions could have introduced the failure and what check would distinguish them. [Try the skipped-commit exercise](https://github.com/Seddik-Turki/minions/tree/master/demo/bisect-review)

If an ignore rule seems ineffective, give Minions the matching rule, index membership and status for the affected paths. The [Git ignore exercise](https://github.com/Seddik-Turki/minions/tree/master/demo/git-ignore-review) covers an excluded parent directory, a working exception and a tracked file.

### Check a file before an upgrade

From your project, give Minions one manifest or config file, the target release, and a GitHub migration guide pinned to a full commit. After connecting a worker, try the [two sample PodDisruptionBudgets](demo/kubernetes-upgrade/pdb.yaml) from the root of the Minions checkout:

```sh
node bin/free-sidekick.mjs upgrade-check demo/kubernetes-upgrade/pdb.yaml "Kubernetes 1.25" "https://github.com/kubernetes/website/blob/8a1d8004bb13cdff2193739d6fe8fb1eab850c71/content/en/docs/reference/using-api/deprecation-guide.md#L137-L146"
```

Look for `api-empty` in the finding. Kubernetes 1.25 stops serving its API version. Changing only its API version changes its empty selector from matching zero pods to matching every pod in the namespace. The second budget, `api-control`, already uses `policy/v1` with an explicit label selector. Check which pods `api-empty` should cover before editing it. [Kubernetes migration guide](https://github.com/kubernetes/website/blob/8a1d8004bb13cdff2193739d6fe8fb1eab850c71/content/en/docs/reference/using-api/deprecation-guide.md#L137-L146)

The worker reviews the file and guide, explains a potential behavior change, and suggests what to check before rollout. The command prints a review only when the worker supplies matching quotes from both sources. Review those lines before applying a change. By default an eligible worker can read the file. Add `--local` to use a local model. Minions still fetches the public guide from GitHub.

For a team migration guide stored in your project, pass its path with `--guide-file`. For example, compare a runner inventory with a saved copy of the [checkout v5 release notes](https://github.com/actions/checkout/releases/tag/v5.0.0). The release requires runner v2.327.1 or newer.

```sh
free-sidekick upgrade-check ci/runner-inventory.txt "actions/checkout v5" --guide-file docs/checkout-v5.md --local
```

Both files are available to the worker. With `--local`, Minions uses a local model and reads the guide from disk. Keep the guide revision with your project so others can reproduce the review.

For an API version change, first narrow the published contract to the response fields your caller uses. The [GitHub rate-limit walkthrough](https://github.com/Seddik-Turki/minions/tree/master/demo/github-rate-limit) turns two pinned specifications into a short guide and shows how to check each caller against it.

### Verify a release note against shipped code

Paste this into a connected Codex or Claude Code session to check what Pydantic 2.11 shipped. Both links point to the same release commit.

```text
Use Minions to check the URL method in this release note against the implementation.
Pass both links in publicDocs. Quote the note and the method declaration with their
original line numbers. Tell me whether the published API name needs a correction.

Release note
https://github.com/pydantic/pydantic/blob/58e61fa3c60ffb8140d01ca9f74ff7528326a0c6/HISTORY.md#L14-L17
Released implementation
https://github.com/pydantic/pydantic/blob/58e61fa3c60ffb8140d01ca9f74ff7528326a0c6/pydantic/networks.py#L220-L225
```

Check the two cited lines before editing the note. Here the release note names `encoded_string()` on line 16 and the method declaration on line 220 confirms it.

For a long changelog, link directly to the release entry. ESLint's [release note on line 8](https://github.com/eslint/eslint/blob/ac3a60dffc29d8d4d5031621bc062e77f891532a/CHANGELOG.md#L8) says a duplicate class member now highlights its key. Compare that with the [rule's report location on line 109](https://github.com/eslint/eslint/blob/ac3a60dffc29d8d4d5031621bc062e77f891532a/lib/rules/no-dupe-class-members.js#L109). Minions stops reading each source once it reaches the last requested line.

### Review deletions and replacements in a Terraform plan

Pipe an existing saved plan into Minions before deciding whether to apply it:

```sh
terraform show -json tfplan | free-sidekick terraform-changes
```

The local report lists planned managed resource actions in their original order. Each index points into Terraform's `resource_changes` array. A replacement keeps its order (delete then create, or create then delete). A move can also have an update. For an unexpected deletion, confirm the Terraform root and workspace, then check the resource declaration and any `moved` blocks.

The default output omits addresses and before/after values. Add `--addresses` for local inspection when you need the resource names and instance keys. Counts exclude data sources, drift observations and deferred changes. Check the plan status, deferred changes, action invocations and unclassified count before interpreting zero deletions. An unrecognized action is reported by index with its action list withheld. Older plans can omit status flags, which appear as `null`. [Terraform plan JSON reference](https://developer.hashicorp.com/terraform/internals/json-format)

To investigate why a replacement was selected, add `--replace-paths`. For example, `"replacePaths": [["node_config", 0, "oauth_scopes"]]` directs you to the first node configuration's scopes. The field appears only when Terraform supplied paths for a replacement. Taint and explicit replacement requests can have none. Path steps may contain private map keys, so review them locally before sharing.

### Investigate a missing native npm package in CI

When a Linux build reports `Cannot find module @rollup/rollup-linux-x64-gnu`, run this from the project root:

```sh
free-sidekick npm-lock @rollup/rollup-linux-x64-gnu
```

The command reads `package-lock.json` locally. Pass another v2 or v3 lockfile as the second argument to inspect a different build. `optionalDeclarations` counts package records that declare the exact name as optional. `recordedLocations` counts matching top-level and nested installation paths, including the `linkedLocations` subset. A declaration with zero locations gives you a concrete difference to check against the working build’s lockfile. When a location exists, check the failing runner’s install flags, platform and installed files. These counts describe the lockfile snapshot. [npm lockfile format](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/)

If both lockfiles record the package, check resolution on the failing runner immediately after installation. For this Rollup error, run the check from the same project that starts Rollup:

```sh
node -p "require('node:module').createRequire(require.resolve('rollup')).resolve('@rollup/rollup-linux-x64-gnu')"
```

A path confirms Node can locate the package from Rollup. If resolution fails, inspect the actual CI install command for `--omit=optional` and check the runner's npm omit configuration. In an offline npm 11.17.0 fixture, including and omitting the same optional tarball both gave one declaration and one recorded location with identical lockfile bytes. Only the install that included it resolved the module. A subsequent native loading error needs its own diagnostic. [npm install omission rules](https://docs.npmjs.com/cli/v11/commands/npm-ci/#omit)

### Check a Compose variable without sharing its value

When an app cannot find a variable from your `.env` file, run this in the Compose project:

```sh
docker compose config --format json | free-sidekick compose-env api DATABASE_URL
```

Minions reads the rendered configuration locally and returns only the service, variable name and status. `absent` means the service has no entry for that name, `empty` means the value is an empty string, `unresolved` means Compose emitted a null value, and `set` means a nonempty string. If the result is `absent`, check the service’s `environment` and `env_file` entries. A project `.env` file supplies interpolation values; an entry there alone does not pass the variable to the service. For `empty`, check whether an override cleared the value. For `set`, check which project and service launched the running container. This command checks the rendered configuration before launch. [Docker Compose config reference](https://docs.docker.com/reference/cli/docker/compose/config/)

### Check a skill pack before moving it to another agent

A skill can import successfully and still depend on a session ID, an external service, or a transcript format that your new host needs to supply. From a skill-pack checkout, paste this into Codex or Claude Code:

```text
Review skills/ before our team moves this pack to Hermes. Enumerate the SKILL.md files. Search them locally for host names, environment variables, setup, login, transcript formats and fallbacks. Inspect nearby lines to establish when each prerequisite applies. Give Minions one unresolved question and the relevant skill document at a time. Ask for one short answer with a quote, line number and next check. Read only the documentation and leave scripts unexecuted.

Check each quote against the original file. Compare the results with the initial file list. If a worker answer is truncated or omits a skill, inspect that document directly or mark it unreviewed. Return one row per skill with its review status. Mark the team's actual setup as unknown unless separately verified.
```

Try it with the [pinned OpenClaw skill pack](https://github.com/openclaw/agent-skills/tree/cde3fcb2cbc032eeed269f975979f09ed023d8fe/skills). Three findings you can check against the source:

- **Beam** uses `CODEX_THREAD_ID` to find the current Codex thread. Before using that workflow in Hermes, check whether the adapter supplies an explicit transcript path that Beam supports. [Beam session selection](https://github.com/openclaw/agent-skills/blob/cde3fcb2cbc032eeed269f975979f09ed023d8fe/skills/beam/SKILL.md#L40-L53)
- **Team Handoff** sends work to a shared OpenClaw Gateway. Confirm the gateway URL and the operator's Access login before choosing it for a handoff. [Team Handoff setup](https://github.com/openclaw/agent-skills/blob/cde3fcb2cbc032eeed269f975979f09ed023d8fe/skills/team-handoff/SKILL.md#L19-L43)
- **Session Viewer** needs a supported JSONL transcript. If the team has only OpenClaw's session-list JSON or SQLite database, locate a compatible export or use OpenClaw's native session view. [Session Viewer input formats](https://github.com/openclaw/agent-skills/blob/cde3fcb2cbc032eeed269f975979f09ed023d8fe/skills/session-viewer/SKILL.md#L63-L73)

### Review translated UI strings in parallel

Give one worker each locale and the screen context for the changed keys. Minions can flag a translation that changes what a button does even when its placeholders match. The six-string example includes a French move action translated as delete and an Estonian sidebar heading translated as laptop computers. Run the copyable prompt, verify each worker’s citations, and compare the results with the answer key. [Try the translation review](https://github.com/Seddik-Turki/minions/tree/master/demo/translation-review)

### Check a runbook command against installed CLI help

Save the relevant subcommand's help from the version your team uses, then compare it with the runbook excerpt. For example:

```sh
docker compose up --help > compose-up-help.txt
free-sidekick check-command deploy.md compose-up-help.txt
```

Minions reads both files and returns the worker's verdict (`consistent`, `conflict`, or `inconclusive`), supporting lines from each file, and a suggested next check. A successful review means the quotes matched. Check the cited usage before editing your runbook. Only the first command above invokes Docker. Add `--local` to the Minions command to keep both files on your machine.

### Report a problem from your agent

Ask “investigate what went wrong with Minions and draft a GitHub issue for my review.” The agent can collect local evidence with `free-sidekick feedback evidence <delegation-id>`, reproduce the problem with synthetic input, and propose a fix or a next diagnostic step. Review the destination, title and full body before approving publication. The agent can return a link to an existing issue if the problem is already tracked.

### More free workers on this laptop

Hugging Face lists no included monthly Inference Providers credits for a new Free account. Compare its paid-plan allowances with other providers using `free-sidekick providers compare huggingface groq`. [Hugging Face pricing](https://huggingface.co/docs/inference-providers/pricing)

Before signing up, ask your agent “Which providers could I use on a new machine?” Run `free-sidekick providers compare groq gemini cerebras arena openai` to see the bundled terms, signup or research links, and named Minions models for those providers. Use `free-sidekick providers compare --guided` for a shortlist of hosted providers the agent can help set up. For screenshot work, add `--vision` to list guided providers with named image-input models. The suggested connect command pins the first matching model. After setup, [verify the selected worker with a synthetic table image](https://github.com/Seddik-Turki/minions/tree/master/demo/screenshot-check). Each row identifies private key entry, browser consent or a keyless CLI and supplies the arguments for the selected provider. After the user chooses, append the intended workspace, host and fallback options to those arguments. Provider names also work, for example `free-sidekick providers compare Arena.ai "Google AI Studio"`. After choosing Google AI Studio, use `free-sidekick connect "Google AI Studio"` with the same project options. On a new profile it explains where to create the key and how to enter it privately. Omit the names and IDs to compare all documented choices. The `workerSetup` field identifies guided setup, manual setup, or a provider with no Minions worker route. Manual entries include the setup step and route IDs you can verify with `free-sidekick probe <route-id>`. This offline comparison works with an empty profile. Check the linked terms and the user's account before enabling a worker.

For hosted models without a provider key, run `free-sidekick providers compare opencode`. The two bundled OpenCode routes have different data-use terms. To try DeepSeek specifically, run `free-sidekick connect opencode --model oc-deepseek` with your original workspace, host and fallback options. The OpenCode CLI must be installed. Check the named model's current terms before sharing project files. [OpenCode model privacy terms](https://opencode.ai/docs/console/models/#privacy)

The first successful delegation proves one route works. Ask your agent “show my provider coverage and help me add more free workers.” Run `free-sidekick providers coverage` locally after setup. It lists integrated direct providers, keyless OpenCode routes, missing credentials and private setup commands. Keys saved on another laptop stay there. For Cloudflare Workers AI, `providers compare cloudflare` links to the REST setup guide for the token and account ID. Confirm the account uses Workers Free. Run `free-sidekick keys set cloudflare` in your own terminal. On a fresh profile it prompts for the account ID and then the token, with both inputs hidden. Your agent can then resume `connect cloudflare` with the original workspace and host to verify a read and register the project. Groq and Cloudflare have independent accounts and quotas. Cerebras trial access can expire. A key alone cannot establish remaining allowance.

Use `free-sidekick providers compare arena kilo` to see which catalog check needs a preview key and which allows anonymous access. Run `free-sidekick discover kilo` to query Kilo’s public gateway for exact `:free` model IDs advertising tool calls and zero inference prices. Add `--vision` to require image input. The command sends only a catalog request. Its output marks availability as unchecked. Kilo documents anonymous access for free models. [Kilo authentication](https://kilo.ai/docs/gateway/authentication)

To verify one listed model, run `free-sidekick probe kilo <publisher/model:free>` with its exact ID. This makes up to two anonymous chat requests to Kilo using a built-in synthetic prompt and a fresh random marker. Project files and credentials stay local. A successful receipt means the requested model endpoint called the tool and returned its result during this run. Worker registration is a separate step for supported routes.

**Does a fresh install include OpenAI credits?** No. Minions can run OpenAI's open-weight GPT-OSS-120B through Groq when the user's Groq organization has free quota. Choose Groq during setup and verify the model with `connect groq --model openai/gpt-oss-120b`. The worker request uses the Groq key and counts against the organization's Groq limits. Any grant for OpenAI's own API belongs to a separate account. [Groq model limits](https://console.groq.com/docs/rate-limits)

If a user asks for Google, compare the two products with `free-sidekick providers compare gemini google-vertex`. The AI Studio row includes a supported worker setup command. The Google Cloud row explains the separate express-mode trial, who qualifies and how enabling billing changes access.

For Alibaba Cloud Model Studio, use `free-sidekick providers compare alibaba` before activating a trial. The new-user quota covers eligible models in Singapore. On the console's **Free quota** page, check the exact model's balance and expiry and enable **Free Quota Only** before calling it. If a request returns `AllocationQuota.FreeTierOnly`, the guard has stopped usage. The dossier explains how to check the balance shared by the account's RAM users. [Alibaba Cloud quota and billing controls](https://www.alibabacloud.com/help/en/model-studio/new-free-quota)

For cloud signup credits, run `free-sidekick providers compare aws-bedrock azure digitalocean`. Check the grant amount and expiry, then check that the exact model is available in the account and region and that its usage qualifies. These entries provide research guidance. To connect a supported worker now, use `providers compare --guided`.

To check promotional access, run `free-sidekick providers inspect arena --offline` or `free-sidekick providers inspect openai --offline`. The dossiers link to the providers’ grant and API rules. They leave account eligibility unchecked. Arena's developer API requires an invitation; new users can [join the waitlist](https://platform.arena.ai/signup). If you already have a preview key, run `free-sidekick discover arena --prompt-key` in your own terminal for a one-time private lookup. Minions uses the key for that lookup and lists the visible model IDs. For an existing `ARENA_API_KEY` environment setting, use `free-sidekick discover arena`. This sends one authenticated model-list request. Funding and tool use remain unchecked. Arena also offers [its own host integration](https://platform.arena.ai/docs/quickstart) for Codex, Claude Code and OpenCode.

To find a provider for a model you already know, run `free-sidekick providers search nemotron`. Search also accepts a provider or endpoint host name, such as `"Google AI Studio"`. Results include matching named routes, OpenRouter model/host listings, and provider leads that still need access verification. Search by a name such as `"Together AI"` or `Arena.ai` to find dated signup research. Each matching research row supplies arguments for reading its offline dossier. The search uses the catalog shipped with your checkout or package and makes no network requests. Use `providers coverage` to check local configuration and `probe <route-id>` to verify a named route.

For each provider the user chooses, check current free terms and overage controls, guide private sign-in or key entry, and run a synthetic `probe <route-id>`. Report which model answered. The parent can delegate to eligible workers across providers. Its own Codex or Claude Code balance stays separate. Quotas measured in requests, credits and Cloudflare Neurons have no common monthly token total. For a new or changed provider, follow the [integration workflow](skills/free-sidekick/REFERENCE.md#provider-research-and-integration).

### Git worktrees

Claude Code and Codex often work in a separate Git worktree of your project. Minions is registered for one folder, so the agent passes its current folder as `workspace` when it delegates. Each result shows the folder the worker read:

```json
{"answer": "## Try a real assignment (README.md:7)", "workspace": "/path/to/project/.claude/worktrees/feature"}
```

Minions accepts only worktrees of the registered project. If the agent leaves `workspace` out and other worktrees exist, the result says the registered folder was read. The registered project's fallback policy applies in every worktree. To check a worktree, ask “Verify Minions in this worktree.”

### Long command output in Claude Code

Claude Code saves command output that is too long to show and gives the agent a file path. Ask for a worker to read it:

> Use Minions to find the first failure in that saved output. Cite the line.

The agent passes the saved path to `delegate`, so the command does not run again and the full text stays out of the main session. Minions reads only results saved for this project. Claude Code can give two projects the same storage folder when their paths differ only in punctuation or non-English letters. Minions then checks where the session started, if Claude Code recorded it. Hosted workers receive the contents, so keep secrets out of shared logs or ask for local-only work.

### Claude Code plugin

Run these commands inside Claude Code:

```text
/plugin marketplace add Seddik-Turki/minions
/plugin install free-sidekick@free-sidekick
```

If Claude Code cannot authenticate to GitHub, open it in a clean local Minions checkout and use `/plugin marketplace add .` for the first command. Then run the same plugin install command.

The plugin includes two local hooks. Change them in Claude Code's `/config`:

| Option | Default | What it does |
| --- | --- | --- |
| Delegation reminders | On | After heavy reading, reminds Claude that a free worker could take the next independent question. After three finished delegations, asks Claude to mention your usage once |
| Save large command output | Off | Saves command output of 16 KiB or more in the project and shows Claude a short receipt |

Saved output is unredacted. It stays in the Git-ignored `minions-captures` folder until you delete it. Neither hook contacts a provider. With either option on, a small Node process runs after each shell, read, search or Minions call, which took about 0.1 to 0.2 seconds in our Windows test. If you added Minions hooks to your Claude Code settings by hand, remove that entry when you use the plugin.

For a separate provider-key file, set `SIDEKICK_ENV_FILE` to its absolute path in the environment that launches Claude Code. The manual lists the supported key names and the keyless OpenCode option. [Provider setup](docs/MANUAL.md#keys)

### Project install for Codex or Claude Code

```sh
git clone https://github.com/Seddik-Turki/minions.git
cd minions
node bin/free-sidekick.mjs install --workspace "/path/to/your/project" --fallback FreeOnly
```

On Windows, pass the folder the same way, for example `--workspace "C:\Users\you\projects\my app"`. `install` only registers the project; it does not test a worker. With `FreeOnly`, Minions reports when its workers are unavailable. Choose a worker from the checkout before starting the host.

| Worker | How to connect |
| --- | --- |
| OpenCode | With an OpenCode CLI that lists `--standalone` in `opencode run --help`, run `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` to test its built-in free routes in order and register the project, without collecting a key. |
| OpenRouter | Run `node bin/free-sidekick.mjs keys login openrouter` and approve the browser request. Check the remaining daily requests with `node bin/free-sidekick.mjs account status openrouter`. |
| Ollama, LM Studio, llama.cpp, Docker Model Runner | Run `node bin/free-sidekick.mjs local list --runtime <ollama\|lmstudio\|llamacpp\|docker-model-runner>`, then `local use <model> --runtime <runtime>` with a model that supports tools. |
| Antigravity Personal Free | Sign in to the Antigravity CLI with your personal Free account, then run `node bin/free-sidekick.mjs account enable antigravity --personal-free --workspace "/path/to/your/project"`. |

For a provider such as Groq, put your free-tier key in the checkout's `.env`. Run `node bin/free-sidekick.mjs doctor --workspace "/path/to/your/project"` (add `--json` for machine-readable diagnostics without secret values) to see which routes and host registrations are available, then open your coding agent in that project. [Provider setup and discovery](docs/MANUAL.md#keys)

### Other stdio MCP clients

Run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project"` from the Minions checkout. It prints a JSON configuration for clients that accept an `mcpServers` map. For clients with a different settings format, copy the server's `command` and `args` into the corresponding fields. The paths are specific to this machine. The command only prints settings; after adding them in your client, verify the connection with a tool-backed delegation.

For the Grok terminal CLI, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --grok`. Add the printed TOML table to the project's `.grok/config.toml`, replacing the `free-sidekick` table if one already exists. From the project, run `grok mcp list --json` and check that `free-sidekick` is enabled with project scope and the expected workspace argument. Run `grok mcp doctor free-sidekick --json` to test startup and tool discovery. If it reports an untrusted folder, review the project configuration before granting Grok project trust. Use the [session check](#verify-delegation-from-the-active-chat) in the active chat to confirm delegation. [Grok terminal MCP guide](https://docs.grok.com/build/features/mcp-servers)

For Gemini CLI, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --gemini`. Merge the printed `free-sidekick` entry into `mcpServers` in the project's `.gemini/settings.json` (or `~/.gemini/settings.json` for user scope), keeping the hyphenated alias because Gemini CLI parses underscores in tool names. Run `gemini mcp list` (or `/mcp` in a session) to verify the server connects, then run the [session check](#verify-delegation-from-the-active-chat) in the active chat before treating delegation as verified. [Gemini CLI MCP configuration](https://geminicli.com/docs/tools/mcp-server/) To use Google AI Studio Gemini models as workers instead, run `connect gemini` (see [terminal setup](#terminal-setup)).

For Google Antigravity, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --antigravity`. Merge the printed `free-sidekick` entry into `mcpServers` in `.agents/mcp_config.json` (workspace scope) or `~/.gemini/config/mcp_config.json` (global scope), reload the MCP servers, then run the [session check](#verify-delegation-from-the-active-chat) in the active chat before treating delegation as verified. [Antigravity MCP configuration](https://antigravity.google/docs/mcp)

For GitHub Copilot CLI, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --copilot` from the Minions checkout. Merge the printed entry into the project's `.mcp.json` under `mcpServers`, or use the complete output for a new file. From that project, run `copilot mcp list --json` and look for `free-sidekick` with source `workspace`. Copilot CLI skips workspace servers in untrusted folders. If it reports that checkpoint, review the project and complete its normal folder-trust step before listing again. To check the exact launcher and whether the tool list includes delegation, pipe the listing into `free-sidekick host-status copilot` from the project. It prints a compact status and next step while keeping the listing's paths and environment values private. In the active Copilot chat, use the [session check](#verify-delegation-from-the-active-chat) to verify a worker read. The entry enables `delegate`, `wait_many`, `follow_up`, `review_answer`, and `verify_workspace`. [GitHub Copilot CLI MCP reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference#mcp-server-configuration)

For VS Code, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --vscode` in the environment where the editor will launch the server. Add the printed `free-sidekick` entry to `servers` in your project's `.vscode/mcp.json`, or use the whole output for a new file. Open the file in VS Code, start the server, and ask your agent to delegate a read of a project file. [VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)

For Hermes Agent, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --hermes` in the same environment as Hermes. Merge the output into your profile's `config.yaml` (default `~/.hermes/config.yaml`). If `mcp_servers` already exists, add only the indented `free-sidekick` entry under it. Run `hermes mcp test free-sidekick` to check the connection, then ask Hermes to delegate a task. This entry always targets the workspace you specified. [Hermes MCP guide](https://hermesagent.com/docs/user-guide/features/mcp)

For OpenCode 1.x as your host, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --opencode-v1`. Add the printed `free-sidekick` entry under `mcp` in the project's `opencode.json`. From that project, run `opencode mcp list` and check that the server connects. Then ask OpenCode to delegate a read of a small project file and verify the worker's cited line. The separate `connect opencode` command configures OpenCode as a worker provider. [OpenCode 1.x MCP configuration](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/mcp-servers.mdx)

For OpenClaw, run `node bin/free-sidekick.mjs mcp-config --workspace "/path/to/your/project" --openclaw` where OpenClaw runs. Merge the printed `free-sidekick` entry into `mcp.servers` in your OpenClaw config. Run `openclaw mcp probe free-sidekick --json` to check that OpenClaw can see the tools, then ask it to delegate a task against a file in that project. [OpenClaw MCP guide](https://docs.openclaw.ai/cli/mcp/registry)

To limit a delegated task to 30 seconds, ask your agent to call `delegate` with `deadlineMs: 30000`. Minions cancels the worker when time runs out, including during a retry.

## Check your Minions usage

Use `/sidekick-usage` in Claude Code or `$sidekick-usage` in Codex. From a Minions checkout, run `node bin/free-sidekick.mjs usage --since 7d --workspace "<project>"`. Reading the dashboard makes no model call.

The panel shows completed delegations, retry attempts, reported worker tokens, OpenCode cost coverage, and bytes removed by output capture. Parent token equivalents are estimates. To see measured comparisons with direct reads and searches, see the [benchmarks](BENCHMARK.md).

## What the benchmarks show

**Search a known request ID first.** In 54 fresh Claude Sonnet 5.5 sessions, we compared direct inspection, Minions installed with delegation optional, and explicitly using a free worker. On the 6,010-line late-evidence fixture, explicit delegation used fewer host tokens in four of five repeats where both it and read-then-search passed the exact-answer and citation rubric (658,820 versus 734,285 tokens summed over those pairs). Against the installed parent doing one targeted search, delegation won zero of five equally correct pairs. Host totals include cache reads, cache creation and output. The [benchmark report](BENCHMARK.md) gives the full results, including failed answers and separate worker usage.

On a separate 5,000-line log with searchable error records, native search and Minions both scored 3/3. Native search used 252,039 host tokens and Minions used 337,793. [Search comparison](BENCHMARK.md#native-search-versus-delegation-on-a-5000-line-log)

**Large outputs are the use case.** In one long Codex thread, large tool dumps fell from 42 to 3.5 per 1,000 requests after free workers were introduced. That thread used a separate runner and the tasks changed over time. The audit documents the measurement and its limits. [Long-session audit](bench/LONG-SESSION.md)

![One long Codex thread using a separate free-worker runner: 92% fewer large dumps and 423 requests between compactions, up from 216.](assets/long-session.svg)

**For short lookups, direct search can cost less.** On 12 LongBench questions, Codex answered 7 correctly using direct search and 8 with explicit Side-Kicks delegation. The latter used more parent tokens. On the SWE-bench subset Claude made zero worker calls, even when prompted to delegate. [LongBench results](bench/longbench/SUMMARY.md) · [SWE-bench results](bench/SUMMARY.md)

## Explore the repo

| If you want to… | Start here |
| --- | --- |
| Configure keys, privacy, routing, or fallback | [User manual](docs/MANUAL.md) |
| Browse free OpenRouter endpoints and zero-price provider leads awaiting access verification | [Daily provider catalog](https://github.com/Seddik-Turki/minions/blob/master/docs/free-provider-catalog.json) and [refresh history](https://github.com/Seddik-Turki/minions/actions/workflows/free-providers.yml) (scheduled daily at 06:17 UTC and refreshed on discovery or registry changes) |
| See what each worker handles | [Model guide](skills/free-sidekick/MODELS.md) |
| Understand when the parent delegates | [Delegation skill](skills/free-sidekick/SKILL.md) |
| Inspect the implementation | [MCP server](src/server.mjs) · [Worker tools and routing](src/worker.mjs) |

## License

Minions is available under the [MIT License](LICENSE). Third-party code, datasets and fixtures retain their respective licenses.

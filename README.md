# Minions

<p align="center"><img src="assets/mission-crew.jpg" width="460" alt="The Side-Kicks crew salutes, delivers a mission ticket, and hauls a long printout."></p>

**Let Claude Code or Codex hand a long investigation to a free model.** A Minions worker reads the files or log you give it and returns a short answer with line citations. Your main agent can keep working, check the evidence, and make the change.

In one Claude Code build-log pilot, the native subagent run used **169,836 host tokens**. Minions used **48,091 host tokens** plus 2,027 worker tokens across four attempts, or **70.5% fewer tokens overall**. Both answers identified the [missing file](demo/asset-build.log#L7), [failed stage](demo/asset-build.log#L8) and [skipped packaging step](demo/asset-build.log#L10).

With Git, Node.js 22+ and access to the repository, run these commands to replay the pilot. If you already have the tester checkout, run just the last command from its root. The replay runs offline and prints both saved answers, their tool calls and token counts.

```sh
git clone --branch codex/batch-reply-validator --single-branch https://github.com/Seddik-Turki/minions.git
cd minions
node bin/free-sidekick.mjs demo --build-log-pilot
```

If GitHub returns 404, use a [tester tarball](#testing-from-an-npm-tarball) or [Git bundle](#testing-from-a-git-bundle) supplied by the maintainer. The saved replay needs no provider account.

The native parent reread the log twice. Both runs shown used the same free gateway. Billing and plan credits were unmeasured. [Pilot receipt](build-log-pilot.json)

**When does delegation save tokens?** The baseline changes the answer.

| Claude Code comparison | Recorded host and worker tokens | Answer quality |
| --- | --- | --- |
| Native subagent vs. Minions, one build-log run each | 169,836 vs. 50,118 (70.5% fewer with Minions) | Both found all three issues. |
| Direct parent read vs. a second Minions run on the same log | 48,067 vs. 49,280 (2.5% more with Minions) | The second Minions run omitted the stage exit and misquoted line 10. |
| Direct inspection vs. explicit delegation on three request-trace fixtures | 1,965,965 vs. 2,245,562 across 16 pairs where both passed (14.2% more with delegation) | Delegation used fewer combined tokens in six pairs and took longer in all 16. |

If you already know the error string, start with a local search. To replay the 54-session study, run `node bin/free-sidekick.mjs demo --matched-logs`. [Direct-read comparison](BENCHMARK.md#direct-parent-read-versus-free-delegation) · [Other workloads](#what-the-benchmarks-show)

For setup and account limits, see [provider discovery](#find-new-free-providers), [supported models](skills/free-sidekick/MODELS.md), and [what the usage report measures](#check-your-minions-usage).

[Set up Minions](#ask-your-coding-agent) · [Check a build-log answer offline](#try-the-saved-build-log-demo) · [Compare worker token usage offline](#compare-two-research-passages-offline)

[Supported models](skills/free-sidekick/MODELS.md) · [Long-session evidence](#what-the-benchmarks-show) · [Manual](docs/MANUAL.md)

## Quickstart

### Ask your coding agent

Open your own project in Codex or Claude Code. If the host asks you to sign in, finish its normal sign-in first, then paste the message below.

> Use Minions in this project from <https://github.com/Seddik-Turki/minions/tree/codex/batch-reply-validator>. Follow its FreeOnly setup and verify one live delegation. If GitHub returns 404, look for a local Minions checkout or ask me for its path.

To run a new delegation, you'll need Node.js 22+ and access to a free inference route. Hosted workers use the provider's free allowance. Local workers use your hardware. Your main Claude Code or Codex session uses its usual plan.

If you received a [tester tarball](#testing-from-an-npm-tarball) or a [Git bundle](#testing-from-a-git-bundle), use the setup prompt for that file.

### Try the saved build-log demo

A saved NVIDIA worker investigated a failed web build. Follow its citations to inspect the original log on GitHub.

| What happened | Evidence in the build log |
| --- | --- |
| The cache recovered on retry. | [Line 4](demo/asset-build.log#L4) · `cache restore succeeded` |
| The icon was missing. | [Line 7](demo/asset-build.log#L7) · `manifest input missing: assets/icons/pause.svg` |
| The manifest stage failed. | [Line 8](demo/asset-build.log#L8) · `asset-manifest failed with exit code 2` |
| Packaging was skipped. | [Line 10](demo/asset-build.log#L10) · `package-web skipped: prerequisite asset-manifest failed` |

To replay the [saved worker answer](bench/receipts/bundled-demo-stdio.json) locally, run this with Node.js 22+ from the Minions checkout or the installed `node_modules/free-sidekick` directory.

```sh
node bin/free-sidekick.mjs demo
```

With the CLI on your PATH, run `free-sidekick demo` from any directory. The demo prints the original log lines below the findings so you can check each citation. This replay works without an API key or network connection. Use `free-sidekick demo --json` to inspect the saved answer, serving model, cited lines and original worker usage. Its `recordedAttempts` show the requests and tokens used to produce the saved answer. The `receiptFile` path starts at the Minions installation directory. From any project with the CLI on PATH, run `free-sidekick benchmarks receipt bench/receipts/bundled-demo-stdio.json` to read the full packaged trial. If you launch Minions with Node, use the same CLI path you used for the demo and replace `demo --json` with `benchmarks receipt bench/receipts/bundled-demo-stdio.json`.

If you’d use this on your own build logs, [star Minions on GitHub](https://github.com/Seddik-Turki/minions).

### Compare two research passages offline

Would you send two short passages to one worker or start a worker for each? Replay both approaches from the Minions installation directory with Node.js 22+. The replay uses saved Gemini responses and needs no account or network connection.

```sh
node bin/free-sidekick.mjs demo --research
```

The question was "What datasets are used?" Both approaches found Craigslist Bargaining and PDTB 2.0. Check the passage IDs against the excerpts printed above the answers. The grouped answer identifies the second source as `1603.03876/S8P1`. The separate answer gives only `S8P1`, leaving the paper unspecified.

| Recorded worker usage | One grouped delegation | Two separate delegations |
| --- | ---: | ---: |
| Provider requests | 2 | 4 |
| Input tokens | 863 | 1,384 |
| Output tokens | 102 | 75 |
| Total tokens | 965 | 1,459 |

The replay checks the UTF-8 passage inputs against the saved SHA-256 digest for each separate run and for the grouped run. Grouping used 494 fewer worker tokens on this pair of preselected passages. Host usage was unmeasured. Add `--json` for the machine-readable comparison. [Inspect the passages, answers and original usage receipt](bench/receipts/qasper-two-datasets.json).

[Try a live build-log investigation](#try-a-build-log-investigation) · [Triage a JUnit report](#triage-failing-tests-with-a-free-worker) · [Check a CSV join](#find-a-usable-key-in-336776-flight-records)

### Repository access and installation

To invite a tester from GitHub, open [Ask your coding agent](#ask-your-coding-agent) on the branch or commit you want tested and copy the heading link. Share that link and the setup prompt, replacing the repository URL in the prompt with the URL of that same branch or commit. For a tester using a local copy, share the [Git bundle instructions](#testing-from-a-git-bundle) or the [tarball instructions](#testing-from-an-npm-tarball) with the matching file. If Claude reports an invalid API key before it can run a tool, see the [host sign-in check](docs/MANUAL.md#claude-reports-an-invalid-api-key-before-calling-a-worker).

For setup from the tester branch, verify the checkout against the remote branch and report the installed commit. Identify a local Minions checkout by its Git remote and `bin/free-sidekick.mjs`. Guide the tester through any repository or provider sign-in privately. For an unattended setup, check access to the exact HTTPS invitation URL before cloning. In a child process set `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`, then run `git -c credential.interactive=never ls-remote --exit-code https://github.com/Seddik-Turki/minions.git refs/heads/codex/batch-reply-validator`. A commit and ref confirm that this Git client can read the tester branch. If the tester already has repository access, have them sign in privately through Git on that laptop and retry. For read-only testing of this private, personal-account repository, use the [Git bundle setup](#testing-from-a-git-bundle) below. Inviting a personal-repository collaborator grants write access. [GitHub repository permissions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository) An existing checkout can have its own credentials. Keep its remote URL private.

### Testing from an npm tarball

If you received a tester `.tgz` package, open your project in Codex or Claude Code and paste:

> Use Minions from the local npm package at "<full path to the .tgz>". Install it in a separate folder I can keep. Show me the saved build-log replay first and verify its four cited lines. Then connect this project to the current host with FreeOnly fallback and run a fresh delegation. Tell me which worker served that new request.

For this package path, run `npm install --offline --ignore-scripts --no-audit --no-fund --prefix "<stable-install-folder>" "<absolute-path-to-tgz>"`. Use a fresh install folder outside the project. The Minions installation is now `<stable-install-folder>/node_modules/free-sidekick`. From your project, run `node "<stable-install-folder>/node_modules/free-sidekick/bin/free-sidekick.mjs" demo --json`. The saved result has `replay: true` and quotes lines 4, 7, 8 and 10. This step works before provider setup. For the live check, change to the Minions installation directory and run `node bin/free-sidekick.mjs connect --workspace "<absolute-project-path>" --host codex --fallback FreeOnly` (use `--host claude` for Claude Code). Follow the connection receipt and the [build-log demo](#try-a-build-log-investigation). The package installation works offline. A hosted demo requires provider access.

### Verify the installation in your host

1. Keep the absolute path to the user’s project. Check for Node.js 22+. Search nearby project folders for `bin/free-sidekick.mjs` and confirm the origin points to `github.com/Seddik-Turki/minions` (HTTPS or SSH). Ask for the checkout path if the search misses it. If the user has no checkout, clone into a stable directory outside the project. The host registration references that directory.
   If the user named a branch, check `git branch --show-current` in a candidate checkout. For a different branch, clone separately with `git clone --branch "<branch>" --single-branch <repository-url> "<stable-directory>"` so any ongoing work in the existing checkout stays in place. For a trial of the latest branch, compare `git rev-parse HEAD` with the commit from `git ls-remote --exit-code origin "refs/heads/<branch>"`. A local branch can have the expected name and still point to an earlier commit. If the commits differ, use a fresh branch clone in a stable directory. For both latest-branch and pinned trials, check `git status --porcelain` before reusing a checkout. If local changes affect the launcher, skills or other installation files, use a separate stable clone. A modified launcher still reports the release commit. For a pinned trial in the separate clone, use `git checkout --detach <requested-commit>` and confirm `git rev-parse HEAD` before running setup. Include the selected commit in the installation report.
   For a private HTTPS clone, Git alone is sufficient. The tester needs repository read access. Check the effective helper with `git config --show-scope --get-all credential.helper`. If Git opens an account chooser, select the account with access. If the chooser stalls, cancel the pending clone before retrying. When a saved sign-in exists but the terminal reports `could not read Username`, insert `-c credential.https://github.com.username=YOUR_LOGIN` immediately after `git` in both the clone and remote verification commands. Replace `YOUR_LOGIN` with the tester's GitHub username. The helper supplies the credential. If sign-in is needed, guide the tester through Git's private interactive prompt. Keep tokens out of URLs and chat.
   If this chat already exposes Minions’ `delegate`, check the existing connection before starting provider setup. In the intended project, create a temporary text file with a fresh random marker on line 2. Pass only its relative path in `files`, ask for the marker and its location, and set `nativeFallback: false`. Keep the marker out of the task text. Request the full receipt (`compact: false`). Verify the marker, filename and line against the file. Confirm that the serving attempt recorded a file-reading tool. OpenCode records `read` or `grep`; API workers record `read_file` or `search_text`. Remove the temporary file afterward. Check the launcher with `doctor --workspace "<project>"` from the requested checkout, and read `fallbackPolicy` from `sidekick://session/capabilities`. For a branch trial with an already-open host, save the full receipt JSON locally and run `node bin/free-sidekick.mjs runtime --compare HOST_JSON` in the selected checkout. If the receipt lacks `servingRuntime`, use the JSON from `sidekick://session/runtime` instead. If the fingerprints differ, compare the full host runtime report to see which files differ. The hashes cover the exact installed bytes. Older worktrees can retain CRLF where a fresh clone has LF at the same commit. Check the active launcher with doctor, register the intended checkout if needed, then reopen the host and repeat the comparison. Reopen the host after updating a server that predates the runtime resource. Once the runtime, registration and `FreeOnly` policy match the request, the successful file read verifies the setup. Report the serving route and finish there. A shell process can lack a credential available to the host.
2. For a project that still needs setup, from the checkout run `node bin/free-sidekick.mjs connect --workspace "<project>" --host codex --fallback FreeOnly`. In Claude Code use `--host claude`. Substitute the actual project path. If the user requested a particular provider, use its documented connection mode from the start.
3. If the probe fails, use its reason and `doctor --workspace "<project>"` to choose the next step. Reuse a working free route when available. If the user needs a provider account, explain the available free option and guide them through consent. For example, after they choose OpenRouter, rerun the same command with `connect openrouter` and keep the command running. Give the user the printed link to open on the same computer. Once they approve, collect the result from that same process. For a manually issued key, run `node bin/free-sidekick.mjs providers setup <id>` from the Minions checkout. Show the official signup page and use the private terminal command it returns. Resume the probe after setup. If the listed routes do not fit the user’s requirements, run `node bin/free-sidekick.mjs providers scout --due --summary` from the checkout. Follow its search brief, verify the candidate’s terms on the provider’s own site, and explain whether Minions already supports the route before asking the user to create an account.
4. Check the connection receipt for `verified: true`, the serving provider and model, and the current host in `registeredHosts`. The `worker_read_probe` scope confirms that the worker read the synthetic marker. The receipt reports `hostCitationCheck: not_run` because the cited-line check takes place inside the host. If the delegation tool is missing after registration, report the successful connection probe and ask the user to reopen the project. Claude Code may then ask for approval to start the project MCP server. Let the user review the `free-sidekick` entry in `.mcp.json` and decide whether to allow it. If Codex reports “Untrusted project-local configuration is disabled,” explain that it skipped the project’s MCP registration and let the user decide whether to trust the folder. Once the delegation tool is visible, use the first-worker demo below or supply a short synthetic log with a known answer. Ask for a location for each finding: use the actual project-relative `file:line` for a file or `terminal:line` for a pasted log. Pass the host citation check only when the receipt quotes evidence and the cited locations support each finding. If `sourceLines` is absent or empty, report the citation check as unverified. If a cited line contradicts the finding, report a failed citation check.

### Testing from a Git bundle

If you received a tester `.bundle` file, give the agent its local path in this message instead:

> Use Minions in this project from the Git bundle at "<full path to the bundle>". Clone its `codex/batch-reply-validator` branch into a separate folder I can keep. Compare the installed commit with the branch in the bundle and tell me the commit. Follow that checkout's README for FreeOnly setup and the cited-line check.

To prepare a bundle for testers, run `git bundle create minions-testers.bundle refs/heads/codex/batch-reply-validator` from a checkout whose local tester branch points to the intended release commit. Before sharing, run `git bundle list-heads minions-testers.bundle` and check that it lists the expected commit beside `refs/heads/codex/batch-reply-validator`. A bundle containing only the remote-tracking ref will not support the branch clone below.

The agent can read the supplied commit with `git bundle list-heads "<bundle>" refs/heads/codex/batch-reply-validator`, clone with `git clone --branch codex/batch-reply-validator --single-branch "<bundle>" "<stable-directory>"`, and compare with `git -C "<stable-directory>" rev-parse HEAD`. This works without GitHub credentials. The clone's origin points to the local bundle. For an incremental update, open the existing tester clone and run `git bundle verify "<absolute-update-bundle>"`. If it names a missing prerequisite, obtain the matching full bundle. Otherwise, from the clean tester branch, run `git fetch "<absolute-update-bundle>" refs/heads/codex/batch-reply-validator` and `git merge --ff-only FETCH_HEAD`. Compare HEAD with the advertised bundle commit. Hosted worker setup still needs access to the chosen provider.

### Terminal setup

Run these commands in a terminal opened in a Minions checkout (clone it as shown in [Project install](#project-install-for-codex-or-claude-code)). Pass your project folder in quotes, for example `"/home/you/projects/my app"` or `"C:\Users\you\projects\my app"`.

- `node bin/free-sidekick.mjs connect --workspace "/path/to/your/project"` tests an available worker and registers it with both hosts.
- For a first hosted worker, `node bin/free-sidekick.mjs connect openrouter --workspace "/path/to/your/project"` prints a browser authorization link and waits for approval. Minions handles the key exchange and verifies a free model can use a tool.
- On Linux or Windows x64, install the OpenCode v2 CLI with `npm install -g @opencode/cli` if needed. On Windows x64, v2.4.4 from npm passed the keyless setup probe. You can also use the standalone executable and set `SIDEKICK_OPENCODE_BIN` to its full path. Version 2.4.3 passed keyless tool-backed reads on both Windows x64 and Ubuntu 24.04. [OpenCode downloads](https://opencode.ai/docs/). With an OpenCode CLI that lists both `--standalone` and `--archived` in `opencode run --help`, `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` tests only its built-in free routes and needs no key. Minions saves the verified executable path so a separately launched host can find it. Later delegations can still use other configured workers. When the worker reports token counts, the setup result includes `servedAttemptUsage` for the successful attempt. Earlier failed attempts and parent-session tokens are outside that subtotal.
- For Ollama, LM Studio or llama.cpp, `node bin/free-sidekick.mjs connect local --workspace "/path/to/your/project"`. Add `--runtime ollama|lmstudio|llamacpp` to choose one. After connecting Ollama, run `node bin/free-sidekick.mjs probe ollama --check log --fixture-seed 7`. This pins the task to Ollama. Look for `verified: true`, the model in `served.model`, and `read_file` or `search_text` in the final attempt's `tools` list. Those fields show which model read the synthetic log and identified the unrecovered job.

Use `--workspace` to register a project. For user-wide Codex registration, use `--scope user --host codex`. With neither `--workspace` nor `--scope`, `connect` only tests a worker. `install` (below) registers the project without testing a worker. Registration records the Node executable and the checkout location so desktop hosts can launch Minions with a different PATH. Rerun `install` if either path moves. When you re-register, leave out `--fallback` to keep the project's saved fallback choice; passing it replaces that choice. Saved credentials and model settings are reused across projects.

After the first verified delegation, check provider coverage on this machine and tell the user which additional providers they can connect. Offer private setup for the providers they choose.

### Report a problem from your agent

Ask your host agent: “Investigate what went wrong with Minions and draft a GitHub issue for my review.” Run the commands below from the project where the problem occurred. They use the installed `free-sidekick` command. If you run Minions from a clone, substitute `node "/path/to/minions/bin/free-sidekick.mjs"` with the actual launcher path.

If setup stopped before a worker ran, give the agent the setup step and what appeared on screen. It can draft a local report without a delegation ID. Use your host name (`Codex` or `"Claude Code"`) and describe the actual result in at least 15 characters.

```sh
free-sidekick feedback preview --area providers --host Codex --title "First worker setup stopped" --summary "Provider consent completed but the worker check failed."
```

For a failed delegation, the host can read `delegationId` from the Minions tool result in the conversation. Replace `DELEGATION_ID` below with that value. The first command lists recorded failed turns. If it lists turn 2, the second command writes just that turn’s evidence to a local file. Choose an unused filename and pass the same file to the preview.

```sh
free-sidekick feedback evidence DELEGATION_ID --failed-turns
free-sidekick feedback evidence DELEGATION_ID --turn 2 > turn2-evidence.json
free-sidekick feedback preview --area delegation --host Codex --title "Follow-up worker failed" --summary "The worker failed on the second turn of the delegation." --evidence-file turn2-evidence.json
```

Older histories may lack failure records. If you already know the turn number from the tool result, use it directly. The agent can reproduce the problem with synthetic input, propose a fix, or link to an existing issue. Review the destination, title and full body before approving publication.

### More free workers on this laptop

The first successful delegation proves one route works. Ask your agent “show my provider coverage and help me add more free workers.” Run `free-sidekick providers coverage` locally after setup. It lists integrated direct providers, keyless OpenCode routes, missing credentials and private setup commands. Keys saved on another laptop stay there. Groq and Cloudflare have independent accounts and quotas. Cerebras trial access can expire. The coverage report includes the catalog’s terms source, the date it was checked, and a link to account-specific limits when available. A null field means the catalog lacks that information. The report counts each integrated provider once under its local setup state in `setupCounts`. To budget work, check the remaining allowance in each account and keep requests, tokens and provider-specific units separate. The report leaves the monthly token total unknown.

For each provider the user chooses, check current free terms and overage controls, guide private sign-in or key entry, and run a synthetic `probe <route-id>`. Report which model answered. The parent can delegate to eligible workers across providers. Its own Codex or Claude Code balance stays separate. Quotas measured in requests, credits and Cloudflare Neurons have no common monthly token total. A provider can also repeat one shared allowance on several model listings. In the pinned directory snapshot, two of seven named daily-token rows and none of eight monthly-token rows matched this checkout’s built-in direct routes by provider and exact model ID. [Route coverage replay](BENCHMARK.md#which-advertised-token-quotas-have-a-matching-built-in-direct-route) For a new or changed provider, follow the [integration workflow](skills/free-sidekick/REFERENCE.md#provider-research-and-integration).

If a free model ID stops working, ask your agent: “Refresh the community catalog, check whether my provider listed a replacement, and verify its free tier before suggesting a switch.” Minions compares locally saved observations. The first refresh establishes a baseline. [Provider discovery guide](docs/MANUAL.md#finding-new-free-providers)

**What happens when a new free model appears?** Run `node bin/free-sidekick.mjs providers scout --refresh` to check the configured sources for new listings. For OpenRouter, users with a direct free key can opt into discovering eligible models during ordinary delegations with `SIDEKICK_OPENROUTER_DISCOVERY=1` and a host restart. Minions checks the advertised price and tool support and uses input-modality metadata when selecting an image worker. A listing from an unfamiliar provider still needs a supported connection and a successful probe before you can rely on it for work.

For a single worker, run `node bin/free-sidekick.mjs capabilities qualify-logs PROVIDER MODEL 3` to require three passes among the four seeds at each answer position. For a routing script, add `--require-pass`. It prints the same JSON and exits 0 for `pass` or 3 for `fail` and `unresolved`. The offline report returns `pass`, `fail` or `unresolved` from saved reviews and lists missing seeds by position. For an unresolved decision, `nextSeed` recommends one missing seed. It minimizes expected additional reviews when each remaining pass or miss is equally likely, with ties going to the first answer position. `expectedAdditionalReviews` gives the average number of remaining scored probes under that same assumption. For a new model with no saved reviews, requiring three passes per position takes 1,026 reviews across the 256 equally weighted possible panels, or about four per panel. For a hard budget, `maxAdditionalReviews` gives the largest number of additional scored probes needed if you follow `nextSeed`. A fresh panel can take all eight. Once one position meets its threshold, the remaining budget covers only the other position. An attempt that produces no scored verdict leaves the decision open and can consume additional provider requests. Settled reports return `nextSeed: null` and zero expected additional reviews. After a model update, pass `--since 2026-12-01T00:00:00Z` (substitute the update time) to consider only dated reviews at or after the cutoff. Use a cutoff when importing histories that mix dated and undated reviews. Without one, a later undated review replaces the verdict for its seed, and a dated review imported after it can then count even if it predates the original verdict. With a cutoff, only dated reviews participate and the newest qualifying timestamp wins for each seed. In that report, `previouslyReviewedMissingSeeds` lists panel seeds whose only saved verdicts for this provider and model were undated or earlier than the cutoff. They still need a fresh review to count. You can choose any required count from one through four. Hosts can read the same report at `sidekick://session/qualify-logs/{provider}/{model}/{required}`. Append `/since/{utc}` for a dated report. Percent-encode each substituted segment separately so a model ID containing `/` stays in one segment.

To find out whether a new model suits your task, start with the suggested tasks in `capabilities summary`, then check its reviewed answers. For log analysis, give both models the same seeded probes and compare their verdicts with `capabilities compare-logs`. `balancedPanel.possibleOutcomes` lists which worker can still finish ahead (`left`, `right`) and whether a `tie` is possible on the fixed eight-seed panel. A single entry settles that comparison even if some reviews are missing. `balancedPanel.eitherAccepted` gives the minimum and maximum number of the eight fixtures on which at least one worker has an accepted answer, including possible outcomes for missing reviews. Two workers can each pass six fixtures yet cover anywhere from six to eight together. Using that coverage on a live task requires a way to verify which answer is correct. To require three of four correct at each answer position, check that worker’s bounds in `balancedPanel.byAnswerPosition`. Both minima reaching three settles a pass. Either maximum below three settles a failure. Otherwise the saved reviews leave the decision open. Results on those fixtures give you evidence for that task. During ordinary delegation, Minions ranks eligible routes using the input type (text, source, terminal, image or edit), recent completions and reviewed answers for that task type, and current worker load. A new model starts with neutral review history. An accepted terminal answer can improve its ranking on later log tasks. The eight-seed qualification report is a separate check that a host can require before routing log analysis to a newly discovered model.

### Claude Code plugin

Run these commands inside Claude Code:

```text
/plugin marketplace add Seddik-Turki/minions
/plugin install free-sidekick@free-sidekick
```

For the tester branch, clone it with the project install command below. Claude Code copies files from a local marketplace into its plugin cache, including a checkout-local `.env` and untracked notes. To install the tested build with only its packaged files, create an empty directory outside the checkout that you intend to keep. From the checkout run:

```sh
npm pack --ignore-scripts --pack-destination "/path/to/plugin-directory"
```

Extract the tarball named by npm into that empty directory, then open Claude Code in the extracted `package` folder. Run `/plugin marketplace add ./` followed by `/plugin install free-sidekick@free-sidekick`. This uses the local build and needs no GitHub sign-in in Claude Code.

From a terminal in the project where you will use the plugin, run `claude mcp get plugin:free-sidekick:free-sidekick`. A connected status confirms that Claude can start its MCP server. To verify the worker and its provider, ask for the synthetic file-read check in the quickstart and verify the returned line in a fresh Claude session.

For a separate provider-key file, set `SIDEKICK_ENV_FILE` to its absolute path in the environment that launches Claude Code. The manual lists the supported key names and the keyless OpenCode option. [Provider setup](docs/MANUAL.md#keys)

### Project install for Codex or Claude Code

```sh
git clone --branch codex/batch-reply-validator --single-branch https://github.com/Seddik-Turki/minions.git
cd minions
git rev-parse HEAD
node bin/free-sidekick.mjs install --workspace "/path/to/your/project" --fallback FreeOnly
```

On Windows, pass the folder the same way, for example `--workspace "C:\Users\you\projects\my app"`. `install` only registers the project; it does not test a worker. With `FreeOnly`, Minions reports when its workers are unavailable. Choose a worker from the checkout before starting the host.

| Worker | How to connect |
| --- | --- |
| OpenCode | With an OpenCode CLI that lists both `--standalone` and `--archived` in `opencode run --help`, run `node bin/free-sidekick.mjs connect opencode --workspace "/path/to/your/project"` to test its built-in free routes in order and register the project, without collecting a key. |
| OpenRouter | Run `node bin/free-sidekick.mjs keys login openrouter` and approve the browser request. Run `node bin/free-sidekick.mjs account status openrouter` to see the free-model requests remaining for the current UTC day. If OpenRouter returns only a credit balance, Minions reports `quota_unknown`. [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits) |
| Ollama, LM Studio, llama.cpp | Run `node bin/free-sidekick.mjs local list --runtime <ollama\|lmstudio\|llamacpp>`, then `local use <model> --runtime <runtime>` with a model that supports tools. |
| Antigravity Personal Free | Sign in to the Antigravity CLI with your personal Free account, then run `node bin/free-sidekick.mjs account enable antigravity --personal-free --workspace "/path/to/your/project"`. |

For Groq, run `node bin/free-sidekick.mjs keys set groq` in your terminal. The command shows the provider’s key page and opens a private entry prompt. Run `node bin/free-sidekick.mjs doctor --workspace "/path/to/your/project"` to see which routes are available, then open your coding agent in that project. [Provider setup and discovery](docs/MANUAL.md#keys)

### Try a build-log investigation

After setup, paste this into the connected project chat:

> Read the bundled demo log at `sidekick://benchmarks/sources/demo%2Fasset-build.log`. Pass its text unchanged as `terminalOutput` to a Minions free worker with native fallback disabled. Have the worker open the log with `read_file` and report four findings: the cache retry outcome, exact missing input path, failed stage and skipped downstream stage. Have the worker return one raw JSON object with the fields `cacheRetryOutcome`, `missingInputPath`, `failedStage` and `skippedDownstreamStage`. Each field should have the shape `{"value":"...","citation":"<terminal>:N"}`. Use the retry message without its timestamp and the exact path or stage names for the other values. Replace N with the line number, keep the angle brackets, and omit Markdown fences and comments. Request the full receipt (`compact: false`) and show me the serving model and quoted lines. If the worker is unavailable, show the reason.

If your host cannot read the resource, use the [sample log](demo/asset-build.log) in the Minions installation. Have the host read that file and pass its contents unchanged as `terminalOutput` so the verifier can match the worker's terminal citations.

The `served` field identifies the provider and model that answered. An absent or empty `sourceLines` leaves this demo unverified. If the answer includes line numbers but the receipt omits the quotes, request the full receipt (`compact: false`) and compare its `servingRuntime` with the checkout using the runtime comparison in the setup instructions. Compare the receipt’s `sourceLines` with the [sample log](demo/asset-build.log). If the connected host returns `Unknown resource` for `sidekick://session/runtime`, check which Minions installation the project's MCP registration launches, reconnect the host to the intended checkout, and run a fresh delegation. If the answer cites a range, open that range to verify any lines the receipt omitted. Here is a worked answer you can check against the log:

> The cache retry succeeded (line 4). The missing input was `assets/icons/pause.svg` (line 7). The `asset-manifest` stage exited with code 2 (line 8), so the build skipped `package-web` (line 10).

Save the full receipt, MCP tool result, or JSON-RPC response as `receipt.json`. From that folder, run:

```sh
free-sidekick demo --verify-findings receipt.json
```

If you launched Minions with Node, append `demo --verify-findings receipt.json` to the same CLI path you used for setup. The checker verifies the four values, the line assigned to each finding, and the original timestamped quotes in `sourceLines`. If the worker returned prose or a Markdown fence, repeat the structured prompt above. For a quote-only check on a prose answer, use `demo --verify receipt.json`.

To inspect what the installed citation parser recovers from a saved answer, run `node bench/replay-terminal-citations.mjs receipt.json demo/asset-build.log` from the checkout with the exact log supplied to the worker. Add `--full-lines` to include the complete normalized capture line in `fullText` for each truncated excerpt. Edits outside the quoted text can go undetected when the receipt omits the original input. See the benchmarks below for measured savings.

**Try a count you can verify.** Paste this into Codex or Claude Code after setup:

> Delegate the following four lines as `terminalOutput` to a free Minions API worker with native fallback disabled. Ask how many lines contain RETRY and how many times RETRY occurs, using `countOccurrences`. Show me the serving model and the tool's `countEvidence` entry.
>
> ```text
> build start
> RETRY cache RETRY assets
> RETRY cache
> build complete
> ```

Look for `matchingLines: 2`, `occurrences: 3` and `scannedLines: 4` in the same receipt entry. The second line contributes two occurrences. If the receipt lacks `countEvidence`, the worker's answer alone leaves the tool check unverified. [Larger log trial](BENCHMARK.md#counting-matching-log-lines-without-paging-through-hits)

**Try a large-log review offline.** How much of a 4.75-million-record system log would you open to inspect half its alerts? With Python 3, run these commands from the checkout root or the installed `node_modules/free-sidekick` directory. Both read the bundled hourly counts locally.

```sh
python bench/rank-hourly-alerts.py --half-alert-window demo/bgl-hourly-counts.csv
python bench/rank-hourly-alerts.py --half-alert-hours demo/bgl-hourly-counts.csv
```

| Review goal | Hours to open | Alerts covered out of 348,460 | Records in scope |
| --- | ---: | ---: | ---: |
| Preserve a continuous timeline | 64 consecutive hours | 192,925 | 279,481 |
| Open the fewest hours | 7 hours in 2 ranges | 177,169 | 227,998 |

Use the first result when you need the chronology between bursts. Use the second result's `ranges` when you can fetch separate intervals. Those seven hours contain only 3 of the archive's 41 alert tags. For a survey of failure categories, the benchmark shows how to retrieve examples of the other 38. [Category coverage and replay](BENCHMARK.md#which-alert-categories-would-a-volume-based-log-review-miss)

### Pick a first task in your project

Choose a read-only investigation you would normally give a native subagent. A CI log with several retries is a good example when the final error leaves the cause unclear. Give the host the path to a log you are comfortable sharing with the selected provider:

> Investigate the failed job in `<log path>`. Check the tail and search for the failure first. If those lines settle it, answer directly. If the cause still spans several attempts, send the log to one Minions worker with native fallback disabled. Tell me which attempt recovered, what ultimately failed, and which source lines establish that. Verify the lines before answering.

This lets the host choose the cheaper first step. In the matched late-evidence benchmark, targeted search used fewer host tokens in all five equally correct comparisons with delegation. If the host delegates, its receipt identifies the serving model and worker usage. To measure savings on your own workload, compare equally correct runs of the same task against the workflow you would otherwise use. [Choosing a workflow by task](#choosing-a-workflow-by-task)

### Find a usable key in 336,776 flight records

Save the [pinned public flights CSV](https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/1dcc2bf5f955cc1224a3e1307256e1fe86b68dae/csv/nycflights13/flights.csv) as `flights.csv`. From the checkout with Python installed, ask your coding agent:

> Use Minions to check whether carrier and flight number uniquely identify a row in flights.csv. Run bench/check-csv-lookup.py locally with the same file on both sides and --require-one-match. Try adding the flight date (year, month, day), then origin. Tell me the first tested key that passes, how many rows still had multiple matches one step earlier, and whether any keys were missing. Keep the CSV local.

On this extract, carrier and flight number alone produce **58,527,898 candidate pairs**. Adding the date leaves **48 rows** with multiple matches. Adding origin gives exactly one match for every row and zero incomplete keys. This checks uniqueness within one extract. Matching two independently produced exports also requires checking that both use the same identifiers. The checker counts pairs without writing the joined table or calling a provider. [Replay and commands](BENCHMARK.md#which-flight-identifiers-multiply-rows-in-a-join)

### Audit missing values with a two-row handoff

Using the same `flights.csv`, ask your coding agent:

> Use Minions to review F9 flights with a missing arrival delay. Scan the CSV locally. Give the worker one counted example per combination of departure-clock and arrival-clock presence for F9. Ask how many flights are represented, which example has a departure clock, and whether the data explains the missing delay. Verify the example against the original CSV.

To inspect the handoff yourself, run this from the checkout. For a project-local npm installation, use `node_modules/free-sidekick/bench/locate-csv-records.py` as the script path.

```sh
python bench/locate-csv-records.py flights.csv --field arr_delay --equals= --where-equals carrier F9 --group-by carrier --group-presence dep_time --group-presence arr_time --id-field rownames --limit 2 --json-lines --require-no-omissions
```

The first line reports four matches and zero omitted groups. The next two lines are the worker's evidence. If a new export exceeds the group limit, the command prints its partial results and exits 3.

The two groups account for four flights. Only source ID 319673, CSV line 319674, has a recorded departure time. The reason for its missing arrival delay is unknown. In one paired run, sending the two F9 groups used 753 worker input tokens versus 2,870 for all 40 carrier groups, a 73.8% reduction for this question. Both answers passed the same checks. [Inspect the worker answers and usage](bench/receipts/flight-clock-examples.json)

To check those two measurements offline with Node alone, run these commands from the Minions checkout or installed package directory. They read the saved receipt and print `2870` and `753`, respectively.

```sh
node bin/free-sidekick.mjs benchmarks receipt bench/receipts/flight-clock-examples.json --field /receipt/attempts/0/inputTokens
node bin/free-sidekick.mjs benchmarks receipt bench/receipts/flight-clock-examples.json --field /filteredRun/receipt/attempts/0/inputTokens
```

### Triage failing tests with a free worker

With Python installed, try the bundled report offline from the Minions checkout or the installed `node_modules/free-sidekick` directory:

```sh
python bench/survey-junit-duplicates.py --report demo/export-tests.xml --include-retries --require-complete --ambiguous-messages
```

Look for two variants of `export failed`. One body occurs twice and the other once. Replace `--ambiguous-messages` with `--body 0` or `--body 1` to read the corresponding diagnostic. To try a live worker on the same report, ask your agent:

> Use the Minions [sample JUnit report](demo/export-tests.xml). Run `python bench/survey-junit-duplicates.py --report demo/export-tests.xml --include-retries --require-complete --smallest-bytes` locally. Give only its output to a free worker with native fallback disabled. Ask which tests finally failed, which recovered on retry, and what evidence supports each answer. Verify the reply against the XML.

The CSV and JSON export tests both timed out waiting for acknowledgement. The ZIP export test failed on a missing manifest. The retry test recovered from a temporary lock. The report gives no CI job exit status. For a project report, substitute its path and choose a report you can share with the selected provider. [Input-token measurements](BENCHMARK.md#will-a-complete-junit-diagnostic-report-fit-the-workers-input-budget)

## <img src="assets/mission-icon.jpg" width="38" alt=""> Send the crew

> The build failed after the timer change. Search the build log locally for the error first. If the units are still unclear, have a sidekick trace the delay from the config through the helper to the scheduler and cite each conversion. While it works, check the caller. Verify the cited lines and run the timer test before changing the code.

To see how a similar task was measured, ask your agent to read `sidekick://benchmarks/find/retry.cjs` and open the **Structured code edit** result. This searches the installed benchmark text locally. Run `free-sidekick demo --timer-pilot` after installation, or `node bin/free-sidekick.mjs demo --timer-pilot` from a checkout. This offline replay tests the saved Claude Code and Codex edits against temporary fixture copies and compares recorded host and worker tokens for the edits that pass. On this timer bug, Minions used 34.7% fewer tokens than the direct Codex run. Supplying the numbered lines inline took 13,026 tokens against 131,190 for Minions. The [timer experiment](BENCHMARK.md#structured-code-edit) shows the proposed change and how the parent checked its effect on both the scheduler and the helper.

You can also ask in plain language:

> Search Minions’ installed benchmarks for a JSON Schema format-checker discrepancy. What did the local replay establish, what did the worker get wrong, and were host-token savings measured?

For this question, the host can read `sidekick://benchmarks/related/format%20checker%20registry` and open the study on explicitly supplying a format checker. This lookup uses the packaged research and makes no provider request. Substitute terms from your own task, such as `push options receiver` or `subtest coverage`. [Schema study and replay](BENCHMARK.md#does-explicitly-supplying-a-format-checker-enforce-every-format)

From a Minions checkout, you can explore the catalog before connecting a worker. For example:

```sh
node bin/free-sidekick.mjs benchmarks suggest "Why does my wheel fail to unpack in a deeply nested staging folder?"
node bin/free-sidekick.mjs benchmarks read sidekick://benchmarks/topics/will-a-wheel-fit-the-path-budget-of-a-staging-directory
node bin/free-sidekick.mjs reference find -- --chunk-bytes
```

For a research question, include the data and the result you want to check. For example, `node bin/free-sidekick.mjs benchmarks suggest "Audit weekly airline outages across monthly assignments"` leads to a flight study where monthly workers missed 66 seven-day windows. Asking only about monthly workers and window boundaries also retrieves studies about different datasets. The returned `matched` words help you decide which part of your question to refine.

For a different question, use a topic URI returned by `suggest`. For a broad study, `benchmarks read <topic-uri> --overview` prints the opening section and links to its subtopics. Read a child URI to get that study alone. If the overview is too large, `benchmarks read <topic-uri> --children --max-bytes 8192` lists child IDs and their rendered sizes in bytes. Append `/` and the chosen ID to the parent URI to read it. A leaf topic returns an empty list. If the child list exceeds your budget, add `--page 1` to return up to ten entries in `items`, then follow `nextPage` until it is null. The byte limit applies to the entire CLI page response. MCP workers can open `sidekick://benchmarks/topic-children/1/<parent-id>` for the same page and use the returned `nextPage` number in the URI. MCP hosts can replace `/topics/` in a study URI with `/topic-overview/` to request the overview directly. Its `matched` words explain why a study appeared. Suggestions for parents also include `overview.uri` and `overview.resourceBytes`. Compare the latter with `resourceBytes` to choose a read by UTF-8 body size. The overview's own `receiptCount` and `replayCount` tell you how many distinct evidence links you can open directly from that shorter read. Add `--receipts` after the question to suggest only studies with a linked, packaged receipt. Use `--replays` to find studies with a packaged script. The `receiptCount` and `replayCount` fields show how many distinct packaged receipts and replay scripts the study links. To open a replay, run `benchmarks read <topic-uri> --replays`, then `benchmarks read <returned-path>` from any working directory. Add `--max-bytes N` to cap the output. The paths are relative to the Minions package directory (for a project-local npm install, `node_modules/free-sidekick`). Open the study to check whether it answers the question. Use `benchmarks search format checker registry` for related studies, or `benchmarks find -- --compare-launchers` to find a literal flag. Run both with the same `node bin/free-sidekick.mjs` prefix. From a project-local npm installation, use `node node_modules/free-sidekick/bin/free-sidekick.mjs` as the prefix for these commands. Search returns ten studies per page and supplies `nextPage` when more are available. If you already know the topic and need only its evidence, run `benchmarks read <topic-uri> --receipts --max-bytes 4096`, then `benchmarks receipt <returned-path> --max-bytes 4096`. Each command limits its own output. Follow a study's saved evidence locally with `benchmarks receipt bench/receipts/notice-attribution-layouts.json`. Use `--outline` to list top-level keys or an array length, then `--field /runs --outline` to inspect that field. Add `--field /runs/0/answer` to print only the first worker reply as a JSON string.

The orchestrator gives each worker a bounded task and the files it needs. It can start several with `delegate({ background: true, ... })` and collect the first finished results with `wait_many`. Each server supports **eight active workers at a time**. As workers finish, the parent can send more missions, subject to provider quotas.

This keeps raw logs, screenshots and intermediate searches in worker sessions. The parent sees a finding it can check, leaving more context for the decisions that depend on earlier work.


## Find new free providers

Ask Codex or Claude Code in a Minions project:

> Find a new free tool-calling provider for this project. Run the Minions provider scout, follow its web-search brief, and check the most promising offer against the provider's own terms. Tell me the quota, whether it renews, and whether signup requires a card. Ask me before connecting it.

The host can start with `free-sidekick providers scout --due --summary`. On a first scan, the report shows recent directory announcements and labels their source. Its `newIds` field stays null until Minions has two snapshots to compare. To see individual provider additions, run `free-sidekick providers announcements provider_added` after the scan. A directory listing is a lead. Confirm tool support, pricing and data handling for the intended model before trying a worker. [Provider discovery details](docs/MANUAL.md)

To try a newly connected worker on a synthetic log, run `node bin/free-sidekick.mjs probe <route> --check log`. This spends provider quota. Two jobs fail and one recovers. The worker must read the log and return only the ID of the job that stayed failed. The receipt identifies the serving model and records an accepted or incorrect terminal-task review for a completed, attributable answer. To compare routes on identical input, supply the same `--fixture-seed 7` to each log probe. Omit the seed for fresh random IDs. One result measures this specific instruction-following task.

To test search completeness on a configured route, run `node bin/free-sidekick.mjs probe groq --check coverage` (replace `groq` with the route). Add `--fixture-seed 7` to compare workers on identical input. Rechecking that coverage seed updates its single routing vote. The synthetic capture contains two empty searches: one checked both partitions and one has an unavailable partition. The worker must read the capture and return only the ID of the complete search. Extra text fails the exact-answer requirement. The receipt includes the input, answer and `coverageAnswer` fields for the expected ID, distinct fixture IDs mentioned and exact-answer match. An ID mention can also occur in a denial or an explanation; check the answer when interpreting a failed grade. This uses provider quota and records a terminal-task review. The model performance report shows distinct scored coverage seeds under `performance.terminal.seededCoverageFixtures`, including how many passed the exact-answer check. The seeded log qualification panel stays separate. To find a newly listed OpenRouter model that lacks this check, use `probe --unreviewed-openrouter --check coverage --fixture-seed 7 --preview`. The preview performs catalog lookups only and returns the exact invocation for the chosen model.

To test a model outside the curated catalog, run `node bin/free-sidekick.mjs probe --unreviewed-openrouter --check log --fixture-seed 7` with OpenRouter configured. You can try the same command with `--preview` before connecting an account. It reads the public OpenRouter inventory and local review history, then prints the selected model without sending a chat request or recording a verdict. The preview includes `unreviewedModels`, the number of distinct eligible model IDs still lacking a matching review, including the selection. If `lookupErrors` lists unresolved endpoints, that count covers only the models confirmed eligible. To test that exact model, execute the returned `probeInvocation.command` with its `args` array. The probe checks current eligibility before sending a chat request. To select again from the latest inventory and review history, rerun the discovery command without `--preview`. Each probe can use provider quota. After a model revision, add `--since 2026-12-01T00:00:00Z` with the revision time. Only reviews dated at or after that instant count toward coverage. Run the probe at or after the cutoff so its new review can count. The cutoff applies to probe selection. It skips exact model IDs with a recorded verdict for this log check (and the same seed when supplied). Connection checks, ordinary answer reviews and older reviews with no recorded check still leave the model eligible. It prefers models with no prior terminal attempt. The result includes the selected model and its verdict when the answer can be attributed. When no candidate remains, the command returns `no_unreviewed_model`, the requested `fixtureSeed` when supplied, and `discoveryOnlyModels`. Zero means the discovery inventory offered no eligible models outside the curated routes. A positive count means every one of those models already had a scored review for the requested check.

After a probe, run `node bin/free-sidekick.mjs capabilities summary` in the checkout (add `--workspace DIR` for another project). For each configured model, `bestFor` gives its suggested tasks. The full model roster also shows accepted and reviewed answer counts for each task type with local reviews. For example, “terminal 4/6” means four of the six recently reviewed terminal answers were accepted. Under `performance.terminal`, compare `accepted` with `reviewed` to see how many reviewed log answers passed. A completed request can still give an incorrect answer. The report omits task types with no observed attempts or reviews. Each task type retains up to 20 recent attempts and up to 20 review votes in these counts. For routing quality, repeated probes of the same log fixture contribute one vote using its latest verdict. Minions applies the 20-vote limit after combining those repeats. Ordinary reviews still count once per reviewed turn. When seeded log probes are available, `performance.terminal.seededLogFixtures` also shows the number of distinct log seeds tested and accepted across saved history. Each seed counts once using its latest automated verdict. Unseeded runs and ordinary answer reviews contribute only to the general review counts.

Compare two workers offline with `node bin/free-sidekick.mjs capabilities compare-logs PROVIDER MODEL PROVIDER MODEL --workspace DIR`. Hosts can read the same offline comparison through the MCP resource `sidekick://session/compare-logs/{leftProvider}/{leftModel}/{rightProvider}/{rightModel}`. For comparisons after a provider update, use `--since UTC` or append `/since/{utc}` to the comparison resource. Both models use the same inclusive cutoff. Percent-encode each ID separately, including any slash in a model ID. Use the exact provider and model IDs from their receipts. The report pairs the latest automated verdict for each shared seed, pooling route profiles for the same provider/model. Comparison and qualification use the newest UTC timestamp for repeated dated reviews of a seed, even if older results arrive later. Equal timestamps use the last recorded verdict. Without `--since`, a review lacking a valid UTC timestamp takes its place in file order, and timestamp ordering for that seed resumes with the next dated review. It lists the seeds both workers passed, those only one passed, and those both missed. `byAnswerPosition` shows how many matched fixtures placed the unrecovered job first or second, with each worker's accepted count for that position. `positionBalancedAccuracy` gives the two positions equal weight by averaging their separate acceptance rates. It is null for each worker until both positions have shared reviews. A worker that always picks the first job can score 9/10 on nine first-position fixtures and one second-position fixture. Its position-balanced score is 0.5. Seeds tried by only one worker appear under `unmatched`. `pairedAccuracy.left` and `pairedAccuracy.right` give each worker’s fraction of accepted answers on those shared seeds. A value of zero means every shared fixture failed for that worker. Both values are null when the workers have no shared reviewed seed. To plan a balanced follow-up, read `balancedPanel.missingLeft` and `balancedPanel.missingRight`. Each lists the seeds that worker still needs from a fixed set of eight (four per answer position). An incorrect review counts as a completed probe. For a task requiring six accepted fixtures out of eight, read `balancedPanel.accepted.left` or `.right`. A minimum of six already qualifies the worker. A maximum below six rules it out. Otherwise, more reviews can change the decision. `balancedPanel.leftMinusRightAccepted` bounds the final difference in accepted answers across the eight seeds if saved verdicts stand. A positive minimum guarantees a higher panel score for the left worker. A negative maximum guarantees it for the right worker. If an endpoint is zero, a tie remains possible. The offline comparison makes no provider requests.

## Check your Minions usage

Use `/sidekick-usage` in Claude Code or `$sidekick-usage` in Codex. From a Minions checkout, run `node bin/free-sidekick.mjs usage --since 7d --workspace "<project>"`. With a project-local npm install, run `node node_modules/free-sidekick/bin/free-sidekick.mjs usage` from the project root. Reading the dashboard makes no model call. In the JSON report, a period with no measured captures returns `null` for both parent input estimates. A measured capture with equal original and replacement sizes contributes zero tokens.

To compare two saved runs of the same host, summarize their transcripts in baseline-first order with `node scripts/Summarize-Benchmark.mjs baseline.jsonl minions.jsonl > paired.json`, then run `node bin/free-sidekick.mjs usage compare paired.json`. The command accepts UTF-8 and BOM-marked UTF-16, including Windows PowerShell’s default redirected output. The JSON shows each arm and baseline minus Minions in reported host input, host output and worker tokens. Positive means fewer reported tokens with Minions. The two percentage fields divide each signed difference by the corresponding baseline total and multiply by 100. A zero baseline or missing difference yields `null` for that percentage. For Claude, `baselineMinusMinionsCacheInclusiveTokens` adds each arm’s reported cache reads and creation before subtracting. It is null if either cache field is missing. For Codex it uses the reported input total directly, which already includes cached input. Each arm’s `workerTokenBreakdown` shows worker input, output and total tokens. It is zero-valued for a verified run without workers and null when worker coverage is incomplete. Both token differences count worker usage once. The report also compares the total UTF-8 bytes of visible tool-reply text and the size of the largest single reply. A positive byte difference means Minions returned less text for that metric. Older summaries can have a known total and a null maximum. Missing usage yields a null difference. A null `initialUserTextMatch` means the initial prompts could not be compared. Check task inputs and answer quality before interpreting the difference as savings.

The panel shows completed delegations, retry attempts, reported worker tokens, OpenCode cost coverage, and bytes removed by output capture. The dashboard estimates parent input tokens by dividing captured bytes removed by four and rounding to the nearest token. For example, 4,000 bytes removed gives an estimate of 1,000 input tokens. The conversion varies with the content. On [numeric flight CSV previews](BENCHMARK.md#how-close-is-the-capture-estimate-for-a-numeric-flight-csv), the byte estimate counted 58.4% fewer tokens than o200k_base measured for the removed text. On [413 research-paper previews](BENCHMARK.md#does-the-dashboard-estimate-overstate-the-space-freed-by-shortening-research-papers), the same rule overestimated the removed tokens by 18.3%. Both percentages use the tokenized reduction as their denominator.

To check your own UTF-8 capture, run `node bench/measure-preview-tokens.cjs FULL.txt PREVIEW.txt` from the package root with `js-tiktoken@1.0.21` available to Node. The report compares the byte estimate with the `o200k_base` token difference. For a worker using `cl100k_base`, add `--encoding cl100k_base` to measure and check the same text under that encoding. Append `--max-preview-tokens N` to enforce a budget for the preview text alone. An exact fit exits 0. An oversized preview prints the measurement with `previewFits: false` and exits 3. To free room for another input, pass `--min-tokens-removed N`. It checks the measured token difference and reports `reductionMeetsMinimum`. Both options can be combined. Exit 0 means both requested limits were met, including equality.

To inspect the saved 54-session comparison from any directory after installation, run `free-sidekick demo --matched-logs`. Add `--json` for the per-repeat and pooled token deltas. Its `baselineTotals` shows how often delegation used fewer, equal or more combined tokens across fixtures for each baseline. The five outcome counts (`bothPassed`, `explicitOnly`, `baselineOnly`, `bothFailed`, `unscored`) cover all compared repeats before usage or host-version filtering. `bothPassed` counts strict-pass pairs, `included` applies any host-version filter, and `measured` counts included pairs with complete usage. For your own runs of the matched request-trace benchmark, use `node bench/matched-direct-vs-minions.mjs pairs --receipts FILE --verify-fixtures --token-deltas`. For each repeat where both answers passed, the JSON gives combined host and reported worker tokens for each workflow, the difference (baseline minus delegation), and the percentage of the baseline. Negative values mean delegation used more. The `pooled` result sums tokens across both-pass repeats for the same fixture and baseline before calculating the percentage. It is null if no repeat qualifies, any qualifying repeat has incomplete usage, or a sum exceeds the exact integer range. For a study spanning a Claude Code upgrade, add `--same-host-version` to pool only repeats where both sessions recorded the same host version. `excludedByHostVersion` lists every omitted strict-pass pair and both version labels. The November 29 receipt predates per-session version fields, so this option excludes its pairs. A host total must match the sum of its fresh input, cache creation, cache reads and output. Missing or inconsistent usage leaves the difference null, and the report counts missing or unsuccessful comparisons separately. To see measured comparisons with direct reads and searches, see the [benchmarks](BENCHMARK.md).

## What the benchmarks show

![Host tokens in two matched Claude Code pilots. Build log: 169,836 with a native child, 48,091 with Side-Kicks, both scored 3/3. Retry bug: 97,488 versus 48,424, and the native child’s fix broke the helper.](assets/mission-results.svg)

**The baseline matters.** In two Claude Code pilots through a free model gateway, replacing a native subagent with a free worker used 72% fewer host tokens on the build log (both scored 3/3) and 50% fewer on the timer bug (the Minions fix preserved the helper). Each comparison shown uses one saved run per approach. On the build log, the native child read the file once and the parent read it twice. With Minions, the parent made one delegation call. The offline replay shows the recorded calls for both runs. The bars count host input and output tokens. The free workers used another 2,027 tokens on the log and 2,776 on the bug. Including the worker, the build-log comparison was 50,118 versus 169,836 recorded tokens (70.5% fewer). In a separate comparison on the same log, a direct read used 48,067 tokens and a second Minions run used 49,280. Billing and plan credits were unmeasured. [Build-log receipts](build-log-pilot.json) · [Retry receipts](retry-delay-pilot.json)

<details>
<summary>Reproduce the build-log result offline</summary>

From the Minions checkout or installed package directory, run:

```sh
node bin/free-sidekick.mjs demo --build-log-pilot
```

| Build-log run | Host tokens | Reported free-worker tokens | Elapsed time |
| --- | ---: | ---: | ---: |
| Native subagent | 169,836 | 0 | 29.9 s |
| Minions | 48,091 | 2,027 | 17.0 s |

The receipt includes both answers and every worker attempt, including retries. Each arm ran once. Timing and usage on another account can differ. [Task and scoring criteria](BENCHMARK.md#build-log-diagnosis--20-november-2026)

</details>

When you already know the aircraft ID, filter the log locally before handing it to a worker. In one synthetic trial, the same Gemini worker read either all 60 rows or the four rows for the requested aircraft. Both answers identified the two flights tied at the latest eligible minute. Filtering reduced reported **worker input from 2,020 to 689 tokens (65.9%)**. Each arm ran once. Parent usage and billed credits were unmeasured. [Inspect the inputs, answers and token counts](bench/receipts/tied-flight-filter.json)

**When the parent can search locally, start there.** In 54 matched Sonnet sessions on one request-trace task, each arm passed the citation rubric in 17 of 18 runs. These Sonnet totals include cache reads and cache creation. Across the three fixtures, explicitly delegating used 63% to 137% more host tokens at the median than letting the installed parent choose. That parent searched locally in all 18 runs. These figures measure token usage. Billing and weekly-limit savings depend on the host and were not measured here. [Matched experiment](BENCHMARK.md#matched-direct-local-search-and-delegated-runs-on-one-host-model-2026-11-29)

Direct reads also varied by task. On the timer bug, a direct read preserved the helper using 71,985 host tokens, and Minions used 33% fewer. In a separate build-log comparison, direct reading scored 3/3 using 48,067 host tokens and delegation scored 2/3 using 48,182. Three later Opus pairs scored equally, with delegation using 135%, 34% and 1% more host tokens on a 480-line log, a 5,000-line log and a three-file trace, respectively. [Measurements](BENCHMARK.md)

**Answer from a short evidence table directly.** Five matched Claude Code pairs reviewed ten migration claims from five rows. Both workflows got all verdicts and cited rows right after formatting differences were normalized. Direct review used 29,093 host tokens across five runs; delegation used 64,060 plus 23,969 worker tokens. Three direct answers and zero delegated answers met the strict JSON format. [Migration benchmark](BENCHMARK.md#five-matched-claude-code-pairs-on-migration-claims)

**Search a known request ID first.** In 54 fresh Claude Sonnet 5.5 sessions, we compared direct inspection, Minions installed with delegation optional, and explicitly using a free worker. On the 6,010-line late-evidence fixture, explicit delegation used fewer host tokens in four of five repeats where both it and read-then-search passed the exact-answer and citation rubric (658,820 versus 734,285 tokens summed over those pairs). Against a single targeted search, delegation won zero of five equally correct pairs. Search used 337,012 host tokens across those pairs and delegation used 571,098 (69% more). Each comparison includes only repeats where both arms passed, so the five qualifying repeats can differ. Host totals include cache reads, cache creation and output. The [benchmark report](BENCHMARK.md) gives the full results, including failed answers and separate worker usage.

On a separate 5,000-line log with searchable error records, native search and Minions both scored 3/3. Native search used 252,039 host tokens. Minions used 337,793 host tokens plus 17,163 worker tokens across seven worker requests. [Search comparison](BENCHMARK.md#native-search-versus-delegation-on-a-5000-line-log)

**Repeated large outputs in one session.** In one long Codex thread, large tool dumps fell from 42 to 3.5 per 1,000 requests after free workers were introduced. That thread used a separate runner and the tasks changed over time. The audit documents the measurement and its limits. [Long-session audit](bench/LONG-SESSION.md)

![One Codex thread with a changing workload and a separate free-worker runner. Before and after: large dumps fell 92% and requests between compactions rose from 216 to 423.](assets/long-session.svg)

**For short lookups, direct search can use fewer host tokens.** On 12 LongBench questions, Codex answered 7 correctly without Minions and 8 with explicit delegation (2.60M versus 10.89M parent tokens). Claude answered 7 when workers were available but unused and 6 with explicit delegation (2.40M versus 3.97M parent tokens). Each difference was one question in a single pass. On the SWE-bench subset Claude made zero worker calls, even when prompted to delegate. [LongBench results](bench/longbench/SUMMARY.md) · [SWE-bench results](bench/SUMMARY.md)

### Choosing a workflow by task

| Task | What to try first | Benchmark result |
| --- | --- | --- |
| Review a short helper with an explicit contract | Read the implementation and its caller contract locally. If the contract is missing, identify what would settle it. | In one seven-line duration review, direct Claude and Claude with Minions reached the same three verdicts and tuple values. Direct used 8,709 host tokens. Delegation used 14,033 host tokens plus 1,224 worker tokens. [Host comparison](BENCHMARK.md#direct-and-delegated-host-review-of-duration-fields) |
| Diagnose a failed CI job | Read the last 20 lines and search for failure messages. Delegate if the cause is still unclear. | Together those reads recovered the whole annotated passage in 200 of 462 scorable logs. In one matched run, both hosts found the missing Rakefile. Explicit delegation used 31% more host tokens. [CI measurements](BENCHMARK.md#finding-failure-evidence-in-public-ci-logs) |
| Extract outcomes from fixed-format CI logs | Search each job heading with enough trailing lines to cover the record. | On a 3,010-line fixture, delegation used 46% fewer host tokens in one equally correct pair where the parent chose how to read. Three of four delegated runs produced no worker answer. With a single targeted search, direct review passed twice. In the equally correct pair it used 15,153 host tokens and delegation used 16,017. [File trial](BENCHMARK.md#reading-ci-evidence-from-a-searchable-3010-line-file) · [Single-search trial](BENCHMARK.md#one-local-search-with-enough-context-to-answer) |
| Explain a failed job after tests pass on retry | Count final testcase outcomes locally. Check the runner’s flake threshold and the Maven exit status before assigning a cause. | In a Surefire fixture, a worker found all four unsuccessful attempts but misclassified the last one as a final error. [Retry report](BENCHMARK.md#distinguish-recovered-tests-from-failed-retry-attempts) |
| Investigate a recurring job near a clock change | Compare the scheduler's next two UTC times with dispatch records. Delegate a large log search when the execution count is unclear. | CronosJS returned an identical timestamp twice at one exact boundary. The worker spotted the duplicate; a local one-second probe isolated it. Execution counts and host savings were unmeasured. [Scheduler replay](BENCHMARK.md#reviewing-recurring-jobs-at-clock-changes) |
| Check accessible button names | Inspect the browser's computed role and name, then exclude image inputs using their DOM type for ACT rule 97a4e1. | Headless Edge matched all 17 published outcomes with zero model calls. A worker reading blinded markup matched 16/17 after an incomplete first attempt. [Button-name comparison](BENCHMARK.md#button-names-from-blinded-html) |
| Triage text-contrast findings | Compare straightforward ratios locally. For disputed cases, supply the worker with browser measurements and the rule's scope. | With the rule supplied, a worker matched 9/9 selected W3C outcomes. It received case descriptions. Host usage was unmeasured. [Contrast trials](BENCHMARK.md#text-contrast-audit-triage) |
| Answer several questions about one research table | Send the table crop once with a question ID for each answer. Ask for the row labels and printed scores so you can check the arithmetic locally. | In one published table, the gain was 53.3 − 52.5 = 0.8 F1 points. A grouped worker answered 3/3 questions correctly using 1,464 input tokens. Separate calls answered 2/3 using 4,280 input tokens across successful attempts. Two rate-limited attempts had incomplete usage. [Questions, answers and usage](bench/receipts/qasper-table-grouped-vision.json) |
| Answer questions about a chart | Read the source table locally. Ask a vision worker for a missing printed value or a legend mapping, then calculate locally. | On three images, a worker transcribed all 21 checked values. Local calculations answered 6/6 questions correctly. Direct worker answers scored 5/6. Host usage was unmeasured. [Chart pilot](BENCHMARK.md#reading-values-and-differences-from-chart-images) |
| Check a worker evaluation for repeated fixtures | Count shared fixture IDs across development and evaluation, then inspect held-out failures per rule. | Grouping by fixture removed overlap (31/241 to 0/252 held-out rows), but 35 of 87 rules had no held-out failure in that fold. [Split and coverage audit](BENCHMARK.md#reviewing-a-benchmark-split-for-repeated-fixtures) |
| Extract the same fact from two papers | Give one worker both evidence paragraphs. Label each with its paper and passage ID, then check each citation. | In one two-paper trial, grouped and separate runs both named the correct datasets. Grouping returned both full citations and used 965 worker tokens versus 1,459 separately (34% fewer, input and output combined). Separate runs returned one full citation. Host usage was unmeasured. [Inputs, answers and worker usage](bench/receipts/qasper-two-datasets.json) |
| Assign code reviews across several package releases | Keep the release pair and path on every ticket. Group edits to the same path when the worker has a persistent source cache and earlier release verdicts can wait. | A replay of 3,448 edited file pairs measured 82.6 MB of source transfers in release order and 74.1 MB in groups of three release pairs. [Dispatch order and assumptions](BENCHMARK.md#how-many-release-comparisons-can-the-audit-reorder-before-a-dispatch-deadline) |
| Review a summary against its source | Ask for the exact passage supporting a disputed claim and verify it against the source. | On six drafts, direct review scored 4/6 using 60,569 host tokens. Verified delegation scored 5/6 using 158,828. [Summary review](BENCHMARK.md#reviewing-summaries-against-their-source-articles) |
| Prepare release notes from merged PRs | Use existing labels. For unlabeled titles, test a local rule against the project's labeled history. | Sending 16 disputed titles to a worker improved agreement with recorded labels from 285/300 to 286/300. Host usage was unmeasured. [PR classification](BENCHMARK.md#selecting-documentation-prs-for-release-notes) |
| Find owners for changed paths | Give the worker the base revision’s CODEOWNERS file and request the winning rule line per path. | In a synthetic trial, the worker matched 7/7 paths. When also shown proposed rules, it incorrectly applied them to the current PR. [Ownership trial](BENCHMARK.md#finding-reviewers-from-codeowners) |
| Review translated UI text | Check placeholders locally. For disputed wording, ask for the source phrase and what changed in translation. | On 12 English–French pairs, direct Claude scored 10/12 with 60,248 host tokens. Claude with Minions scored 11/12 with 96,800. [Matched translation review](BENCHMARK.md#matched-host-review-of-the-12-abstentions) |
| Audit translated compiler diagnostics | Compare placeholders and runtime message keys locally. Give the worker only the translations that need a language judgment. | Four of 27,560 matched entries had different placeholder counts. The worker identified a misassigned French placeholder but miscounted a Russian source example. [Catalog audit](BENCHMARK.md#triage-of-translated-compiler-diagnostics) |
| Investigate a CSV import discrepancy | Parse complete records and keep their physical line spans. Check a cited value against its parsed field. | A worker found the failed record and also reported a decoy inside a quoted note. Its citation accurately reproduced the decoy line. [CSV evidence](BENCHMARK.md#verifying-a-cited-csv-record) |
| Diagnose extra rows after a join | Count matches per key locally. Give a worker one repeated key, the IDs on both sides, and the rule for matching them. Check its proposed pairs. | On two Natural Earth map layers, a shared placeholder produced 35 false matches. Dropping it would lose five valid matches. The worker explained both outcomes from two lists of codes. [Map-layer replay](BENCHMARK.md#matching-natural-earth-features-across-map-scales) |
| Repair an import that changes identifiers | Give the worker a failing row and a row that must stay missing. Run each proposed repair on the full export and compare values by ID. | On 242 country records, successive worker fixes produced 1, 8, then 0 incorrect values. The first follow-up recovered Namibia's code but mishandled eight empty fields. [CSV correction trial](BENCHMARK.md#preserving-country-identifiers-during-csv-import) |
| Review a JSON Schema migration | Run existing cases under both dialects. If the rewrite still needs an example, ask a worker for one input that exposes the difference. Run it against each proposed repair. | On one tuple migration, the worker found a valid counterexample and a working repair. Its suggested equivalent still accepted the extra item. Parent usage was unmeasured. [Migration trial](BENCHMARK.md#checking-json-schema-dialect-migrations) |
| Review a database speedup claim | Compare the query plans locally. For a batch of claims, give the worker the before-and-after timings and ask for the measurement supporting each verdict. | A worker inferred a speedup from an untimed SQLite plan. In two synthetic follow-ups with explicit timing records, it returned all seven expected verdicts and evidence lines. [Timing evidence](BENCHMARK.md#checking-a-performance-claim-against-timing-evidence) |
| Review a proposed SQL correction | Ask for a failing input and execute both expressions on it. | A worker proposed five dates. SQLite confirmed three defects and exposed two false alarms. [Executed counterexamples](BENCHMARK.md#can-a-worker-review-equivalent-sql-week-keys) |
| Generate a join from a short schema | Write the query directly and verify that each expected row survives. | In one matched Claude Code pair, both queries returned all 336,776 expected pairs. Direct generation used 29,128 host tokens including cache usage. Delegation used 90,635 host tokens plus 1,250 worker tokens. [SQL comparison](BENCHMARK.md#direct-and-delegated-host-sql-generation) |
| Choose between one batch and parallel workers | Keep related questions together when worker quota is tight. Time both approaches if latency matters. | In one synthetic pair, both approaches scored 2/2. Batching used 1,048 worker tokens versus 2,677 in parallel. Parallel finished 0.48 s sooner. Parent savings were unmeasured. [Paired run](BENCHMARK.md#batching-the-same-two-trace-lookups) |
| Recover omitted IDs in a classification batch | If validation reports only missing IDs, request those items and use `validate-batch.mjs --merge` to check the combined replies. | Across two retries per approach, requesting 3 missing IDs used 2,074 worker tokens and produced two correct 24-item batches. Full retries used 3,562 worker tokens and produced one correct batch and one invalid reply. The 21 retained labels were correct in this fixture. [Retry comparison](BENCHMARK.md#recovering-a-partially-answered-batch) |
| Inventory dependency license declarations | Join shipped manifests to the lockfile and follow workspace links. Inspect legacy fields when a declaration is missing. | A local scan accounted for all 215 bundled dependency locations in npm 10.9.2 with zero worker calls. [Package inventory](BENCHMARK.md#published-dependency-inventory) |

## Explore the repo

| If you want to… | Start here |
| --- | --- |
| Configure keys, privacy, routing, or fallback | [User manual](docs/MANUAL.md) |
| See what each worker handles | [Model guide](skills/free-sidekick/MODELS.md) |
| Understand when the parent delegates | [Delegation skill](skills/free-sidekick/SKILL.md) |
| Inspect the implementation | [MCP server](server.mjs) · [Worker tools and routing](worker.mjs) |

From a source checkout, choose the check that matches your setup.

| What to verify | Command | What it exercises |
| --- | --- | --- |
| Worker guide links after editing benchmark headings | `node --test --test-name-pattern="direct worker guide evidence links" benchmark.test.mjs` | Resolves the guide's linked topics, receipts, replays and source files against the checkout. |
| Full Node release | `npm run test:release` | Runs the main Node tests, then the fresh-install package suite. |
| Installation on a second laptop with Node and npm | `node --test package.test.mjs` | Packs the checkout, installs the tarball offline in a temporary project, compares release files, starts the registered MCP server and checks the usage dashboard. |
| Research tools with Python 3.12 available as `python` | `npm run test:bench-python` | Runs the offline benchmark unit tests and the flight-weather scoring suite. |

For a live provider check, run the first-worker demo above.

## License

All rights reserved. A license has yet to be selected.

## License

Minions is available under the [MIT License](LICENSE). Third-party code, datasets and fixtures retain their respective licenses.

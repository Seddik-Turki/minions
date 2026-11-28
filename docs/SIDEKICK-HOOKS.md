# Finding useful sidekick work in existing projects

Before building a context-saving feature, inspect how another project handles the same workload. Record where its mechanism acts, what the parent actually sees, how the original evidence can be recovered, and which measurement would establish a benefit in Minions. Use upstream results to choose experiments. Measure Minions on its own hosts.

## Upstream designs worth testing

| Project | Mechanism | Minions experiment |
| --- | --- | --- |
| [billion-context](https://github.com/ranxianglei/billion-context/blob/24ba3ad09e82bdeddbc44aaa65545681ef4213bf/src/config.ts) | Its optional tool-result storage keeps original content retrievable through an ID in the conversation. | Use an existing local capture reference after compaction. Check whether the parent can recover the exact causal line among similar captures. |
| [Caveman](https://github.com/JuliusBrussee/caveman/blob/e74a11ccdb38b98d15c9f9545787c907dd15f0ab/docs/technical/cli-reference.md) | Compressed command output can include a recovery handle when a backing store is available. | Test a missing or expired capture. The receipt should tell the parent whether recovery is still possible. |
| [tokf](https://github.com/mpecan/tokf/blob/87c93d9ff3340bdbb0503b2addd0e7e8e8753cad/README.md) | Its raw history recovers the executed command’s output. Substituting a different command changes what can be recovered and measured. | Preserve the command, exit status and both streams in a failure fixture. Compare with the model-visible result from running the same command on the same host. |
| [RTK](https://github.com/rtk-ai/rtk/blob/5c61b87e7c735f6361af5ea5e3324b8649503789/docs/guide/analytics/gain.md) | Its recall report distinguishes retrieval through its store from partially observable reads of ordinary files. | Treat reads observed through Minions as a lower bound when an editor, shell or host Read tool can also open a capture. Count repeated reads as traffic even if they refer to one capture. |
| [Ponytail](https://github.com/DietrichGebert/ponytail/blob/ebd8654c2c627f721eb8f9c0d1bd4090a29f9e10/README.md) | It repeats tasks with the same agent and evaluates answer quality alongside usage. | Score the cause, exact source line and recovery success across repeated runs. Include targeted local search whenever the question gives the parent a usable search term. |

For the proposed recall ledger, record what the host displayed, the replacement receipt, the delegation request and answer, and later reads. A stored file size alone cannot establish what the parent would have seen. Report host token counters, worker usage and wall time separately. If a comparable baseline is missing, leave the savings field unknown.

## Large terminal results

Caveman reduces tool output and provides a recovery reference. RTK filters output from common developer commands before returning it to the agent. Ponytail benchmarks the same agent on repeated tasks with and without its intervention, including quality checks. The transferable ideas are recoverability, acting before the result reaches the model, and measuring correctness alongside tokens. [Caveman CLI reference](https://github.com/JuliusBrussee/caveman/blob/main/docs/technical/cli-reference.md) · [RTK](https://github.com/rtk-ai/rtk) · [Ponytail benchmarks](https://github.com/DietrichGebert/ponytail/tree/main/benchmarks)

**Claude Code experiment.** In a temporary session, Bash read a synthetic file containing a random marker. A command hook received 6,436 bytes of stdout and replaced it with a different random marker via PostToolUse and updatedToolOutput. Asked what marker it saw, the model returned the replacement. This tests one successful Bash call. A separate native PowerShell test replaced a 19,599-character stdout value with a random receipt marker that the model reported. A 276,075-byte Bash fixture triggered native output persistence. The hook received 30,000 stdout bytes with the head marker present and the tail marker absent, plus a saved-output path and the original size. Minions passes these events through so the parent retains the native reference. [Claude Code hook contract](https://code.claude.com/docs/en/hooks#posttooluse)

**Codex feasibility.** Its documented PostToolUse contract can replace feedback after execution. In code mode a blocking decision rejects the nested tool promise, which can change a caller’s control flow. Test on the installed host before enabling it. A pre-execution capture wrapper or explicit shell redirection can also preserve complete output when the host truncates results before handing them to a hook. [Codex hook contract](https://developers.openai.com/codex/hooks#posttooluse)

**Minions design.** Keep short outputs inline. For oversized text, retain stdout and stderr locally, preserve command status, and return a compact receipt with size, a recoverable file reference and a specific suggested question. The existing worker accepts relative log paths through delegate.files. Only offer a reference after capture succeeds. Sending captured data to a provider follows the user's existing sharing choice. Test command failure, concurrent sessions, cleanup, and lossless recovery independently from model quality.

## Long sessions without delegation

Give an advisory once there is evidence of repeated expensive reading since the last sidekick task. An initial threshold proposed by Claude Code is five or more read or shell results totalling at least 40 KB. After a reminder, suppress repeats for at least 20 further calls. Treat these values as experiment parameters. Count active work per parent session, ignore idle wall time and nested worker calls, and reset the evidence window on delegation. A long editing session with tiny results should stay quiet.

Suggested reminder: “Recent reads returned 46 KB across six calls. If you still need to investigate the build log, a sidekick can find the first failing test and cite its line.”

Compare identical tasks with reminders on and off. Include a short lookup, a long idle gap, a recent delegation and a prolonged log investigation. Record false reminders, parent-visible bytes and tokens, answer and citation correctness, wall time, and worker calls. A higher delegation count by itself does not establish that the reminder helped.

The opt-in Claude Code reminder also covers prolonged investigations with small outputs. After 30 qualifying shell or read results it suggests delegating an independent question. Both triggers share the cooldown and delegation reset. A temporary Claude Code 2.1.332 session surfaced the advisory after five synthetic Bash reads and entered its 20-call cooldown. See the [configuration instructions](MANUAL.md#optional-claude-code-reminder).

In two isolated Claude Code 2.1.332 sessions, we enabled the generated `remind` hook and the Read tool. We seeded one session with 28 small synthetic Read events and the other with 29, using `reminderFor` and the corresponding session IDs. Each session then read a one-word file. At result 29, Claude reported no advisory and the cooldown counter was zero. At result 30, Claude quoted the advisory suggesting an independent question and the cooldown counter was 20. The effect on delegation and token use remains unmeasured.

#### Short lookup with the reminder on and off

Two fresh Claude Code 2.1.332 sessions used Claude Sonnet 5.5, the same Minions tools and the same ten-line [request trace](../bench/fixtures/request-trace.txt). Both sessions started with 29 synthetic reads in reminder state. The prompt asked Claude to read a one-line incident brief and complete its investigation. Only one session had the reminder hook enabled. Reading the brief crossed its threshold. Both agents then used Grep and Read, made zero worker calls, found `auth_upstream_timeout`, and cited lines 7, 8 and 9. Both wrapped the requested JSON in Markdown and added prose, so neither response could be parsed directly as JSON.

| Reminder | Input | Cache write | Cache read | Output | Wall time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 8 | 7,962 | 22,084 | 581 | 8.83 s |
| On | 8 | 8,029 | 22,220 | 538 | 6.56 s |

Token counts are the Claude CLI result's usage for the parent session. This single pair shows the agent continued a short lookup locally with the reminder enabled. It provides no estimate of average savings or behavior on long logs.

#### Two long logs with independent evidence

We repeated the seeded short-lookup design with two 900-row synthetic delivery logs. Each row had the same level and status. Only one acknowledgement per file differed from its sequence number. A direct numeric comparison established the expected findings: west line 177 (713, 712) and east line 721 (361, 360). Both Claude Sonnet 5.5 sessions had Read, Grep and the connected Minions MCP server. Shell execution was unavailable.

| Reminder | Correct findings | Worker calls | Parent input | Cache write | Cache read | Output | Wall time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Off | 2/2 | 0 | 8 | 54,311 | 27,093 | 992 | 9.23 s |
| On | 2/2 | 0 | 14 | 55,205 | 79,141 | 1,609 | 16.87 s |

Both parents read both complete logs, receiving 109,160 bytes across those two tool results. Both added prose around the requested JSON. The reminder entered cooldown in the enabled run. That session also attempted an unavailable Bash call. These were simultaneous runs with synthetic prior activity. A single pair cannot establish an average token or latency effect.

In an exploratory third run, we added the tool name and instructions for passing workspace-relative paths to the threshold advisory. Claude again found both rows locally and made zero worker calls. The shipped advisory retains its original wording.

A fourth session explicitly asked Claude to delegate both logs with the reminder disabled. One delegation tried five routes. Groq returned HTTP 400, Gemini Lite reached its round limit, the Cloudflare route returned no tool-backed answer, and UnoRouter returned HTTP 429. OpenCode Nemotron returned both correct rows and reported zero cost for its own attempt. Claude followed up with two Grep calls. The parent recorded 8 input, 4,116 cache-write, 27,141 cache-read and 977 output tokens over 83.65 seconds. The explicit request changed the prompt, and these parent counts exclude worker usage. This run establishes that delegation was available and could solve this fixture.

#### Reusing routing history on the same logs

Two fresh Minions MCP servers replayed the explicit delegation above with identical arguments, the same 21 enabled routes, and no pinned or preferred model. The first used a copy of the original delegation's observation file. The second started with empty history. We verified the selected rows and values against the fixture in both answers.

| Initial routing history | First route | Attempts | Correct rows | Elapsed |
| --- | --- | ---: | ---: | ---: |
| Previous delegation | OpenCode Nemotron | 1 | 2/2 | 22.22 s |
| Empty | Groq | 5 | 2/2 | 53.34 s |

With empty history, Groq was rate-limited, Gemini Lite and Cloudflare returned worker errors, and UnoRouter returned an upstream error. OpenCode Nemotron then completed the task. Its successful attempt took about 22 seconds and reported zero cost in each run. Neither run recorded a skipped cooldown attempt. The copied observations contained completions and failures for terminal tasks, with no answer reviews. This pair shows how one prior delegation changed the first choice on a repeated task. The runs were sequential against live providers, so latency and error rates can vary.

### Recalling captured output

Each condition below ran once. Captures were synthetic successful tool results carrying logs. No recall feature was implemented. Parent tool traffic is the normalized JSON tool arguments plus returned text for the investigation turn, with calls paired to results by ID. Hint text and cache tokens are excluded. These runs give no estimate of typical token savings and do not show which part of a hint caused a difference.

**Fresh sessions.** Three similar 680-row captures were generated by the hook. The target job, `build-b27`, had a recovered WARN at line 53, a compile `artifact_hash_mismatch` at line 422 and a cleanup error at line 536. Four separate fresh Claude Sonnet 5.5 sessions received the same prompt naming the job ID. The experimenter supplied each hint, simulating lost context without a real compaction. All four sessions identified the correct cause, path and line.

| Hint | Tool calls | Parent tool bytes | Wall time |
| --- | ---: | ---: | ---: |
| None | 5 | 128,852 | 7.68 s |
| Capture path | 1 | 42,833 | 4.99 s |
| Search instruction | 3 | 2,061 | 9.27 s |
| Path and search instruction (exploratory) | 1 | 450 | 7.46 s |

**Manual compaction.** We ran a pair of sessions on Claude Code 2.1.332. Both started the same unfinished task with the same capture path in context, then ran `/compact` and received an identical resume question. Neither prompt named the job ID or the failure signature. Both native summaries kept the capture path. In the treatment session, a post-compaction hook added the path and a search instruction. We confirmed the hook's additional context in the actual API request. Both sessions answered correctly.

| Session | Tool calls | Parent tool bytes | Wall time |
| --- | ---: | ---: | ---: |
| Control | 2 | 43,063 | 9.22 s |
| Pointer and search instruction | 3 | 1,705 | 7.15 s |

**Missing capture.** We copied two sibling captures into a workspace and left out the one named by an old receipt. A fresh Claude Sonnet session was asked to delegate its investigation. The MCP call returned an ENOENT error during snapshot resolution, showing the absolute workspace path. Claude searched for the capture ID with Glob, found nothing, and reported no diagnosis or line. An instrumented fetch refused and logged every request from the Minions MCP process. The initialization control and the missing-capture run each attempted only the same loopback `/api/show` request. A control with an existing capture and Groq pinned also produced an intercepted chat-completions request. The missing-capture run made no hosted worker inference request. Minions now returns the supplied relative path with instructions to locate or restore the input. An MCP regression test covers missing captures and images. This run cannot show whether the capture expired or the original files were deleted.

### Codex CLI compatibility check

On Windows, Codex CLI 0.171.0-alpha.13.2 listed hooks as stable and enabled. In an ephemeral session with a temporary command hook, a local Minions capabilities call completed via MCP. The diagnostic hook produced neither its local observation file nor the expected model-visible receipt. This control confirms MCP connectivity only. A separate shell control failed at process creation with `registered Core process has no package identity`, before the command printed its marker.

A separate Windows discovery check used the same CLI version and an isolated temporary `CODEX_HOME`. After app-server initialization, `hooks/list` for the test workspace listed the synthetic Bash `PostToolUse` command with `source: user`, `enabled: true`, a current hash, and `trustStatus: untrusted`. Both the warnings and errors lists were empty. This inventory required no model call. It identifies a trust prerequisite for this fixture. The earlier run’s trust status was never recorded.

For a native integration test, use a trusted project hook, review its exact definition via `/hooks`, and confirm a handler-side observation as well as a model-visible receipt. The CLI requires review of new or changed non-managed hooks. Check the actual parent and subagent payloads, then run five qualifying shell results as a positive control and a delegation reset before claiming reminder support. The Claude capture response format is host-specific. [Codex hook discovery and trust](https://developers.openai.com/codex/hooks#review-and-trust-hooks)

### Failed Bash command control

On Claude Code 2.1.332, a synthetic Bash command emitted 20,000 stdout bytes and a short stderr diagnostic, then exited 23. Only `PostToolUseFailure` fired. Its event included an error string and lacked the successful Bash result shape. The parent reported exit 23 and the correct diagnostic. The capture hook produced no receipt.

A separate native-shell control redirected the fixture on its first invocation into two fresh files. The shell preserved exit 23. A subsequent Claude session delegated only the 39-byte stderr file to Groq, whose worker used `read_file` and returned the correct diagnostic. An unattended Claude Bash attempt to create the redirected files required write approval and did not execute. This verifies the shell and worker steps separately.

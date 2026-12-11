# Forkable CI log recipe

A Minions worker finds the first error in a named CI stage and cites the exact log line. A local checker verifies the result.

## Try the example

From the Minions checkout, run this with Node.js 22 or newer:

```sh
node demo/ci-first-error/check.mjs
```

The checked-in example prints `PASS lint line 4`. This offline check uses a sample answer and requires no provider account.

## Run a live delegation

Open the checkout in Codex or Claude Code with Minions set up. If you need to connect a free worker, use the [public quickstart](https://github.com/Seddik-Turki/minions#quickstart).

> Use the Minions delegate tool with only demo/ci-first-error/ci.log as the input. Ask the worker to find the first line starting with “[lint] ERROR ” and return a JSON object containing its 1-based log line number in `line` and the full line in `text`. Save the worker's JSON as demo/ci-first-error/answer.json and report which route served it. If the worker can't run, report the failure and leave the result file unwritten.

```sh
node demo/ci-first-error/check.mjs lint demo/ci-first-error/answer.json
```

## Build on it

1. [Fork Minions](https://github.com/Seddik-Turki/minions/fork) and clone your fork.
2. Replace the lint messages in `ci.log` with synthetic failures from a stage you use, such as `[test] ERROR expected 200, got 500`. Put a different stage's error before it and a second error from your stage after it.
3. Change the stage in the prompt, run a fresh delegation, and check the returned answer. For the `test` stage, run `node demo/ci-first-error/check.mjs test demo/ci-first-error/answer.json`.
4. After the check passes, copy the verified answer into `demo/ci-first-error/sample-answer.json`. Commit the fixture, sample answer and updated prompt together. Teammates can replay the test-stage example from a clean clone with `node demo/ci-first-error/check.mjs test`. Share the fork commit and the `PASS` line if you want feedback.

## Use the checker in your own project

Copy `demo/ci-first-error/check.mjs` from the current Minions checkout into your project as `tools/check-ci.mjs`. It needs only Node.js 22 or newer. Save a synthetic or sanitized log as `fixtures/build.log`, then open your project in Codex or Claude Code with Minions configured. For a stage named `test`, paste this prompt.

```text
Use Minions to delegate a read of fixtures/build.log. Find the first line starting with "[test] ERROR " and save the worker's JSON to answer.json with its 1-based line number in "line" and the full line in "text". Report which route served it. If delegation fails, report the failure.
```

Run this from your project root. The third argument selects your log. The checker prints `PASS` when both the line number and the full text match the first error in that stage.

```sh
node tools/check-ci.mjs test answer.json fixtures/build.log
```

If this workflow earns a place in your toolkit, [star Minions on GitHub](https://github.com/Seddik-Turki/minions).

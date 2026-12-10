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
4. Commit your synthetic fixture and prompt so your team can replay the task. Share the fork commit and the `PASS` line if you want feedback.

If this workflow earns a place in your toolkit, [star Minions on GitHub](https://github.com/Seddik-Turki/minions).

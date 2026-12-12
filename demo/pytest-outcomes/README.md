# Investigate an unexpected pass in pytest CI

A test marked as an expected failure can start passing after a dependency upgrade. Before closing the associated issue, check which test ran, what pytest reported, and whether the expected-failure marker was strict.

From the checkout, run `python demo/pytest-outcomes/replay.py` in a Python environment with pytest installed. The exercise uses six temporary runs of the same test ID. It checks the exit code, terminal summary, and JUnit XML outcome in each run. It was verified with pytest 9.2.0 and its built-in xUnit 2 reporter.

| JUnit evidence for one testcase | What to check in CI |
| --- | --- |
| No failure, error or skipped element | Both an ordinary pass and a non-strict unexpected pass produced this shape and exit 0. Look for the test's XPASS entry in the terminal report. |
| A skipped element | Inspect its type. An ordinary skip produced `pytest.skip`; an expected failure produced `pytest.xfail`. The suite-level skip count groups them together. |
| A failure element | Both an assertion failure and a strict unexpected pass failed the run. Read the failure message. For the latter, pytest reported `XPASS(strict)`. |

For a long CI log, capture `python -m pytest -rxX --junitxml=results.xml` with the project's original paths and selectors. Ask Minions to identify the exact test ID and quote the expected-failure reason from the terminal log. Compare its citation with the XML entry from the same run. If only the XML survives and the entry has no outcome element, leave the pass versus unexpected-pass distinction unresolved. Confirm the original reproduction before changing the marker or closing the issue. [pytest expected failures and strict mode](https://docs.pytest.org/en/stable/how-to/skipping.html#strict-parameter)

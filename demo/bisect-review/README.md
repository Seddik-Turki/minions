# Review an inconclusive Git bisect

The first four lines of `export-check.log` describe a synthetic CSV regression. The remaining lines are actual `git bisect log` output from a disposable three-commit linear history. The revisions belong to that fixture. To adapt the exercise, save the bisect log before resetting your own bisection and include the command, observed result, and reason for each skip. Git can leave several candidates when it cannot test a revision next to the change. [Git bisect documentation](https://git-scm.com/docs/git-bisect#_avoiding_testing_a_commit)

From a Minions checkout, ask your host:

```text
Use Minions to review demo/bisect-review/export-check.log. Identify every possible first bad commit and cite the log lines. Explain what the test actually observed, why one revision was skipped, and which single check would distinguish the candidates. Say how each possible outcome would change the conclusion.
```

**Check the answer.** Lines 2–4 establish a passing header, an untested revision, and a reversed header. Lines 11–12 list both candidates. Restore the missing fixture generator for the middle revision without changing the exporter under test, then run the same header check. If it produces `sku,qty`, the later commit `3a3271ad` introduced the regression in this history. If it produces `qty,sku`, the middle commit `cc957ce7` already introduced it. If the check still cannot run, keep both candidates. The commit subjects alone cannot settle the question.

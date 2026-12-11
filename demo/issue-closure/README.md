# Which issues does this fix cover?

Use this checkout exercise before accepting a PR’s closing references. The two short files describe a synthetic patch and three issue reports. The example adapts a real review where similar React hook errors had different causes and an example suite exercised an older published package. [Upstream PR and test record](https://github.com/originjs/vite-plugin-federation/pull/756#issue-3700063701)

You can review these two short files directly. To exercise the parallel workflow before using it on a larger issue cluster, open the Minions checkout in your configured host and paste this prompt. For a local-only review, add “Use only local workers for both reads.”

```text
Review the proposed issue closures. Start two Minions delegates in the background.
Give the first only demo/issue-closure/reports.md. Extract each issue ID, reproduction conditions, and expected behavior.
Give the second only demo/issue-closure/fix-and-tests.md. Identify the changed behavior, which build each test ran, and what the result actually supports.
Collect both with wait_many. Check the issue list against reports.md. If a worker fails or omits an issue, read the relevant lines in its assigned file yourself and identify what you checked directly.
Return one row per reported issue. Mark it covered or still affected only when the candidate build and the reproduction can be tied together. Otherwise mark it insufficient evidence and name the missing check. Cite the supporting lines you could verify and give one next action per row. Leave issue and PR state unchanged.
```

| Case | Expected conclusion | Next action |
|---|---|---|
| #101 | Covered for the reported reproduction. The same page failed on the previous build with two React instances and rendered on C17 with one. | Link the reproduction result in the closure review. |
| #102 | Still affected on C17. The caller change worked on both builds. | Follow up on component invocation in the caller. |
| #103 | Insufficient evidence. The passing suite used an older plugin. | Request a minimal navigation reproduction and run it against C17. |

For your own PR, replace the two paths with saved reports and a record of the candidate revision, diff, and relevant test output. Keep issue identifiers and build versions in the excerpts. If a test predates the fix or ran against another artifact, record that limitation in its row.

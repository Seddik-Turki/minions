# Explain an ignored file

Ask your host from the Minions checkout:

```text
Use Minions to review demo/git-ignore-review/status.txt. Explain why each of the four paths has its reported Git status. Cite the matching rule and the index or status evidence. Which one-line edit would expose the root cache/golden.csv while keeping the other files in that cache ignored?
```

The packet contains synthetic rules and real Git output. For a project investigation, collect the same three commands from the project root with only the relevant paths. Include the nearby rules from the ignore file named by Git. The worker can review that text without receiving the files’ contents.

| Path | Evidence to check |
| --- | --- |
| `cache/golden.csv` | Git reports the `cache/` rule and `!!`. Excluding the parent prevents Git from using the later exception for the file. |
| `reports/preview.csv` | The CSV wildcard matches and status reports `!!`. |
| `reports/published.csv` | The last matching pattern begins with `!`, and `??` shows the file is visible for staging. A verbose match can describe an exception. |
| `notes.tmp` | The index already contains the file. `AM` means its addition was staged and its working copy was subsequently modified. The `--no-index` check shows the rule that would apply to an untracked copy. |

In this fixture, replacing `cache/` with `/cache/*` excludes the root cache’s children and lets the existing exception select the golden file. Before adapting that edit, check for other directories named `cache`: the original directory pattern also covers those. Confirm the intended paths with `git status` after the proposed edit. [Git ignore rules](https://git-scm.com/docs/gitignore) · [Git check-ignore](https://git-scm.com/docs/git-check-ignore)

### Keep nested caches ignored

Suppose the repository also contains `service/cache/golden.csv`. The reviewer wants exactly one new path available for staging. Replace the first two rules in the root `.gitignore` with these four, keeping their order:

```gitignore
cache/
!/cache/
/cache/*
!/cache/golden.csv
```

The first rule still excludes directories named `cache` at any depth. The second reopens the root cache so Git can inspect its children. The third excludes those children, including subdirectories, and the last makes the single file visible.

To check the scope in a working tree containing these untracked paths, run:

```sh
git status --porcelain=v1 --ignored --untracked-files=all -- cache/golden.csv cache/tmp.csv cache/sub/golden.csv service/cache/golden.csv service/config.csv
```

| Untracked path | Original rules | One-line root-only edit | Four ordered rules |
| --- | --- | --- | --- |
| `cache/golden.csv` | `!!` | `??` | `??` |
| `cache/tmp.csv` | `!!` | `!!` | `!!` |
| `cache/sub/golden.csv` | `!!` | `!!` | `!!` |
| `service/cache/golden.csv` | `!!` | `??` | `!!` |
| `service/config.csv` | `??` | `??` | `??` |

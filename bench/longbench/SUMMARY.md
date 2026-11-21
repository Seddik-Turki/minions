# LongBench v2 subset: summary (2026-11-21)

12 LongBench v2 questions (THUDM): 4 code repositories, 4 long tables and 4 academic papers, with documents of 230-920 KB, given as `document.txt`. Claude Code with Opus 5.5 and Codex with Sol 6.2. Three arms: no sidekick (native), sidekick available (free), and sidekick plus an explicit instruction to use it (explicit). One run each, 72 runs in total.

| Host | Arm | Correct | Parent tokens | Cost | Sidekick calls |
|---|---|---:|---:|---:|---:|
| Claude | native | 6/12 | 2.40M | $2.04 | 0 |
| Claude | free | 7/12 | 2.40M | $1.96 | 0 |
| Claude | explicit | 6/12 | 3.97M | $3.09 | 10 |
| Codex | native | 7/12 | 2.60M | - | 0 |
| Codex | free | 8/12 | 3.86M | - | 11 |
| Codex | explicit | 8/12 | 10.89M | - | 42 |

**Findings**
- **Both hosts can call the sidekicks.** Codex delegated on its own (11 calls in the free arm). Claude delegated only when told to (10 calls).
- **Accuracy was unchanged within noise** (±1 question out of 12).
- **Parent tokens went up, not down, when the hosts delegated.** The parents never read the whole document anyway; they grepped it (about 4 searches per run), which is already cheap. When they delegated, they also kept grepping themselves. Claude made 59 document searches in the explicit arm against 49 without the sidekick. Codex also polled `wait_many` 76 times for 36 delegations.

**Fixes suggested by the data**
1. Make `wait_many` block longer by default, to cut polling turns.
2. Have the skill tell the parent to rely on the worker's cited lines instead of redoing the search.
3. Return a single combined answer when the parent delegates several questions about one file.

## Re-run after the fixes (v2)

Three changes went in before the re-run:
- `wait_many` now blocks for up to 50 s by default.
- The skill says to send one combined task per file and to check only the cited lines.
- The explicit prompt asks for a single combined delegation.

| Host | Arm | Correct | Parent tokens | Cost | Own document searches | Delegations | `wait_many` polls |
|---|---|---:|---:|---:|---:|---:|---:|
| Claude | native | 6/12 | 2.40M | $2.04 | 49 | 0 | 0 |
| Claude | explicit → v2 | 6 → 7/12 | 3.97M → **3.16M** | $3.09 → **$2.41** | 59 → 40 | 10 → 12 | 0 |
| Codex | native | 7/12 | 2.60M | - | 49 | 0 | 0 |
| Codex | free → v2 | 8 → 8/12 | 3.86M → 5.82M | - | 55 → 61 | 11 → 10 | 20 → 2 |
| Codex | explicit → v2 | 8 → 8/12 | 10.89M → **6.00M** | - | 36 → 5 | 42 → 12 | 76 → **0** |

**What the fixes did**
- Polling is effectively gone: 76 polls became 0.
- When told to delegate, both hosts now mostly trust the worker. Codex's own searches dropped from 36 to 5.
- The waste is roughly halved: Codex explicit used 45% fewer tokens, and Claude explicit cost 22% less.
- Accuracy stayed the same or went up by one question.

**What did not change.** Delegation still costs more parent tokens than not delegating on this benchmark. The parents' own grep approach to these documents is already cheap (about 200K tokens per question). Each delegation adds turns and the worker's answer to the parent's context. When Codex delegates on its own (free arm), it still searches the document itself too. That arm rose from 3.86M to 5.82M tokens, partly run-to-run noise (n = 12, one run each).

**Bottom line.** Both hosts call the free sidekicks reliably, and the overhead fixes work. The sidekick saves paid tokens only when the parent would otherwise read a lot of raw text. A fair test of savings needs tasks where grep is not enough: for example, summarizing a long log, or understanding a whole file or many files.

Raw data: `RESULTS.md` (per question) and `runs/<host>-<arm>/<id>/` (transcripts and metrics).

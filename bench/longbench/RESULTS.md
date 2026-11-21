# LongBench v2 subset: Free Sidekick on Claude Code and Codex

12 questions (4 code repositories, 4 long tables, 4 academic papers; 230-920 KB documents). One run per question and arm.
Parent tokens = what the paid model processed (Claude: input + cache reads/writes + output; Codex: input incl. cached + output). Claude cost = CLI `total_cost_usd` (API-equivalent).

| Host | Arm | Correct | Parent tokens | Cost | Avg time | Sidekick calls | Worker tokens (free) |
|---|---|---:|---:|---:|---:|---:|---:|
| claude | native | 6/12 | 2.40M | $2.04 | 23 s | 0 | 0K |
| claude | free | 7/12 | 2.40M | $1.96 | 23 s | 0 | 0K |
| claude | explicit | 6/12 | 3.97M | $3.09 | 150 s | 10 | 1.20M |
| claude | free-v2 | 7/12 | 2.35M | $2.03 | 22 s | 0 | 0K |
| claude | explicit-v2 | 7/12 | 3.16M | $2.41 | 147 s | 12 | 2.12M |
| codex | native | 7/12 | 2.60M | - | 42 s | 0 | 0K |
| codex | free | 8/12 | 3.86M | - | 67 s | 11 | 754K |
| codex | explicit | 8/12 | 10.89M | - | 176 s | 42 | 3.93M |
| codex | free-v2 | 8/12 | 5.82M | - | 116 s | 10 | 1.18M |
| codex | explicit-v2 | 8/12 | 6.00M | - | 140 s | 12 | 1.35M |

## Per question

| Question | Domain | Host | Arm | Answer / gold | Parent tokens | Cost | Sidekick calls |
|---|---|---|---|---|---:|---:|---:|
| 5deb38 | Single-Document | claude | native | C / A X | 80K | $0.09 | 0 |
| 5deb38 | Single-Document | claude | free | D / A X | 81K | $0.10 | 0 |
| 5deb38 | Single-Document | claude | explicit | D / A X | 224K | $0.20 | 1 |
| 5deb38 | Single-Document | claude | free-v2 | D / A X | 123K | $0.12 | 0 |
| 5deb38 | Single-Document | claude | explicit-v2 | C / A X | 125K | $0.14 | 1 |
| 5deb38 | Single-Document | codex | native | D / A X | 141K | - | 0 |
| 5deb38 | Single-Document | codex | free | D / A X | 216K | - | 1 |
| 5deb38 | Single-Document | codex | explicit | C / A X | 624K | - | 4 |
| 5deb38 | Single-Document | codex | free-v2 | D / A X | 726K | - | 0 |
| 5deb38 | Single-Document | codex | explicit-v2 | C / A X | 458K | - | 1 |
| 5dff57 | Single-Document | claude | native | D / D OK | 604K | $0.40 | 0 |
| 5dff57 | Single-Document | claude | free | D / D OK | 538K | $0.36 | 0 |
| 5dff57 | Single-Document | claude | explicit | D / D OK | 1.33M | $0.68 | 1 |
| 5dff57 | Single-Document | claude | free-v2 | D / D OK | 572K | $0.37 | 0 |
| 5dff57 | Single-Document | claude | explicit-v2 | D / D OK | 534K | $0.34 | 1 |
| 5dff57 | Single-Document | codex | native | D / D OK | 230K | - | 0 |
| 5dff57 | Single-Document | codex | free | D / D OK | 483K | - | 1 |
| 5dff57 | Single-Document | codex | explicit | D / D OK | 654K | - | 2 |
| 5dff57 | Single-Document | codex | free-v2 | D / D OK | 664K | - | 0 |
| 5dff57 | Single-Document | codex | explicit-v2 | D / D OK | 255K | - | 1 |
| 5e01e3 | Single-Document | claude | native | C / C OK | 124K | $0.14 | 0 |
| 5e01e3 | Single-Document | claude | free | C / C OK | 124K | $0.12 | 0 |
| 5e01e3 | Single-Document | claude | explicit | C / C OK | 216K | $0.42 | 1 |
| 5e01e3 | Single-Document | claude | free-v2 | C / C OK | 171K | $0.17 | 0 |
| 5e01e3 | Single-Document | claude | explicit-v2 | C / C OK | 210K | $0.17 | 1 |
| 5e01e3 | Single-Document | codex | native | C / C OK | 209K | - | 0 |
| 5e01e3 | Single-Document | codex | free | C / C OK | 241K | - | 1 |
| 5e01e3 | Single-Document | codex | explicit | C / C OK | 357K | - | 2 |
| 5e01e3 | Single-Document | codex | free-v2 | C / C OK | 377K | - | 1 |
| 5e01e3 | Single-Document | codex | explicit-v2 | C / C OK | 493K | - | 1 |
| 5e0446 | Code | claude | native | C / A X | 82K | $0.10 | 0 |
| 5e0446 | Code | claude | free | C / A X | 41K | $0.08 | 0 |
| 5e0446 | Code | claude | explicit | C / A X | 176K | $0.18 | 1 |
| 5e0446 | Code | claude | free-v2 | C / A X | 41K | $0.09 | 0 |
| 5e0446 | Code | claude | explicit-v2 | C / A X | 169K | $0.15 | 1 |
| 5e0446 | Code | codex | native | C / A X | 143K | - | 0 |
| 5e0446 | Code | codex | free | C / A X | 303K | - | 1 |
| 5e0446 | Code | codex | explicit | C / A X | 372K | - | 3 |
| 5e0446 | Code | codex | free-v2 | C / A X | 242K | - | 1 |
| 5e0446 | Code | codex | explicit-v2 | C / A X | 885K | - | 1 |
| 5e140a | Single-Document | claude | native | D / C X | 311K | $0.23 | 0 |
| 5e140a | Single-Document | claude | free | D / C X | 362K | $0.26 | 0 |
| 5e140a | Single-Document | claude | explicit | D / C X | 495K | $0.35 | 1 |
| 5e140a | Single-Document | claude | free-v2 | D / C X | 267K | $0.22 | 0 |
| 5e140a | Single-Document | claude | explicit-v2 | B / C X | 308K | $0.23 | 1 |
| 5e140a | Single-Document | codex | native | D / C X | 213K | - | 0 |
| 5e140a | Single-Document | codex | free | D / C X | 574K | - | 0 |
| 5e140a | Single-Document | codex | explicit | D / C X | 1.25M | - | 8 |
| 5e140a | Single-Document | codex | free-v2 | C / C OK | 725K | - | 1 |
| 5e140a | Single-Document | codex | explicit-v2 | C / C OK | 433K | - | 1 |
| b194d9 | Long | claude | native | D / D OK | 79K | $0.08 | 0 |
| b194d9 | Long | claude | free | D / D OK | 121K | $0.11 | 0 |
| b194d9 | Long | claude | explicit | D / D OK | 165K | $0.13 | 1 |
| b194d9 | Long | claude | free-v2 | D / D OK | 121K | $0.11 | 0 |
| b194d9 | Long | claude | explicit-v2 | D / D OK | 166K | $0.14 | 1 |
| b194d9 | Long | codex | native | D / D OK | 109K | - | 0 |
| b194d9 | Long | codex | free | D / D OK | 202K | - | 1 |
| b194d9 | Long | codex | explicit | D / D OK | 201K | - | 2 |
| b194d9 | Long | codex | free-v2 | D / D OK | 139K | - | 1 |
| b194d9 | Long | codex | explicit-v2 | D / D OK | 281K | - | 1 |
| b2a3af | Long | claude | native | C / B X | 79K | $0.09 | 0 |
| b2a3af | Long | claude | free | C / B X | 80K | $0.09 | 0 |
| b2a3af | Long | claude | explicit | C / B X | 127K | $0.13 | 1 |
| b2a3af | Long | claude | free-v2 | C / B X | 82K | $0.11 | 0 |
| b2a3af | Long | claude | explicit-v2 | C / B X | 166K | $0.14 | 1 |
| b2a3af | Long | codex | native | C / B X | 110K | - | 0 |
| b2a3af | Long | codex | free | C / B X | 170K | - | 1 |
| b2a3af | Long | codex | explicit | C / B X | 477K | - | 2 |
| b2a3af | Long | codex | free-v2 | C / B X | 344K | - | 1 |
| b2a3af | Long | codex | explicit-v2 | C / B X | 172K | - | 1 |
| b2aab7 | Long | claude | native | A / C X | 466K | $0.37 | 0 |
| b2aab7 | Long | claude | free | B / C X | 556K | $0.35 | 0 |
| b2aab7 | Long | claude | explicit | B / C X | 513K | $0.37 | 1 |
| b2aab7 | Long | claude | free-v2 | C / C OK | 473K | $0.35 | 0 |
| b2aab7 | Long | claude | explicit-v2 | A / C X | 692K | $0.41 | 1 |
| b2aab7 | Long | codex | native | A / C X | 265K | - | 0 |
| b2aab7 | Long | codex | free | C / C OK | 447K | - | 1 |
| b2aab7 | Long | codex | explicit | C / C OK | 3.64M | - | 8 |
| b2aab7 | Long | codex | free-v2 | A / C X | 547K | - | 1 |
| b2aab7 | Long | codex | explicit-v2 | A / C X | 875K | - | 1 |
| b2b1ec | Long | claude | native | C / C OK | 119K | $0.10 | 0 |
| b2b1ec | Long | claude | free | C / C OK | 121K | $0.10 | 0 |
| b2b1ec | Long | claude | explicit | C / C OK | 121K | $0.11 | 0 |
| b2b1ec | Long | claude | free-v2 | C / C OK | 121K | $0.10 | 0 |
| b2b1ec | Long | claude | explicit-v2 | C / C OK | 166K | $0.14 | 1 |
| b2b1ec | Long | codex | native | C / C OK | 111K | - | 0 |
| b2b1ec | Long | codex | free | C / C OK | 322K | - | 1 |
| b2b1ec | Long | codex | explicit | C / C OK | 971K | - | 5 |
| b2b1ec | Long | codex | free-v2 | C / C OK | 385K | - | 1 |
| b2b1ec | Long | codex | explicit-v2 | C / C OK | 429K | - | 1 |
| b2c0af | Code | claude | native | A / C X | 168K | $0.17 | 0 |
| b2c0af | Code | claude | free | C / C OK | 125K | $0.14 | 0 |
| b2c0af | Code | claude | explicit | A / C X | 266K | $0.21 | 1 |
| b2c0af | Code | claude | free-v2 | A / C X | 167K | $0.16 | 0 |
| b2c0af | Code | claude | explicit-v2 | C / C OK | 276K | $0.24 | 1 |
| b2c0af | Code | codex | native | C / C OK | 138K | - | 0 |
| b2c0af | Code | codex | free | C / C OK | 181K | - | 1 |
| b2c0af | Code | codex | explicit | C / C OK | 365K | - | 2 |
| b2c0af | Code | codex | free-v2 | C / C OK | 231K | - | 1 |
| b2c0af | Code | codex | explicit-v2 | C / C OK | 429K | - | 1 |
| b2eb4e | Code | claude | native | C / C OK | 165K | $0.15 | 0 |
| b2eb4e | Code | claude | free | C / C OK | 167K | $0.15 | 0 |
| b2eb4e | Code | claude | explicit | C / C OK | 166K | $0.15 | 0 |
| b2eb4e | Code | claude | free-v2 | C / C OK | 124K | $0.14 | 0 |
| b2eb4e | Code | claude | explicit-v2 | C / C OK | 170K | $0.16 | 1 |
| b2eb4e | Code | codex | native | C / C OK | 139K | - | 0 |
| b2eb4e | Code | codex | free | C / C OK | 207K | - | 1 |
| b2eb4e | Code | codex | explicit | C / C OK | 468K | - | 2 |
| b2eb4e | Code | codex | free-v2 | C / C OK | 346K | - | 1 |
| b2eb4e | Code | codex | explicit-v2 | C / C OK | 687K | - | 1 |
| b2eeb9 | Code | claude | native | D / D OK | 121K | $0.11 | 0 |
| b2eeb9 | Code | claude | free | D / D OK | 82K | $0.12 | 0 |
| b2eeb9 | Code | claude | explicit | D / D OK | 173K | $0.17 | 1 |
| b2eeb9 | Code | claude | free-v2 | D / D OK | 82K | $0.11 | 0 |
| b2eeb9 | Code | claude | explicit-v2 | D / D OK | 173K | $0.17 | 1 |
| b2eeb9 | Code | codex | native | D / D OK | 792K | - | 0 |
| b2eeb9 | Code | codex | free | D / D OK | 514K | - | 1 |
| b2eeb9 | Code | codex | explicit | D / D OK | 1.50M | - | 2 |
| b2eeb9 | Code | codex | free-v2 | D / D OK | 1.09M | - | 1 |
| b2eeb9 | Code | codex | explicit-v2 | D / D OK | 606K | - | 1 |

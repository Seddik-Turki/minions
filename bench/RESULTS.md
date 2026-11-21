# Free Sidekick on a SWE-bench Verified subset

Generated 2026-11-21T18:41:28.320Z. One run per task and arm; treat differences as indicative, not significant.

Parent tokens = everything the paid model processed (Claude: input + cache reads + cache writes + output; Codex: input incl. cached + output). Claude cost is the CLI's API-equivalent `total_cost_usd`; it depends on prompt-cache state, so compare tokens too.

| Task | Subset | Host | Arm | Verdict | Parent tokens | Cache writes | Cost (USD) | Wall time | Tool calls | Sidekick calls | Native subagents | Worker tokens |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| django__django-10554 | hard | claude | free | resolved | 466,765 | 17,310 | $0.32 | 81 s | 12 | 0 | 0 | 0 |
| django__django-10554 | hard-explicit | claude | free | resolved | 575,752 | 16,784 | $0.33 | 110 s | 13 | 0 | 0 | 0 |
| django__django-10554 | hard | claude | native | resolved | 584,175 | 20,840 | $0.38 | 109 s | 15 | 0 | 0 | 0 |
| django__django-10554 | hard | codex | free | not graded | 410,762 | - | - | 97 s | 18 | 1 | 0 | 90,252 |
| django__django-10554 | hard | codex | native | not graded | 1,021,452 | - | - | 261 s | 34 | 0 | 0 | 0 |
| django__django-10973 | easy | claude | free | resolved | 125,330 | 9,549 | $0.12 | 15 s | 2 | 0 | 0 | 0 |
| django__django-10973 | lean | claude | free | resolved | 167,219 | 9,532 | $0.13 | 24 s | 3 | 0 | 0 | 0 |
| django__django-10973 | easy | claude | native | resolved | 164,925 | 10,914 | $0.14 | 23 s | 3 | 0 | 0 | 0 |
| django__django-10973 | easy | codex | free | unresolved | 141,111 | - | - | 41 s | 11 | 0 | 0 | 0 |
| django__django-10973 | lean | codex | free | not graded | 274,576 | - | - | 61 s | 15 | 0 | 0 | 0 |
| django__django-10973 | easy | codex | native | unresolved | 276,516 | - | - | 68 s | 11 | 0 | 0 | 0 |
| pydata__xarray-2905 | easy | claude | free | resolved | 300,388 | 12,212 | $0.20 | 25 s | 7 | 0 | 0 | 0 |
| pydata__xarray-2905 | lean | claude | free | resolved | 255,899 | 11,329 | $0.17 | 28 s | 6 | 0 | 0 | 0 |
| pydata__xarray-2905 | easy | claude | native | resolved | 208,767 | 11,735 | $0.16 | 16 s | 4 | 0 | 0 | 0 |
| pydata__xarray-2905 | easy | codex | free | resolved | 599,510 | - | - | 81 s | 20 | 1 | 0 | 16,456 |
| pydata__xarray-2905 | lean | codex | free | not graded | 431,160 | - | - | 79 s | 22 | 1 | 0 | 30,694 |
| pydata__xarray-2905 | easy | codex | native | resolved | 366,457 | - | - | 92 s | 18 | 0 | 0 | 0 |
| pydata__xarray-3993 | hard | claude | free | resolved | 216,650 | 11,966 | $0.20 | 42 s | 5 | 0 | 0 | 0 |
| pydata__xarray-3993 | hard-explicit | claude | free | resolved | 263,374 | 12,815 | $0.22 | 51 s | 7 | 0 | 0 | 0 |
| pydata__xarray-3993 | hard | claude | native | resolved | 343,068 | 11,880 | $0.21 | 46 s | 8 | 0 | 0 | 0 |
| pydata__xarray-3993 | hard | codex | free | not graded | 432,167 | - | - | 89 s | 18 | 1 | 0 | 0 |
| pydata__xarray-3993 | hard-explicit | codex | free | not graded | 732,896 | - | - | 119 s | 27 | 3 | 0 | 119,020 |
| pydata__xarray-3993 | hard | codex | native | not graded | 211,126 | - | - | 53 s | 9 | 0 | 0 | 0 |
| pylint-dev__pylint-4551 | hard | claude | free | resolved | 329,225 | 16,560 | $0.26 | 61 s | 6 | 0 | 0 | 0 |
| pylint-dev__pylint-4551 | hard-explicit | claude | free | resolved | 417,254 | 15,850 | $0.30 | 66 s | 14 | 0 | 0 | 0 |
| pylint-dev__pylint-4551 | hard | claude | native | resolved | 573,354 | 23,044 | $0.41 | 74 s | 16 | 0 | 0 | 0 |
| pylint-dev__pylint-4551 | hard | codex | free | not graded | 856,148 | - | - | 176 s | 27 | 1 | 0 | 120,943 |
| pylint-dev__pylint-4551 | hard-explicit | codex | free | not graded | 1,673,522 | - | - | 303 s | 27 | 4 | 0 | 155,237 |
| pylint-dev__pylint-4551 | hard | codex | native | not graded | 517,261 | - | - | 124 s | 17 | 0 | 0 | 0 |
| pytest-dev__pytest-10051 | easy | claude | free | resolved | 256,292 | 11,196 | $0.18 | 31 s | 7 | 0 | 0 | 0 |
| pytest-dev__pytest-10051 | lean | claude | free | resolved | 298,301 | 10,735 | $0.18 | 28 s | 7 | 0 | 0 | 0 |
| pytest-dev__pytest-10051 | easy | claude | native | resolved | 165,632 | 11,192 | $0.15 | 19 s | 4 | 0 | 0 | 0 |
| pytest-dev__pytest-10051 | easy | codex | free | resolved | 695,882 | - | - | 144 s | 15 | 0 | 0 | 45,786 |
| pytest-dev__pytest-10051 | lean | codex | free | not graded | 250,505 | - | - | 59 s | 12 | 1 | 0 | 63,649 |
| pytest-dev__pytest-10051 | easy | codex | native | resolved | 306,758 | - | - | 82 s | 12 | 0 | 0 | 0 |
| pytest-dev__pytest-10356 | hard | claude | free | unresolved | 504,366 | 11,938 | $0.26 | 60 s | 12 | 0 | 0 | 0 |
| pytest-dev__pytest-10356 | hard-explicit | claude | free | resolved | 616,713 | 17,396 | $0.35 | 85 s | 13 | 0 | 0 | 0 |
| pytest-dev__pytest-10356 | hard | claude | native | unresolved | 402,774 | 18,281 | $0.30 | 89 s | 11 | 0 | 0 | 0 |
| pytest-dev__pytest-10356 | hard | codex | free | not graded | 1,392,281 | - | - | 199 s | 21 | 0 | 0 | 216,103 |
| pytest-dev__pytest-10356 | hard-explicit | codex | free | not graded | 1,286,225 | - | - | 237 s | 45 | 7 | 0 | 288,729 |
| pytest-dev__pytest-10356 | hard | codex | native | not graded | 509,918 | - | - | 107 s | 16 | 0 | 0 | 0 |
| scikit-learn__scikit-learn-10297 | easy | claude | free | resolved | 170,980 | 11,234 | $0.15 | 21 s | 4 | 0 | 0 | 0 |
| scikit-learn__scikit-learn-10297 | lean | claude | free | resolved | 169,788 | 10,950 | $0.14 | 17 s | 4 | 0 | 0 | 0 |
| scikit-learn__scikit-learn-10297 | easy | claude | native | resolved | 168,076 | 12,561 | $0.16 | 20 s | 4 | 0 | 0 | 0 |
| scikit-learn__scikit-learn-10297 | easy | codex | free | resolved | 550,929 | - | - | 78 s | 10 | 0 | 0 | 0 |
| scikit-learn__scikit-learn-10297 | lean | codex | free | not graded | 316,945 | - | - | 64 s | 16 | 1 | 0 | 93,942 |
| scikit-learn__scikit-learn-10297 | easy | codex | native | resolved | 251,225 | - | - | 63 s | 10 | 0 | 0 | 0 |
| sphinx-doc__sphinx-10466 | easy | claude | free | resolved | 126,738 | 9,698 | $0.11 | 11 s | 2 | 0 | 0 | 0 |
| sphinx-doc__sphinx-10466 | lean | claude | free | resolved | 126,265 | 9,536 | $0.11 | 10 s | 2 | 0 | 0 | 0 |
| sphinx-doc__sphinx-10466 | easy | claude | native | resolved | 124,569 | 10,947 | $0.12 | 12 s | 2 | 0 | 0 | 0 |
| sphinx-doc__sphinx-10466 | easy | codex | free | resolved | 510,550 | - | - | 76 s | 14 | 1 | 0 | 17,041 |
| sphinx-doc__sphinx-10466 | lean | codex | free | not graded | 210,166 | - | - | 39 s | 11 | 0 | 0 | 0 |
| sphinx-doc__sphinx-10466 | easy | codex | native | resolved | 288,755 | - | - | 47 s | 14 | 0 | 0 | 0 |
| sphinx-doc__sphinx-11510 | hard | claude | free | resolved | 223,374 | 13,395 | $0.20 | 40 s | 6 | 0 | 0 | 0 |
| sphinx-doc__sphinx-11510 | hard-explicit | claude | free | resolved | 273,228 | 10,329 | $0.20 | 50 s | 7 | 0 | 0 | 0 |
| sphinx-doc__sphinx-11510 | hard | claude | native | resolved | 316,143 | 13,851 | $0.24 | 121 s | 8 | 0 | 0 | 0 |
| sphinx-doc__sphinx-11510 | hard | codex | free | not graded | 1,182,167 | - | - | 215 s | 28 | 1 | 0 | 121,049 |
| sphinx-doc__sphinx-11510 | hard-explicit | codex | free | not graded | 1,877,595 | - | - | 263 s | 43 | 5 | 0 | 91,591 |
| sphinx-doc__sphinx-11510 | hard | codex | native | not graded | 1,154,748 | - | - | 223 s | 25 | 0 | 0 | 0 |
| sympy__sympy-11618 | easy | claude | free | resolved | 166,275 | 11,523 | $0.15 | 18 s | 4 | 0 | 0 | 0 |
| sympy__sympy-11618 | lean | claude | free | resolved | 206,801 | 9,038 | $0.13 | 16 s | 4 | 0 | 0 | 0 |
| sympy__sympy-11618 | easy | claude | native | resolved | 171,183 | 43,300 | $0.39 | 16 s | 4 | 0 | 0 | 0 |
| sympy__sympy-11618 | easy | codex | free | resolved | 660,293 | - | - | 103 s | 18 | 1 | 0 | 48,102 |
| sympy__sympy-11618 | lean | codex | free | not graded | 249,144 | - | - | 54 s | 14 | 1 | 0 | 52,065 |
| sympy__sympy-11618 | easy | codex | native | resolved | 240,895 | - | - | 50 s | 11 | 0 | 0 | 0 |
| sympy__sympy-12489 | hard | claude | free | resolved | 312,080 | 15,006 | $0.25 | 148 s | 6 | 0 | 0 | 0 |
| sympy__sympy-12489 | hard-explicit | claude | free | resolved | 414,444 | 15,704 | $0.29 | 176 s | 10 | 0 | 0 | 0 |
| sympy__sympy-12489 | hard | claude | native | resolved | 309,549 | 12,575 | $0.21 | 128 s | 6 | 0 | 0 | 0 |
| sympy__sympy-12489 | hard | codex | free | not graded | 1,386,491 | - | - | 363 s | 38 | 2 | 0 | 162,119 |
| sympy__sympy-12489 | hard-explicit | codex | free | not graded | 1,298,529 | - | - | 313 s | 35 | 4 | 0 | 143,193 |
| sympy__sympy-12489 | hard | codex | native | not graded | 1,367,573 | - | - | 321 s | 34 | 0 | 0 | 0 |

## Totals by host and arm

| Subset | Host | Arm | Resolved | Parent tokens | Cost (USD) | Wall time | Sidekick calls | Worker tokens |
|---|---|---|---:|---:|---:|---:|---:|---:|
| easy | claude | free | 6/6 | 1,146,003 | $0.92 | 2 min | 0 | 0 |
| easy | claude | native | 6/6 | 1,003,152 | $1.13 | 2 min | 0 | 0 |
| easy | codex | free | 5/6 | 3,158,275 | - | 9 min | 3 | 127,385 |
| easy | codex | native | 5/6 | 1,730,606 | - | 7 min | 0 | 0 |
| hard-explicit | claude | free | 6/6 | 2,560,765 | $1.69 | 9 min | 0 | 0 |
| hard-explicit | codex | free | 0/5 | 6,868,767 | - | 21 min | 23 | 797,770 |
| hard | claude | free | 5/6 | 2,052,460 | $1.49 | 7 min | 0 | 0 |
| hard | claude | native | 5/6 | 2,529,063 | $1.76 | 9 min | 0 | 0 |
| hard | codex | free | 0/6 | 5,660,016 | - | 19 min | 6 | 710,466 |
| hard | codex | native | 0/6 | 4,782,078 | - | 18 min | 0 | 0 |
| lean | claude | free | 6/6 | 1,224,273 | $0.86 | 2 min | 0 | 0 |
| lean | codex | free | 0/6 | 1,732,496 | - | 6 min | 4 | 240,350 |

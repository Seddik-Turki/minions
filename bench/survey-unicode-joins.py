"""Compute equijoin output sizes for two synthetic exports of Unicode characters as display keys."""
from collections import Counter, defaultdict
import json
import unicodedata as u


def summarize():
    left = Counter()
    right = Counter()
    groups = defaultdict(list)
    for value in range(0x110000):
        char = chr(value)
        if u.category(char) in {"Cn", "Cs", "Co"}:
            continue
        left[char] += 1
        right[u.normalize("NFD", char)] += 1
        groups[u.normalize("NFC", char)].append(value)
    exact = sum(n * right[key] for key, n in left.items())
    normalized = sum(len(ids) ** 2 for ids in groups.values())
    example = groups[u.normalize("NFC", "\u212b")]
    return {
        "unicodeVersion": u.unidata_version,
        "rowsPerExport": sum(left.values()),
        "rawInnerJoinPairs": exact,
        "nfcInnerJoinPairs": normalized,
        "leftRowsWithMultipleNfcMatches": sum(len(ids) for ids in groups.values() if len(ids) > 1),
        "angstromGroup": [f"U+{value:04X}" for value in example],
    }


if __name__ == "__main__":
    print(json.dumps(summarize(), indent=2))

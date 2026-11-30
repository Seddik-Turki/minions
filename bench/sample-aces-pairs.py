"""Prepare a blinded, reproducible six-pair English-to-French ACES pilot."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import re

SHA256 = "f4dc0df4f8ade8e94adf691f78f3cba62a266515aded09f1e53e433943c1dd93"


def checked_rows(path):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Expected the pinned ACES challenge_set.jsonl")
    for line, raw in enumerate(data.splitlines(), 1):
        yield line, json.loads(raw)


def sample(path):
    pool = []
    for line, row in checked_rows(path):
        fields = [row[k] for k in ("source", "good-translation", "incorrect-translation")]
        if row["langpair"] == "en-fr" and all(0 < len(s) <= 180 for s in fields) and fields[1] != fields[2]:
            pool.append((line, fields))
    rng = random.Random(302)
    selected = rng.sample(pool, 6)
    positions = list("AAABBB")
    rng.shuffle(positions)
    items, key = [], {}
    for (line, (source, good, bad)), position in zip(selected, positions):
        a, b = (good, bad) if position == "A" else (bad, good)
        items.append(dict(id=line, source=source, A=a, B=b))
        key[line] = position
    return items, key


def numeric_tokens(text, french):
    # Recognize common grouped integers and decimal notation in these two locales.
    separator = r"[ \u00a0\u202f]" if french else ","
    decimal = "," if french else r"\."
    pattern = rf"[0-9]{{1,3}}(?:{separator}[0-9]{{3}})+(?:{decimal}[0-9]+)?|[0-9]+(?:{decimal}[0-9]+)?"
    return Counter(re.sub(separator, "", token).replace(",", ".")
                   for token in re.findall(pattern, text))


def numeric_baseline(path):
    counts = Counter()
    for _, row in checked_rows(path):
        if row["langpair"] != "en-fr":
            continue
        source = numeric_tokens(row["source"], False)
        good = numeric_tokens(row["good-translation"], True)
        bad = numeric_tokens(row["incorrect-translation"], True)
        counts["pairs"] += 1
        if not source or (source == good) == (source == bad):
            counts["abstained"] += 1
        elif source == good:
            counts["correct"] += 1
        else:
            counts["incorrect"] += 1
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--key", action="store_true")
    mode.add_argument("--numeric-baseline", action="store_true")
    args = parser.parse_args()
    if args.numeric_baseline:
        print(json.dumps(numeric_baseline(args.dataset), sort_keys=True))
    else:
        items, key = sample(args.dataset)
        print(json.dumps(key if args.key else items, ensure_ascii=True))

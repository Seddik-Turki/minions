"""Prepare a blinded, reproducible six-pair English-to-French ACES pilot."""
import argparse
import hashlib
import json
from pathlib import Path
import random

SHA256 = "f4dc0df4f8ade8e94adf691f78f3cba62a266515aded09f1e53e433943c1dd93"


def sample(path):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Expected the pinned ACES challenge_set.jsonl")
    pool = []
    for line, raw in enumerate(data.splitlines(), 1):
        row = json.loads(raw)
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--key", action="store_true")
    args = parser.parse_args()
    items, key = sample(args.dataset)
    print(json.dumps(key if args.key else items, ensure_ascii=True))

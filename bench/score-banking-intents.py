"""Build a blinded BANKING77 task or score predictions. Pass the pinned banking_data directory."""
import csv
import hashlib
import json
import re
import sys
from pathlib import Path

labels = [f"{status}_{product}" for status in ("declined", "pending")
          for product in ("card_payment", "cash_withdrawal", "transfer")]
root = Path(sys.argv[1])

def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()

def sample(split, count, offset=0):
    with (root / f"{split}.csv").open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file))
    selected = []
    for label in labels:
        texts = sorted({r["text"] for r in rows if r["category"] == label}, key=digest)
        assert len(texts) >= offset + count
        selected.extend((text, label) for text in texts[offset:offset + count])
    return sorted(selected, key=lambda item: digest(item[0]))

def words(text):
    return set(re.findall("[a-z0-9]+", text.lower()))

def similarity(left, right):
    a, b = words(left), words(right)
    return len(a & b) / len(a | b)

examples = sample("train", 3)
args = [arg for arg in sys.argv[2:] if arg != "--second"]
tickets = sample("test", 4, 4 if "--second" in sys.argv[2:] else 0)
assert not ({t for t, _ in examples} & {t for t, _ in tickets})
if not args:
    print(json.dumps({"hashes": [digest(t) for t, _ in tickets], "examples": examples, "tickets": [t for t, _ in tickets]}))
else:
    receipt = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    if "pairs" in receipt:
        ids = [digest(t)[:8] for t, _ in tickets]
        pairs = receipt["pairs"]
        by_id = dict(pairs)
        if len(by_id) != len(pairs) or len(by_id) != len(ids) or set(by_id) != set(ids):
            raise ValueError("Ticket IDs missing, duplicate or unknown")
        predictions = [by_id[key] for key in ids]
    else:
        predictions = receipt["predictions"]
    assert len(predictions) == len(tickets) and set(predictions) <= set(labels)
    assert receipt["ticketHashes"] == [digest(t) for t, _ in tickets]
    baseline = [max(examples, key=lambda item: similarity(t, item[0]))[1] for t, _ in tickets]
    for label in labels:
        rows = [i for i, (_, expected) in enumerate(tickets) if expected == label]
        print(label, "worker", sum(predictions[i] == label for i in rows),
              "local", sum(baseline[i] == label for i in rows), "of", len(rows))
    from math import log, sqrt
    vocabulary = set.union(*(words(t) for t, _ in examples))
    idf = {word: 1 + log((1 + len(examples)) / (1 + sum(word in words(t) for t, _ in examples)))
           for word in vocabulary}

    def cosine(left, right):
        a, b = words(left) & vocabulary, words(right) & vocabulary
        norm = sqrt(sum(idf[w] ** 2 for w in a) * sum(idf[w] ** 2 for w in b))
        return sum(idf[w] ** 2 for w in a & b) / norm if norm else 0

    weighted = [max(examples, key=lambda item: cosine(t, item[0]))[1] for t, _ in tickets]
    for method, answers in [("worker", predictions), ("overlap", baseline), ("tfidf", weighted)]:
        matrix = [[sum(expected == row and guess == col for (_, expected), guess in zip(tickets, answers))
                   for col in labels] for row in labels]
        f1 = [2 * matrix[i][i] / (sum(matrix[i]) + sum(row[i] for row in matrix))
              for i in range(len(labels))]
        print(json.dumps(dict(method=method, correct=sum(matrix[i][i] for i in range(len(labels))),
                              macroF1=sum(f1)/len(f1), labels=labels, matrix=matrix)))

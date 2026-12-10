"""Evaluate the effect of training-set size on six BANKING77 intent queues."""
import csv
import hashlib
import json
import math
import random
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(sys.argv[1])
LABELS = [f"{status}_{product}" for status in ("declined", "pending")
          for product in ("card_payment", "cash_withdrawal", "transfer")]
HASHES = {
    "test": "d12d6e3bc4c3103966ae786dc435913c0c563dfa328f5a3646d0e62cfeeb474d",
    "train": "b06e26ac675513959a63135f11b94ea7786ed02da65db93a5650d8838cbc664b",
}

def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()

if "--new-queues" in sys.argv:
    with (ROOT / "train.csv").open(encoding="utf-8", newline="") as file:
        available = {r["category"] for r in csv.DictReader(file)}
    LABELS = sorted(available.difference(LABELS), key=digest)[:6]

def read_split(name):
    path = ROOT / (name + ".csv")
    if hashlib.sha256(path.read_bytes()).hexdigest() != HASHES[name]:
        raise ValueError(f"Unexpected {name} data")
    with path.open(encoding="utf-8", newline="") as f:
        rows = {(r["text"], r["category"]) for r in csv.DictReader(f) if r["category"] in LABELS}
    return sorted(rows, key=lambda row: (digest(row[0]), row[1]))

def tokens(text):
    return frozenset(re.findall("[a-z0-9]+", text.lower()))

def evaluate(train, held):
    docs = [tokens(t) for t, _ in train]
    counts = Counter(term for doc in docs for term in doc)
    weights = {t: (1 + math.log((1 + len(train)) / (1 + n))) ** 2 for t, n in counts.items()}

    def mass(terms):
        return math.fsum(weights[t] for t in terms)

    norms = [math.sqrt(mass(doc)) for doc in docs]
    guesses, margins, ties = [], [], 0
    for text, _ in held:
        query = tokens(text) & weights.keys()
        # The query norm is constant across candidates.
        scores = [mass(query & doc) / norm if norm else 0 for doc, norm in zip(docs, norms)]
        highest = max(scores)
        winners = [label for (_, label), score in zip(train, scores) if score == highest]
        ties += len(set(winners)) > 1
        guesses.append(winners[0])
        runner_up = max(score for (_, label), score in zip(train, scores) if label != winners[0])
        query_norm = math.sqrt(mass(query))
        margins.append((highest - runner_up) / query_norm if query_norm else 0)
    return guesses, ties, margins

def macro_f1(truth, guesses):
    counts = Counter(zip(truth, guesses))
    return sum(2 * counts[k, k] / (truth.count(k) + guesses.count(k)) for k in LABELS) / len(LABELS)

train, test = read_split("train"), read_split("test")
few = set(row for label in LABELS for row in [r for r in train if r[1] == label][:3])
remaining = [row for label in LABELS for row in [r for r in test if r[1] == label][8:]]
training_tokens = {tokens(t) for t, _ in train}
held = [(t, label) for t, label in remaining if tokens(t) not in training_tokens]
if "--blinded" in sys.argv and "--comparison" not in sys.argv:
    ordered = sorted(held, key=lambda row: digest(row[0]))
    print(json.dumps({"examples": [r for r in train if r in few],
                      "tickets": [(digest(t)[:12], t) for t, _ in ordered]}))
    sys.exit(0)
truth = [label for _, label in held]
report = {"sha256": HASHES, "labels": LABELS, "held": len(held),
          "excludedSameTokenSet": len(remaining) - len(held)}
predictions = []
model_margins = {}
for name, examples in [("threePerQueue", [r for r in train if r in few]), ("fullTraining", train)]:
    guesses, ties, model_margins[name] = evaluate(examples, held)
    predictions.append(guesses)
    report[name] = dict(examples=len(examples), correct=sum(a == b for a,b in zip(guesses, truth)),
                        macroF1=macro_f1(truth, guesses), crossLabelTies=ties,
                        matrix=[[sum(a == lab and b == pred for a,b in zip(truth, guesses))
                                 for pred in LABELS] for lab in LABELS])

ids = [digest(t)[:12] for t, _ in held]
assert len(set(ids)) == len(ids)
margins = model_margins["fullTraining"]
budget = len(ids) // 4
selected = set(sorted(range(len(ids)), key=lambda i: (margins[i], ids[i]))[:budget])
uniform = set(random.Random(42).sample(sorted(range(len(ids)), key=lambda i: ids[i]), budget))
if "--comparison" in sys.argv and "--blinded" in sys.argv:
    pool = sorted(selected | uniform, key=lambda i: ids[i])
    print(json.dumps({"examples": [r for r in train if r in few],
                      "tickets": [(ids[i], held[i][0]) for i in pool]}))
    sys.exit(0)

rng = random.Random(42)
strata = [[i for i, label in enumerate(truth) if label == k] for k in LABELS]
deltas = []
for _ in range(2000):
    indices = [i for group in strata for i in rng.choices(group, k=len(group))]
    actual = [truth[i] for i in indices]
    small, large = [macro_f1(actual, [pred[i] for i in indices]) for pred in predictions]
    deltas.append(large - small)
deltas.sort()
report["pairedMacroF1DifferenceInterval95"] = [deltas[49], deltas[1949]]

if "--worker" in sys.argv:
    path = Path(sys.argv[sys.argv.index("--worker") + 1])
    receipt = json.loads(path.read_text(encoding="utf-8"))
    batches = receipt["batches"]
    if "--retry" in sys.argv:
        retry = receipt["retry"]
        batches[retry["batchIndex"]]["pairs"] = retry["pairs"]
    expected = sorted(ids[i] for i in selected) if "--selected" in sys.argv else sorted(ids)
    if "--comparison" in sys.argv:
        expected = sorted(ids[i] for i in selected | uniform)
    assert [key for batch in batches for key in batch["ids"]] == expected
    answers = {}
    invalid = 0
    for batch in batches:
        pairs = batch["pairs"]
        counts = Counter(key for key, _ in pairs)
        for key, guess in pairs:
            if key in batch["ids"] and counts[key] == 1 and guess in LABELS:
                answers[key] = guess
            else:
                invalid += 1
    local = predictions[1]
    hybrid = [answers.get(key, guess) for key, guess in zip(ids, local)]
    scored = [i for i, key in enumerate(ids) if key in answers]
    report["worker"] = dict(returned=len(scored), invalidRows=invalid,
                            correct=sum(answers[ids[i]] == truth[i] for i in scored),
                            localCorrectOnReturned=sum(local[i] == truth[i] for i in scored),
                            workerOnlyCorrect=sum(hybrid[i] == truth[i] != local[i] for i in scored),
                            localOnlyCorrect=sum(local[i] == truth[i] != hybrid[i] for i in scored),
                            correctWithLocalFallback=sum(a == b for a,b in zip(hybrid, truth)),
                            macroF1WithLocalFallback=macro_f1(truth, hybrid))
    routed = [guess if i in selected else local[i] for i, guess in enumerate(hybrid)]
    local_hits = sum(a == b for a, b in zip(local, truth))
    hybrid_hits = report["worker"]["correctWithLocalFallback"]
    uniform_expected = None
    if "--selected" not in sys.argv and "--comparison" not in sys.argv:
        uniform_expected = local_hits + len(selected) / len(ids) * (hybrid_hits - local_hits)
    # Exact random-subset tail for the paired gain under a uniform budget.
    uniform_tail = None
    if len(scored) == len(ids):
        wins = report["worker"]["workerOnlyCorrect"]
        losses = report["worker"]["localOnlyCorrect"]
        neutral = len(ids) - wins - losses
        budget = len(selected)
        gain = sum(a == b for a, b in zip(routed, truth)) - local_hits
        favorable = sum(math.comb(wins, w) * math.comb(losses, l) * math.comb(neutral, budget-w-l)
                        for w in range(min(wins, budget) + 1)
                        for l in range(min(losses, budget-w) + 1)
                        if w-l >= gain and budget-w-l <= neutral)
        uniform_tail = favorable / math.comb(len(ids), budget)
    report["selective"] = dict(uniformProbabilityAtLeastObserved=uniform_tail,
        selected=len(selected), answered=sum(ids[i] in answers for i in selected),
        corrected=sum(routed[i] == truth[i] != local[i] for i in selected),
        spoiled=sum(local[i] == truth[i] != routed[i] for i in selected),
        correct=sum(a == b for a, b in zip(routed, truth)), macroF1=macro_f1(truth, routed),
        uniformExpectedCorrect=uniform_expected,
        selectedIds=sorted(ids[i] for i in selected))
    if "--comparison" in sys.argv:
        random_routed = [guess if i in uniform else local[i] for i, guess in enumerate(hybrid)]
        report["uniformSample"] = dict(selected=budget, overlap=len(selected & uniform),
                                       answered=sum(ids[i] in answers for i in uniform),
                                       correct=sum(a == b for a,b in zip(truth, random_routed)))
print(json.dumps(report, indent=2))

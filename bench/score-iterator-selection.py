"""Score single-call itertools recommendations on finite observable examples (Python 3.12+)."""
import itertools as it
import json
import math
import random
import operator
import re
import sys
from pathlib import Path

cases = [
    ("Compute the running high-water mark of the readings.", ([2, 7, 3], max), {}, [2, 7, 7]),
    ("Pack consecutive records into triples, retaining the short final parcel.", ("abcd", 3), {}, [("a","b","c"), ("d",)]),
    ("Keep the payloads whose matching switch is on.", ("abc", [1,0,1]), {}, ["a","c"]),
    ("Skip the opening negative adjustments, then keep the entire remaining ledger.", (lambda x:x<0, [-2,1,-1]), {}, [1,-1]),
    ("Take the opening negative adjustments and stop at the first nonnegative one.", (lambda x:x<0, [-2,1,-1]), {}, [-2]),
    ("Remove negative adjustments wherever they occur.", (lambda x:x<0, [-2,1,-1,3]), {}, [1,3]),
    ("Pass each adjacent pair of readings downstream.", ("abcd",), {}, [("a","b"),("b","c"),("c","d")]),
    ("Enumerate unordered two-seat choices where the same option may occupy both seats.", ("ab", 2), {}, [("a","a"),("a","b"),("b","b")]),
    ("Apply multiplication to the two fields of each record.", (operator.mul, [(2,3),(3,4)]), {}, [6,12]),
    ("Align the two streams and mark absent values after the shorter stream ends.", ("ab","X"), {"fillvalue":"?"}, [("a","X"),("b","?")]),
]
names = sorted(n for n in dir(it) if not n.startswith("_") and callable(getattr(it,n)))
docs = {n: getattr(it,n).__doc__ or "" for n in names}
questions = {f"Q{i}": case[0] for i,case in enumerate(cases,1)}
# Seed the order independently of alphabetical callable names.
order = names.copy()
random.Random(73019).shuffle(order)
aliases = {name: f"F{i:02}" for i, name in enumerate(order, 1)}
pattern = re.compile(r"\b(?:" + "|".join(re.escape(n) for n in names) + r")\b", re.IGNORECASE)
if "--controls-input" in sys.argv:
    masked = {aliases[n]: pattern.sub(lambda m: aliases[m.group().lower()], docs[n]) for n in order}
    print(json.dumps({"masked": masked, "names": order, "questions": questions}))
    sys.exit(0)

if "--blind" in sys.argv:
    print(json.dumps({"docs":docs,"questions":questions}))
    sys.exit(0)

def works(name, case):
    _, args, kwargs, expected = case
    try:
        result = getattr(it,name)(*args, **kwargs)
        return list(it.islice(result, len(expected)+1)) == expected
    except (TypeError, ValueError, OverflowError):
        return False

def words(text):
    return set(re.findall("[a-z]+", text.lower()))

receipt = json.loads((Path(__file__).parent / "receipts/iterator-selection.json").read_text())
assert receipt["inventory"] == {"docs": docs, "questions": questions}, "Use the recorded Python API inventory"
if "--controls" in sys.argv:
    trials = json.loads((Path(__file__).parent / "receipts/iterator-controls.json").read_text())
    by_alias = {alias: name for name, alias in aliases.items()}
    for trial in trials:
        parsed = json.loads(trial["answer"].removeprefix("```json").removesuffix("```").strip())
        picks = dict(parsed)
        assert picks.keys() == questions.keys() and len(picks) == len(parsed)
        failures = []
        for key, case in zip(questions, cases):
            pick = picks[key]
            name = by_alias.get(pick) if trial["arm"] == "masked" else pick
            if name not in names or not works(name, case):
                failures.append(key)
        print(json.dumps({"arm":trial["arm"], "correct":len(cases)-len(failures), "missed":failures}))
    sys.exit(0)
answers = dict(receipt["pairs"])
assert len(answers) == len(receipt["pairs"]) and answers.keys() == questions.keys()
terms = {n: words(n.replace("_", " ")+" "+docs[n]) for n in names}
idf = {w: math.log((len(names)+1)/(1+sum(w in entry for entry in terms.values())))+1
       for w in set.union(*terms.values())}
for q, case in zip(questions, cases):
    accepted = [n for n in names if works(n, case)]
    assert len(accepted) == 1, (q, accepted)
    local = max(names, key=lambda n: len(words(case[0]) & words(n+" "+docs[n])))
    query = words(case[0])
    weighted = max(names, key=lambda n: math.fsum(idf[w]**2 for w in query & terms[n])
                   / math.sqrt(math.fsum(idf[w]**2 for w in terms[n])))
    print(json.dumps({"id":q, "answer":answers[q], "accepted":accepted[0],
                      "workerCorrect":answers[q] in accepted, "searchCorrect":local in accepted, "tfidfCorrect":weighted in accepted}))

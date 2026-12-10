"""Replay call-binding predictions on fixed synthetic Python signatures."""
import inspect
import json
import sys
from pathlib import Path

# Each pair exercises a different call style against the same signature change.
cases = [
    (lambda x, y=0: None, lambda x, *, y=0: None, [
        ([3, 4], {}), ([3], {"y": 4})]),
    (lambda item, **kw: None, lambda item, /, **kw: None, [
        ([], {"item": 3}), ([3], {"tag": 4})]),
    (lambda x, timeout=5: None, lambda x, limit=5, **kw: None, [
        ([3], {"timeout": 4}), ([3, 4], {})]),
    (lambda x, *rest: None, lambda x, extra=0: None, [
        ([3, 4, 5], {}), ([3, 4], {})]),
    (lambda *, x=0, y=0: None, lambda *, x, y=0: None, [
        ([], {"y": 4}), ([], {"x": 3})]),
    (lambda x, /, **kw: None, lambda x, **kw: None, [
        ([3], {"x": 4}), ([3], {"tag": 4})]),
    (lambda a, b=0: None, lambda b, a=0: None, [
        ([3], {"b": 4}), ([3, 4], {})]),
    (lambda x, *, retries=1: None, lambda x, *, attempts=1: None, [
        ([3], {"retries": 4}), ([3], {})]),
]

inventory, expected = [], {}
for old, new, calls in cases:
    before, after = inspect.signature(old), inspect.signature(new)
    for args, kwargs in calls:
        before.bind(*args, **kwargs)
        key = f"C{len(inventory) + 1:02}"
        inventory.append(dict(id=key, before=str(before), after=str(after), args=args, kwargs=kwargs))
        try:
            after.bind(*args, **kwargs)
        except TypeError:
            expected[key] = "breaks"
        else:
            expected[key] = "binds"

if "--blind" in sys.argv:
    print(json.dumps(inventory))
else:
    path = Path(__file__).parent / "receipts/python-call-binding.json"
    receipt = json.loads(path.read_text(encoding="utf-8"))
    if receipt["inventory"] != inventory:
        raise ValueError("Receipt inventory differs from runtime signatures")
    guesses = dict(receipt["pairs"])
    if len(guesses) != len(receipt["pairs"]) or guesses.keys() != expected.keys():
        raise ValueError("Missing, unknown or duplicate IDs")
    if not set(guesses.values()) <= {"binds", "breaks"}:
        raise ValueError("Unknown answer")
    print(json.dumps(dict(cases=len(expected), breaks=list(expected.values()).count("breaks"),
                          missed=[k for k in expected if expected[k] == "breaks" and guesses[k] == "binds"],
                          falseAlarms=[k for k in expected if expected[k] == "binds" and guesses[k] == "breaks"])))

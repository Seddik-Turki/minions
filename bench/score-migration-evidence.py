"""Replay the structured migration answers against the six supplied evidence rows."""
import json
from decimal import Decimal
from pathlib import Path
import re
import sys


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate answer key: {key}")
        result[key] = value
    return result


def expected_claims(rows):
    def evidence(prefix, pattern):
        (number, row), = [(n, row) for n, row in enumerate(rows, 1) if row.startswith(prefix)]
        values = re.search(pattern, row)
        if values is None:
            raise ValueError(f"Missing expected measurement on row {number}")
        return number, [int(value) for value in values.groups()]

    retry, (extra,) = evidence("place import / retry /", r"(\d+) IDs each had one excess copy")
    probe, (first, second) = evidence("time zone / probe /", r"UTC([+-]\d+):00, Tucuman UTC([+-]\d+):00")
    source, (features,) = evidence("city dictionary / source /", r"distinct source IDs: (\d+)")
    key, (tuples,) = evidence("city dictionary / composite key /", r"tuples: (\d+)")
    return {"excessCopies": [extra, [retry]], "offsetGapHours": [abs(first - second), [probe]],
            "dictionaryLoss": [features - tuples, sorted([source, key])]}


def correct(answer, expected):
    try:
        actual = json.loads(answer, object_pairs_hook=unique_object, parse_float=Decimal)
    except ValueError:
        return False
    if not isinstance(actual, dict) or actual.keys() != expected.keys():
        return False
    for name, (value, lines) in expected.items():
        pair = actual[name]
        if not isinstance(pair, list) or len(pair) != 2:
            return False
        number, citations = pair
        if type(number) not in (int, Decimal) or number != value:
            return False
        if not isinstance(citations, list) or any(type(n) is not int for n in citations) or citations != lines:
            return False
    return True


if __name__ == "__main__":
    default = Path(__file__).parent / "receipts" / "migration-evidence-order.json"
    receipt = json.loads((Path(sys.argv[1]) if len(sys.argv) > 1 else default).read_text(encoding="utf-8"))
    failed = 0
    for run in receipt["runs"]:
        rows = {"original": receipt["sourceRows"], "reversed": receipt["sourceRows"][::-1]}[run["order"]]
        passed = correct(run["answer"], expected_claims(rows))
        print(run["route"], run["order"], "PASS" if passed else "FAIL")
        failed += not passed
    sys.exit(int(bool(failed) or not receipt["runs"]))

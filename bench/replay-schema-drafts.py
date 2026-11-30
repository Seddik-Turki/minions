# /// script
# requires-python = ">=3.11"
# dependencies = ["jsonschema==4.25.1"]
# ///
"""Replay the committed matched-pair survey with two local validators."""
import json
import subprocess
import sys
from functools import cache
from importlib.metadata import version
from pathlib import Path

from jsonschema import Draft201909Validator, Draft202012Validator
from referencing import Registry

root = Path(sys.argv[1]).resolve()
survey = Path(__file__).with_name("survey-schema-drafts.mjs")
manifest = json.loads(subprocess.check_output(["node", survey, root, "--pairs"]))
revision = manifest["revision"]


@cache
def document(file):
    blob = f"{revision}:validation/tests/{file}"
    return json.loads(subprocess.check_output(["git", "-C", root, "show", blob]))


def run(rows, draft, validator):
    mismatches = []
    errors = []
    for pair in rows:
        row = pair[draft]
        group = document(row["file"])["tests"][row["group"]]
        case = group["tests"][row["test"]]
        try:
            actual = validator(group["schema"], registry=Registry()).is_valid(case["data"])
        except Exception as error:
            errors.append({**row, "errorType": type(error).__name__})
            continue
        if actual != row["valid"]:
            mismatches.append({**row, "actual": actual})
    return {"matches": len(rows) - len(mismatches) - len(errors),
            "mismatches": mismatches, "errors": errors}


print(json.dumps({
    "revision": revision,
    "validatorVersion": version("jsonschema"),
    "comparable": manifest["comparable"],
    "2019-09": run(manifest["pairs"], "older", Draft201909Validator),
    "2020-12": run(manifest["pairs"], "newer", Draft202012Validator),
}, indent=2))

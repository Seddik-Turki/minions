"""Run a two-file manifest field review against published data and a synthetic change."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import runpy
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TASK = ("Use read_json_value on both supplied files. Compare /display/__compat/source_file "
        "and /display/__compat/support/chrome/version_added. Give the two old and two new "
        "values, and say which field(s) changed. Limit the finding to these fields.")


def review(old, new, route):
    with tempfile.TemporaryDirectory() as workspace:
        for name, tree in [("old.json", old), ("new.json", new)]:
            Path(workspace, name).write_text(json.dumps(tree, separators=(",", ":")), encoding="utf8")
        args = {"task": TASK, "files": ["old.json", "new.json"], "onlyRoute": route, "compact": False}
        request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                   "params": {"name": "delegate", "arguments": args}}
        output = subprocess.check_output(["node", str(ROOT / "bin/free-sidekick.mjs"), "serve",
                                          "--workspace", workspace], input=json.dumps(request) + "\n",
                                         text=True, encoding="utf8", timeout=180)
    reply = next(event for event in map(json.loads, output.rstrip("\n").split("\n")) if event.get("id") == 1)
    result = json.loads(reply["result"]["content"][0]["text"])
    row = {key: result.get(key) for key in ("status", "reason", "served", "answer", "jsonEvidence")}
    row["usage"] = [{key: a.get(key) for key in ("tools","reason","inputTokens","outputTokens","requests")}
                    for a in result.get("attempts", [])]
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    parser.add_argument("--route", required=True)
    args = parser.parse_args()
    survey = runpy.run_path(str(ROOT / "bench/survey-browser-versions.py"))
    old, new = [survey["load_snapshot"](p, h) for p, h in zip([args.old, args.new], survey["PAIR_INTEGRITIES"])]
    old, new = old["html"]["manifest"], new["manifests"]["webapp"]
    control = deepcopy(new)
    control["display"]["__compat"]["support"]["chrome"]["version_added"] = "40"
    runs = [dict(arm=label, **review(old, tree, args.route))
            for label, tree in [("published", new), ("syntheticControl", control)]]
    print(json.dumps({"task": TASK, "route": args.route, "runs": runs}, indent=2))


if __name__ == "__main__":
    main()

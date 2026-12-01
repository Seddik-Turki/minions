"""Compare a prepared local field query with delegation on two raw manifest pairs."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import runpy
import shutil
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HOST = runpy.run_path(str(ROOT / "bench/compare-migration-host.py"))
TASK = ("Inspect old.json and new.json. For display.__compat in each file, return source_file "
        "and support.chrome.version_added. Return only a JSON object with keys old and new, "
        "each mapping to [source_file,version_added] in that order. Keep both values as strings. A prepared local query is available via Bash: python query.py.")
QUERY = """import json
from pathlib import Path
for name in ['old', 'new']:
    row = json.loads(Path(name + '.json').read_bytes())['display']['__compat']
    print(name, json.dumps([row['source_file'], row['support']['chrome']['version_added']]))
"""


def run(arm, old, new):
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        for name, tree in [("old", old), ("new", new)]:
            (work / (name + ".json")).write_bytes(json.dumps(tree, separators=(",", ":")).encode())
        (work / "query.py").write_text(QUERY, encoding="utf8")
        config = {"mcpServers":{"free-sidekick":{"command":shutil.which("node"),
                  "args":[str(ROOT / "bin/free-sidekick.mjs"),"serve","--workspace",directory]}}}
        (work / "mcp.json").write_text(json.dumps(config), encoding="utf8")
        instruction = ("Use the prepared local query: run python query.py in the shell." if arm == "direct"
                       else "Delegate once with onlyRoute nemotron and both files; ask for those fields using read_json_value. Check the four jsonEvidence entries against your answer; use the prepared local query if further verification is needed.")
        return HOST["run_host"](work, arm, TASK + " " + instruction, "Bash", (HOST["TOOL"], "Bash(python query.py)"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["old", "new", "output"]:
        parser.add_argument(name, type=Path)
    parser.add_argument("--resume", action="store_true", help="Continue a partial receipt from this experiment")
    args = parser.parse_args()
    if args.output.exists() and not args.resume:
        raise SystemExit("Choose a new output file")
    survey = runpy.run_path(str(ROOT / "bench/survey-browser-versions.py"))
    old, new = [survey["load_snapshot"](p,h) for p,h in zip([args.old,args.new],survey["PAIR_INTEGRITIES"])]
    old, new = old["html"]["manifest"], new["manifests"]["webapp"]
    control = deepcopy(new)
    control["display"]["__compat"]["support"]["chrome"]["version_added"] = "40"
    report = {"model": HOST["MODEL"], "task":TASK, "runs":[]}
    if args.resume:
        report = json.loads(args.output.read_bytes())
        if report["model"] != HOST["MODEL"] or report["task"] != TASK:
            raise SystemExit("Receipt does not match this benchmark")
    for case, tree, order in [("published",new,["direct","delegated"]),("control",control,["delegated","direct"])]:
        expected = {}
        for name, data in [("old",old),("new",tree)]:
            row = data["display"]["__compat"]
            expected[name] = [row["source_file"],row["support"]["chrome"]["version_added"]]
        for arm in order:
            if any(r["case"] == case and r["arm"] == arm and r["expected"] == expected for r in report["runs"]):
                continue
            result = run(arm, old, tree)
            try:
                correct = json.loads(result["answer"]) == expected
            except ValueError:
                correct = False
            report["runs"].append(dict(case=case, correct=correct, expected=expected, **result))
            args.output.write_text(json.dumps(report,indent=2) + "\n",encoding="utf8")
            print(case,arm,result["calls"],correct,flush=True)


if __name__ == "__main__":
    main()

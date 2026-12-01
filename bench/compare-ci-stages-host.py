"""Compare direct and delegated Claude Code answers on the two synthetic CI records."""
import argparse
import json
from pathlib import Path
import runpy
import shutil
import tempfile

BENCH = Path(__file__).resolve().parent
HOST = runpy.run_path(str(BENCH / "compare-migration-host.py"))


def run(arm, task, cases, allow_read, file_only=False, route="groq"):
    evidence = "\n\n".join(case["input"] for case in cases)
    if file_only:
        blocks = []
        for index, case in enumerate(cases):
            blocks.extend(f"telemetry shard={index} sample={i} state=healthy" for i in range(1500))
            blocks.append(case["input"])
        evidence = "\n".join(blocks)
    with tempfile.TemporaryDirectory() as temp:
        workspace = Path(temp)
        (workspace / "evidence.txt").write_text(evidence, encoding="utf8", newline="\n" if file_only else None)
        server = {"command": shutil.which("node"), "args": [
            str(BENCH.parent / "bin/free-sidekick.mjs"), "serve", "--workspace", temp]}
        (workspace / "mcp.json").write_text(json.dumps({"mcpServers": {"free-sidekick": server}}), encoding="utf8")
        routing = "with nativeFallback false" if route == "auto" else f"with onlyRoute {route}"
        if arm == "delegated":
            instruction = (f"Delegate both jobs together once to free-sidekick {routing} and files "
                           "[evidence.txt]. Verify the returned pairs against the evidence before answering.")
        elif file_only:
            instruction = "Use local search or reading to answer."
        else:
            instruction = "Answer directly from the supplied evidence without calling tools."
        context = ("The records are in evidence.txt. Locate each 'Release job:' heading and its attempt lines."
                   if file_only else evidence)
        prompt = "\n".join([task, context, instruction])
        allowed = (HOST["TOOL"], "Read") if allow_read else (HOST["TOOL"],)
        builtins = "Read" if allow_read else ""
        if file_only:
            builtins = "Read,Grep"
            allowed = (HOST["TOOL"], "Read", "Grep")
        result = HOST["run_host"](workspace, arm, prompt, builtins, allowed)
        if file_only:
            result["fixtureBytes"] = len(evidence.encode("utf8"))
            result["fixtureLines"] = len(evidence.splitlines())
    try:
        rows = json.loads(result["answer"])
    except ValueError:
        rows = None
    expected = [[case["id"], case["expected"]] for case in cases]
    result["exact"] = rows == expected or rows == expected[::-1]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--allow-read", action="store_true", help="Enable parent file verification in both arms")
    parser.add_argument("--file-only", action="store_true", help="Put records in a padded file and enable Read and Grep")
    parser.add_argument("--route", default="groq", help="Worker route ID or auto for free routing")
    args = parser.parse_args()
    def fixture(name):
        return json.loads((BENCH / "receipts" / name).read_text(encoding="utf8"))
    cases = fixture("parallel-sequential-ci.json")["cases"]
    task = fixture("combined-ci-stages.json")["task"]
    report = {"modelRequested": HOST["MODEL"], "task": task, "parentReadEnabled": args.allow_read or args.file_only, "fileOnly": args.file_only, "route": args.route, "runs": []}
    for arm in ["direct", "delegated", "delegated", "direct"]:
        result = run(arm, task, cases, args.allow_read, args.file_only, args.route)
        report["runs"].append(result)
        args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
        print(arm, result["completed"], result["exact"], result["usage"], flush=True)
        if not result["completed"]:
            break

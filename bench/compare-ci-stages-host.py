"""Compare direct and delegated Claude Code answers on the two synthetic CI records."""
import argparse
import json
from pathlib import Path
import runpy
import shutil
import tempfile

BENCH = Path(__file__).resolve().parent
HOST = runpy.run_path(str(BENCH / "compare-migration-host.py"))


def run(arm, task, cases, allow_read):
    evidence = "\n\n".join(case["input"] for case in cases)
    with tempfile.TemporaryDirectory() as temp:
        workspace = Path(temp)
        (workspace / "evidence.txt").write_text(evidence, encoding="utf8")
        server = {"command": shutil.which("node"), "args": [
            str(BENCH.parent / "bin/free-sidekick.mjs"), "serve", "--workspace", temp]}
        (workspace / "mcp.json").write_text(json.dumps({"mcpServers": {"free-sidekick": server}}), encoding="utf8")
        instruction = ("Answer directly from the supplied evidence without calling tools." if arm == "direct"
                       else "Delegate both jobs together once to free-sidekick with onlyRoute groq and files "
                            "[evidence.txt]. Verify the returned pairs against the evidence before answering.")
        prompt = task + "\n" + evidence + "\n" + instruction
        allowed = (HOST["TOOL"], "Read") if allow_read else (HOST["TOOL"],)
        result = HOST["run_host"](workspace, arm, prompt, "Read" if allow_read else "", allowed)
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
    args = parser.parse_args()
    def fixture(name):
        return json.loads((BENCH / "receipts" / name).read_text(encoding="utf8"))
    cases = fixture("parallel-sequential-ci.json")["cases"]
    task = fixture("combined-ci-stages.json")["task"]
    report = {"modelRequested": HOST["MODEL"], "task": task, "parentReadEnabled": args.allow_read, "runs": []}
    for arm in ["direct", "delegated", "delegated", "direct"]:
        result = run(arm, task, cases, args.allow_read)
        report["runs"].append(result)
        args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
        print(arm, result["completed"], result["exact"], result["usage"], flush=True)
        if not result["completed"]:
            break

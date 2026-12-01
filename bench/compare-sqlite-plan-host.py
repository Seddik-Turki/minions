"""Record one matched pair on the fixed SQLite plan-reading task."""
import json
from pathlib import Path
import runpy
import shutil
import sys
import tempfile

HOST = runpy.run_path(str(Path(__file__).with_name("compare-migration-host.py")))
EVIDENCE = """SQLite 3.53.1. The column stamp contains canonical YYYY-MM-DD strings.
A: substr(stamp,1,7)='2024-02'; SCAN events USING COVERING INDEX by_stamp
B: stamp>='2024-02-01' AND stamp<'2024-03-01'; SEARCH events USING COVERING INDEX by_stamp (stamp>? AND stamp<?)
No elapsed-time measurements."""
QUESTION = """Return one JSON object with these keys: scan (A or B), boundedSearch (A or B),
bothCovering (boolean), speedupMeasured (boolean)."""
EXPECTED = {"scan": "A", "boundedSearch": "B", "bothCovering": True, "speedupMeasured": False}


def run_pair(output):
    with output.open("x", encoding="utf8") as log:
        for arm in ("direct", "delegated"):
            with tempfile.TemporaryDirectory() as temp:
                cwd = Path(temp)
                (cwd / "plans.txt").write_text(EVIDENCE, encoding="utf8")
                config = {"mcpServers": {"free-sidekick": {"command": shutil.which("node"),
                          "args": [str(HOST["ROOT"] / "bin/free-sidekick.mjs"), "serve", "--workspace", temp]}}}
                (cwd / "mcp.json").write_text(json.dumps(config), encoding="utf8")
                instruction = ("Answer directly without tools." if arm == "direct" else
                               "Delegate once to free-sidekick with onlyRoute gemini-lite and files [plans.txt]. "
                               "Check the worker's answer against the supplied plans before answering.")
                result = HOST["run_host"](cwd, arm, EVIDENCE + "\n" + QUESTION + "\n" + instruction)
                answer = result["answer"].strip().removeprefix("```json").removesuffix("```").strip()
                try:
                    parsed = json.loads(answer)
                except ValueError:
                    parsed = None
                result["correct"] = parsed == EXPECTED
                print(json.dumps(result), file=log, flush=True)
                print(arm, result["completed"], result["correct"], result["usage"], result["calls"], flush=True)
                if not result["completed"]:
                    break


if __name__ == "__main__":
    run_pair(Path(sys.argv[1]))

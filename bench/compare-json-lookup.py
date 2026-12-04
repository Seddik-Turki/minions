"""Run six Groq worker assignments on one synthetic, minified build report."""
import json
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CASES = [(117, "deferred"), (317, "cancelled"), (417, "skipped")]
METHODS = {
    "pointer": "Use read_json_value at the given pointer.",
    "search": "Use search_text for the exact id field and read its neighboring status.",
}


def assignment(workspace, task):
    message = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": "delegate", "arguments": {"onlyRoute": "groq", "compact": False,
        "task": task, "files": ["build-report.json"]}}}
    output = subprocess.check_output(["node", str(ROOT / "bin/free-sidekick.mjs"), "serve",
                                      "--workspace", str(workspace)], encoding="utf-8",
                                     input=json.dumps(message) + "\n", timeout=120)
    for line in output.rstrip("\n").split("\n"):
        reply = json.loads(line)
        if reply.get("id") == 1:
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return json.loads(reply["result"]["content"][0]["text"])
    raise RuntimeError("Missing delegate reply")


def main():
    jobs = [{"id": i, "status": "done"} for i in range(500)]
    for index, value in CASES:
        jobs[index]["status"] = value
    runs = []
    with tempfile.TemporaryDirectory() as workspace:
        source = json.dumps({"jobs": jobs}, separators=(",", ":"))
        Path(workspace, "build-report.json").write_bytes(source.encode())
        for repeat, (index, expected) in enumerate(CASES):
            for method in (METHODS if repeat % 2 == 0 else reversed(METHODS)):
                task = (f"In build-report.json, job id {index} is at /jobs/{index}/status. "
                        f"Return only the status value as plain text. {METHODS[method]}")
                result = assignment(workspace, task)
                attempts = [{k: a.get(k) for k in ("tools", "requests", "inputTokens", "outputTokens")}
                            for a in result.get("attempts", [])]
                answer = result.get("answer", "")
                runs.append({"index": index, "method": method, "expected": expected, "task": task,
                             "status": result["status"], "answer": answer, "exact": answer.strip() == expected,
                             "served": result.get("served"), "attempts": attempts})
    print(json.dumps({"reportBytes": len(source.encode()), "runs": runs}, indent=2))


if __name__ == "__main__":
    main()

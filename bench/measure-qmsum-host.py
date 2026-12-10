"""Replay evidence-only answer generation on the two recovered QMSum passages."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
import urllib.request

HERE = Path(__file__).resolve().parent
retrieval = runpy.run_path(str(HERE / "score-qmsum-retrieval.py"))
cases = json.loads((HERE / "receipts/qmsum-six-meetings.json").read_text(encoding="utf-8"))["questions"]
instruction = "Answer the meeting question in up to 80 words using only the supplied passages. Cite turn numbers for claims. If information is missing, say so."
runs = []
env = os.environ.copy()
env.pop("ANTHROPIC_API_KEY", None)
with TemporaryDirectory() as cwd:
    for case in cases:
        if case["localHit"] or not case["finalHit"]:
            continue
        url = retrieval["URL"].rsplit("/", 1)[0] + "/" + case["file"]
        with urllib.request.urlopen(url, timeout=60) as response:
            data = json.load(response)
        turns = data["meeting_transcripts"]
        ranking = case["ranking"]
        arms = {"local": ranking[:1], "worker": [int(case["worker"]["answer"])], "all": ranking}
        order = ["local", "worker", "all"] if not runs else ["all", "worker", "local"]
        for arm in order:
            passages = []
            for start in arms[arm]:
                passages.append("\n".join(f"{i} {turns[i]['speaker']}: {turns[i]['content']}"
                                          for i in range(start, min(start + 8, len(turns)))))
            prompt = "\n\n".join([instruction, case["query"], *passages])
            args = [shutil.which("claude"), "-p", "--model", "claude-sonnet-5-5", "--strict-mcp-config",
                    "--no-session-persistence", "--output-format", "json", "--tools", ""]
            call = subprocess.run(args, input=prompt, cwd=cwd, env=env, encoding="utf-8",
                                  capture_output=True, timeout=180, check=True)
            result = json.loads(call.stdout)
            if result["is_error"] or result["num_turns"] != 1:
                raise ValueError("Expected a successful single-turn answer")
            usage = result["usage"]
            runs.append({"file": case["file"], "index": case["index"], "arm": arm,
                         "windows": arms[arm], "answer": result["result"], "models": list(result["modelUsage"]),
                         "input": usage["input_tokens"], "cacheRead": usage["cache_read_input_tokens"],
                         "cacheWrite": usage["cache_creation_input_tokens"], "output": usage["output_tokens"],
                         "totalInput": sum(usage[k] for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))})
print(json.dumps({"instruction": instruction, "runs": runs}, ensure_ascii=True))


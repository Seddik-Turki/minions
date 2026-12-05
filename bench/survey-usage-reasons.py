"""Compare local MCP payloads for the same five failure counts across model inventories."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

SERVER = Path(__file__).resolve().parents[1] / "server.mjs"
REASONS = ["rate_limited", "worker_error", "quota_exhausted", "access_denied", "timeout"]


def measure(profile, models):
    history = profile / "history.ndjson"
    events = [
        {"time": "2020-01-01T00:00:00Z", "delegationId": f"trial-{i}", "platform": "fixture",
         "model": f"model-{i % models:03}", "reason": REASONS[i % len(REASONS)], "requests": 0}
        for i in range(100)
    ]
    history.write_text("".join(json.dumps(row) + "\n" for row in events), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("SIDEKICK_", "FREELLMAPI_"))}
    env.update(HOME=str(profile), USERPROFILE=str(profile), LOCALAPPDATA=str(profile), APPDATA=str(profile),
               SIDEKICK_MEMORY=str(history), SIDEKICK_ROOT=str(profile), SIDEKICK_ENV_FILE=str(profile / "absent.env"))
    requests = [{"jsonrpc": "2.0", "id": view, "method": "resources/read",
                 "params": {"uri": f"sidekick://usage/{view}/all"}} for view in ("summary", "reasons")]
    proc = subprocess.run(["node", str(SERVER)], cwd=profile, env=env, input="".join(
        json.dumps(req) + "\n" for req in requests), capture_output=True, text=True, encoding="utf-8",
        check=True, timeout=30)
    replies = [json.loads(line) for line in proc.stdout.splitlines()]
    texts = {r["id"]: r["result"]["contents"][0]["text"] for r in replies}
    measured = json.loads(texts["summary"])["periods"]["all"]["measured"]
    assert measured["delegations"] == 100 and len(measured["models"]) == models
    expected = dict.fromkeys(REASONS, 20)
    assert measured["unsuccessfulReasons"] == expected
    assert json.loads(texts["reasons"]) == {"period": "all", "unsuccessfulReasons": expected}
    return {"models": models, "summaryBytes": len(texts["summary"].encode()), "reasonBytes": len(texts["reasons"].encode())}


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        for size in (1, 10, 100):
            print(json.dumps(measure(Path(directory), size)))

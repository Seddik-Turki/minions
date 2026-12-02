"""Compare nested MCP searches with row indices derived from packaged JSON receipts."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import subprocess
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]


class NumberToken(str):
    """Original JSON numeric spelling, kept distinct from a JSON string."""


def walk(value, path=()):
    yield path, value
    if isinstance(value, dict):
        children = value.items()
    elif isinstance(value, list):
        children = enumerate(value)
    else:
        return
    for key, child in children:
        yield from walk(child, (*path, str(key)))


def pointer(path):
    return "".join("/" + key.replace("~", "~0").replace("/", "~1") for key in path)


def literal(value, numeric):
    if isinstance(value, NumberToken):
        return str(value) if numeric else None
    if not numeric and (value is None or isinstance(value, bool)
                        or isinstance(value, str) and len(value) <= 32):
        return json.dumps(value)
    return None


def cases(rows, numeric):
    groups = defaultdict(list)
    present = Counter()
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        for path, value in walk(row):
            if len(path) < 2 or isinstance(value, (dict, list)):
                continue
            present[path] += 1
            token = literal(value, numeric)
            if token is not None:
                groups[path, token].append(index)
    for path, token in sorted(groups, key=lambda k: (-len(groups[k]), k))[:2]:
        yield path, token, groups[path, token], present[path] < len(rows)


def audit(numeric):
    inventory = "import {receiptFiles} from './benchmark-catalog.mjs'; console.log(JSON.stringify([...receiptFiles]))"
    files = json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", inventory], cwd=ROOT))
    counts = Counter(files=len(files))
    with subprocess.Popen(["node", "bin/free-sidekick.mjs", "serve"], cwd=ROOT,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf8") as server:
        try:
            for uri, filename in files:
                source = json.loads((ROOT / filename).read_bytes(), parse_int=NumberToken, parse_float=NumberToken)
                before = counts["queries"]
                for path, rows in walk(source):
                    if not isinstance(rows, list):
                        continue
                    selections = list(cases(rows, numeric))
                    counts["arrays"] += bool(selections)
                    for field, token, expected, missing in selections:
                        counts["queries"] += 1
                        counts["missing"] += missing
                        counts["paged"] += len(expected) > 20
                        start = 0
                        while True:
                            segments = [pointer(path), pointer(field), token]
                            target = uri + f"/records-by-path/{start}/" + "/".join(quote(s, safe="") for s in segments)
                            counts["requests"] += 1
                            request = dict(jsonrpc="2.0", id=counts["requests"], method="resources/read", params={"uri": target})
                            server.stdin.write(json.dumps(request) + "\n")
                            server.stdin.flush()
                            reply = json.loads(server.stdout.readline())
                            remaining = [i for i in expected if i >= start]
                            wanted = {"indices": remaining[:20], "nextStart": remaining[20] if len(remaining) > 20 else None}
                            if reply.get("id") != request["id"] or "error" in reply:
                                raise ValueError((target, reply))
                            page = json.loads(reply["result"]["contents"][0]["text"])
                            if page != wanted:
                                raise ValueError((target, wanted, page))
                            start = page["nextStart"]
                            if start is None:
                                break
                counts["coveredFiles"] += counts["queries"] > before
        finally:
            server.stdin.close()
    return dict(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--numeric", action="store_true", help="sample numeric literals instead of short strings, booleans and nulls")
    print(json.dumps(audit(parser.parse_args().numeric), indent=2))

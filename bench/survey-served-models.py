"""Locate explicit served provider/model objects in packaged benchmark receipts."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def served_objects(value, path=""):
    if isinstance(value, list):
        for i, item in enumerate(value):
            yield from served_objects(item, f"{path}/{i}")
    elif isinstance(value, dict):
        for key, item in value.items():
            pointer = path + "/" + key.replace("~", "~0").replace("/", "~1")
            if key == "served":
                candidates = enumerate(item) if isinstance(item, list) else [(None, item)]
                for index, entry in candidates:
                    if isinstance(entry, dict) and all(isinstance(entry.get(k), str) and entry[k]
                                                       for k in ("provider", "model")):
                        yield entry["provider"], entry["model"], pointer if index is None else f"{pointer}/{index}"
            yield from served_objects(item, pointer)


def report_links():
    """Return one-based BENCHMARK.md lines containing a local receipt link target."""
    result = defaultdict(list)
    for number, line in enumerate((ROOT / "BENCHMARK.md").read_text(encoding="utf-8").splitlines(), 1):
        for path in sorted(set(re.findall(r"\]\((bench/receipts/[\w.-]+\.json)\)", line))):
            result[path].append(number)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", help="include receipt names and JSON pointers for this exact model ID")
    args = parser.parse_args()
    manifest = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    paths = sorted(p for p in manifest["files"] if p.startswith("bench/receipts/") and p.endswith(".json"))
    references = defaultdict(lambda: defaultdict(list))
    covered = set()
    route_answers = []
    links = report_links() if args.model is not None else {}
    for path in paths:
        document = json.loads((ROOT / path).read_text(encoding="utf-8-sig"))
        if (args.model is not None and isinstance(document, dict) and document.get("model") == args.model
                and isinstance(document.get("route"), str) and document["route"].strip()
                and isinstance(document.get("answer"), str) and document["answer"].strip()
                and type(document.get("requests")) is int and document["requests"] > 0
                and document.get("status", "completed") == "completed"):
            route_answers.append({"receipt": path, "route": document["route"], "answerPointer": "/answer",
                                  "benchmarkLinkLines": links.get(path, [])})
        for provider, model, pointer in served_objects(document):
            references[provider, model][path].append(pointer)
            covered.add(path)
    rows = []
    for (provider, model), receipts in sorted(references.items()):
        if args.model is None or args.model == model:
            row = {"provider": provider, "model": model, "receiptFiles": len(receipts)}
            if args.model is not None:
                row["locations"] = receipts
                row["benchmarkLinkLines"] = {path: links.get(path, []) for path in receipts}
            rows.append(row)
    report = {"filesScanned": len(paths), "filesWithServedObjects": len(covered), "models": rows}
    if args.model is not None:
        report["recordedRouteAnswers"] = route_answers
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

"""Queue conflicting exact labels for a chart/question key within one ChartQA split."""
import argparse
from hashlib import sha256
import json
from pathlib import Path


def audit(paths):
    groups = {}
    sources = []
    seen = set()
    for path in paths:
        identity = path.resolve()
        if identity in seen:
            raise ValueError(f"Repeated annotation file: {path}")
        seen.add(identity)
        raw = path.read_bytes()
        rows = json.loads(raw.decode("utf-8-sig"))
        if not isinstance(rows, list):
            raise ValueError(f"Expected an annotation array in {path}")
        source = len(sources)
        sources.append({"path": str(path), "sha256": sha256(raw).hexdigest(), "rows": len(rows)})
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or not all(isinstance(row.get(k), str) for k in ("imgname", "query", "label")):
                raise ValueError(f"Expected string imgname, query and label at {path} row {index}")
            key = (row["imgname"], row["query"])
            groups.setdefault(key, []).append({"source": source, "row": index, "label": row["label"]})
    conflicts = [{"image": image, "question": question, "annotations": annotations}
                 for (image, question), annotations in groups.items()
                 if len({a["label"] for a in annotations}) > 1]
    return {"sources": sources, "distinctKeys": len(groups), "conflicts": conflicts}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotations", type=Path, nargs="+", help="annotation files sharing the same image directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--blind-review", action="store_true",
                        help="export only the image and question for each conflict, withholding reference labels")
    mode.add_argument("--blind-manifest", action="store_true",
                      help="export blind assignments with the ordered source-file SHA-256 list")
    args = parser.parse_args()
    try:
        report = audit(args.annotations)
        if args.blind_review or args.blind_manifest:
            assignments = [{"image": item["image"], "question": item["question"]} for item in report["conflicts"]]
            if args.blind_manifest:
                report = {"sourceSha256": [s["sha256"] for s in report["sources"]], "assignments": assignments}
            else:
                report = assignments
        print(json.dumps(report, separators=(",", ":")))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")

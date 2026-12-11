"""Queue conflicting exact labels for a chart/question key within one ChartQA split."""
import argparse
from decimal import Decimal, localcontext
from hashlib import sha256
import json
import re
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


def numeric_overlaps(conflicts):
    plain = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)")
    for item in conflicts:
        labels = [a["label"].strip() for a in item["annotations"]]
        if not all(plain.fullmatch(label) for label in labels):
            continue
        values = [Decimal(label) for label in labels]
        with localcontext() as context:
            # Multiplication by 0.95 or 1.05 needs at most three extra digits.
            context.prec = max(len(v.as_tuple().digits) for v in values) + 3
            bounds = [sorted((v * Decimal("0.95"), v * Decimal("1.05"))) for v in values]
        low, high = max(a for a, b in bounds), min(b for a, b in bounds)
        if low <= high:
            yield {**item, "minimum": format(low, "f"), "maximum": format(high, "f"),
                   "includesReference": any(low <= v <= high for v in values)}


def image_digests(directory, assignments):
    root = directory.resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"Expected an image directory: {directory}")
    digests = {}
    for name in dict.fromkeys(item["image"] for item in assignments):
        relative = Path(name)
        path = (root / relative).resolve(strict=True)
        if relative.anchor or not path.is_relative_to(root) or not path.is_file():
            raise ValueError(f"Expected an image file inside {directory}: {name}")
        digest = sha256()
        with path.open("rb") as image:
            for chunk in iter(lambda: image.read(1024 * 1024), b""):
                digest.update(chunk)
        digests[name] = digest.hexdigest()
    return digests


def unique_fields(pairs):
    fields = {}
    for name, value in pairs:
        if name in fields:
            raise ValueError(f"Repeated field in saved manifest: {name}")
        fields[name] = value
    return fields


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotations", type=Path, nargs="+", help="annotation files sharing the same image directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--numeric-overlap", action="store_true",
                      help="list conflicting decimal labels sharing an inclusive 5%% grading interval")
    mode.add_argument("--blind-review", action="store_true",
                        help="export only the image and question for each conflict, withholding reference labels")
    mode.add_argument("--blind-manifest", action="store_true",
                      help="export blind assignments with the ordered source-file SHA-256 list")
    mode.add_argument("--verify-blind-manifest", type=Path, metavar="FILE",
                      help="check a saved manifest against these annotation files and emit its blind assignments")
    parser.add_argument("--image-dir", type=Path, metavar="DIR",
                        help="include or verify the SHA-256 of every assigned chart in this directory")
    args = parser.parse_args()
    if args.image_dir and not (args.blind_manifest or args.verify_blind_manifest):
        parser.error("--image-dir requires --blind-manifest or --verify-blind-manifest")
    try:
        report = audit(args.annotations)
        if args.numeric_overlap:
            report["conflicts"] = list(numeric_overlaps(report["conflicts"]))
        elif args.blind_review or args.blind_manifest or args.verify_blind_manifest:
            assignments = [{"image": item["image"], "question": item["question"]} for item in report["conflicts"]]
            manifest = {"sourceSha256": [s["sha256"] for s in report["sources"]], "assignments": assignments}
            if args.image_dir:
                manifest["imageSha256"] = image_digests(args.image_dir, assignments)
            if args.verify_blind_manifest:
                saved = json.loads(args.verify_blind_manifest.read_text(encoding="utf-8-sig"),
                                   object_pairs_hook=unique_fields)
                if not isinstance(saved, dict) or saved.get("sourceSha256") != manifest["sourceSha256"]:
                    raise ValueError("Saved manifest does not match the ordered annotation file digests")
                if "imageSha256" in saved and not args.image_dir:
                    raise ValueError("Saved manifest contains image digests; supply --image-dir to verify them")
                if args.image_dir and saved.get("imageSha256") != manifest["imageSha256"]:
                    raise ValueError("Saved manifest does not match the assigned chart image digests")
                if saved != manifest:
                    raise ValueError("Saved manifest does not match the blind review assignments or fields")
            report = manifest if args.blind_manifest else assignments
        print(json.dumps(report, separators=(",", ":")))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")

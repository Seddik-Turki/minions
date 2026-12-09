"""Plan three-image handoffs from the annotated QASPER v0.3 test archive."""

import argparse
from collections import Counter, defaultdict
import hashlib
import io
import json
from pathlib import Path
import tarfile


ARCHIVE_SHA256 = "72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72"
FIGURE_MARKER = "FLOAT SELECTED: "


def plan(papers):
    batches = []
    for paper_id, paper in papers.items():
        files = defaultdict(list)
        for figure in paper["figures_and_tables"]:
            files[figure["caption"]].append(figure["file"])

        for question in paper["qas"]:
            images = {}
            for annotation in question["answers"]:
                for evidence in annotation["answer"]["evidence"]:
                    if evidence.startswith(FIGURE_MARKER):
                        filename, = files[evidence.removeprefix(FIGURE_MARKER)]
                        images[filename] = None

            roster = list(images)
            for start in range(0, len(roster), 3):
                batches.append({
                    "paperId": paper_id,
                    "questionId": question["question_id"],
                    "question": question["question"],
                    "images": roster[start:start + 3],
                })
    return batches


def assign_workers(batches, workers, balance_images=False):
    sizes = Counter(batch["paperId"] for batch in batches)
    extra = Counter()
    if balance_images:
        for batch in batches:
            extra[batch["paperId"]] += len(batch["images"]) - 1
    order = sorted(sizes, key=lambda paper: (extra[paper], sizes[paper]), reverse=True)
    loads = [(0, 0)] * min(workers, len(sizes))
    owner = {}
    for paper in order:
        worker = min(range(len(loads)), key=loads.__getitem__)
        weight, count = loads[worker]
        size = sizes[paper]
        loads[worker] = (weight + size + extra[paper], count + size)
        owner[paper] = worker + 1
    for batch in batches:
        batch["worker"] = owner[batch["paperId"]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--workers", type=int,
                        help="assign each paper to one numbered worker, largest batch counts first")
    parser.add_argument("--balance-images", action="store_true",
                        help="schedule papers with extra attachments first and balance image counts")
    args = parser.parse_args()
    if args.balance_images and args.workers is None:
        parser.error("--balance-images requires --workers")
    if args.workers is not None and args.workers < 1:
        parser.error("--workers must be a positive integer")
    try:
        raw = args.archive.read_bytes()
        if hashlib.sha256(raw).hexdigest() != ARCHIVE_SHA256:
            parser.exit(1, "Expected the pinned QASPER v0.3 test archive.\n")
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as bundle:
            with bundle.extractfile("qasper-test-v0.3.json") as source:
                papers = json.load(source)
    except OSError as exc:
        parser.exit(1, f"{exc}\n")
    batches = plan(papers)
    if args.workers is not None:
        assign_workers(batches, args.workers, args.balance_images)
    print(json.dumps({"archiveSha256": ARCHIVE_SHA256, "batches": batches},
                     separators=(",", ":")))


if __name__ == "__main__":
    main()

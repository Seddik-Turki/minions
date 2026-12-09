"""Plan three-image handoffs from the annotated QASPER v0.3 test archive."""

import argparse
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile


ARCHIVE_SHA256 = "72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72"
FIGURE_MARKER = "FLOAT SELECTED: "


def plan(papers, mixed_evidence=None, *, number_batches=False):
    batches = []
    for paper_id, paper in papers.items():
        files = defaultdict(list)
        for figure in paper["figures_and_tables"]:
            files[figure["caption"]].append(figure["file"])

        for question in paper["qas"]:
            images = {}
            for annotation in question["answers"]:
                cited_images = []
                cited_text = []
                for evidence in annotation["answer"]["evidence"]:
                    if evidence.startswith(FIGURE_MARKER):
                        caption = evidence.removeprefix(FIGURE_MARKER)
                        matches = files.get(caption, [])
                        if len(matches) != 1:
                            raise ValueError(
                                f"{paper_id} question {question['question_id']}: "
                                f"figure caption {caption!r} matches {len(matches)} figure entries"
                            )
                        filename = matches[0]
                        images[filename] = None
                        if mixed_evidence is not None:
                            cited_images.append(filename)
                    elif mixed_evidence is not None and evidence.strip():
                        cited_text.append(evidence)
                if cited_images and cited_text:
                    mixed_evidence.append({
                        "paperId": paper_id,
                        "questionId": question["question_id"],
                        "annotationId": annotation["annotation_id"],
                        "images": list(dict.fromkeys(cited_images)),
                        "textEvidence": cited_text,
                    })

            roster = list(images)
            for start in range(0, len(roster), 3):
                batch = {
                    "paperId": paper_id,
                    "questionId": question["question_id"],
                    "question": question["question"],
                    "images": roster[start:start + 3],
                }
                if number_batches:
                    batch["batchNumber"] = start // 3 + 1
                    batch["batchCount"] = (len(roster) + 2) // 3
                batches.append(batch)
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


def mixed_packet(paper, annotations):
    def encode(body):
        return json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"

    literal = encode({"paperId": paper, "annotations": annotations})
    texts = list(dict.fromkeys(text for row in annotations for text in row["textEvidence"]))
    if len(texts) == sum(len(row["textEvidence"]) for row in annotations):
        # Every string would still be sent once, plus its index and the dictionary header.
        return literal

    indices = {text: i for i, text in enumerate(texts)}
    indexed = [dict(row, textEvidence=[indices[t] for t in row["textEvidence"]])
               for row in annotations]
    return min(literal, encode({"paperId": paper, "texts": texts, "annotations": indexed}), key=len)


def minimum_byte_packets(paper, annotations, cap):
    # Prefer fewer per-packet image attachments when packet count and bytes tie.
    costs = [(0, 0, 0)]
    cuts = []
    for end in range(1, len(annotations) + 1):
        options = []
        images = set()
        for start in range(end - 1, -1, -1):
            images.update(annotations[start]["images"])
            size = len(mixed_packet(paper, annotations[start:end]))
            if size > cap:
                if start == end - 1:
                    aid = annotations[start]["annotationId"]
                    raise ValueError(f"{paper} annotation {aid} requires {size} bytes (limit {cap})")
                continue
            count, total, attachments = costs[start]
            options.append((count + 1, total + size, attachments + len(images), start))
        count, total, attachments, cut = min(options)
        costs.append((count, total, attachments))
        cuts.append(cut)

    parts = []
    end = len(annotations)
    while end:
        start = cuts[end - 1]
        parts.append(mixed_packet(paper, annotations[start:end]))
        end = start
    yield from reversed(parts)


def mixed_packet_lines(rows, max_bytes=None, minimize_bytes=False):
    papers = defaultdict(list)
    for row in rows:
        papers[row["paperId"]].append({k: v for k, v in row.items() if k != "paperId"})
    for paper, annotations in papers.items():
        packet = mixed_packet(paper, annotations)
        if max_bytes is None or len(packet) <= max_bytes:
            yield packet
            continue
        if minimize_bytes:
            yield from minimum_byte_packets(paper, annotations, max_bytes)
            continue
        start = 0
        while start < len(annotations):
            end = start + 1
            packet = mixed_packet(paper, annotations[start:end])
            if len(packet) > max_bytes:
                aid = annotations[start]["annotationId"]
                raise ValueError(f"{paper} annotation {aid} requires {len(packet)} bytes (limit {max_bytes})")
            while end < len(annotations):
                candidate = mixed_packet(paper, annotations[start:end + 1])
                if len(candidate) > max_bytes:
                    break
                packet = candidate
                end += 1
            yield packet
            start = end


def figure_call(paper, group, inline_image_names=False):
    if inline_image_names:
        return [paper, [[b["questionId"], b["batchNumber"], b["question"], b["images"]] for b in group]]
    images = list(dict.fromkeys(image for batch in group for image in batch["images"]))
    tasks = [[batch["questionId"], batch["batchNumber"], batch["question"],
              [images.index(image) for image in batch["images"]]] for batch in group]
    return [paper, images, tasks]


def shared_calls(paper, batches, limit, inline_image_names=False):
    @lru_cache(None)
    def best(pending):
        if not pending:
            return 0, 0, ()
        options = []
        for size in range(1, min(limit, len(pending)) + 1):
            for others in combinations(pending[1:], size - 1):
                group = (pending[0], *others)
                images = {image for i in group for image in batches[i]["images"]}
                if len(images) <= 3:
                    rest = tuple(i for i in pending if i not in group)
                    calls, loads, groups = best(rest)
                    options.append((calls + 1, loads + len(images), (group,) + groups))
        return min(options)

    _, _, groups = best(tuple(range(len(batches))))
    for group in groups:
        yield figure_call(paper, [batches[i] for i in group], inline_image_names)


def missing_figure_plan(papers, paper, filenames, limit, inline_image_names=False):
    if paper not in papers:
        raise ValueError(f"Unknown paper ID: {paper}")
    missing = set(filenames)
    question_blockers = defaultdict(set)
    batch_gains = Counter()
    ready, deferred = [], []
    for batch in plan({paper: papers[paper]}, number_batches=True):
        blocked = missing.intersection(batch["images"])
        if blocked:
            question_blockers[batch["questionId"]].update(blocked)
            if len(blocked) == 1:
                batch_gains.update(blocked)
            deferred.append(batch)
        else:
            ready.append(batch)
    unknown = missing.difference(*question_blockers.values())
    if unknown:
        raise ValueError(f"No figure batch in paper {paper} uses {sorted(unknown)[0]!r}")
    image_fields = {"missingImage": next(iter(missing))} if len(missing) == 1 else {"missingImages": sorted(missing)}
    if len(missing) > 1:
        question_gains = Counter(image for blockers in question_blockers.values()
                                 if len(blockers) == 1 for image in blockers)
        if not question_gains:
            question = min(question_blockers, key=lambda q: (len(question_blockers[q]), q))
            image_fields["firstQuestionRepair"] = {
                "questionId": question, "images": sorted(question_blockers[question])
            }
        image_fields["repairGains"] = [
            {"image": image, "batches": batch_gains[image], "questions": question_gains[image]}
            for image in sorted(missing)
        ]
    return {"paperId": paper, **image_fields, "deferredBatches": deferred,
            "readyCalls": list(shared_calls(paper, ready, limit, inline_image_names))}


def retry_figure_batch(papers, paper_id, question_id, number, inline_image_names=False):
    if paper_id not in papers:
        raise ValueError(f"Unknown paper ID: {paper_id}")
    for batch in plan({paper_id: papers[paper_id]}, number_batches=True):
        if batch["questionId"] == question_id and batch["batchNumber"] == number:
            return figure_call(paper_id, [batch], inline_image_names)
    raise ValueError(f"No figure batch {number} for paper {paper_id} question {question_id}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--workers", type=int,
                        help="assign each paper to one numbered worker, largest batch counts first")
    parser.add_argument("--number-batches", action="store_true",
                        help="include the one-based batch number and total per question")
    parser.add_argument("--retry-figure-batch", nargs=3, metavar=("PAPER", "QUESTION", "NUMBER"),
                        help="export one numbered task and its ordered images as a retry packet")
    parser.add_argument("--balance-images", action="store_true",
                        help="schedule papers with extra attachments first and balance image counts")
    parser.add_argument("--include-mixed-evidence", action="store_true",
                        help="include the text and images cited together by each mixed annotation")
    parser.add_argument("--mixed-evidence-jsonl", action="store_true",
                        help="emit one UTF-8 evidence packet per paper, choosing the smaller byte length")
    parser.add_argument("--max-packet-bytes", type=int,
                        help="split JSONL packets between annotations, including the final LF in the limit")
    parser.add_argument("--minimize-bytes", action="store_true",
                        help="with --mixed-evidence-jsonl and --max-packet-bytes, preserve annotation order and "
                             "minimize packet count, then total UTF-8 bytes, then image attachments across packets")
    parser.add_argument("--paper-id", action="append", metavar="ID",
                        help="export mixed evidence only for the selected paper (repeatable, archive order)")
    parser.add_argument("--shared-figure-calls", type=int, metavar="MAX_BATCHES",
                        help="export one JSON line per shared call with at most three distinct images")
    parser.add_argument("--missing-figure", action="append", nargs=2, metavar=("PAPER", "FILENAME"),
                        help="with --shared-figure-calls, report ready calls and deferred batches (repeat for images in the same paper)")
    parser.add_argument("--inline-image-names", action="store_true",
                        help="in shared calls and retries, put filenames in each task and derive attachment order by first use")
    parser.add_argument("--include-image-roster", action="store_true",
                        help="include distinct requested filenames per paper in the figure plan")
    args = parser.parse_args()
    if args.missing_figure and args.shared_figure_calls is None:
        parser.error("--missing-figure requires --shared-figure-calls")
    if args.include_image_roster and (args.shared_figure_calls is not None or args.retry_figure_batch or args.mixed_evidence_jsonl):
        parser.error("--include-image-roster applies only to figure batch plans")
    if args.inline_image_names and args.shared_figure_calls is None and not args.retry_figure_batch:
        parser.error("--inline-image-names requires --shared-figure-calls or --retry-figure-batch")
    if args.shared_figure_calls is not None:
        if args.shared_figure_calls < 1:
            parser.error("--shared-figure-calls requires a positive batch limit")
        if args.retry_figure_batch or args.workers is not None or args.include_mixed_evidence or args.mixed_evidence_jsonl:
            parser.error("--shared-figure-calls exports standalone packets and cannot combine with other output modes")
    if args.retry_figure_batch:
        paper_id, question_id, raw_number = args.retry_figure_batch
        try:
            number = int(raw_number)
        except ValueError:
            parser.error("figure batch number must be a positive integer")
        if number < 1:
            parser.error("figure batch number must be a positive integer")
        if args.workers is not None or args.include_mixed_evidence or args.mixed_evidence_jsonl:
            parser.error("--retry-figure-batch produces a standalone packet and cannot combine with plan options")
    if args.number_batches and args.mixed_evidence_jsonl:
        parser.error("--number-batches applies only to figure batch plans")
    if args.minimize_bytes and args.max_packet_bytes is None:
        parser.error("--minimize-bytes requires --max-packet-bytes")
    if args.paper_id and not args.mixed_evidence_jsonl:
        parser.error("--paper-id requires --mixed-evidence-jsonl")
    if args.max_packet_bytes is not None and (not args.mixed_evidence_jsonl or args.max_packet_bytes < 1):
        parser.error("--max-packet-bytes requires --mixed-evidence-jsonl and a positive integer")
    if args.mixed_evidence_jsonl and (args.include_mixed_evidence or args.workers is not None or args.balance_images):
        parser.error("--mixed-evidence-jsonl produces standalone packets and cannot combine with plan options")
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
    if args.retry_figure_batch:
        try:
            packet = retry_figure_batch(papers, paper_id, question_id, number, args.inline_image_names)
        except ValueError as exc:
            parser.exit(1, f"{exc}\n")
        sys.stdout.buffer.write((json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        return
    if args.paper_id:
        selected = set(args.paper_id)
        missing = selected.difference(papers)
        if missing:
            parser.exit(1, f"Unknown paper ID: {', '.join(sorted(missing))}\n")
        papers = {key: value for key, value in papers.items() if key in selected}
    if args.missing_figure:
        try:
            paper, _ = args.missing_figure[0]
            if any(p != paper for p, _ in args.missing_figure):
                parser.error("all --missing-figure arguments must name the same paper")
            filenames = [name for _, name in args.missing_figure]
            report = missing_figure_plan(papers, paper, filenames, args.shared_figure_calls, args.inline_image_names)
        except ValueError as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(report, separators=(",", ":")))
        return
    mixed_evidence = [] if args.include_mixed_evidence or args.mixed_evidence_jsonl else None
    try:
        batches = plan(papers, mixed_evidence, number_batches=args.number_batches or args.shared_figure_calls is not None)
        if args.mixed_evidence_jsonl:
            packets = list(mixed_packet_lines(mixed_evidence, args.max_packet_bytes, args.minimize_bytes))
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    if args.mixed_evidence_jsonl:
        sys.stdout.buffer.writelines(packets)
        return
    if args.shared_figure_calls is not None:
        by_paper = defaultdict(list)
        for batch in batches:
            by_paper[batch["paperId"]].append(batch)
        for paper, group in by_paper.items():
            for packet in shared_calls(paper, group, args.shared_figure_calls, args.inline_image_names):
                sys.stdout.buffer.write((json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        return
    if args.workers is not None:
        assign_workers(batches, args.workers, args.balance_images)
    report = {"archiveSha256": ARCHIVE_SHA256, "batches": batches}
    if args.include_image_roster:
        roster = defaultdict(dict)
        for batch in batches:
            roster[batch["paperId"]].update(dict.fromkeys(batch["images"]))
        report["imageRoster"] = {paper: list(names) for paper, names in roster.items()}
    if mixed_evidence is not None:
        report["mixedEvidence"] = mixed_evidence
    print(json.dumps(report, separators=(",", ":")))


if __name__ == "__main__":
    main()

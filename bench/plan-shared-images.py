"""Pack [paper ID, question ID, ordered image filenames] rows into worker assignments."""
import argparse
from collections import defaultdict
import hashlib
import heapq
from fractions import Fraction
from itertools import combinations
import json
import re
import sys
from pathlib import Path


def pack_single_image_questions(paper, questions, limit, cap):
    by_image = defaultdict(list)
    for question, images in questions.items():
        if len(images) != 1:
            raise ValueError("--minimize-attachments requires one distinct image per question")
        by_image[images[0]].append(question)
    chunks = [(image, ids[i:i+cap]) for image, ids in by_image.items() for i in range(0, len(ids), cap)]
    packets = []
    open_packets = []
    for image, ids in sorted(chunks, key=lambda chunk: -len(chunk[1])):
        eligible = (p for p in open_packets if len(p["questions"]) + len(ids) <= cap)
        packet = max(eligible, key=lambda p: len(p["questions"]), default=None)
        if packet is None:
            packet = {"paper": paper, "images": [], "questions": []}
            packets.append(packet)
            open_packets.append(packet)
        slot = len(packet["images"])
        packet["images"].append(image)
        packet["questions"].extend([q, [slot]] for q in ids)
        if slot + 1 == limit or len(packet["questions"]) == cap:
            open_packets.remove(packet)
    return packets


def reviewer_answers(reply, papers):
    if not isinstance(reply, list):
        raise ValueError("Expected an array of reviewer answers")
    answers = {}
    for row in reply:
        if not isinstance(row, list) or len(row) != 3 or not all(isinstance(v, str) and v.strip() for v in row):
            raise ValueError("Expected nonblank [paper ID, question ID, answer string]")
        paper, question, answer = row
        if question not in papers.get(paper, {}):
            raise ValueError(f"Unknown reviewer question: {paper}/{question}")
        if (paper, question) in answers:
            raise ValueError(f"Repeated reviewer question: {paper}/{question}")
        answers[paper, question] = answer
    return answers


def audit_ids(report, worker):
    if worker < 1 or not isinstance(report, dict) or not isinstance(report.get("assignments"), list):
        raise ValueError("Expected a positive worker number and a saved audit with assignments")
    shares = {}
    for row in report["assignments"]:
        if not isinstance(row, dict) or type(row.get("worker")) is not int or row["worker"] < 1:
            raise ValueError("Invalid worker in audit assignments")
        ids = row.get("ids")
        if not isinstance(ids, list) or not all(isinstance(q, str) and q.strip() for q in ids):
            raise ValueError("Expected an array of nonblank audit IDs")
        if row["worker"] in shares or len(set(ids)) != len(ids):
            raise ValueError("Repeated worker or repeated ID within a worker assignment")
        shares[row["worker"]] = set(ids)
    selected = report.get("selectedIds")
    if (not isinstance(selected, list) or not all(isinstance(q, str) for q in selected)
            or len(set(selected)) != len(selected) or set(selected) != set().union(*shares.values())):
        raise ValueError("Assigned IDs differ from the distinct selected IDs")
    if worker not in shares:
        raise ValueError(f"No saved assignment for worker {worker}")
    return shares[worker]


def disputed_images(papers, disputes):
    if not isinstance(disputes, list):
        raise ValueError("Expected an array of disputed [paper ID, question ID] pairs")
    touched = defaultdict(set)
    for pair in disputes:
        if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(k, str) for k in pair):
            raise ValueError("Expected a disputed [paper ID, question ID] pair")
        paper, question = pair
        if question not in papers.get(paper, {}):
            raise ValueError(f"Unknown disputed question: {paper}/{question}")
        touched[paper].update(papers[paper][question])
    return touched


def plan(rows, limit, max_questions=None, *, minimize_attachments=False, disputes=None, replies=None,
         selected_ids=None, completed_disputes=None, accepted_figures=None):
    if max_questions is not None and (type(max_questions) is not int or max_questions < 1):
        raise ValueError("Question limit must be a positive integer")
    if type(limit) is not int or limit < 1:
        raise ValueError("Image limit must be a positive integer")
    if not isinstance(rows, list):
        raise ValueError("Expected an array of visual question rows")
    papers = {}
    for row in rows:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError("Expected [paper ID, question ID, ordered image filenames]")
        paper, question, images = row
        if not all(isinstance(key, str) and key for key in (paper, question)):
            raise ValueError("Expected nonempty string paper and question IDs")
        if not isinstance(images, list) or not images or not all(isinstance(f, str) and f for f in images):
            raise ValueError(f"Expected at least one image filename for {paper}/{question}")
        questions = papers.setdefault(paper, {})
        if question in questions:
            raise ValueError(f"Repeated question in {paper}: {question}")
        questions[question] = list(dict.fromkeys(images))

    accepted = defaultdict(set)
    if accepted_figures is not None:
        if not isinstance(accepted_figures, list):
            raise ValueError("Expected an array of accepted [paper, question, image] entries")
        for entry in accepted_figures:
            if not isinstance(entry, list) or len(entry) != 3 or not all(isinstance(k, str) for k in entry):
                raise ValueError("Expected an accepted [paper, question, image] entry")
            paper, question, image = entry
            if image not in papers.get(paper, {}).get(question, ()):
                raise ValueError(f"Unknown accepted figure: {paper}/{question}/{image}")
            accepted[paper, question].add(image)

    if selected_ids is not None:
        found = set()
        selected = {}
        for paper, questions in papers.items():
            keep = {q: images for q, images in questions.items() if q in selected_ids}
            if found.intersection(keep):
                raise ValueError("A selected audit ID identifies questions in multiple papers")
            if keep:
                selected[paper] = keep
                found.update(keep)
        if selected_ids - found:
            raise ValueError(f"Unknown audit question: {min(selected_ids - found)}")
        papers = selected
    if replies is not None:
        if disputes is not None or len(replies) != 2:
            raise ValueError("Supply two reviewer replies or one dispute list")
        left, right = (reviewer_answers(reply, papers) for reply in replies)
        disputes = [[p, q] for p, questions in papers.items() for q in questions
                    if (p, q) not in left or left[p, q] != right.get((p, q))]
    if disputes is not None:
        touched = disputed_images(papers, disputes)
        previous = disputed_images(papers, completed_disputes) if completed_disputes is not None else {}
        papers = {p: {q: images for q, images in questions.items()
                      if not touched[p].isdisjoint(images) and (p not in previous or previous[p].isdisjoint(images))}
                  for p, questions in papers.items() if p in touched}

    packets = []
    for paper, questions in papers.items():
        if accepted:
            questions = {q: [f for f in files if f not in accepted[paper, q]]
                         for q, files in questions.items()}
            questions = {q: files for q, files in questions.items() if files}
        if not questions:
            continue
        if minimize_attachments:
            packets.extend(pack_single_image_questions(paper, questions, limit, max_questions or len(questions)))
            continue
        order = sorted(questions.values(), key=len, reverse=True)
        roster = list(dict.fromkeys(image for images in order for image in images))
        batches = [{"paper": paper, "images": roster[i:i+limit], "questions": []}
                   for i in range(0, len(roster), limit)]
        positions = {image: divmod(i, limit) for i, image in enumerate(roster)}
        for question, images in questions.items():
            slots = {}
            for image in images:
                batch, index = positions[image]
                slots.setdefault(batch, []).append(index)
            for batch, indices in slots.items():
                batches[batch]["questions"].append([question, indices])
        for packet in batches:
            entries = packet["questions"]
            if max_questions is None or len(entries) <= max_questions:
                packets.append(packet)
                continue
            for start in range(0, len(entries), max_questions):
                chunk = entries[start:start + max_questions]
                used = sorted({slot for _, slots in chunk for slot in slots})
                remap = {old: new for new, old in enumerate(used)}
                packets.append({
                    "paper": paper,
                    "images": [packet["images"][slot] for slot in used],
                    "questions": [[q, [remap[slot] for slot in slots]] for q, slots in chunk],
                })
    return packets


def single_loss_plan(rows, cap, max_lost, workers=None):
    """Minimize single-image dispatches, then question entries, for any one missing reply."""
    if type(cap) is not int or cap < 1:
        raise ValueError("Question limit must be a positive integer")
    if type(max_lost) is not int or max_lost < 0:
        raise ValueError("Loss allowance must be a nonnegative integer")
    if workers is not None and (type(workers) is not int or workers < 2 or max_lost != 0):
        raise ValueError("Worker placement requires at least two workers and zero allowed loss")
    result = []
    for chart in plan(rows, 1):
        questions = chart["questions"]
        n = len(questions)
        # k packets hold at most k*cap entries and k*min(cap,max_lost) single-copy entries.
        width = cap + min(cap, max_lost)
        k = (2*n + width - 1) // width
        if n > max_lost:
            k = max(k, 2)
        if workers == 2:
            # Each worker must cover all n entries by itself.
            k = 2 * ((n + cap - 1) // cap)
        singles = min(n, k*max_lost)
        packets = [{"dispatch": len(result)+i+1, "paper": chart["paper"],
                    "images": chart["images"], "questions": []} for i in range(k)]
        if workers is not None:
            # Copies occupy adjacent packets on a ring, including the last/first boundary.
            for i, packet in enumerate(packets):
                slot = i % workers
                if i == k-1 and slot == 0:
                    slot = 1
                packet["worker"] = (len(result) + slot) % workers + 1
        cursor = 0
        for i, entry in enumerate(questions):
            for _ in range(1 if i < singles else 2):
                packets[cursor]["questions"].append(entry)
                cursor = (cursor+1) % k
        result.extend(packets)
    return result


def provider_loss_plan(rows, cap, providers):
    """Keep both copies on distinct providers and rotate among each provider's workers."""
    slots = {}
    for worker, name in enumerate(providers, 1):
        if not name or name != name.strip():
            raise ValueError("Expected a provider name without leading or trailing whitespace")
        slots.setdefault(name, []).append(worker)
    if len(slots) < 2:
        raise ValueError("Provider placement requires at least two distinct provider names")
    names = list(slots)
    assigned = dict.fromkeys(names, 0)
    packets = single_loss_plan(rows, cap, 0, workers=len(names))
    for packet in packets:
        name = names[packet["worker"] - 1]
        workers = slots[name]
        packet["provider"] = name
        packet["worker"] = workers[assigned[name] % len(workers)]
        assigned[name] += 1
    return packets


def packet_body(packet):
    return (json.dumps(packet, separators=(",", ":")) + "\n").encode("ascii")


def changes(previous, current):
    old_bodies = {packet_body(packet) for packet in previous}
    old_images = {(packet["paper"], image) for packet in previous for image in packet["images"]}
    result = []
    for packet in current:
        body = packet_body(packet)
        if body not in old_bodies:
            result.append({"sha256": hashlib.sha256(body).hexdigest(), "paper": packet["paper"],
                           "newImages": [name for name in packet["images"]
                                         if (packet["paper"], name) not in old_images]})
    return result


def optimal_queue(questions, costs, needed, budget):
    """Maximize newly complete questions, then minimize attachment count."""
    # Only packets that share an unfinished question can affect one another's score.
    unseen = set(range(len(questions)))
    states = {0: (0, ())}
    for start in range(len(questions)):
        if start not in unseen:
            continue
        unseen.remove(start)
        stack = [start]
        indices = []
        keys = set()
        while stack:
            i = stack.pop()
            indices.append(i)
            for key in questions[i]:
                if key not in keys:
                    keys.add(key)
                    neighbors = needed[key] & unseen
                    unseen.difference_update(neighbors)
                    stack.extend(neighbors)
        indices.sort()
        local = {0: (0, ())}
        for width in range(1, min(len(indices), budget // min(costs[i] for i in indices)) + 1):
            for choice in combinations(indices, width):
                cost = sum(costs[i] for i in choice)
                if cost > budget:
                    continue
                selected = set(choice)
                score = sum(needed[key] <= selected for key in keys)
                if cost not in local or score > local[cost][0]:
                    local[cost] = score, choice
        merged = {}
        for used, (score, prior) in states.items():
            for cost, (extra, choice) in local.items():
                total = used + cost
                if total <= budget and (total not in merged or score + extra > merged[total][0]):
                    merged[total] = score + extra, prior + choice
        states = merged
    best = max(states, key=lambda cost: (states[cost][0], -cost))
    return sorted(states[best][1])


def pending_order(packets, completed, prioritize, image_budget=None, *, exact=False):
    digests = []
    questions = []
    costs = []
    for packet in packets:
        digest = hashlib.sha256(packet_body(packet)).hexdigest()
        if digest not in completed:
            digests.append(digest)
            costs.append(len(packet["images"]))
            questions.append([(packet["paper"], q) for q, _ in packet["questions"]])
    if not prioritize and image_budget is None:
        return digests

    needed = defaultdict(set)
    for i, keys in enumerate(questions):
        for key in keys:
            needed[key].add(i)
    if exact:
        if sum(costs) <= image_budget:
            return digests
        return [digests[i] for i in optimal_queue(questions, costs, needed, image_budget)]
    gains = [sum(len(needed[key]) == 1 for key in keys) for keys in questions]
    def priority(i):
        return -gains[i] if image_budget is None else Fraction(-gains[i], costs[i])

    queue = [(priority(i), i) for i in range(len(gains))]
    heapq.heapify(queue)
    ordered = []
    while queue:
        score, i = heapq.heappop(queue)
        if score != priority(i):
            continue
        if image_budget is not None:
            if costs[i] > image_budget:
                continue
            image_budget -= costs[i]
        ordered.append(digests[i])
        for key in questions[i]:
            remaining = needed[key]
            remaining.remove(i)
            if len(remaining) == 1:
                last = next(iter(remaining))
                gains[last] += 1
                heapq.heappush(queue, (priority(last), last))
    return ordered


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roster", type=Path)
    parser.add_argument("--expect-roster-sha256", metavar="HEX",
                        help="verify the current visual roster's exact file bytes before planning")
    parser.add_argument("--max-images", type=int, default=3)
    parser.add_argument("--minimize-attachments", action="store_true",
                        help="Pack each single-image question roster using the fewest chart attachments")
    parser.add_argument("--max-questions", type=int, metavar="COUNT",
                        help="Split packets after this many question IDs and attach only the images they use")
    parser.add_argument("--previous-max-questions", type=int, metavar="COUNT",
                        help="Question limit used for the previous roster (default: unlimited)")
    parser.add_argument("--previous-max-images", type=int, metavar="COUNT",
                        help="Image limit used for the previous roster (defaults to --max-images)")
    parser.add_argument("--finish-questions-first", action="store_true",
                        help="With --pending-after, prioritize packets completing the most questions")
    parser.add_argument("--retry-image-budget", type=int, metavar="COUNT",
                        help="With --pending-after, maximize immediate question completions per image within this allowance")
    parser.add_argument("--exact-image-budget", action="store_true",
                        help="Optimize the entire retry budget by searching sets of packets linked by shared questions")
    mode = parser.add_mutually_exclusive_group()
    selection = parser.add_mutually_exclusive_group()
    placement = parser.add_mutually_exclusive_group()
    placement.add_argument("--worker-provider", action="append", metavar="NAME",
                           help="Repeat once per worker in slot order to survive one provider outage")
    placement.add_argument("--workers", type=int, metavar="COUNT",
                        help="With --max-lost-questions 0, place copies to survive any one worker outage")
    mode.add_argument("--max-lost-questions", type=int, metavar="COUNT",
                      help="Plan single-image dispatches to bound incomplete questions after one missing reply")
    mode.add_argument("--list-packet-digests", action="store_true",
                      help="List packet SHA-256 values in dispatch order")
    mode.add_argument("--pending-after", type=Path, metavar="COMPLETED_JSON",
                      help="List current packet digests absent from a JSON array of completed digests")
    mode.add_argument("--packet-sha256", metavar="HEX", help="Export the matching packet as compact JSON with LF")
    mode.add_argument("--changed-since", type=Path, metavar="PREVIOUS_ROSTER",
                      help="List changed current packet digests and paper-local filenames new to the roster")
    selection.add_argument("--review-disputes", type=Path, metavar="DISPUTES_JSON",
                      help="pack all questions sharing a paper-local image with a disputed question")
    parser.add_argument("--accepted-figures", type=Path, metavar="TRIPLES_JSON",
                        help="With --review-disputes, exclude accepted [paper, question, image] evidence")
    parser.add_argument("--completed-disputes", type=Path, metavar="PREVIOUS_JSON",
                        help="With --review-disputes, omit questions fully reviewed by a previous dispute queue")
    selection.add_argument("--compare-reviewers", type=Path, nargs=2, metavar=("LEFT", "RIGHT"),
                      help="build image review packets for missing or unequal answer strings")
    selection.add_argument("--audit-worker", nargs=2, metavar=("AUDIT_JSON", "WORKER"),
                      help="pack only the globally unique question IDs assigned to this worker by the review sampler")
    args = parser.parse_args()
    if args.accepted_figures is not None and args.review_disputes is None:
        parser.error("--accepted-figures requires --review-disputes")
    if args.completed_disputes is not None and args.review_disputes is None:
        parser.error("--completed-disputes requires --review-disputes")
    if any((args.review_disputes, args.compare_reviewers, args.audit_worker)) and (
            args.changed_since is not None or args.max_lost_questions is not None):
        parser.error("Review selection cannot be combined with --changed-since or --max-lost-questions")
    if args.minimize_attachments and args.max_lost_questions is not None:
        parser.error("--minimize-attachments is incompatible with replicated dispatch planning")
    if args.worker_provider and args.max_lost_questions != 0:
        parser.error("--worker-provider requires --max-lost-questions 0")
    if args.workers is not None and (args.workers < 2 or args.max_lost_questions != 0):
        parser.error("--workers requires at least two workers and --max-lost-questions 0")
    if args.exact_image_budget and args.retry_image_budget is None:
        parser.error("--exact-image-budget requires --retry-image-budget")
    if args.exact_image_budget and args.finish_questions_first:
        parser.error("Choose either exact budget selection or immediate-gain ordering")
    if args.retry_image_budget is not None and (args.retry_image_budget < 0 or args.pending_after is None):
        parser.error("--retry-image-budget requires --pending-after and a nonnegative count")
    if args.finish_questions_first and args.pending_after is None:
        parser.error("--finish-questions-first requires --pending-after")
    if args.previous_max_questions is not None and args.changed_since is None:
        parser.error("--previous-max-questions requires --changed-since")
    if args.previous_max_images is not None and args.changed_since is None:
        parser.error("--previous-max-images requires --changed-since")
    try:
        raw = args.roster.read_bytes()
        if args.expect_roster_sha256 is not None:
            if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_roster_sha256):
                raise ValueError("Expected a 64-digit hexadecimal roster SHA-256")
            if hashlib.sha256(raw).hexdigest() != args.expect_roster_sha256.lower():
                raise ValueError("Visual roster SHA-256 differs")
        rows = json.loads(raw.decode("utf-8-sig"))
        if args.max_lost_questions is not None:
            if args.max_images != 1 or args.max_questions is None:
                parser.error("--max-lost-questions requires --max-images 1 and --max-questions COUNT")
            if args.worker_provider:
                packets = provider_loss_plan(rows, args.max_questions, args.worker_provider)
            else:
                packets = single_loss_plan(rows, args.max_questions, args.max_lost_questions, args.workers)
        else:
            disputes = None
            if args.review_disputes is not None:
                disputes = json.loads(args.review_disputes.read_text(encoding="utf-8-sig"))
                if disputes is None:
                    raise ValueError("Expected an array of disputed [paper ID, question ID] pairs")
            accepted_figures = None
            if args.accepted_figures is not None:
                accepted_figures = json.loads(args.accepted_figures.read_text(encoding="utf-8-sig"))
                if accepted_figures is None:
                    raise ValueError("Expected an array of accepted [paper, question, image] entries")
            completed_disputes = None
            if args.completed_disputes is not None:
                completed_disputes = json.loads(args.completed_disputes.read_text(encoding="utf-8-sig"))
                if completed_disputes is None:
                    raise ValueError("Expected an array of completed dispute pairs")
            selected_ids = None
            if args.audit_worker:
                path, worker = args.audit_worker
                selected_ids = audit_ids(json.loads(Path(path).read_text(encoding="utf-8-sig")), int(worker))
            packets = plan(rows, args.max_images, args.max_questions, selected_ids=selected_ids,
                           minimize_attachments=args.minimize_attachments, disputes=disputes,
                           completed_disputes=completed_disputes, accepted_figures=accepted_figures,
                           replies=([json.loads(path.read_text(encoding="utf-8-sig"))
                                     for path in args.compare_reviewers] if args.compare_reviewers else None))
        if args.changed_since is not None:
            previous_rows = json.loads(args.changed_since.read_text(encoding="utf-8-sig"))
            previous_limit = args.max_images if args.previous_max_images is None else args.previous_max_images
            previous = plan(previous_rows, previous_limit, args.previous_max_questions,
                            minimize_attachments=args.minimize_attachments)
            print(json.dumps(changes(previous, packets), separators=(",", ":")))
        elif args.pending_after is not None:
            entries = json.loads(args.pending_after.read_text(encoding="utf-8-sig"))
            if not isinstance(entries, list) or not all(
                    isinstance(entry, str) and re.fullmatch(r"[0-9a-fA-F]{64}", entry) for entry in entries):
                raise ValueError("Expected a JSON array of completed packet SHA-256 strings")
            completed = {entry.lower() for entry in entries}
            queue = pending_order(packets, completed, args.finish_questions_first, args.retry_image_budget,
                                  exact=args.exact_image_budget)
            print(json.dumps(queue, separators=(",", ":")))
        elif args.list_packet_digests or args.packet_sha256 is not None:
            expected = args.packet_sha256
            if expected is not None and not re.fullmatch(r"[0-9a-fA-F]{64}", expected):
                raise ValueError("Expected a 64-digit hexadecimal packet SHA-256")
            digests = []
            for packet in packets:
                body = packet_body(packet)
                digest = hashlib.sha256(body).hexdigest()
                if expected is not None and digest == expected.lower():
                    sys.stdout.buffer.write(body)
                    break
                digests.append(digest)
            else:
                if expected is not None:
                    raise ValueError("Packet SHA-256 absent from this plan")
                print(json.dumps(digests, separators=(",", ":")))
        else:
            print(json.dumps(packets, separators=(",", ":")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")

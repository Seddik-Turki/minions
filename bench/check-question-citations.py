"""Check a worker's [questionId, citedTableSlots] rows against a research packet."""
import argparse
import json
from pathlib import Path


def valid_refs(slots, universe):
    return (isinstance(slots, list) and
            all(type(slot) is int and slot in universe for slot in slots) and
            len(set(slots)) == len(slots))


def check(packet, reply, *, paper_positions=False):
    if not isinstance(packet, dict) or not isinstance(packet.get("passages"), list):
        raise ValueError("Expected a packet with a passages table")
    positions = set()
    for row in packet["passages"]:
        if (not isinstance(row, list) or len(row) != 2 or type(row[0]) is not int or
                row[0] < 0 or row[0] in positions or not isinstance(row[1], str)):
            raise ValueError("Invalid or repeated passage position")
        positions.add(row[0])
    slots = range(len(positions))
    reply_ids = positions if paper_positions else slots
    if not isinstance(packet.get("questions"), list):
        raise ValueError("Expected a questions array")
    allowed = {}
    for row in packet["questions"]:
        if (not isinstance(row, list) or len(row) != 3 or not isinstance(row[0], str) or
                not row[0] or row[0] in allowed or not isinstance(row[1], str) or not valid_refs(row[2], slots)):
            raise ValueError("Invalid question assignment or repeated question ID")
        allowed[row[0]] = {packet["passages"][slot][0] for slot in row[2]} if paper_positions else set(row[2])

    if not isinstance(reply, list):
        raise ValueError("Expected an array of citation replies")
    received = {}
    for row in reply:
        if (not isinstance(row, list) or len(row) != 2 or not isinstance(row[0], str) or
                row[0] not in allowed or row[0] in received):
            raise ValueError("Invalid, foreign or repeated reply ID")
        received[row[0]] = row[1]

    kept, retry = [], []
    for qid, scope in allowed.items():
        if qid not in received:
            retry.append([qid, "missing"])
        elif not valid_refs(received[qid], reply_ids):
            retry.append([qid, "invalid positions" if paper_positions else "invalid slots"])
        elif not scope.issuperset(received[qid]):
            retry.append([qid, "outside question scope"])
        else:
            kept.append([qid, received[qid]])
    return {"kept": kept, "retry": retry}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path)
    parser.add_argument("reply", type=Path)
    parser.add_argument("--paper-positions", action="store_true",
                        help="interpret reply citations as paper positions from the first column of the passage table")
    args = parser.parse_args()
    try:
        result = check(json.loads(args.packet.read_text(encoding="utf-8-sig")),
                       json.loads(args.reply.read_text(encoding="utf-8-sig")), paper_positions=args.paper_positions)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, separators=(",", ":")))
    parser.exit(3 if result["retry"] else 0)

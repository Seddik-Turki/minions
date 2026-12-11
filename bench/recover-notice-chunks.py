"""Recover one assigned wheel notice from saved --notice-offset replies."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Repeated JSON field: {key}")
        result[key] = value
    return result


def recover(assignment, replies, *, include_missing_ranges=False):
    if (not isinstance(assignment, dict) or set(assignment) != {"wheel", "sha256", "paths"}
            or not isinstance(assignment["wheel"], str) or not assignment["wheel"]
            or not isinstance(assignment["sha256"], str)
            or not re.fullmatch("[0-9a-f]{64}", assignment["sha256"])
            or not isinstance(assignment["paths"], list) or not assignment["paths"]
            or not all(isinstance(path, str) and path for path in assignment["paths"])):
        raise ValueError("Expected an assignment with wheel, lowercase sha256 and notice paths")
    chunks = {}
    total = None
    for part in replies:
        if not isinstance(part, dict) or any(part.get(k) != v for k, v in assignment.items()):
            raise ValueError("Chunk does not match the assigned wheel, digest and paths")
        start, end, length = (part.get(k) for k in ("start", "end", "total"))
        text = part.get("text")
        if (any(type(n) is not int for n in (start, end, length))
                or not 0 <= start <= end <= length or (start == end and end != length)
                or not isinstance(text, str) or len(text) != end - start):
            raise ValueError("Invalid chunk range or text length")
        text.encode("utf-8")
        if total is not None and total != length:
            raise ValueError("Inconsistent total length")
        total = length
        if chunks.setdefault(start, (end, text)) != (end, text):
            raise ValueError("Conflicting chunks at the same offset")
    gaps = []
    cursor = 0
    for start, (end, _) in sorted(chunks.items()):
        if start < cursor:
            raise ValueError("Overlapping chunks")
        if start > cursor:
            gaps.append([cursor, start])
        cursor = end
    if total is None or cursor < total:
        gaps.append([cursor, total])
    if gaps:
        result = {"complete": False, "nextOffset": gaps[0][0]}
        if include_missing_ranges:
            result["missingRanges"] = gaps
        return result
    text = "".join(chunks[start][1] for start in sorted(chunks))
    if hashlib.sha256(text.encode("utf-8")).hexdigest() != assignment["sha256"]:
        raise ValueError("Reconstructed notice SHA-256 differs")
    result = {"complete": True, "text": text}
    if include_missing_ranges:
        result["missingRanges"] = []
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assignment", type=Path, help="trusted JSON object with wheel, sha256 and ordered paths")
    parser.add_argument("replies", type=Path, help="UTF-8 JSONL file of complete chunk replies, possibly empty")
    parser.add_argument("--missing-ranges", action="store_true",
                        help="include half-open missing code-point ranges (null end until a chunk arrives)")
    args = parser.parse_args()
    try:
        spec = json.loads(args.assignment.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
        with args.replies.open(encoding="utf-8-sig") as stream:
            replies = (json.loads(line, object_pairs_hook=unique_fields) for line in stream)
            result = recover(spec, replies, include_missing_ranges=args.missing_ranges)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf-8"))

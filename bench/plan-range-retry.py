"""Plan one retry for a contiguous download containing required byte spans."""
import argparse
import json
from pathlib import Path


def plan(spans, received, discard_partial=False):
    if not isinstance(spans, list) or not spans:
        raise ValueError("Expected a nonempty array of [start, end) byte spans")
    previous_end = 0
    for span in spans:
        if (not isinstance(span, list) or len(span) != 2 or
                any(type(value) is not int for value in span)):
            raise ValueError("Each byte span needs two integer offsets")
        start, end = span
        if start < previous_end or end <= start:
            raise ValueError("Byte spans must be positive-length, ordered and nonoverlapping")
        previous_end = end

    base, limit = spans[0][0], spans[-1][1]
    if not 0 <= received <= limit - base:
        raise ValueError("Received byte count is outside the original response")
    stop = base + received
    complete = next((i for i, (_, end) in enumerate(spans) if end > stop), len(spans))
    retry = None
    keep = 0
    if complete < len(spans):
        start = spans[complete][0]
        if not discard_partial:
            keep = max(0, stop - start)
        retry = [start + keep, limit]
    return {"completeSpans": complete, "retainPartialBytes": keep, "retrySpan": retry}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("spans", type=Path, help="JSON array of absolute half-open byte ranges in request order")
    parser.add_argument("--received", type=int, required=True, help="contiguous bytes received from the first span start")
    parser.add_argument("--discard-partial", action="store_true", help="restart the first incomplete span from its start")
    args = parser.parse_args()
    try:
        spans = json.loads(args.spans.read_text(encoding="utf-8-sig"))
        print(json.dumps(plan(spans, args.received, args.discard_partial)))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")

"""Reassemble QASPER passage pages and report uncovered character ranges."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path


def reassemble(passage_id, length, pages, expected_digest=None):
    if length < 0 or not passage_id:
        raise ValueError("Expected a passage ID and nonnegative character length")
    if expected_digest is not None and not re.fullmatch(r"[0-9a-fA-F]{64}", expected_digest):
        raise ValueError("Expected a 64-digit SHA-256")
    spans = []
    for page in pages:
        if not isinstance(page, dict) or page.get("id") != passage_id:
            raise ValueError("Unexpected passage ID")
        start, end, total = (page.get(field) for field in ("start", "end", "length"))
        text = page.get("text")
        if (any(type(n) is not int for n in (start, end, total)) or total != length
                or not 0 <= start <= end <= length or not isinstance(text, str) or len(text) != end - start):
            raise ValueError("Invalid passage page coordinates or text length")
        spans.append((start, end, text))

    # Concatenate only new suffixes, then check every overlapping page against the result.
    skipped = 0
    covered = 0
    missing = []
    fragments = []
    checks = []
    for start, end, text in sorted(spans):
        if start == end:
            continue
        if start > covered:
            missing.append([covered, start])
            skipped += start - covered
        checks.append((start - skipped, text))
        if end > covered:
            fragments.append(text[max(0, covered - start):])
            covered = end
    if covered < length:
        missing.append([covered, length])
    joined = "".join(fragments)
    for offset, text in checks:
        if not joined.startswith(text, offset):
            raise ValueError("Conflicting passage pages")
    if missing:
        return {"id": passage_id, "missingRanges": missing}
    if expected_digest and hashlib.sha256(joined.encode("utf-8")).hexdigest() != expected_digest.lower():
        raise ValueError("Reassembled passage SHA-256 differs")
    return {"id": passage_id, "text": joined}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("passage_id")
    parser.add_argument("length", type=int, help="expected passage length in Unicode code points")
    parser.add_argument("pages", type=Path, help="one page object per line")
    parser.add_argument("--expect-text-sha256", help="expected SHA-256 of the UTF-8 passage text")
    args = parser.parse_args()
    try:
        with args.pages.open(encoding="utf-8-sig") as stream:
            result = reassemble(args.passage_id, args.length, (json.loads(line) for line in stream),
                                args.expect_text_sha256)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))
    return 3 if "missingRanges" in result else 0


if __name__ == "__main__":
    sys.exit(main())

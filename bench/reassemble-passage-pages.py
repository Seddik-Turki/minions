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


def reassemble_manifest(manifest, pages, *, missing_only=False):
    if not isinstance(manifest, list):
        raise ValueError("Expected an ordered array of passage identities")
    identities = {}
    by_id = {}
    for row in manifest:
        if not isinstance(row, dict):
            raise ValueError("Invalid passage identity")
        key, length, digest = (row.get(field) for field in ("id", "length", "textSha256"))
        if (not isinstance(key, str) or not key or type(length) is not int or length < 0
                or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", digest)):
            raise ValueError("Invalid passage identity")
        identity = (length, digest.lower())
        if key in identities and identities[key] != identity:
            raise ValueError(f"Conflicting manifest entries for {key}")
        identities[key] = identity
        by_id.setdefault(key, [])
    for page in pages:
        key = page.get("id") if isinstance(page, dict) else None
        if not isinstance(key, str) or key not in identities:
            raise ValueError("Unexpected passage ID")
        by_id[key].append(page)
    verified = {}
    for key, (length, digest) in identities.items():
        verified[key] = reassemble(key, length, by_id[key], digest)
    if missing_only:
        return [row for row in verified.values() if "missingRanges" in row]
    return [verified[row["id"]] for row in manifest]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("passage_id", nargs="?")
    parser.add_argument("length", nargs="?", type=int, help="expected passage length in Unicode code points")
    parser.add_argument("pages", type=Path, help="one page object per line")
    parser.add_argument("--expect-text-sha256", help="expected SHA-256 of the UTF-8 passage text")
    parser.add_argument("--manifest", type=Path, help="trusted JSON array produced by --passage-manifest")
    parser.add_argument("--missing-only", action="store_true",
                        help="with --manifest, emit one retry row per incomplete passage")
    args = parser.parse_args()
    if args.missing_only and args.manifest is None:
        parser.error("--missing-only requires --manifest")
    if args.manifest is None and (args.passage_id is None or args.length is None):
        parser.error("expected a passage ID and length or --manifest FILE")
    if args.manifest is not None and any(x is not None for x in
                                         (args.passage_id, args.length, args.expect_text_sha256)):
        parser.error("--manifest supplies the IDs, lengths and digests")
    try:
        with args.pages.open(encoding="utf-8-sig") as stream:
            pages = (json.loads(line) for line in stream)
            if args.manifest is None:
                result = reassemble(args.passage_id, args.length, pages, args.expect_text_sha256)
                incomplete = "missingRanges" in result
            else:
                manifest = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
                result = reassemble_manifest(manifest, pages, missing_only=args.missing_only)
                incomplete = any("missingRanges" in row for row in result)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))
    return 3 if incomplete else 0


if __name__ == "__main__":
    sys.exit(main())

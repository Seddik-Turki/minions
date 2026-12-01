"""Compare one worker quote per draft against pinned RAGTruth character offsets."""
import hashlib
import json
import sys
from pathlib import Path

corpus = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(corpus).hexdigest() != "e4c2e4ac24fff676d8984cc61c35d791612fadc58015335d97dd632375e18073":
    raise ValueError("Unexpected RAGTruth response corpus digest")
responses = {str(row["id"]): row for row in map(json.loads, corpus.splitlines())}
receipt = json.loads((Path(__file__).parent / "receipts/ragtruth-quotes.json").read_text("utf-8"))
for batch in receipt["batches"]:
    answer = batch["answer"].strip()
    if answer.startswith("```json\n") and answer.endswith("\n```"):
        answer = answer[8:-4]
    pairs = json.loads(answer)
    if not isinstance(pairs, list) or not all(isinstance(pair, list) and len(pair) == 2 for pair in pairs):
        raise ValueError("Expected one ID and quote per pair")
    if sorted(key for key, quote in pairs) != sorted(batch["ids"]):
        raise ValueError("Quote IDs do not match the sampled drafts")
    for key, quote in pairs:
        row = responses[key]
        if row["source_id"] != batch["source"] or row["split"] != "test":
            raise ValueError(f"Unexpected source or split for draft {key}")
        draft, spans = row["response"], row["labels"]
        for span in spans:
            if draft[span["start"]:span["end"]] != span["text"]:
                raise ValueError(f"Annotation differs from source text in draft {key}")
        if quote is None:
            verdict = "missed" if spans else "clean"
        else:
            if not isinstance(quote, str) or not quote.strip():
                raise ValueError(f"Expected a nonempty quote for draft {key}")
            start = draft.find(quote)
            if start < 0 or draft.find(quote, start + 1) >= 0:
                verdict = "unlocatable"
            elif any(start == s["start"] and start + len(quote) == s["end"] for s in spans):
                verdict = "exact span"
            elif any(start < s["end"] and s["start"] < start + len(quote) for s in spans):
                verdict = "overlap"
            else:
                verdict = "outside annotations"
        print(key, verdict)

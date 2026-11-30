"""Compare one worker quote per draft against pinned RAGTruth character offsets."""
import hashlib
import json
import sys
from pathlib import Path

corpus = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(corpus).hexdigest() == "e4c2e4ac24fff676d8984cc61c35d791612fadc58015335d97dd632375e18073"
responses = {str(row["id"]): row for row in map(json.loads, corpus.splitlines())}
receipt = json.loads((Path(__file__).parent / "receipts/ragtruth-quotes.json").read_text("utf-8"))
for batch in receipt["batches"]:
    answer = batch["answer"].strip()
    if answer.startswith("```json\n") and answer.endswith("\n```"):
        answer = answer[8:-4]
    pairs = json.loads(answer)
    assert all(isinstance(pair, list) and len(pair) == 2 for pair in pairs)
    assert sorted(key for key, quote in pairs) == sorted(batch["ids"])
    for key, quote in pairs:
        row = responses[key]
        assert row["source_id"] == batch["source"] and row["split"] == "test"
        draft, spans = row["response"], row["labels"]
        for span in spans:
            assert draft[span["start"]:span["end"]] == span["text"]
        if quote is None:
            verdict = "missed" if spans else "clean"
        else:
            assert isinstance(quote, str) and quote.strip()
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

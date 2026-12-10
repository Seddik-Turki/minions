"""Recreate the QMSum retrieval pilot from a pinned public transcript."""
import json
import math
import re
import sys
import urllib.request
from collections import Counter
from pathlib import Path

URL = "https://raw.githubusercontent.com/Yale-LILY/QMSum/83d7768c1f2b4dfeb091385d3dc7e239b8e5bb7e/data/ALL/test/Bed003.json"
STOP = set("a an the what was were did say said of in on about and to for is next summarize".split())


def terms(text):
    return [term for term in re.findall(r"[a-z0-9]+", text.lower()) if term not in STOP]


def candidates(data, limit=3, bm25=False):
    turns = data["meeting_transcripts"]
    blocks = []
    for start in range(0, len(turns), 8):
        excerpt = turns[start:start + 8]
        text = "\n".join(f"{row['speaker']}: {row['content']}" for row in excerpt)
        blocks.append((start, start + len(excerpt) - 1, Counter(terms(text)), text))
    df = Counter(term for _, _, terms, _ in blocks for term in terms)
    lengths = {block[0]: sum(block[2].values()) for block in blocks}
    mean_length = sum(lengths.values()) / len(blocks)
    for item in data["specific_query_list"][:limit]:
        query = set(terms(item["query"]))
        def rank(block):
            counts = block[2]
            matched = sorted(query.intersection(counts))
            if bm25:
                # Fixed before scoring. Length counts indexed tokens only.
                k1, b = 1.2, 0.75
                norm = k1 * (1 - b + b * lengths[block[0]] / (mean_length or 1))
                return sum(math.log1p((len(blocks) - df[t] + 0.5) / (df[t] + 0.5))
                           * counts[t] * (k1 + 1) / (counts[t] + norm) for t in matched)
            return sum(math.log((len(blocks) + 1) / (df[t] + 1)) for t in matched)
        top = sorted(blocks, key=lambda block: (-rank(block), block[0]))[:3]
        yield {"query": item["query"], "spans": item["relevant_text_span"],
               "ranked": [{"start": a, "end": b, "text": text} for a, b, _, text in top]}


def score_meeting(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        data = json.load(response)
    turns = len(data["meeting_transcripts"])
    nblocks = (turns + 7) // 8
    counts = Counter()
    for item, alternative in zip(candidates(data, limit=None), candidates(data, limit=None, bm25=True), strict=True):
        counts["specificQuestions"] += 1
        spans = [(int(a), int(b)) for a, b in item["spans"]]
        if not spans:
            continue
        if any(not 0 <= a <= b < turns for a, b in spans):
            raise ValueError(f"Invalid span in {url}: {spans}")
        counts["annotated"] += 1
        gold = {i for a, b in spans for i in range(a // 8, b // 8 + 1)}
        ids = [block["start"] // 8 for block in item["ranked"]]
        alternative_ids = [block["start"] // 8 for block in alternative["ranked"]]
        fusion = Counter()
        for ranking in (ids, alternative_ids):
            for rank, window in enumerate(ranking, start=1):
                fusion[window] += 1 / (60 + rank)
        fused = sorted(fusion, key=lambda window: (-fusion[window], window))[:3]
        fusion_hit = bool(gold.intersection(fused))
        bm25_hit = bool(gold.intersection(alternative_ids))
        counts["fusionShortlistHit"] += fusion_hit
        counts["fusionShortlistGainsVsBm25"] += fusion_hit and not bm25_hit
        counts["fusionShortlistLossesVsBm25"] += bm25_hit and not fusion_hit
        for name, depth in [("First", 1), ("Shortlist", 3)]:
            before = bool(gold.intersection(ids[:depth]))
            after = bool(gold.intersection(alternative_ids[:depth]))
            counts[f"bm25{name}Hit"] += after
            counts[f"bm25{name}Gains"] += after and not before
            counts[f"bm25{name}Losses"] += before and not after
        counts["firstHit"] += ids[0] in gold
        counts["shortlistHit"] += bool(gold.intersection(ids))
        counts["expectedUniformFirstHits"] += len(gold) / nblocks
        k = min(3, nblocks)
        counts["expectedUniformShortlistHits"] += 1 - math.comb(nblocks - len(gold), k) / math.comb(nblocks, k)
    return {"file": url.rsplit("/", 1)[-1], **counts}


def score_split():
    from concurrent.futures import ThreadPoolExecutor
    rev = URL.split("/")[5]
    tree_url = f"https://api.github.com/repos/Yale-LILY/QMSum/git/trees/{rev}?recursive=1"
    with urllib.request.urlopen(tree_url, timeout=60) as response:
        manifest = json.load(response)
    if manifest["truncated"]:
        raise ValueError("Incomplete upstream tree")
    paths = sorted(row["path"] for row in manifest["tree"]
                   if re.fullmatch(r"data/ALL/test/[^/]+\.json", row["path"]))
    if not paths:
        raise ValueError("No test meetings in upstream tree")
    base = URL.split("/data/")[0]
    with ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(score_meeting, [base + "/" + path for path in paths]))
    totals = Counter()
    for row in rows:
        totals.update({key: value for key, value in row.items() if key != "file"})
    # Resample whole meetings and keep question weighting within each replicate.
    import random
    rng = random.Random(761)
    changes = []
    for _ in range(5000):
        sample = rng.choices(rows, k=len(rows))
        delta = sum(row["fusionShortlistHit"] - row["bm25ShortlistHit"] for row in sample)
        changes.append(100 * delta / sum(row["annotated"] for row in sample))
    changes.sort()
    print(json.dumps({"revision": rev, "meetings": rows, "totals": dict(totals),
                      "fusionMinusBm25Bootstrap95pp": [changes[125], changes[4874]]}, indent=2))


def evidence_sizes():
    receipt = json.loads((Path(__file__).parent / "receipts/qmsum-six-meetings.json").read_text(encoding="utf-8"))
    def size(windows):
        return len(json.dumps(windows, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    rows = []
    for case in receipt["questions"]:
        url = URL.rsplit("/", 1)[0] + "/" + case["file"]
        with urllib.request.urlopen(url, timeout=60) as response:
            data = json.load(response)
        turns = data["meeting_transcripts"]
        item = list(candidates(data, limit=None))[case["index"]]
        by_start = {block["start"]: block for block in item["ranked"]}
        if list(by_start) != case["ranking"] or case["query"] != item["query"]:
            raise ValueError("Recorded shortlist differs from replay")
        first = item["ranked"][0]
        raw = case["worker"]["answer"].strip()
        selected = by_start.get(int(raw), first) if re.fullmatch(r"[0-9]+", raw) else first
        after = selected["end"] + 1
        tail = turns[after:after + 8]
        extended = [selected]
        if tail:
            extended.append({"start": after, "end": after + len(tail) - 1,
                             "text": "\n".join(f"{row['speaker']}: {row['content']}" for row in tail)})
        rows.append({"file": case["file"], "index": case["index"],
                     "bytes": {"allThree": size(item["ranked"]), "localFirst": size([first]),
                               "workerOrFallback": size([selected]), "withContinuation": size(extended)}})
    totals = {name: sum(row["bytes"][name] for row in rows) for name in rows[0]["bytes"]}
    print(json.dumps({"revision": receipt["revision"], "encoding": "Compact UTF-8 JSON arrays of {start,end,text} windows, no trailing newline",
                      "cases": rows, "totalBytes": totals}, indent=2))


if __name__ == "__main__":
    if "--evidence-bytes" in sys.argv:
        evidence_sizes()
        sys.exit(0)
    if "--full-test" in sys.argv:
        score_split()
        sys.exit(0)
    with urllib.request.urlopen(URL, timeout=30) as response:
        data = json.load(response)
    rows = list(candidates(data))
    if "--inputs" in sys.argv:
        print(json.dumps(rows))
    else:
        receipt = json.loads((Path(__file__).parent / "receipts/qmsum-retrieval.json").read_text(encoding="utf-8"))
        for item, recorded in zip(rows, receipt["questions"], strict=True):
            starts = [block["start"] for block in item["ranked"]]
            assert starts == recorded["localRanking"]
            hits = [block["start"] for block in item["ranked"] if any(
                block["start"] <= int(end) and block["end"] >= int(start)
                for start, end in item["spans"])]
            assert hits == recorded["overlappingCandidates"]
            print(item["query"], "local:", starts[0] in hits, "worker:", recorded["workerChoice"] in hits)


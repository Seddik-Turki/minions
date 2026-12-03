"""Measure top-three lexical retrieval of annotated body evidence in Qasper v0.3."""
import argparse
from collections import Counter
import json
import math
import re
import tarfile


def tokens(text):
    return re.findall(r"[a-z0-9]+", text.lower())


def rank_paragraphs(question, vocabulary, frequency, lengths, method):
    query = set(tokens(question["question"]))
    n = len(vocabulary)
    average_length = sum(lengths) / n if n else 0
    scores = []
    for terms, length in zip(vocabulary, lengths):
        score = 0.0
        for word in sorted(query.intersection(terms)):
            df = frequency[word]
            if method == "bm25":
                tf = terms[word]
                normalization = 1.2 * (0.25 + 0.75 * length / average_length)
                score += math.log1p((n - df + 0.5) / (df + 0.5)) * tf * 2.2 / (tf + normalization)
            else:
                score += math.log((n + 1) / (df + 1))
        scores.append(score)
    return sorted(range(n), key=lambda i: -scores[i])


def measure(papers, pilot=False, evidence_present=False, method="overlap", neighbors=False):
    counts = Counter(papers=len(papers))
    cases = []
    for paper_id, paper in papers.items():
        paragraphs = [p for section in paper["full_text"] for p in section["paragraphs"] if p.strip()]
        vocabulary = [Counter(tokens(p)) for p in paragraphs]
        lengths = [sum(counts.values()) for counts in vocabulary]
        frequency = Counter(word for terms in vocabulary for word in terms)
        paragraph_bytes = [len(p.encode("utf-8")) for p in paragraphs] if neighbors else []
        body = set(paragraphs)
        for question in paper["qas"]:
            counts["questions"] += 1
            references = []
            for annotation in question["answers"]:
                answer = annotation["answer"]
                evidence = set(answer["evidence"])
                if not answer["unanswerable"] and evidence and evidence <= body:
                    references.append(evidence)
            if not references:
                continue
            counts["eligible"] += 1
            ranked = rank_paragraphs(question, vocabulary, frequency, lengths, method)
            top = ranked[:3]
            retrieved = {paragraphs[i] for i in top}
            if any(ref <= retrieved for ref in references):
                counts["complete_top_three"] += 1
            if all(len(ref) > 1 for ref in references):
                counts["requires_multiple"] += 1
                if neighbors:
                    # Three search hits plus their immediately adjacent body paragraphs.
                    window = {i for center in top for i in (center - 1, center, center + 1)
                              if 0 <= i < len(paragraphs)}
                    nearby = {paragraphs[i] for i in window}
                    same_budget = {paragraphs[i] for i in ranked[:len(window)]}
                    nearby_hit = any(ref <= nearby for ref in references)
                    ranked_hit = any(ref <= same_budget for ref in references)
                    outcome = {(True, True): "both", (True, False): "neighbors_only",
                               (False, True): "ranked_only", (False, False): "neither"}[nearby_hit, ranked_hit]
                    counts["window_" + outcome] += 1
                    counts["window_paragraph_positions"] += len(window)
                    # Compare a rank-ordered prefix against the same UTF-8 budget, including LF separators.
                    budget = sum(paragraph_bytes[i] for i in window) + max(0, len(window) - 1)
                    used = 0
                    prefix = []
                    for i in ranked:
                        cost = paragraph_bytes[i] + int(bool(prefix))
                        if used + cost > budget:
                            break
                        prefix.append(paragraphs[i])
                        used += cost
                    prefix_set = set(prefix)
                    prefix_hit = any(ref <= prefix_set for ref in references)
                    counts["byte_cap_nearby_hits"] += nearby_hit
                    counts["byte_cap_ranked_hits"] += prefix_hit
                    counts["byte_cap_nearby_only"] += nearby_hit and not prefix_hit
                    counts["byte_cap_ranked_only"] += prefix_hit and not nearby_hit
                    counts["byte_cap_available"] += budget
                    counts["byte_cap_ranked_used"] += used
                    # A second policy spends leftover space on lower-ranked paragraphs that fit.
                    packed = list(prefix)
                    for i in ranked[len(prefix):]:
                        cost = paragraph_bytes[i] + int(bool(packed))
                        if used + cost <= budget:
                            packed.append(paragraphs[i])
                            used += cost
                    packed_set = set(packed)
                    packed_hit = any(ref <= packed_set for ref in references)
                    counts["byte_cap_packed_hits"] += packed_hit
                    counts["byte_cap_packed_only"] += packed_hit and not nearby_hit
                    counts["byte_cap_nearby_only_vs_packed"] += nearby_hit and not packed_hit
                    counts["byte_cap_packed_used"] += used
                for limit in (8, 16, 32):
                    candidates = {paragraphs[i] for i in ranked[:limit]}
                    if any(len(ref) <= 3 and ref <= candidates for ref in references):
                        counts[f"multiple_top_three_possible_from_{limit}"] += 1
                if any(ref <= retrieved for ref in references):
                    counts["multiple_complete_top_three"] += 1
                if pilot and len(cases) < (6 if evidence_present else 3) and all(c["paper"] != paper_id for c in cases):
                    shortlist = sorted(ranked[:8])
                    passages = [paragraphs[i] for i in shortlist]
                    if evidence_present and not any(len(ref) <= 3 and ref <= set(passages) for ref in references):
                        continue
                    capture = "\n".join(" ".join(p.split()) for p in passages)
                    if len(capture.encode("utf-8")) <= 12000:
                        cases.append({
                            "paper": paper_id, "questionId": question["question_id"],
                            "question": question["question"], "capture": capture,
                            "local": [shortlist.index(i) + 1 for i in top],
                            "references": [sorted(passages.index(p) + 1 for p in ref)
                                           for ref in references if ref <= set(passages)],
                        })
    if pilot:
        return cases
    return dict(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="Path to qasper-test-and-evaluator-v0.3.tgz")
    parser.add_argument("--pilot", action="store_true", help="Emit three matched reranking cases and scoring keys")
    parser.add_argument("--evidence-present", action="store_true",
                        help="Emit six pilot cases with a complete reference selectable from eight passages")
    parser.add_argument("--method", choices=("overlap", "bm25"), default="overlap")
    parser.add_argument("--neighbors", action="store_true",
                        help="Compare adjacent context around three hits with equally many ranked paragraphs")
    args = parser.parse_args()
    if args.neighbors and (args.pilot or args.evidence_present):
        parser.error("--neighbors measures the full eligible multi-paragraph set")
    with tarfile.open(args.archive, "r:gz") as archive:
        with archive.extractfile("qasper-test-v0.3.json") as source:
            print(json.dumps(measure(json.load(source), args.pilot or args.evidence_present, args.evidence_present, args.method, args.neighbors), indent=2))

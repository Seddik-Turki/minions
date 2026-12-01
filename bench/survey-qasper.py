"""Measure top-three lexical retrieval of annotated body evidence in Qasper v0.3."""
import argparse
from collections import Counter
import json
import math
import re
import tarfile


def words(text):
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def rank_paragraphs(question, vocabulary, frequency):
    query = words(question["question"])
    scores = [sum(math.log((len(vocabulary) + 1) / (frequency[w] + 1)) for w in sorted(query & terms))
              for terms in vocabulary]
    return sorted(range(len(scores)), key=lambda i: -scores[i])


def measure(papers, pilot=False, evidence_present=False):
    counts = Counter(papers=len(papers))
    cases = []
    for paper_id, paper in papers.items():
        paragraphs = [p for section in paper["full_text"] for p in section["paragraphs"] if p.strip()]
        vocabulary = [words(p) for p in paragraphs]
        frequency = Counter(word for terms in vocabulary for word in terms)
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
            ranked = rank_paragraphs(question, vocabulary, frequency)
            top = ranked[:3]
            retrieved = {paragraphs[i] for i in top}
            if any(ref <= retrieved for ref in references):
                counts["complete_top_three"] += 1
            if all(len(ref) > 1 for ref in references):
                counts["requires_multiple"] += 1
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
    args = parser.parse_args()
    with tarfile.open(args.archive, "r:gz") as archive:
        with archive.extractfile("qasper-test-v0.3.json") as source:
            print(json.dumps(measure(json.load(source), args.pilot or args.evidence_present, args.evidence_present), indent=2))

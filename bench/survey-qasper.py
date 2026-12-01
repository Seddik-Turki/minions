"""Measure top-three lexical retrieval of annotated body evidence in Qasper v0.3."""
import argparse
from collections import Counter
import json
import math
import re
import tarfile


def words(text):
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def measure(papers):
    counts = Counter(papers=len(papers))
    for paper in papers.values():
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
            query = words(question["question"])
            scores = [sum(math.log((len(paragraphs) + 1) / (frequency[w] + 1)) for w in sorted(query & terms))
                      for terms in vocabulary]
            top = sorted(range(len(scores)), key=lambda i: -scores[i])[:3]
            retrieved = {paragraphs[i] for i in top}
            if any(ref <= retrieved for ref in references):
                counts["complete_top_three"] += 1
            if all(len(ref) > 1 for ref in references):
                counts["requires_multiple"] += 1
                if any(ref <= retrieved for ref in references):
                    counts["multiple_complete_top_three"] += 1
    return dict(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="Path to qasper-test-and-evaluator-v0.3.tgz")
    args = parser.parse_args()
    with tarfile.open(args.archive, "r:gz") as archive:
        with archive.extractfile("qasper-test-v0.3.json") as source:
            print(json.dumps(measure(json.load(source)), indent=2))

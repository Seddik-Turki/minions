"""Pack [paper ID, question ID, ordered image filenames] rows into worker assignments."""
import argparse
import json
from pathlib import Path


def plan(rows, limit):
    if type(limit) is not int or limit < 1:
        raise ValueError("Image limit must be a positive integer")
    if not isinstance(rows, list):
        raise ValueError("Expected an array of visual question rows")
    papers = {}
    for row in rows:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError("Expected [paper ID, question ID, ordered image filenames]")
        paper, question, images = row
        if not all(isinstance(key, str) and key for key in (paper, question)):
            raise ValueError("Expected nonempty string paper and question IDs")
        if not isinstance(images, list) or not images or not all(isinstance(f, str) and f for f in images):
            raise ValueError(f"Expected at least one image filename for {paper}/{question}")
        questions = papers.setdefault(paper, {})
        if question in questions:
            raise ValueError(f"Repeated question in {paper}: {question}")
        questions[question] = list(dict.fromkeys(images))

    packets = []
    for paper, questions in papers.items():
        order = sorted(questions.values(), key=len, reverse=True)
        roster = list(dict.fromkeys(image for images in order for image in images))
        batches = [{"paper": paper, "images": roster[i:i+limit], "questions": []}
                   for i in range(0, len(roster), limit)]
        positions = {image: divmod(i, limit) for i, image in enumerate(roster)}
        for question, images in questions.items():
            slots = {}
            for image in images:
                batch, index = positions[image]
                slots.setdefault(batch, []).append(index)
            for batch, indices in slots.items():
                batches[batch]["questions"].append([question, indices])
        packets.extend(batches)
    return packets


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roster", type=Path)
    parser.add_argument("--max-images", type=int, default=3)
    args = parser.parse_args()
    try:
        rows = json.loads(args.roster.read_text(encoding="utf-8-sig"))
        print(json.dumps(plan(rows, args.max_images), separators=(",", ":")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")

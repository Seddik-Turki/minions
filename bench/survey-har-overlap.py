"""Count same-participant, exact half-window matches across UCI HAR splits."""
import argparse
import io
import random
from contextlib import ExitStack
from zipfile import ZipFile


def windows(archive, split):
    base = f"UCI HAR Dataset/{split}"
    with ExitStack() as stack:
        subjects = stack.enter_context(archive.open(f"{base}/subject_{split}.txt"))
        axes = [stack.enter_context(archive.open(
            f"{base}/Inertial Signals/total_acc_{axis}_{split}.txt"
        )) for axis in "xyz"]
        for subject, *channels in zip(subjects, *axes, strict=True):
            values = [line.split() for line in channels]
            if any(len(axis) != 128 for axis in values):
                raise ValueError("Expected 128 readings per acceleration channel")
            halves = [tuple(b" ".join(axis[start:start + 64]) for axis in values)
                      for start in (0, 64)]
            yield int(subject), halves[0], halves[1]


def compare(rows, test_indices):
    starts, ends = set(), set()
    for i, (subject, first, last) in enumerate(rows):
        if i not in test_indices:
            starts.add((subject, first))
            ends.add((subject, last))
    prior = following = either = both = 0
    for i in test_indices:
        subject, first, last = rows[i]
        left = (subject, first) in ends
        right = (subject, last) in starts
        prior += left
        following += right
        either += left or right
        both += left and right
    return dict(test=len(test_indices), firstMatchesTrainingEnd=prior,
                lastMatchesTrainingStart=following, either=either, both=both)


def score_lookup(rows, labels, test_indices):
    starts, ends = {}, {}
    for i, ((subject, first, last), label) in enumerate(zip(rows, labels, strict=True)):
        if i not in test_indices:
            starts.setdefault((subject, first), set()).add(label)
            ends.setdefault((subject, last), set()).add(label)

    correct = wrong = conflicting = missing = 0
    for i in test_indices:
        subject, first, last = rows[i]
        matches = ends.get((subject, first), set()) | starts.get((subject, last), set())
        if not matches:
            missing += 1
        elif len(matches) > 1:
            conflicting += 1
        elif labels[i] in matches:
            correct += 1
        else:
            wrong += 1
    return dict(test=len(test_indices), correct=correct, wrong=wrong,
                conflicting=conflicting, noMatch=missing)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("uci_download", help="UCI dataset 240 outer ZIP")
    parser.add_argument("--label-lookup", action="store_true", help="score unanimous matching training labels")
    args = parser.parse_args()
    with ZipFile(args.uci_download) as outer, ZipFile(io.BytesIO(outer.read("UCI HAR Dataset.zip"))) as data:
        train = list(windows(data, "train"))
        test = list(windows(data, "test"))
        if args.label_lookup:
            labels = []
            for split, records in (("train", train), ("test", test)):
                raw = data.read(f"UCI HAR Dataset/{split}/y_{split}.txt")
                values = list(map(int, raw.split()))
                if len(values) != len(records):
                    raise ValueError(f"{split} label count differs from its window count")
                labels.extend(values)
    rows = train + test
    official = set(range(len(train), len(rows)))
    shuffled = set(random.Random(42).sample(range(len(rows)), len(test)))
    print("Published:", compare(rows, official))
    print("Random windows:", compare(rows, shuffled))
    if args.label_lookup:
        print("Published label lookup:", score_lookup(rows, labels, official))
        print("Random windows label lookup:", score_lookup(rows, labels, shuffled))


if __name__ == "__main__":
    main()

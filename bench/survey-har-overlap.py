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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("uci_download", help="UCI dataset 240 outer ZIP")
    args = parser.parse_args()
    with ZipFile(args.uci_download) as outer, ZipFile(io.BytesIO(outer.read("UCI HAR Dataset.zip"))) as data:
        train = list(windows(data, "train"))
        test = list(windows(data, "test"))
    rows = train + test
    official = set(range(len(train), len(rows)))
    shuffled = set(random.Random(42).sample(range(len(rows)), len(test)))
    print("Published:", compare(rows, official))
    print("Random windows:", compare(rows, shuffled))


if __name__ == "__main__":
    main()

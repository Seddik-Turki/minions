"""Replay pooled Benjamini-Hochberg decisions on one synthetic hypothesis family."""
from random import Random


def rejected(rows, family_size):
    # Integer p-values in millionths, q = 0.05. Compare without rounding.
    ordered = sorted(rows)
    last = 0
    for rank, (p, _) in enumerate(ordered, start=1):
        if p * family_size <= 50_000 * rank:
            last = rank
    return {identifier for _, identifier in ordered[:last]}


def main():
    rng = Random(42)
    batches = []
    for batch in range(100):
        rows = []
        for i in range(1000):
            low = batch % 10 == 0 and i < 250
            p = rng.randrange(0, 1001 if low else 1_000_001)
            rows.append((p, (batch, i)))
        batches.append(rows)
    all_rows = [row for batch in batches for row in batch]
    expected = rejected(all_rows, len(all_rows))
    local = set().union(*(rejected(batch, len(batch)) for batch in batches))
    candidates = [row for batch in batches for row in batch if row[0] <= 50_000]
    assert rejected(candidates, sum(map(len, batches))) == expected
    print(f"tests={len(all_rows)} forwarded={len(candidates)} pooled={len(expected)} "
          f"local_only={len(local - expected)} pooled_only={len(expected - local)}")


if __name__ == "__main__":
    main()

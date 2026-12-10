"""Replay the inclusive zero-cutoff review on both pinned UCI HAR splits."""
import argparse
from collections import Counter, defaultdict
from decimal import Decimal, ROUND_HALF_EVEN
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZipFile

ARCHIVE_SHA256 = "c00b803081a5c797cd5e4b83700a9810b38d53d9d84e01917e090e1fdbc81031"


def summarize(archive, split, sweep_targets=False, plan_followup=None, locate_cells=False):
    cent = Decimal("0.01")
    sizes = Counter()
    groups = defaultdict(lambda: [0, 0, 0, 0])
    uncertain_rows = defaultdict(list)
    prefix = f"UCI HAR Dataset/{split}/"
    with archive.open(prefix + f"subject_{split}.txt") as subjects, archive.open(prefix + f"X_{split}.txt") as windows:
        for row_number, (subject, row) in enumerate(zip(subjects, windows, strict=True), 1):
            person = int(subject)
            sizes[person] += 1
            cells = row.split()
            if len(cells) != 561:
                raise ValueError("Expected 561 feature values per window")
            for column, cell in enumerate(cells, 1):
                source = Decimal(cell.decode("ascii"))
                rounded = source.quantize(cent, rounding=ROUND_HALF_EVEN)
                counts = groups[person, column]
                counts[0] += source <= 0
                counts[1] += rounded < 0
                counts[2] += rounded.is_signed()
                counts[3] += rounded <= 0
                if locate_cells and rounded.is_zero() and (plan_followup == "unsigned" or not rounded.is_signed()):
                    uncertain_rows[person, column].append(row_number)

    targets = range(1, 101) if sweep_targets else (80,)
    by_target = {target: {"roundedFalsePasses": 0, "unsignedUnresolved": 0, "signedUnresolved": 0}
                 for target in targets}
    requests = []
    for (person, column), (exact, lower, signed_lower, upper) in groups.items():
        if not lower <= signed_lower <= exact <= upper:
            raise ValueError("Rounded bounds exclude the source count")
        if plan_followup:
            known = signed_lower if plan_followup == "signed" else lower
            first = 100 * known // sizes[person] + 1
            last = 100 * upper // sizes[person]
            if first <= last:
                request = {"participant": person, "feature": column, "firstPercent": first, "lastPercent": last}
                if locate_cells:
                    request.update(knownAtOrBelowZero=known, windowCount=sizes[person],
                                   sourceRows=uncertain_rows[person, column])
                requests.append(request)
        for target, totals in by_target.items():
            required = (target * sizes[person] + 99) // 100
            totals["roundedFalsePasses"] += exact < required <= upper
            totals["unsignedUnresolved"] += lower < required <= upper
            totals["signedUnresolved"] += signed_lower < required <= upper
    result = {"windows": sum(sizes.values()), "participants": len(sizes), "groups": len(groups),
              **by_target[80]}
    if sweep_targets:
        result["byTargetPercent"] = by_target
    if plan_followup:
        result["followup"] = {"bounds": plan_followup, "requests": requests}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--sweep-targets", action="store_true", help="include results for each whole percentage from 1 through 100")
    parser.add_argument("--plan-followup", choices=("signed", "unsigned"),
                        help="list one exact-count request per group with any open target from 1 to 100")
    parser.add_argument("--locate-cells", action="store_true",
                        help="include one-based split row numbers for full-precision follow-up")
    args = parser.parse_args()
    if args.locate_cells and not args.plan_followup:
        parser.error("--locate-cells requires --plan-followup")
    try:
        data = args.archive.read_bytes()
        if sha256(data).hexdigest() != ARCHIVE_SHA256:
            raise ValueError("Expected the pinned UCI HAR archive")
        with ZipFile(BytesIO(data)) as outer, ZipFile(BytesIO(outer.read("UCI HAR Dataset.zip"))) as inner:
            results = {split: summarize(inner, split, args.sweep_targets, args.plan_followup, args.locate_cells) for split in ("test", "train")}
        print(json.dumps(results, separators=(",", ":")))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

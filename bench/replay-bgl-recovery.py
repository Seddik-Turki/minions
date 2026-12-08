"""Compare worker recovery rules over monthly node workloads in the pinned BGL log."""
import argparse
import hashlib
import json
import runpy
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

PIN = "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"


def workloads(archive):
    months = {"all": defaultdict(Counter), "tagged": defaultdict(Counter)}
    with archive.open("BGL.log") as stream:
        for line in stream:
            tag, _, date, node, _ = line.split(None, 4)
            if node in (b"-", b"NULL"):
                continue
            month = date[:7].decode("ascii")
            if "2005.07" <= month <= "2005.12":
                key = node.decode("ascii")
                months["all"][month][key] += 1
                if tag != b"-":
                    months["tagged"][month][key] += 1
    return months


def previous_month_choices(results):
    policies = ("hashPeakRows", "rosterOnlyPeakRows", "priorMonthPeakRows")
    previous = {}
    choices = []
    for row in results:
        key = row["workload"], row["missingWorker"]
        prior = previous.get(key)
        if prior is not None:
            chosen = min(policies, key=prior.__getitem__)
            choices.append({
                **row,
                "selectionMonth": prior["month"],
                "selectedPolicy": chosen,
                "selectedPeakRows": row[chosen],
                "bestObservedPeakRows": min(row[p] for p in policies),
            })
        previous[key] = row
    return choices


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--recovery-limits", action="store_true",
                       help="compare the known-count plan with the capacity required by surviving assignments")
    modes.add_argument("--capacity-witnesses", action="store_true",
                       help="try first-fit at the lower bound for outages still uncertified by the known-count plan")
    modes.add_argument("--previous-winner", action="store_true",
                        help="score the preceding month's best rule for the same workload and missing worker")
    args = parser.parse_args()
    replay = runpy.run_path(str(Path(__file__).with_name("replay-aircraft-recovery.py")))["replay"]
    try:
        with args.archive.open("rb") as source:
            digest = hashlib.sha256()
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
            if digest.hexdigest() != PIN:
                raise ValueError("BGL archive differs from the pinned SHA-256")
            source.seek(0)
            with zipfile.ZipFile(source) as archive:
                series = workloads(archive)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")
    results = []
    for label, months in series.items():
        for number in range(8, 13):
            month = f"2005.{number:02}"
            counts = months[month]
            prior = months[f"2005.{number-1:02}"]
            weights = {node: prior.get(node, 1) for node in counts}
            report = replay(counts, weights, include_displaced_bound=args.recovery_limits,
                            capacity_witnesses=args.capacity_witnesses)
            for outage in report["outages"]:
                if args.capacity_witnesses and "capacityWitness" not in outage:
                    continue
                row = {
                    "workload": label,
                    "month": month,
                    "missingWorker": outage["missingWorker"],
                    "nodes": len(counts),
                    "rows": sum(counts.values()),
                    "movedNodes": outage["rendezvous"]["movedAircraft"],
                    "hashPeakRows": outage["rendezvous"]["peakRows"],
                    "priorMonthPeakRows": outage["priorMonthPeakRows"],
                    "rosterOnlyPeakRows": outage["rosterOnlyPeakRows"],
                }
                if args.capacity_witnesses:
                    row["capacityWitness"] = outage["capacityWitness"]
                if args.recovery_limits or args.capacity_witnesses:
                    survivors = len(outage["loadAware"]["workerRows"])
                    row["averageLowerBound"] = (row["rows"] + survivors - 1) // survivors
                    row["recoveryLowerBound"] = outage["loadAwareLowerBound"]
                    row["displacedCaseLowerBound"] = outage["displacedCaseLowerBound"]
                    row["knownCountsPeakRows"] = outage["loadAware"]["peakRows"]
                results.append(row)
    print(json.dumps(previous_month_choices(results) if args.previous_winner else results, indent=2))


if __name__ == "__main__":
    main()

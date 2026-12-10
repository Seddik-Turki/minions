"""Export and combine pinned 2013 airport delay summaries for a paired-day bootstrap."""

import argparse
import csv
from datetime import date
from fractions import Fraction
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import sys


CSV_DIGEST = "b791a2590c9167aa0bd3cb45af3f64101180878cf088c183eae4011e3a654f42"
PACKET_DIGESTS = {
    "JFK": "2eeaf6e20fb58609690f147d932ce82d6b829eca55c15e9eeb5d9ed15c7b9de6",
    "EWR": "6d1cb23b67ab833606226f8ec4c6ff1aacd8c96aca87609c35e031440e14291d",
}


def encode(value):
    return (json.dumps(value, separators=(",", ":")) + "\n").encode("ascii")


def export(path, airport):
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != CSV_DIGEST:
        raise ValueError("Expected the pinned nycflights13 CSV")
    daily = [[0, 0] for _ in range(365)]
    start = date(2013, 1, 1)
    for row in csv.DictReader(StringIO(raw.decode("ascii"))):
        if row["origin"] == airport and row["arr_delay"]:
            day = date(int(row["year"]), int(row["month"]), int(row["day"]))
            pair = daily[(day - start).days]
            pair[0] += int(row["arr_delay"])
            pair[1] += 1
    return [airport, daily]


def combine(paths, within_month=False):
    daily = {}
    for path in paths:
        packet = json.loads(path.read_bytes())
        if not (isinstance(packet, list) and len(packet) == 2 and isinstance(packet[0], str)):
            raise ValueError(f"Expected [airport,dailyTotals] in {path}")
        airport, pairs = packet
        if airport in daily or airport not in PACKET_DIGESTS:
            raise ValueError("Expected one JFK and one EWR packet")
        if sha256(encode(packet)).hexdigest() != PACKET_DIGESTS[airport]:
            raise ValueError(f"Unexpected daily totals or date order for {airport}")
        daily[airport] = pairs

    import numpy as np

    jfk, ewr = (np.asarray(daily[a], dtype=np.int64) for a in ("JFK", "EWR"))
    boundaries = [0, 365]
    if within_month:
        start = date(2013, 1, 1)
        boundaries = [(date(2013, m, 1) - start).days for m in range(1, 13)] + [365]
    differences = []
    for task in range(1024):
        child = np.random.SeedSequence(4527, spawn_key=(task,))
        rng = np.random.Generator(np.random.PCG64(child))
        days = np.concatenate([rng.integers(lo, hi, size=hi - lo)
                               for lo, hi in zip(boundaries, boundaries[1:])])
        means = [Fraction(*map(int, airport[days].sum(axis=0))) for airport in (jfk, ewr)]
        differences.append(means[0] - means[1])
    differences.sort()
    result = {"metric": "JFK minus EWR mean arrival delay in minutes", "replicates": 1024,
            "sortedRanks": [26, 999], "exactMinutes": [str(differences[i]) for i in (25, 998)]}
    if within_month:
        result["sampling"] = "within-month"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    worker = commands.add_parser("export", help="Emit one pinned daily packet")
    worker.add_argument("csv", type=Path)
    worker.add_argument("airport", choices=PACKET_DIGESTS)
    parent = commands.add_parser("combine", help="Compute paired bootstrap endpoints with NumPy")
    parent.add_argument("packets", type=Path, nargs=2)
    parent.add_argument("--within-month", action="store_true",
                        help="Draw each month's original number of dates from that month")
    args = parser.parse_args()
    try:
        result = export(args.csv, args.airport) if args.command == "export" else combine(args.packets, args.within_month)
        sys.stdout.buffer.write(encode(result))
    except (ValueError, OSError, ImportError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

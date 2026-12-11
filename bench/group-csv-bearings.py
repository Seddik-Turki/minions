"""Sum equal-weight compass bearings for each CSV group (degrees clockwise from north)."""
import argparse
from collections import Counter
import csv
import json
import math
from pathlib import Path


def number(raw, column, line):
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError(f"Nonfinite {column} at line {line}")
    return value


def summarize(stream, groups, bearing, speed=None):
    reader = csv.reader(stream, strict=True)
    header = next(reader, [])
    columns = [*groups, bearing] + ([speed] if speed is not None else [])
    if len(set(columns)) != len(columns) or any(header.count(c) != 1 for c in columns):
        raise ValueError("Each requested column must be distinct and present exactly once")
    indices = [header.index(c) for c in groups]
    angle_col = header.index(bearing)
    speed_col = header.index(speed) if speed is not None else None
    histograms = {}
    for row in reader:
        if len(row) != len(header):
            raise ValueError(f"Wrong field count at line {reader.line_num}")
        key = tuple(row[i] for i in indices)
        hist = histograms.setdefault(key, Counter())
        if speed_col is not None:
            raw = row[speed_col]
            if not raw.strip() or number(raw, speed, reader.line_num) <= 0:
                continue
        raw = row[angle_col]
        if raw.strip():
            angle = number(raw, bearing, reader.line_num)
            if not 0 <= angle <= 360:
                raise ValueError(f"Bearing outside 0..360 at line {reader.line_num}")
            hist[angle % 360] += 1

    results = []
    for key, hist in histograms.items():
        n = sum(hist.values())
        x = math.fsum(count * math.sin(math.radians(a)) for a,count in hist.items())
        y = math.fsum(count * math.cos(math.radians(a)) for a,count in hist.items())
        degrees = sector = None
        if math.hypot(x,y) > 1e-12 * n:
            degrees = math.degrees(math.atan2(x,y)) % 360
            if degrees == 360:
                degrees = 0.0
            if abs(degrees % 45 - 22.5) > 1e-9:
                sector = ("N","NE","E","SE","S","SW","W","NW")[int((degrees+22.5)//45) % 8]
        results.append(dict(group=key, observed=n, sumSin=x, sumCos=y, degrees=degrees, sector=sector))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--group-by", action="append", required=True)
    parser.add_argument("--bearing", required=True)
    parser.add_argument("--positive-speed", metavar="COLUMN", help="include only rows with a positive speed")
    args = parser.parse_args()
    try:
        with args.csv.open(encoding="utf-8-sig", newline="") as stream:
            print(json.dumps(summarize(stream, args.group_by, args.bearing, args.positive_speed),
                             separators=(",", ":"), allow_nan=False))
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")

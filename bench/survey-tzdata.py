"""Compare the packaged zone IDs and sampled offsets in two pinned tzdata wheels."""
import argparse
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
import hashlib
import json
import re
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo

DIGESTS = [
    "7e127113816800496f027041c570f50bcd464a020098a3b6b199517772303639",
    "1a403fada01ff9221ca8044d701868fa132215d84beb92242d9acd2147f667a8",
]


def zone_files(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected wheel digest: {path}")
    with ZipFile(path) as wheel:
        return {name: wheel.read("tzdata/zoneinfo/" + name)
                for name in wheel.read("tzdata/zones").decode().splitlines()}


def utc_candidates(local, zone):
    candidates = set()
    for fold in (0, 1):
        utc = local.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            candidates.add(utc)
    return candidates


def local_clock(value):
    if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise argparse.ArgumentTypeError("expected a local time in HH:MM format (00:00 through 23:59)")
    return time.fromisoformat(value)


def retry_key(job, zone, stamp):
    """Resolve the original scheduled wall time to one job occurrence."""
    if not job.strip():
        raise ValueError("Expected a nonempty job ID")
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])?", stamp):
        raise ValueError("Expected YYYY-MM-DDTHH:MM with an optional UTC offset")
    local = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    candidates = utc_candidates(local.replace(tzinfo=None), zone)
    if not candidates:
        raise ValueError("Local time does not exist in this zone")
    if local.tzinfo is not None:
        instant = local.astimezone(timezone.utc)
        if instant not in candidates:
            raise ValueError("UTC offset does not match this zone at the supplied time")
    elif len(candidates) == 1:
        instant, = candidates
    else:
        raise ValueError("Local time occurs twice. Include the original scheduled UTC offset")
    return [job, instant.isoformat()]


def availability(zone, start, end, minutes):
    if start.tzinfo is not None or end.tzinfo is not None:
        raise ValueError("Supply local timestamps without UTC offsets")
    if minutes <= 0:
        raise ValueError("Job duration must be a positive number of minutes")
    need = timedelta(minutes=minutes)
    starts, ends = utc_candidates(start, zone), utc_candidates(end, zone)
    windows = [(a, b) for a in starts for b in ends if a < b]
    chosen = None
    if not windows:
        status = "invalid_window"
    else:
        latest = max(a for a, b in windows)
        common_end = min(b for a, b in windows)
        lengths = [b - a for a, b in windows]
        if common_end - latest >= need:
            status, chosen = "fits", latest
        elif min(lengths) >= need:
            status = "clarify_start"
        elif max(lengths) >= need:
            status = "clarify_fit"
        else:
            status = "too_short"
    return dict(status=status, startUtc=chosen.isoformat() if chosen else None,
                validPairs=len(windows), nonpositivePairs=len(starts) * len(ends) - len(windows),
                startCandidates=[t.isoformat() for t in sorted(starts)],
                endCandidates=[t.isoformat() for t in sorted(ends)])


def compare_schedule(old, new, clock=time(2, 30)):
    ranges = []
    changed = count_changed = 0
    previous = None
    for day in range(365):
        local = datetime.combine(date(2025, 1, 1), clock) + timedelta(days=day)
        before, after = utc_candidates(local, old), utc_candidates(local, new)
        if before == after:
            continue
        changed += 1
        count_changed += len(before) != len(after)
        stamp = local.date().isoformat()
        if previous == day - 1:
            ranges[-1]["lastDate"] = stamp
        else:
            ranges.append({"firstDate": stamp, "lastDate": stamp})
        previous = day
    return dict(oldZone=old.key, newZone=new.key, localTime=clock.isoformat(timespec="minutes"), year=2025, comparedDates=365,
                changedDates=changed, candidateCountChangedDates=count_changed, changedRanges=ranges)


def survey_daily_schedule(files):
    """Count UTC candidates for each 02:30 local schedule slot in 2025."""
    counts = Counter()
    examples = {}
    for name, data in sorted(files.items()):
        zone = ZoneInfo.from_file(BytesIO(data), key=name)
        gap_days, overlap_days = [], []
        for day in range(365):
            local = datetime(2025, 1, 1, 2, 30) + timedelta(days=day)
            candidates = utc_candidates(local, zone)
            if not candidates:
                gap_days.append(local.date().isoformat())
            elif len(candidates) == 2:
                overlap_days.append(local.date().isoformat())
        profile = (len(gap_days), len(overlap_days))
        counts[profile] += 1
        examples.setdefault(profile, (name, gap_days, overlap_days))
    for profile, count in sorted(counts.items()):
        print("gap days", profile[0], "overlap days", profile[1], "zone IDs", count,
              "example", examples[profile])


def compare_aliases(path, files, zones, instants):
    with ZipFile(path) as wheel:
        rows = wheel.read("tzdata/zoneinfo/tzdata.zi").decode().splitlines()
    links = {alias: target for row in rows if row.startswith("L ")
             for _, target, alias in [row.split()]}
    for alias, target in links.items():
        for role, name in (("alias", alias), ("target", target)):
            if name not in files:
                raise ValueError(f"Missing {role} {name} in tzdata/zones for link {alias} -> {target}")
        if files[alias] != files[target]:
            raise ValueError(f"Packaged alias differs from its target: {alias} -> {target}")
    def offsets(zone, grid):
        return tuple(instant.astimezone(zone).utcoffset() for instant in grid)

    def equal_pairs(values):
        return sum(n * (n - 1) // 2 for n in Counter(values).values())

    historical_grid = [datetime(year, month, 15, 12, tzinfo=timezone.utc)
                       for year in range(1970, 2025) for month in range(1, 13)]
    signatures = {name: offsets(zone, instants) for name, zone in zones.items()}
    recent_pairs = equal_pairs(signatures.values())
    still_match = equal_pairs((signatures[name], offsets(zone, historical_grid)) for name, zone in zones.items())
    print("Pairs with matching recent offsets", recent_pairs,
          "of which identical TZif bytes", equal_pairs(files.values()),
          "and differing offsets on the historical grid", recent_pairs - still_match)
    print("zone IDs", len(files), "declared links", len(links), "distinct TZif payloads",
          len(set(files.values())), "distinct sampled offset profiles", len(set(signatures.values())))
    cordoba, tucuman = (zones["America/Argentina/" + city] for city in ("Cordoba", "Tucuman"))
    witness = datetime(2004, 6, 1, 12, tzinfo=timezone.utc)
    print("Cordoba and Tucuman match both monthly grids:",
          offsets(cordoba, historical_grid + instants) == offsets(tucuman, historical_grid + instants))
    print("Cordoba and Tucuman at", witness.isoformat(),
          witness.astimezone(cordoba).isoformat(), witness.astimezone(tucuman).isoformat())
    for name in ("Europe/Kiev", "Europe/Kyiv", "Europe/Helsinki"):
        print(name, "declared target", links.get(name), "TZif SHA-256", hashlib.sha256(files[name]).hexdigest())
    historical = datetime(1990, 1, 15, 12, tzinfo=timezone.utc)
    print("Offsets at", historical.isoformat(), {name: str(historical.astimezone(zones[name]).utcoffset())
                                                  for name in ("Europe/Kyiv", "Europe/Helsinki")})
    print("Kyiv and Helsinki offsets match at every sampled instant:",
          all(t.astimezone(zones["Europe/Kyiv"]).utcoffset() == t.astimezone(zones["Europe/Helsinki"]).utcoffset()
              for t in instants))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path, nargs="?")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--retry-key", nargs=3, metavar=("JOB", "ZONE", "SCHEDULED_LOCAL"),
                      help="resolve the original local schedule time to a job ID and UTC instant")
    mode.add_argument("--availability", nargs=4, metavar=("ZONE", "LOCAL_START", "LOCAL_END", "MINUTES"),
                      help="use a single pinned 2025.2 wheel to find a common UTC job start")
    mode.add_argument("--compare-schedule", nargs=2, metavar=("OLD_ZONE", "NEW_ZONE"),
                      help="compare UTC instants for a daily schedule in 2025 and report changed date ranges")
    mode.add_argument("--daily-schedule", action="store_true", help="count 2025 daily 02:30 slots using the newer wheel")
    parser.add_argument("--local-time", type=local_clock, metavar="HH:MM",
                        help="daily local run time for --compare-schedule (default 02:30)")
    parser.add_argument("--slot-date", type=date.fromisoformat, metavar="YYYY-MM-DD",
                        help="with --compare-schedule, show both UTC candidate lists for one local date in 2025")
    args = parser.parse_args()
    if args.slot_date and (not args.compare_schedule or args.slot_date.year != 2025):
        parser.error("--slot-date requires --compare-schedule and a date in 2025")
    if args.local_time is not None and not args.compare_schedule:
        parser.error("--local-time requires --compare-schedule")
    if args.availability or args.retry_key:
        if args.new is not None:
            option = "--availability" if args.availability else "--retry-key"
            parser.error(f"{option} takes one wheel (tzdata 2025.2)")
        name = args.availability[0] if args.availability else args.retry_key[1]
        try:
            files = zone_files(args.old, DIGESTS[1])
            if name not in files:
                raise ValueError(f"Unknown zone ID {name!r}")
            zone = ZoneInfo.from_file(BytesIO(files[name]), key=name)
            if args.retry_key:
                job, _, stamp = args.retry_key
                report = retry_key(job, zone, stamp)
            else:
                _, start, end, minutes = args.availability
                for stamp in (start, end):
                    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}", stamp):
                        raise ValueError("Expected local time in YYYY-MM-DDTHH:MM format")
                report = availability(zone, datetime.fromisoformat(start), datetime.fromisoformat(end), int(minutes))
        except (ValueError, OSError, OverflowError) as exc:
            parser.error(str(exc))
        print(json.dumps(report))
        raise SystemExit(0)
    if args.new is None:
        parser.error("Supply both wheels for the two-release survey")
    old_files, new_files = (zone_files(path, digest) for path, digest in zip([args.old, args.new], DIGESTS))
    if args.compare_schedule:
        old_name, new_name = args.compare_schedule
        for name, files, release in ((old_name, old_files, "old"), (new_name, new_files, "new")):
            if name not in files:
                parser.error(f"Unknown zone ID {name!r} in {release} wheel")
        old_zone = ZoneInfo.from_file(BytesIO(old_files[old_name]), key=old_name)
        new_zone = ZoneInfo.from_file(BytesIO(new_files[new_name]), key=new_name)
        clock = args.local_time or time(2, 30)
        if args.slot_date:
            local = datetime.combine(args.slot_date, clock)
            old_times, new_times = (sorted(utc_candidates(local, zone)) for zone in (old_zone, new_zone))
            report = dict(oldZone=old_name, newZone=new_name, localDateTime=local.isoformat(timespec="minutes"),
                          oldUtcCandidates=[t.isoformat() for t in old_times],
                          newUtcCandidates=[t.isoformat() for t in new_times], changed=old_times != new_times)
        else:
            report = compare_schedule(old_zone, new_zone, clock)
        print(json.dumps(report, indent=2))
        raise SystemExit(0)
    if args.daily_schedule:
        survey_daily_schedule(new_files)
        raise SystemExit(0)
    old, new = ({name: ZoneInfo.from_file(BytesIO(data), key=name) for name, data in files.items()}
                for files in (old_files, new_files))
    print("added", sorted(new.keys() - old.keys()), "removed", sorted(old.keys() - new.keys()))
    instants = [datetime(year, month, 15, 12, tzinfo=timezone.utc)
                for year in (2025, 2026) for month in range(1, 13)]
    compare_aliases(args.new, new_files, new, instants)
    shared = sorted(old.keys() & new.keys())
    changes = [(name, instant.isoformat()) for name in shared for instant in instants
               if instant.astimezone(old[name]).utcoffset() != instant.astimezone(new[name]).utcoffset()]
    print("shared IDs", len(shared), "sampled instants", len(instants), "offset changes", changes)
    for month in (1, 7):
        for name in ("America/Santiago", "America/Coyhaique"):
            local = datetime(2025, month, 15, 9, tzinfo=new[name])
            print(name, local.isoformat(), "UTC", local.astimezone(timezone.utc).isoformat())

    changed_files = [name for name in shared if old_files[name] != new_files[name]]
    print("shared IDs with changed binary data", changed_files)
    start = datetime(1900, 1, 1, 12, tzinfo=timezone.utc)
    stop = datetime(2025, 1, 1, 12, tzinfo=timezone.utc)
    for name in changed_files:
        differences = 0
        for day in range((stop - start).days):
            instant = start + timedelta(days=day)
            before = instant.astimezone(old[name])
            after = instant.astimezone(new[name])
            if before.utcoffset() != after.utcoffset():
                if differences == 0:
                    print(name, "first differing noon UTC", instant.isoformat(),
                          "local before", before.isoformat(), "local after", after.isoformat())
                    previous_noon = instant - timedelta(days=1)
                    for second in range(1, 86401):
                        probe = previous_noon + timedelta(seconds=second)
                        if probe.astimezone(old[name]).utcoffset() != probe.astimezone(new[name]).utcoffset():
                            print(name, "first differing second in preceding day", probe.isoformat())
                            break
                differences += 1
        print(name, "differing noon samples", differences, "of", (stop - start).days)

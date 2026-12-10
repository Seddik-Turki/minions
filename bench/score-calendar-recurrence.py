"""Verify a named-zone weekly VEVENT fixture. Requires python-dateutil and IANA tzdata."""
import json
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from dateutil.rrule import rruleset, rrulestr

receipt = json.loads((Path(__file__).parent / "receipts/calendar-recurrence.json").read_text(encoding="utf-8"))
fields = dict(line.split(":", 1) for line in receipt["input"].splitlines())


def local_time(property_name):
    [(key, value)] = [(k, v) for k, v in fields.items() if k.startswith(property_name + ";TZID=")]
    return datetime.strptime(value, "%Y%m%dT%H%M%S").replace(tzinfo=ZoneInfo(key.split("=", 1)[1]))


def utc(value):
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


series = rruleset()
series.rrule(rrulestr(fields["RRULE"], dtstart=local_time("DTSTART")))
series.rdate(local_time("RDATE"))
excluded = local_time("EXDATE")
series.exdate(excluded)
remaining = [utc(value) for value in series]
assert remaining == receipt["reportedRemaining"]
assert utc(excluded) == receipt["reportedExcluded"]
print("Remaining:", ", ".join(remaining))
print("Excluded:", utc(excluded))

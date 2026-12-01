"""Audit calendar-year plus ISO-week aggregation across one Gregorian cycle."""
from collections import Counter, defaultdict
from datetime import date, timedelta
import json


def report():
    start, end = date(2000, 1, 1), date(2400, 1, 1)
    crossings = Counter()
    combined = defaultdict(set)
    split = defaultdict(set)
    for offset in range((end - start).days):
        day = start + timedelta(days=offset)
        iso_year, week, _ = day.isocalendar()
        thursday = day + timedelta(days=3 - day.weekday())
        assert (iso_year, week) == (thursday.year, 1 + (thursday.timetuple().tm_yday - 1) // 7)
        correct = (iso_year, week)
        legacy = (day.year, week)
        combined[legacy].add(correct)
        split[correct].add(legacy)
        if iso_year != day.year:
            crossings[day.month] += 1
    # A complete ISO week surrounding either cycle endpoint may extend beyond the sample.
    return dict(days=(end-start).days, januaryPriorYear=crossings[1], decemberNextYear=crossings[12],
                legacyKeysCombiningWeeks=sum(len(groups)>1 for groups in combined.values()),
                isoWeeksSplitWithinSample=sum(len(groups)>1 for groups in split.values()))


def weekly_totals(rows):
    totals = [Counter(), Counter()]
    for stamp, amount in rows:
        day = date.fromisoformat(stamp)
        iso_year, week, _ = day.isocalendar()
        for year, total in zip((day.year, iso_year), totals):
            total[f"{year}-W{week:02}"] += amount
    return [dict(sorted(total.items())) for total in totals]


if __name__ == "__main__":
    rows = [("2018-01-01", 7), ("2018-12-31", 11), ("2019-01-01", 13),
            ("2020-12-31", 17), ("2021-01-01", 19)]
    legacy, correct = weekly_totals(rows)
    assert sum(legacy.values()) == sum(correct.values()) == sum(amount for _, amount in rows)
    print(json.dumps(dict(cycle=report(), rows=rows, calendarYearWithIsoWeek=legacy,
                          isoYearWithIsoWeek=correct), indent=2))

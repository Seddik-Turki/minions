"""Compare USD rendering in isolated Babel releases. Run with Python and uv on PATH."""
import json
from pathlib import Path
import subprocess
import sys
import unicodedata

VERSIONS = ("2.16.0", "2.17.0")
AMOUNTS = ("12345.67", "-12345.67")


def snapshot():
    from decimal import Decimal
    from babel.localedata import locale_identifiers
    from babel.numbers import format_currency

    return {locale: [format_currency(Decimal(amount), "USD", locale=locale) for amount in AMOUNTS]
            for locale in sorted(locale_identifiers())}


def visible(text):
    return "".join(c for c in text if unicodedata.category(c) not in {"Zs", "Cf"})


def compare():
    releases = []
    for version in VERSIONS:
        args = ["uv", "run", "--isolated", "--no-project", "--with", "Babel==" + version,
                "python", str(Path(__file__).resolve()), "--snapshot"]
        releases.append(json.loads(subprocess.check_output(args)))
    old, new = releases
    shared = sorted(old.keys() & new.keys())
    differences = {"spacing or format controls only": [], "other changes": []}
    for locale in shared:
        for amount, before, after in zip(AMOUNTS, old[locale], new[locale]):
            if before != after:
                group = "spacing or format controls only" if visible(before) == visible(after) else "other changes"
                differences[group].append((locale, amount, before, after))
    print("shared locales", len(shared), "added", len(new.keys() - old.keys()), "removed", len(old.keys() - new.keys()))
    print("matched locale/amount pairs", len(shared) * len(AMOUNTS))
    for group, rows in differences.items():
        print(group, len(rows), "locale/amount pairs;", len({row[0] for row in rows}), "distinct locales")
    # Keep the positive and negative examples together when two locales share a change.
    transitions = {}
    for locale in shared:
        if old[locale] != new[locale]:
            key = (tuple(old[locale]), tuple(new[locale]))
            transitions.setdefault(key, []).append(locale)
    print("distinct before/after pairs of renderings", len(transitions))
    for (before, after), locales in transitions.items():
        print(json.dumps({"locales": locales, "before": before, "after": after}, ensure_ascii=True))


if __name__ == "__main__":
    if sys.argv[1:] == ["--snapshot"]:
        print(json.dumps(snapshot(), ensure_ascii=True))
    else:
        compare()

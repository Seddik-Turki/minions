"""Replay a fixed-two-decimal display change on Babel's known currency codes."""
from collections import Counter
from decimal import Decimal
from importlib.metadata import version

from babel.numbers import format_currency, get_currency_precision, list_currencies

if version("Babel") != "2.17.0":
    raise RuntimeError("This replay requires Babel 2.17.0")

amount = Decimal("12.34567")
codes = sorted(list_currencies())
counts = Counter()
changed = Counter()
for code in codes:
    precision = get_currency_precision(code)
    counts[precision] += 1
    options = {"format": "\u00a4\u00a4 #,##0.00", "locale": "en_US"}
    original = format_currency(amount, code, currency_digits=True, **options)
    proposed = format_currency(amount, code, currency_digits=False, **options)
    changed[precision] += original != proposed
    if code in {"JPY", "USD", "KWD", "CLF"}:
        print(code, repr(original), "->", repr(proposed))
for precision in sorted(counts):
    print("fraction digits", precision, "scanned", counts[precision], "changed", changed[precision])
print("total", len(codes), "changed", sum(changed.values()))

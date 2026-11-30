"""Compare named percent-format placeholders in Django's compiled core translations."""
import argparse
from collections import Counter
from gettext import GNUTranslations
import hashlib
from pathlib import Path
import re
from zipfile import ZipFile

WHEEL_SHA256 = "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0"
CATALOG = re.compile(r"django/conf/locale/([^/]+)/LC_MESSAGES/django\.mo")
TOKEN = re.compile(r"%%|%\(([^)]+)\)[#0 +\-]*[0-9]*(?:\.[0-9]+)?[hlL]?([diouxXeEfFgGcrsa])")


def placeholders(message):
    return {(m[1], m[2]) for m in TOKEN.finditer(message) if m[1]}


def survey(wheel):
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != WHEEL_SHA256:
        raise ValueError("Expected the Django 5.1.4 wheel")
    counts = Counter()
    with ZipFile(wheel) as archive:
        for name in sorted(archive.namelist()):
            match = CATALOG.fullmatch(name)
            if not match:
                continue
            counts["catalogs"] += 1
            with archive.open(name) as stream:
                messages = GNUTranslations(stream)._catalog
            for key, translated in messages.items():
                if not key or not isinstance(key, str):
                    continue  # Exclude metadata and plural-form tuple keys.
                source = key.split("\x04", 1)[-1]
                expected, actual = placeholders(source), placeholders(translated)
                if expected or actual:
                    counts["localized messages with named placeholders"] += 1
                    if expected != actual:
                        counts["different name/conversion sets"] += 1
                        print(match[1], repr(source[:90]), sorted(expected - actual), sorted(actual - expected))
    for key, value in sorted(counts.items()):
        print(f"{key}: {value}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    survey(parser.parse_args().wheel)

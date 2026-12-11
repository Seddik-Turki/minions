"""Compare named percent-format placeholders in Django's compiled core translations."""
import argparse
from collections import Counter, defaultdict
from gettext import GNUTranslations
import hashlib
import json
from pathlib import Path
import re
import struct
from zipfile import ZipFile

WHEEL_SHA256 = "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0"
CATALOG = re.compile(r"django/conf/locale/([^/]+)/LC_MESSAGES/django\.mo")
TOKEN = re.compile(r"%%|%\(([^)]+)\)[#0 +\-]*[0-9]*(?:\.[0-9]+)?[hlL]?([diouxXeEfFgGcrsa])")


def placeholders(message):
    return {(m[1], m[2]) for m in TOKEN.finditer(message) if m[1]}


PLAIN_FIELD = re.compile(r"%%|%\(([^()]+)\)s|%")


def review_fields(messages):
    eligible = 0
    findings = []
    for key, translated in messages.items():
        if not isinstance(key, str) or not key:
            continue
        context, separator, source = key.partition("\x04")
        if not separator:
            source, context = key, None
        parts = list(PLAIN_FIELD.finditer(source))
        expected = Counter(m[1] for m in parts if m[1])
        if not expected or any(m[0] == "%" for m in parts):
            continue
        eligible += 1
        translated_parts = list(PLAIN_FIELD.finditer(translated))
        actual = Counter(m[1] for m in translated_parts if m[1])
        reasons = []
        if any(m[0] == "%" for m in translated_parts):
            reasons.append("nonPlainDirective")
        if expected.keys() != actual.keys():
            reasons.append("fieldSet")
        elif expected != actual:
            reasons.append("occurrenceCount")
        if reasons:
            findings.append(dict(context=context, message=source, translation=translated,
                                 expected=dict(expected), actual=dict(actual), reasons=reasons))
    return dict(eligible=eligible, findings=findings)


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


def candidate_rows(keys):
    candidates = []
    for key in sorted(keys):
        context, separator, message = key.rpartition("\x04")
        candidates.append(dict(context=context if separator else None, message=message))
    return candidates


def source_candidates(messages, translation):
    return candidate_rows(k for k, v in messages.items() if isinstance(k, str) and k and v == translation)


def translation_index(path):
    with path.open("rb") as stream:
        messages = GNUTranslations(stream)._catalog
    labels = defaultdict(set)
    for key, label in messages.items():
        if isinstance(key, str) and key:
            labels[label].add(key)
    return labels


def changed_translations(old_path, new_path):
    old, new = translation_index(old_path), translation_index(new_path)
    rows = []
    for label in sorted(old.keys() | new.keys()):
        before, after = old.get(label, set()), new.get(label, set())
        if before != after:
            rows.append(dict(translation=label, before=candidate_rows(before), after=candidate_rows(after)))
    return rows


def lookup_message(path, message, context=None, fallbacks=()):
    key = message if context is None else f"{context}\x04{message}"
    result = dict(message=message, context=context, template=message, source="fallback", catalogPath=None)
    for file in (path, *fallbacks):
        with file.open("rb") as stream:
            catalog = GNUTranslations(stream)
        if key in catalog._catalog:
            entry = key
        else:
            entry = (key, catalog.plural(1))
        if entry in catalog._catalog:
            result.update(template=catalog._catalog[entry], source="catalog", catalogPath=str(file))
            break
    return result


def lookup_plural(path, singular, plural, counts, context=None, fallbacks=()):
    catalogs = []
    for file in (path, *fallbacks):
        with file.open("rb") as stream:
            catalogs.append((file, GNUTranslations(stream)))
    key = singular if context is None else f"{context}\x04{singular}"
    results = []
    for n in counts:
        for file, catalog in catalogs:
            index = catalog.plural(n)
            if (key, index) in catalog._catalog:
                row = dict(count=n, pluralIndex=index, template=catalog._catalog[key, index], source="catalog")
                if fallbacks:
                    row["catalogPath"] = str(file)
                break
        else:
            row = dict(count=n, pluralIndex=None if fallbacks else index,
                       template=singular if n == 1 else plural, source="fallback")
            if fallbacks:
                row["catalogPath"] = None
        results.append(row)
    return results


def compare_plural_rules(before, after, through):
    with before.open("rb") as stream:
        old = GNUTranslations(stream)
    with after.open("rb") as stream:
        new = GNUTranslations(stream)
    first = {}
    for count in range(through + 1):
        pair = int(old.plural(count)), int(new.plural(count))
        first.setdefault(pair, count)
    return dict(throughCount=through, witnesses=[
        dict(count=count, oldIndex=i, newIndex=j) for (i, j), count in first.items()
    ])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="pinned Django wheel, or a compiled .mo file for message lookup")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--compare-plural-rules", type=Path, metavar="NEW.mo",
                      help="compare the input catalog's plural selector with a second catalog")
    parser.add_argument("--through-count", type=int, metavar="N",
                        help="compare plural selectors for every integer from 0 through N inclusive")
    mode.add_argument("--review-fields", action="store_true",
                      help="list singular translations with changed plain named string fields in one .mo catalog")
    mode.add_argument("--lookup-message", metavar="MSGID", help="locate the catalog entry used for a singular gettext lookup")
    mode.add_argument("--lookup-plural", nargs=2, metavar=("SINGULAR", "PLURAL"))
    mode.add_argument("--changed-translations", type=Path, metavar="NEW.mo",
                      help="list singular translated labels whose source candidates changed between catalogs")
    mode.add_argument("--find-translation", metavar="TEXT", help="list all singular source keys with this exact stored translation in one .mo file")
    parser.add_argument("--count", action="append", type=int, help="integer count to probe; repeat for multiple counts")
    parser.add_argument("--context", help="exact gettext message context")
    parser.add_argument("--fallback-catalog", action="append", type=Path, default=[], metavar="FILE",
                        help="try an additional compiled catalog in argument order; repeat for multiple files")
    parser.add_argument("--require-catalog-entry", action="store_true",
                        help="exit 3 when a lookup falls through all supplied catalogs")
    args = parser.parse_args()
    if args.through_count is not None and args.compare_plural_rules is None:
        parser.error("--through-count requires --compare-plural-rules")
    if args.compare_plural_rules is not None:
        if args.through_count is None or args.through_count < 0:
            parser.error("--compare-plural-rules requires a nonnegative --through-count")
        if args.count is not None or args.context is not None or args.fallback_catalog or args.require_catalog_entry:
            parser.error("--compare-plural-rules takes no message lookup options")
        try:
            result = compare_plural_rules(args.input, args.compare_plural_rules, args.through_count)
        except (OSError, ValueError, struct.error, ArithmeticError) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(result, separators=(",", ":")))
    elif args.changed_translations is not None:
        if args.count or args.context is not None or args.fallback_catalog or args.require_catalog_entry:
            parser.error("--changed-translations compares two catalogs and takes no lookup options")
        try:
            changes = changed_translations(args.input, args.changed_translations)
        except (OSError, ValueError, struct.error) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(changes, separators=(",", ":")))
    elif args.find_translation is not None:
        if args.count or args.context is not None or args.fallback_catalog or args.require_catalog_entry:
            parser.error("--find-translation reads one catalog and takes no lookup options")
        try:
            with args.input.open("rb") as stream:
                result = source_candidates(GNUTranslations(stream)._catalog, args.find_translation)
        except (OSError, ValueError, struct.error) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(result, separators=(",", ":")))
    elif args.review_fields:
        if args.count is not None or args.context is not None or args.fallback_catalog or args.require_catalog_entry:
            parser.error("--review-fields reads one catalog and takes no lookup options")
        try:
            with args.input.open("rb") as stream:
                result = review_fields(GNUTranslations(stream)._catalog)
        except (OSError, ValueError) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(result, separators=(",", ":")))
    elif args.lookup_message is not None:
        if not args.lookup_message or args.count:
            parser.error("--lookup-message needs a nonempty message and takes no --count")
        result = lookup_message(args.input, args.lookup_message, args.context, args.fallback_catalog)
        print(json.dumps(result, indent=2))
        if args.require_catalog_entry and result["source"] == "fallback":
            parser.exit(3)
    elif args.lookup_plural:
        if not args.count:
            parser.error("--lookup-plural requires at least one --count")
        results = lookup_plural(args.input, *args.lookup_plural, args.count, args.context, args.fallback_catalog)
        print(json.dumps(results, indent=2))
        if args.require_catalog_entry and any(row["source"] == "fallback" for row in results):
            parser.exit(3)
    elif args.require_catalog_entry:
        parser.error("--require-catalog-entry requires a message or plural lookup")
    elif args.count is not None or args.context is not None or args.fallback_catalog:
        parser.error("--count requires --lookup-plural; --context and --fallback-catalog require a lookup")
    else:
        survey(args.input)

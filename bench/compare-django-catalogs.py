"""Compare shipped gettext runtime entries with catalogs rebuilt from the matching PO files."""
import argparse
from collections import Counter
from gettext import GNUTranslations
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def catalog(blob):
    translation = GNUTranslations(BytesIO(blob))
    entries = dict(translation._catalog)
    entries.pop("", None)  # Header order can vary without changing translated strings.
    return entries, translation


def survey(django, parser, million_boundaries=False):
    probes = (999_999, 1_000_000, 1_000_001, 1_999_999, 2_000_000, 2_000_001) if million_boundaries else range(201)
    for path, digest in [
        (django, "236e023f021f5ce7dee5779de7b286565fdea5f4ab86bae5338e3f7b69896cf0"),
        (parser, "1c77ee1b81feb31df9bca258cbc58db1bbb32d10214b173882452c73af06d62d"),
    ]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"unexpected wheel digest for {path}")
    sys.path.insert(0, str(parser.resolve()))
    import polib

    counts = Counter()
    differences = []
    with ZipFile(django) as archive:
        names = set(archive.namelist())
        sources = {name[:-3] for name in names if name.endswith(".po")}
        binaries = {name[:-3] for name in names if name.endswith(".mo")}
        for base in sorted(sources & binaries):
            po = polib.pofile(archive.read(base + ".po").decode("utf-8"))
            rebuilt_bytes = po.to_binary()
            shipped_bytes = archive.read(base + ".mo")
            rebuilt, rebuilt_catalog = catalog(rebuilt_bytes)
            shipped, shipped_catalog = catalog(shipped_bytes)
            missing = rebuilt.keys() - shipped.keys()
            extra = shipped.keys() - rebuilt.keys()
            changed = sum(rebuilt[k] != shipped[k] for k in rebuilt.keys() & shipped.keys())
            counts.update(pairs=1, shipped_entries=len(shipped), rebuilt_entries=len(rebuilt),
                          only_rebuilt=len(missing), only_shipped=len(extra), changed=changed)
            rebuilt_rule = rebuilt_catalog.info().get("plural-forms")
            shipped_rule = shipped_catalog.info().get("plural-forms")
            index_differences = [n for n in probes if rebuilt_catalog.plural(n) != shipped_catalog.plural(n)]
            first_difference = next(iter(index_differences), None)
            example = None
            for entry in po.translated_entries() if index_differences else []:
                if not entry.msgid_plural:
                    continue
                for n in index_differences:
                    args = (entry.msgid, entry.msgid_plural, n)
                    if entry.msgctxt is None:
                        a, b = shipped_catalog.ngettext(*args), rebuilt_catalog.ngettext(*args)
                    else:
                        a = shipped_catalog.npgettext(entry.msgctxt, *args)
                        b = rebuilt_catalog.npgettext(entry.msgctxt, *args)
                    if a != b:
                        example = {"n": n, "msgid": entry.msgid, "context": entry.msgctxt, "shipped": a, "rebuilt": b}
                        break
                if example:
                    break
            counts.update(different_returned_text=example is not None)
            has_plurals = any(isinstance(key, tuple) for key in shipped)
            counts["different_index_million_boundaries" if million_boundaries else "different_index_0_to_200"] += first_difference is not None
            counts.update(different_index_with_plural_entries=first_difference is not None and has_plurals)
            counts.update(different_binary=shipped_bytes != rebuilt_bytes,
                          different_plural_forms=shipped_rule != rebuilt_rule)
            if missing or extra or changed or shipped_rule != rebuilt_rule:
                differences.append({"path": base, "only_rebuilt": len(missing),
                                    "only_shipped": len(extra), "changed": changed, "plural_forms_changed": shipped_rule != rebuilt_rule,
                                    "first_index_difference": first_difference, "has_plural_entries": has_plurals,
                                    "returned_text_example": example})
    return {"tested_counts": list(probes), "counts": counts, "unpaired_po": sorted(sources - binaries),
            "unpaired_mo": sorted(binaries - sources), "differing_pairs": differences}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("django", type=Path)
    cli.add_argument("parser", type=Path)
    cli.add_argument("--million-boundaries", action="store_true",
                     help="probe immediately before, at and after one and two million")
    options = cli.parse_args()
    print(json.dumps(survey(options.django, options.parser, options.million_boundaries), indent=2))

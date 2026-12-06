"""Audit explicit local HTML fragment links in the Python 3.12.0 documentation ZIP."""
import argparse
import hashlib
import json
import posixpath
import sys
from collections import Counter, defaultdict
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

from lxml import html

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", type=Path)
parser.add_argument("--impact", action="append", metavar="PAGE#FRAGMENT",
                    help="list pages referring to the selected destinations; repeat for multiple anchors")
args = parser.parse_args()
raw = args.archive.read_bytes()
if hashlib.sha256(raw).hexdigest() != "87eb7fa9ffec111a02d0a0515bd219a09735942e3d488e4f88d51f5befc895fa":
    sys.exit("Expected python-3.12.0-docs-html.zip")
def target_counts(root):
    ids = Counter(root.xpath("//@id"))
    names = Counter(root.xpath("//a/@name"))
    # ID lookup takes precedence over legacy named anchors.
    return {**names, **ids}


anchors = {}
links = []
with ZipFile(BytesIO(raw)) as archive:
    for page in sorted(name for name in archive.namelist() if name.endswith(".html")):
        root = html.fromstring(archive.read(page), parser=html.HTMLParser(encoding="utf-8"))
        assert not root.xpath("//base[@href]"), "Relative resolution requires handling base href"
        anchors[page] = target_counts(root)
        for href in root.xpath("//a/@href"):
            url = urlsplit(href)
            if not url.fragment or url.scheme or url.netloc or url.path.startswith("/"):
                continue
            target = posixpath.normpath(posixpath.join(posixpath.dirname(page), unquote(url.path))) if url.path else page
            links.append((page, target, url.fragment))

def audit(anchors, links):
    counts = Counter()
    examples = {}
    all_anchors = set().union(*anchors.values())
    for page, target, raw_fragment in links:
        if target not in anchors:
            counts["target outside indexed HTML"] += 1
            continue
        fragment = unquote(raw_fragment)
        matches = anchors[target].get(fragment, 0)
        correct = matches > 0
        if matches > 1:
            counts["link occurrences with multiple targets"] += 1
            examples.setdefault("multiple targets", (page, target, raw_fragment))
        if not correct:
            examples.setdefault("unmatched", (page, target, raw_fragment))
        counts["fragment changed by decoding"] += raw_fragment != fragment
        counts["checked"] += 1
        counts["target anchor found"] += correct
        for label, verdict in [("raw fragment", raw_fragment in anchors[target]),
                               ("source page", fragment in anchors[page]),
                               ("any page", fragment in all_anchors)]:
            if verdict != correct:
                key = label + (" false positive" if verdict else " false negative")
                counts[key] += 1
                examples.setdefault(key, (page, target, raw_fragment))
    return counts, examples


if args.impact:
    prefix = "python-3.12.0-docs-html/"
    selected = {}
    for value in args.impact:
        page, _, fragment = value.partition("#")
        if not fragment or prefix + page not in anchors:
            parser.error(f"expected a documentation-relative HTML page and nonempty fragment: {value}")
        selected[prefix + page, unquote(fragment)] = 0
    affected = Counter()
    for source, target, raw_fragment in links:
        key = target, unquote(raw_fragment)
        if key in selected:
            selected[key] += 1
            affected[source.removeprefix(prefix)] += 1
    targets = [dict(page=page.removeprefix(prefix), fragment=fragment,
                    matchingAnchors=anchors[page].get(fragment, 0), links=count)
               for (page, fragment), count in selected.items()]
    print(json.dumps(dict(targets=targets, linkOccurrences=sum(affected.values()),
                          referringPageCount=len(affected), referringPages=dict(sorted(affected.items()))),
                     indent=2))
    sys.exit(0)

counts, examples = audit(anchors, links)
referrers = defaultdict(Counter)
for page, target, raw_fragment in links:
    if target in anchors:
        referrers[target, unquote(raw_fragment)][page] += 1
print("Distinct destinations", len(referrers), "source-destination pairs",
      sum(len(pages) for pages in referrers.values()))
for label, measure in (("link occurrences", lambda pages: sum(pages.values())),
                       ("referring pages", len)):
    highest = max(map(measure, referrers.values()))
    for key, pages in sorted(referrers.items()):
        if measure(pages) == highest:
            print("Leader by", label, *key, "occurrences", sum(pages.values()), "pages", len(pages))
print("Indexed pages", len(anchors), "link occurrences", len(links))
print(dict(counts))
for key, example in examples.items():
    print(key, *example)

fixture, _ = audit({"a.html": {}, "b.html": {"caf\u00e9": 1}, "c.html": {"demo": 1}},
                   [("a.html", "b.html", "demo"), ("a.html", "b.html", "caf%C3%A9")])
assert fixture["any page false positive"] == 1 and fixture["raw fragment false negative"] == 1
print("Distinguishing fixture", dict(fixture))

duplicate_fixture = html.fromstring("""
<div><a id="same" name="same"></a><a name="same"></a>
<span id="twice"></span><span id="twice"></span>
<a name="legacy"></a><a name="legacy"></a></div>""")
targets = target_counts(duplicate_fixture)
assert targets == {"same": 1, "twice": 2, "legacy": 2}
duplicates, _ = audit({"test.html": targets},
                      [("test.html", "test.html", key) for key in targets])
assert duplicates["link occurrences with multiple targets"] == 2
repeated = Counter(key for page in anchors.values() for key, count in page.items()
                   if key and count > 1)
print("Repeated targets (number of pages per name)", repeated.most_common(10))
print("Link occurrences with multiple targets", counts["link occurrences with multiple targets"])

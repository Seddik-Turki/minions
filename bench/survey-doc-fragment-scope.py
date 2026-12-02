"""Audit explicit local HTML fragment links in the Python 3.12.0 documentation ZIP."""
import hashlib
import posixpath
import sys
from collections import Counter
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

from lxml import html

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "87eb7fa9ffec111a02d0a0515bd219a09735942e3d488e4f88d51f5befc895fa":
    sys.exit("Expected python-3.12.0-docs-html.zip")
anchors = {}
links = []
with ZipFile(BytesIO(raw)) as archive:
    for page in sorted(name for name in archive.namelist() if name.endswith(".html")):
        root = html.fromstring(archive.read(page), parser=html.HTMLParser(encoding="utf-8"))
        assert not root.xpath("//base[@href]"), "Relative resolution requires handling base href"
        anchors[page] = set(root.xpath("//@id | //a/@name"))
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
        correct = fragment in anchors[target]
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


counts, examples = audit(anchors, links)
print("Indexed pages", len(anchors), "link occurrences", len(links))
print(dict(counts))
for key, example in examples.items():
    print(key, *example)

fixture, _ = audit({"a.html": set(), "b.html": {"café"}, "c.html": {"demo"}},
                   [("a.html", "b.html", "demo"), ("a.html", "b.html", "caf%C3%A9")])
assert fixture["any page false positive"] == 1 and fixture["raw fragment false negative"] == 1
print("Distinguishing fixture", dict(fixture))

"""Usage: python score-book-redirects.py /path/to/book.toml /path/to/SUMMARY.md (Python 3.11+)."""
from collections import Counter
from pathlib import Path
import hashlib
import json
import re
import sys
import tomllib

config, summary = [Path(arg).read_bytes() for arg in sys.argv[1:]]
redirects = tomllib.loads(config.decode())["output"]["html"]["redirect"]
pages = {p[:-3] + ".html" for p in re.findall(r"\]\(([^)#]+\.md)\)", summary.decode())}

def slug(path):
    return re.sub(r"^ch\d+-\d+-", "", path.rsplit("/", 1)[-1])

counts = Counter()
misses = []
for old, target in redirects.items():
    counts["declared"] += 1
    page, _, fragment = target.partition("#")
    if page not in pages:
        counts["outside_chapter_inventory"] += 1
        continue
    counts["in_inventory"] += 1
    counts["with_fragment"] += bool(fragment)
    counts["identical_basename"] += old.rsplit("/", 1)[-1] == page.rsplit("/", 1)[-1]
    candidates = sorted(p for p in pages if slug(p) == slug(old))
    if candidates == [page]:
        counts["unique_slug_page_match"] += 1
        counts["unique_slug_exact_target"] += not fragment
    else:
        misses.append({"old": old, "target": target, "slug_candidates": candidates})
print(json.dumps({"revision": "c976903459e37407cfa6964530ea3469957b3549",
    "configSha256": hashlib.sha256(config).hexdigest(), "summarySha256": hashlib.sha256(summary).hexdigest(),
    "chapterPages": len(pages), "counts": counts, "slugMisses": misses}, indent=2))

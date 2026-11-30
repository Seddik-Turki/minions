# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown-it-py==4.0.0", "html5lib==1.1"]
# ///
"""Compare two renderer presets on the pinned CommonMark 0.31.2 corpus."""
import hashlib
import json
import sys
from collections import Counter
from importlib.metadata import version
from pathlib import Path

import html5lib
from markdown_it import MarkdownIt

raw = Path(sys.argv[1]).read_bytes()
digest = hashlib.sha256(raw).hexdigest()
if digest != "d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20":
    raise SystemExit("Expected the original CommonMark 0.31.2 spec.json bytes")

def tree(node):
    return (node.tag, sorted(node.attrib.items()), node.text, node.tail,
            tuple(tree(child) for child in node))


examples = json.loads(raw)
original = MarkdownIt("commonmark")
candidate = MarkdownIt("default")
changes = []
sections = Counter()
changed_trees = []
matches = Counter()
for item in examples:
    before = original.render(item["markdown"])
    after = candidate.render(item["markdown"])
    matches["commonmark"] += before == item["html"]
    matches["default"] += after == item["html"]
    if before != after:
        changes.append(item["example"])
        if tree(html5lib.parseFragment(before)) != tree(html5lib.parseFragment(after)):
            changed_trees.append(item["example"])
        sections[item["section"]] += 1

print(json.dumps({"rendererVersion": version("markdown-it-py"), "corpusSha256": digest,
                  "examples": len(examples), "exactHtmlMatches": matches,
                  "changedHtmlCount": len(changes), "changedTreeCount": len(changed_trees),
                  "changedTreeExamples": changed_trees, "changedBySection": sections, "changedExamples": changes}, indent=2))


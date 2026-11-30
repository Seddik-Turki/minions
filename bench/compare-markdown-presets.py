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
# Hold the default preset fixed while restoring each option separately and together.
overrides = {
    "html": {"html": True},
    "xhtmlOut": {"xhtmlOut": True},
    "both": {"html": True, "xhtmlOut": True},
}
variants = {name: MarkdownIt("default", options) for name, options in overrides.items()}
variant_differences = {name: {"serialized": 0, "tree": 0} for name in variants}

changes = []
sections = Counter()
changed_trees = []
matches = Counter()
for item in examples:
    before = original.render(item["markdown"])
    after = candidate.render(item["markdown"])
    matches["commonmark"] += before == item["html"]
    matches["default"] += after == item["html"]
    baseline_tree = tree(html5lib.parseFragment(before))
    for name, renderer in variants.items():
        result = renderer.render(item["markdown"])
        if result != before:
            variant_differences[name]["serialized"] += 1
            variant_differences[name]["tree"] += tree(html5lib.parseFragment(result)) != baseline_tree
    if before != after:
        changes.append(item["example"])
        if baseline_tree != tree(html5lib.parseFragment(after)):
            changed_trees.append(item["example"])
        sections[item["section"]] += 1

# This extension is outside the CommonMark example corpus.
control = "~~deleted~~"
extension_control = {"markdown": control, "commonmark": original.render(control),
                     "defaultWithBoth": variants["both"].render(control)}

print(json.dumps({"rendererVersion": version("markdown-it-py"), "corpusSha256": digest,
                  "settingDifferencesFromCommonmark": variant_differences, "extensionControl": extension_control,
                  "examples": len(examples), "exactHtmlMatches": matches,
                  "changedHtmlCount": len(changes), "changedTreeCount": len(changed_trees),
                  "changedTreeExamples": changed_trees, "changedBySection": sections, "changedExamples": changes}, indent=2))


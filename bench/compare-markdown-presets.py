# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown-it-py==4.0.0", "html5lib==1.1"]
# ///
"""Compare two renderer presets on the pinned CommonMark 0.31.2 corpus."""
import argparse
import hashlib
import json
from collections import Counter
from importlib.metadata import version
from pathlib import Path

import html5lib
from markdown_it import MarkdownIt

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("corpus", type=Path)
parser.add_argument("--diagnose", nargs="+", metavar="ID=pass|fail",
                    help="match observed exact-HTML verdicts against six candidate settings")
args = parser.parse_args()
raw = args.corpus.read_bytes()
digest = hashlib.sha256(raw).hexdigest()
if digest != "d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20":
    raise SystemExit("Expected the original CommonMark 0.31.2 spec.json bytes")

def tree(node):
    return (node.tag, sorted(node.attrib.items()), node.text, node.tail,
            tuple(tree(child) for child in node))


examples = json.loads(raw)
original = MarkdownIt("commonmark")
candidate = MarkdownIt("default")
if args.diagnose:
    by_id = {str(item["example"]): item for item in examples}
    observed = {}
    for entry in args.diagnose:
        example, _, verdict = entry.partition("=")
        if example not in by_id or verdict not in ("pass", "fail"):
            parser.error(f"Expected an existing example ID and pass or fail, got {entry!r}")
        if example in observed and observed[example] != verdict:
            parser.error(f"Conflicting verdicts for example {example}")
        observed[example] = verdict
    settings = {"commonmark": original, "default": candidate}
    for rule in ("reference", "escape", "fence", "code"):
        settings[f"commonmark-without-{rule}"] = MarkdownIt("commonmark").disable(rule)
    matching = []
    for name, renderer in settings.items():
        for example, verdict in observed.items():
            item = by_id[example]
            passed = renderer.render(item["markdown"]) == item["html"]
            if passed != (verdict == "pass"):
                break
        else:
            matching.append(name)
    report = {"observed": observed, "candidateCount": len(settings), "matching": matching}
    if len(matching) > 1:
        best_remaining = len(matching)
        for item in examples:
            passed, failed = [], []
            for name in matching:
                if settings[name].render(item["markdown"]) == item["html"]:
                    passed.append(name)
                else:
                    failed.append(name)
            remaining = max(len(passed), len(failed))
            if remaining < best_remaining:
                best_remaining = remaining
                report["nextFixture"] = {"example": item["example"], "pass": passed, "fail": failed}
                if remaining == (len(matching) + 1) // 2:
                    break
    print(json.dumps(report))
    raise SystemExit(0)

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


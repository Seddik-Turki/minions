# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown-it-py==4.0.0", "html5lib==1.1"]
# ///
"""Compare CommonMark renderer presets or the anchor destinations in two rendered HTML files."""
import argparse
import hashlib
import json
import sys
from collections import Counter
from importlib.metadata import version
from pathlib import Path
from urllib.parse import unquote

import html5lib
from markdown_it import MarkdownIt

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("corpus", type=Path, nargs="?", help="pinned CommonMark spec.json for preset comparisons")
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--check-fragment-ids", type=Path, metavar="HTML",
                  help="check each nonempty fragment-only anchor href against element IDs in one UTF-8 document")
mode.add_argument("--external-link-plan", nargs="+", type=Path, metavar="HTML",
                  help="group literal HTTP(S) hrefs by fetch URL and retain each page, position and suffix")
mode.add_argument("--compare-html-links", nargs=2, type=Path, metavar=("BEFORE", "AFTER"),
                  help="compare ordered HTML anchor href attributes in two UTF-8 documents")
mode.add_argument("--example-packet", type=int, nargs="+", metavar="ID",
                  help="export Markdown, expected HTML and both rendered outputs in requested order")
mode.add_argument("--diagnose", nargs="+", metavar="ID=pass|fail",
                    help="match observed exact-HTML verdicts against six candidate settings")
parser.add_argument("--element-names", action="store_true",
                    help="add the parsed element names in document order to each exported example")
plan_options = parser.add_mutually_exclusive_group()
plan_options.add_argument("--retry-url", metavar="URL", action="append",
                          help="export only these exact fetch URLs with a shared page table (repeatable)")
plan_options.add_argument("--checked-url", action="append", metavar="URL",
                    help="with --external-link-plan, report page coverage for previously checked fetch URLs (repeatable)")
parser.add_argument("--assign-workers", type=int, metavar="N",
                    help="assign pending external URL jobs to up to N workers, keeping each page together")
parser.add_argument("--expected-assignment-sha256", metavar="SHA256",
                    help="with --assign-workers, require the same page, job, and worker mapping as a saved plan")
parser.add_argument("--locate-old-anchor", type=int, metavar="N",
                    help="with --compare-html-links, find all new positions of old anchor N's exact href (one-based)")
args = parser.parse_args()
if args.locate_old_anchor is not None and not args.compare_html_links:
    parser.error("--locate-old-anchor requires --compare-html-links")
if args.expected_assignment_sha256 is not None and args.assign_workers is None:
    parser.error("--expected-assignment-sha256 requires --assign-workers")
if args.assign_workers is not None:
    if args.assign_workers < 1 or not args.external_link_plan or args.retry_url:
        parser.error("--assign-workers needs a positive count and --external-link-plan without --retry-url")
if args.retry_url is not None and not args.external_link_plan:
    parser.error("--retry-url requires --external-link-plan")
if args.checked_url and not args.external_link_plan:
    parser.error("--checked-url requires --external-link-plan")
if args.element_names and not args.example_packet:
    parser.error("--element-names requires --example-packet")
def read_links(path):
    document = html5lib.parse(path.read_text(encoding="utf-8-sig"))
    return [anchor.get("href") for anchor in document.iter("{http://www.w3.org/1999/xhtml}a")]


def assign_link_jobs(jobs, checked, worker_count):
    from heapq import heappop, heappush

    pages_by_job = {}
    jobs_by_page = {}
    for index, (url, locations) in enumerate(jobs.items(), 1):
        if url in checked:
            continue
        pages = {location["page"] for location in locations}
        pages_by_job[index] = pages
        for page in pages:
            jobs_by_page.setdefault(page, []).append(index)

    components = []
    for start in jobs_by_page:
        if not jobs_by_page[start]:
            continue
        pending = [start]
        pages = set()
        indices = set()
        while pending:
            page = pending.pop()
            if page in pages:
                continue
            pages.add(page)
            for index in jobs_by_page[page]:
                if index not in indices:
                    indices.add(index)
                    pending.extend(pages_by_job[index] - pages)
            jobs_by_page[page] = []
        components.append((sorted(indices), sorted(pages)))

    assignments = []
    loads = []
    for indices, pages in sorted(components, key=lambda part: (-len(part[0]), part[0][0])):
        if len(assignments) < worker_count:
            worker = len(assignments)
            assignments.append({"worker": worker + 1, "pages": [], "jobs": []})
            load = 0
        else:
            load, worker = heappop(loads)
        assignments[worker]["jobs"].extend(indices)
        assignments[worker]["pages"].extend(pages)
        heappush(loads, (load + len(indices), worker))
    for assignment in assignments:
        assignment["pages"].sort()
        assignment["jobs"].sort()
    return assignments


if args.external_link_plan:
    if args.corpus is not None:
        parser.error("--external-link-plan takes only the HTML files to scan")
    selected = set(args.retry_url or [])
    paths = []
    jobs = {}
    seen = set()
    try:
        for path in args.external_link_plan:
            resolved = path.resolve()
            if resolved in seen:
                parser.error(f"Repeated HTML file: {path}")
            seen.add(resolved)
            if not selected:
                paths.append(path)
            for position, href in enumerate(read_links(path), 1):
                if href and href.startswith(("https://", "http://")):
                    url, marker, fragment = href.partition("#")
                    if selected:
                        if url not in selected:
                            continue
                        if not paths or paths[-1] != path:
                            paths.append(path)
                    jobs.setdefault(url, []).append({"page": len(paths), "anchorPosition": position,
                                                     "suffix": marker + fragment})
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Could not read rendered HTML: {error}\n")
    unknown = selected.difference(jobs)
    if unknown:
        parser.error(f"Retry URL outside the plan: {min(unknown)}")
    report = {"pages": [str(path) for path in paths],
              "occurrences": sum(map(len, jobs.values())),
              "jobs": [{"url": url, "locations": locations} for url, locations in jobs.items()]}
    if args.checked_url:
        checked = set(args.checked_url)
        unknown = checked.difference(jobs)
        if unknown:
            parser.error(f"Checked URL outside the plan: {min(unknown)}")
        required = Counter()
        completed = Counter()
        for url, locations in jobs.items():
            for page in {location["page"] for location in locations}:
                required[page] += 1
                if url in checked:
                    completed[page] += 1
        report["pageCoverage"] = [
            {"page": page, "checkedUrls": completed[page], "requiredUrls": required[page],
             "complete": required[page] > 0 and completed[page] == required[page]}
            for page in range(1, len(paths) + 1)
        ]
    if args.assign_workers is not None:
        report["assignments"] = assign_link_jobs(jobs, set(args.checked_url or ()), args.assign_workers)
        identity = [report["pages"], report["jobs"], report["assignments"]]
        encoded = json.dumps(identity, ensure_ascii=True, separators=(",", ":"), sort_keys=True)
        report["assignmentSha256"] = hashlib.sha256(encoded.encode("ascii")).hexdigest()
        if args.expected_assignment_sha256 is not None and args.expected_assignment_sha256 != report["assignmentSha256"]:
            parser.exit(3, "Link assignment differs from the expected SHA-256. Rebuild the worker assignments.\n")

    if args.retry_url is not None:
        sys.stdout.buffer.write((json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8"))
    else:
        print(json.dumps(report))
    raise SystemExit(0)

if args.check_fragment_ids:
    if args.corpus is not None:
        parser.error("--check-fragment-ids takes only the HTML file")
    try:
        document = html5lib.parse(args.check_fragment_ids.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Could not read rendered HTML: {error}\n")
    ids = Counter(node.get("id") for node in document.iter() if node.get("id") is not None)
    checked = 0
    issues = []
    for position, anchor in enumerate(document.iter("{http://www.w3.org/1999/xhtml}a"), 1):
        href = anchor.get("href", "")
        if href.startswith("#") and len(href) > 1:
            checked += 1
            count = ids[unquote(href[1:])]
            if count != 1:
                issues.append({"anchorPosition": position, "href": href, "matchingIds": count})
    print(json.dumps({"checkedLinks": checked, "linksWithUniqueId": checked - len(issues), "issues": issues}))
    raise SystemExit(0)

if args.compare_html_links:
    if args.corpus is not None:
        parser.error("--compare-html-links takes only the two HTML files")

    try:
        before, after = map(read_links, args.compare_html_links)
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Could not read rendered HTML: {error}\n")
    difference = None
    for index in range(max(len(before), len(after))):
        if index < len(before) and index < len(after) and before[index] == after[index]:
            continue
        difference = {"position": index + 1}
        if index < len(before):
            difference["beforeHref"] = before[index]
        if index < len(after):
            difference["afterHref"] = after[index]
        break
    report = {"beforeAnchors": len(before), "afterAnchors": len(after),
              "sameDestinations": difference is None, "firstDifference": difference}
    if args.locate_old_anchor is not None:
        position = args.locate_old_anchor
        if not 1 <= position <= len(before):
            parser.error(f"Old anchor position {position} outside 1..{len(before)}")
        href = before[position - 1]
        if href is None:
            parser.error(f"Old anchor {position} has no href")
        matches = [index for index, value in enumerate(after, 1) if value == href]
        report["oldAnchor"] = {"position": position, "href": href, "matchingPositions": matches,
                               "samePosition": position in matches}
    print(json.dumps(report))
    raise SystemExit(0)

if args.corpus is None:
    parser.error("provide a CommonMark corpus or select an HTML file mode (see --help)")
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
if args.example_packet:
    by_number = {item["example"]: item for item in examples}
    rows = []
    seen = set()
    for number in args.example_packet:
        if number in seen:
            parser.error(f"Repeated example ID: {number}")
        if number not in by_number:
            parser.error(f"Unknown example ID: {number}")
        seen.add(number)
        item = by_number[number]
        before = original.render(item["markdown"])
        after = candidate.render(item["markdown"])
        before_tree = html5lib.parseFragment(before)
        after_tree = html5lib.parseFragment(after)
        row = {"example": number, "section": item["section"], "markdown": item["markdown"],
               "expectedHtml": item["html"], "commonmarkHtml": before, "defaultHtml": after,
               "treeChanged": tree(before_tree) != tree(after_tree)}
        if args.element_names:
            for field, fragment in (("commonmarkElements", before_tree), ("defaultElements", after_tree)):
                row[field] = [node.tag.removeprefix("{http://www.w3.org/1999/xhtml}")
                              for node in fragment.iter() if node is not fragment and isinstance(node.tag, str)]
        rows.append(row)
    print(json.dumps({"corpusSha256": digest, "rendererVersion": version("markdown-it-py"),
                      "examples": rows}, ensure_ascii=True, separators=(",", ":")))
    raise SystemExit(0)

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


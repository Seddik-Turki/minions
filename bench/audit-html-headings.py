"""Locate source-order heading level jumps in generated UTF-8 HTML."""
import argparse
import ast
import sys
import hashlib
import re
from collections import Counter
from urllib.parse import unquote
from html.parser import HTMLParser
import json
from pathlib import Path


VOID = set("area base br col embed hr img input link meta param source track wbr".split())
LEVELS = {f"h{level}": level for level in range(1, 7)}


class Outline(HTMLParser):
    def __init__(self, scope):
        super().__init__()
        self.scope = scope
        self.stack = []
        self.last = {}
        self.landmarks = 0
        self.headings = 0
        self.jumps = []

    def handle_starttag(self, tag, attrs):
        region = self.stack[-1][1] if self.stack else None
        role = dict(attrs).get("role")
        if role == "main" or (tag == "main" and not role):
            self.landmarks += 1
            region = self.landmarks
        elif role == "navigation" or (tag == "nav" and not role):
            region = None
        if tag not in VOID:
            self.stack.append((tag, region))
        if tag not in LEVELS or (self.scope == "main" and region is None):
            return
        key = 0 if self.scope == "page" else region
        line, column = self.getpos()
        row = {"line": line, "column": column + 1, "level": LEVELS[tag]}
        previous = self.last.get(key)
        if previous and row["level"] > previous["level"] + 1:
            self.jumps.append({"from": previous, "to": row})
        self.last[key] = row
        self.headings += 1

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                del self.stack[index:]
                break

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)


class HeadingInventory(Outline):
    """Collect normalized descendant text while preserving source order."""
    def __init__(self, scope):
        super().__init__(scope)
        self.entries = []
        self.regions = []
        self.open_headings = []

    def handle_starttag(self, tag, attrs):
        count = self.headings
        super().handle_starttag(tag, attrs)
        if self.headings != count:
            line, column = self.getpos()
            entry = {"line": line, "column": column + 1, "level": LEVELS[tag]}
            self.entries.append(entry)
            self.regions.append(0 if self.scope == "page" else self.stack[-1][1])
            self.open_headings.append((len(self.stack), entry, []))

    def find(self, text, parent=None):
        label = " ".join(text.split())
        parent_label = None if parent is None else " ".join(parent.split())
        outlines = {}
        matches = []
        for entry, region in zip(self.entries, self.regions):
            ancestors = outlines.setdefault(region, [])
            while ancestors and ancestors[-1]["level"] >= entry["level"]:
                ancestors.pop()
            nearest = ancestors[-1]["text"] if ancestors else None
            if entry["text"] == label and (parent_label is None or nearest == parent_label):
                matches.append({**entry, "parent": nearest})
            ancestors.append(entry)
        return matches

    def handle_data(self, data):
        for _, _, parts in self.open_headings:
            parts.append(data)

    def finish_headings(self, depth):
        while self.open_headings and self.open_headings[-1][0] > depth:
            _, entry, parts = self.open_headings.pop()
            entry["text"] = " ".join("".join(parts).split())

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        self.finish_headings(len(self.stack))

    def close(self):
        super().close()
        self.finish_headings(0)


class LinkedHeadings(HeadingInventory):
    """Keep advertised fragment links to unique IDs on the heading or its ancestors."""
    def __init__(self, scope):
        super().__init__(scope)
        self.ids = Counter()
        self.ancestor_ids = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        element_id = attributes.get("id")
        if element_id:
            self.ids[element_id] += 1
        if tag not in VOID:
            self.ancestor_ids.append(element_id)
        super().handle_starttag(tag, attrs)
        if tag != "a" or not self.open_headings:
            return
        href = attributes.get("href") or ""
        classes = (attributes.get("class") or "").split()
        if "headerlink" in classes and href.startswith("#") and len(href) > 1:
            depth, entry, _ = self.open_headings[-1]
            try:
                fragment = unquote(href[1:], errors="strict")
            except UnicodeDecodeError:
                return
            if fragment in self.ancestor_ids[:depth]:
                self.links.append((entry, href, fragment))

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        del self.ancestor_ids[len(self.stack):]

    def close(self):
        super().close()
        for entry in self.entries:
            entry["fragmentLinks"] = []
        for entry, href, fragment in self.links:
            if self.ids[fragment] == 1 and href not in entry["fragmentLinks"]:
                entry["fragmentLinks"].append(href)


class BlockReader(Outline):
    def __init__(self, scope, number, find_digest=None, sequence=False, collect=False):
        super().__init__(scope)
        self.find_digest = find_digest.lower() if find_digest is not None else None
        self.matches = []
        self.digests = [] if collect else None
        self.sequence_hash = hashlib.sha256() if sequence else None
        self.number = number
        self.count = 0
        self.parts = None
        self.block = None

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        if tag != "pre" or (self.scope == "main" and self.stack[-1][1] is None):
            return
        if self.parts is not None:
            raise ValueError("Nested pre element inside selected block")
        self.count += 1
        if self.number is None or self.count == self.number:
            line, column = self.getpos()
            self.block = {"number": self.count, "line": line, "column": column + 1}
            self.parts = []

    def handle_data(self, data):
        if self.parts is not None:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag == "pre" and self.parts is not None:
            self.finish_block("".join(self.parts))
            self.parts = None
        super().handle_endtag(tag)

    def finish_block(self, text):
        digest = hashlib.sha256(text.encode("utf-8")).digest()
        if self.digests is not None:
            self.digests.append(digest)
        elif self.sequence_hash is not None:
            self.sequence_hash.update(digest)
        elif self.find_digest is None:
            self.block.update(text=text, sha256=digest.hex())
        elif digest.hex() == self.find_digest:
            self.matches.append(self.block)

    def close(self):
        super().close()
        if self.parts is not None:
            raise ValueError("Selected pre element has no closing tag")


class JsonKeyAudit(BlockReader):
    def __init__(self, scope, include_fragments=False, finding_digests=False):
        super().__init__(scope, None)
        self.include_fragments = include_fragments
        self.finding_digests = finding_digests
        self.fragments = 0
        self.parsed = 0
        self.findings = []

    def finish_block(self, text):
        repeats = []

        def inspect_object(pairs):
            for key, count in Counter(k for k, _ in pairs).items():
                if count > 1:
                    repeats.append({"key": key, "occurrences": count})

        def reject_constant(value):
            raise ValueError(value)

        def parse(source):
            json.loads(source, object_pairs_hook=inspect_object, parse_constant=reject_constant,
                       parse_int=str, parse_float=str)

        fragment = False
        try:
            parse(text)
        except ValueError:
            if not self.include_fragments or not text.lstrip(" \t\r\n").startswith('"'):
                return
            repeats.clear()
            try:
                parse("{" + text + "}")
            except ValueError:
                return
            fragment = True
            self.fragments += 1
        else:
            self.parsed += 1
        if repeats:
            finding = {**self.block, "repeats": repeats}
            if self.finding_digests:
                finding["sha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest()
            if fragment:
                finding["propertyFragment"] = True
            self.findings.append(finding)


def read_page(path, report, preserve_newlines, require_main):
    with path.open(encoding="utf-8", newline="" if preserve_newlines else None) as source:
        for line in source:
            report.feed(line)
    report.close()
    if require_main and report.landmarks == 0:
        raise ValueError(f"{path}: no main landmark found")


def recipe_functions(text, minor):
    grammar = (3, minor)
    result = {"grammar": f"3.{minor}", "parserVersion": sys.version.split()[0]}
    try:
        tree = ast.parse(text, feature_version=grammar)
        result["parsed"] = "full"
    except (SyntaxError, ValueError) as error:
        result.update(parsed="unparsed", error=str(error), functions=[])
        lines = text.splitlines()
        prompt = next((n for n, line in enumerate(lines) if line.lstrip().startswith(">>>")), None)
        if prompt is None or not any(line.strip() for line in lines[:prompt]):
            return result
        try:
            tree = ast.parse("\n".join(lines[:prompt]), feature_version=grammar)
        except (SyntaxError, ValueError):
            return result
        result["parsed"] = "prefix"
    result["functions"] = [{"name": node.name, "blockLine": node.lineno}
                           for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("--scope", choices=("page", "main"), default="page")
    parser.add_argument("--require-main", action="store_true",
                        help="fail if main scope finds no main landmark")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--inventory", action="store_true",
                        help="include ordered headings with normalized descendant text and one-based positions")
    mode.add_argument("--find-heading", metavar="TEXT",
                      help="return all headings matching the case-sensitive normalized text")
    parser.add_argument("--parent-heading", metavar="TEXT",
                        help="limit matches to the nearest preceding lower-level heading in the outline")
    parser.add_argument("--fragment-links", action="store_true",
                        help="include Sphinx headerlinks to unique heading or ancestor IDs")
    parser.add_argument("--finding-digests", action="store_true",
                        help="include each reported JSON block text SHA-256 for verification or relocation")
    parser.add_argument("--include-property-fragments", action="store_true",
                        help="with --audit-json-keys, also check quoted property lists enclosed in implied braces")
    mode.add_argument("--audit-json-keys", action="store_true",
                      help="count standalone JSON blocks and locate repeated names within individual objects")
    mode.add_argument("--compare-blocks", type=Path, metavar="PREVIOUS_PAGE",
                      help="compare ordered example text and report the first differing one-based position")
    parser.add_argument("--review-window", action="store_true",
                        help="with --compare-blocks, report the common one-based start and the old and new "
                             "block counts left after trimming identical ends")
    mode.add_argument("--block-sequence-sha256", action="store_true",
                      help="hash the ordered concatenation of raw SHA-256 digests of decoded UTF-8 block texts")
    mode.add_argument("--read-block", type=int, metavar="N",
                      help="return the Nth pre element in scope, counting from one")
    mode.add_argument("--find-block-sha256", metavar="HEX",
                      help="return the numbers and positions of all blocks with this decoded-text SHA-256")
    setup = parser.add_mutually_exclusive_group()
    setup.add_argument("--setup-from", type=int, metavar="FIRST",
                       help="include preceding prompts starting at one-based FIRST through the prompt before N")
    setup.add_argument("--include-setup", action="store_true",
                        help="include preceding doctest prompts from the same block with --prompt")
    parser.add_argument("--recipe-functions", metavar="3.MINOR",
                        help="with --read-block, locate top-level definitions using the specified Python grammar")
    parser.add_argument("--prompt", type=int, metavar="N",
                        help="return source and expected output for the Nth doctest prompt in --read-block")
    parser.add_argument("--expect-block-sha256", metavar="HEX",
                        help="require the SHA-256 of decoded block text encoded as UTF-8")
    parser.add_argument("--expect-block-sequence-sha256", metavar="HEX",
                        help="verify a saved ordered digest when reporting --block-sequence-sha256")
    args = parser.parse_args()
    if args.recipe_functions is not None:
        if args.read_block is None or args.prompt is not None:
            parser.error("--recipe-functions requires --read-block and is incompatible with --prompt")
        match = re.fullmatch(r"3\.([1-9][0-9]?)", args.recipe_functions)
        if not match or not 11 <= int(match[1]) <= sys.version_info.minor:
            parser.error("--recipe-functions requires a grammar from 3.11 through the running Python version")
    if args.expect_block_sequence_sha256 is not None:
        if not args.block_sequence_sha256 or not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_block_sequence_sha256):
            parser.error("--expect-block-sequence-sha256 requires --block-sequence-sha256 and a 64-digit hex digest")
    if args.finding_digests and not args.audit_json_keys:
        parser.error("--finding-digests requires --audit-json-keys")
    if args.include_property_fragments and not args.audit_json_keys:
        parser.error("--include-property-fragments requires --audit-json-keys")
    comparing = args.compare_blocks is not None
    if args.review_window and not comparing:
        parser.error("--review-window requires --compare-blocks")
    block_mode = args.audit_json_keys or comparing or args.block_sequence_sha256 or args.read_block is not None or args.find_block_sha256 is not None
    if args.find_block_sha256 is not None and not re.fullmatch(r"[0-9a-fA-F]{64}", args.find_block_sha256):
        parser.error("--find-block-sha256 requires a 64-digit hex digest")
    if args.setup_from is not None and (args.prompt is None or not 1 <= args.setup_from <= args.prompt):
        parser.error("--setup-from requires --prompt N and a first prompt between 1 and N")
    if args.include_setup and args.prompt is None:
        parser.error("--include-setup requires --prompt")
    if args.prompt is not None and (args.read_block is None or args.prompt < 1):
        parser.error("--prompt requires --read-block and a positive prompt number")
    if args.read_block is not None and args.read_block < 1:
        parser.error("--read-block requires a positive block number")
    if args.expect_block_sha256 is not None:
        if args.read_block is None or not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_block_sha256):
            parser.error("--expect-block-sha256 requires --read-block and a 64-digit hex digest")
    if args.fragment_links and not args.inventory and args.find_heading is None:
        parser.error("--fragment-links requires --inventory or --find-heading")
    if args.parent_heading is not None and args.find_heading is None:
        parser.error("--parent-heading requires --find-heading")
    if args.require_main and args.scope != "main":
        parser.error("--require-main requires --scope main")
    if args.audit_json_keys:
        report = JsonKeyAudit(args.scope, args.include_property_fragments, args.finding_digests)
    elif block_mode:
        report = BlockReader(args.scope, args.read_block, args.find_block_sha256, args.block_sequence_sha256, collect=comparing)
    elif args.fragment_links:
        report = LinkedHeadings(args.scope)
    elif args.inventory or args.find_heading is not None:
        report = HeadingInventory(args.scope)
    else:
        report = Outline(args.scope)
    try:
        read_page(args.page, report, block_mode, args.require_main)
        if comparing:
            previous = BlockReader(args.scope, None, collect=True)
            read_page(args.compare_blocks, previous, True, args.require_main)
            first = next((i for i, (a, b) in enumerate(zip(previous.digests, report.digests), 1) if a != b), None)
            if first is None and previous.count != report.count:
                first = min(previous.count, report.count) + 1
            comparison = {"previousBlocks": previous.count, "currentBlocks": report.count, "firstDifference": first}
            if args.review_window:
                window = None
                if first is not None:
                    old_end, new_end = previous.count, report.count
                    while (min(old_end, new_end) >= first and
                           previous.digests[old_end - 1] == report.digests[new_end - 1]):
                        old_end -= 1
                        new_end -= 1
                    window = {"firstBlock": first, "previousCount": old_end - first + 1,
                              "currentCount": new_end - first + 1}
                comparison["reviewWindow"] = window
            print(json.dumps(comparison))
            return
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    if args.audit_json_keys:
        output = {"blocks": report.count, "parsed": report.parsed, "findings": report.findings}
        if args.include_property_fragments:
            output["propertyFragments"] = report.fragments
        print(json.dumps(output))
        return
    if args.block_sequence_sha256:
        digest = report.sequence_hash.hexdigest()
        if args.expect_block_sequence_sha256 and digest != args.expect_block_sequence_sha256.lower():
            parser.exit(1, "Block sequence SHA-256 differs from the expected digest\n")
        print(json.dumps({"blocks": report.count, "sha256": digest}))
        return
    if args.find_block_sha256 is not None:
        print(json.dumps({"matches": report.matches}))
        return
    if args.read_block is not None:
        if report.block is None:
            parser.exit(1, f"Requested block {args.read_block}, found {report.count} in scope\n")
        if args.expect_block_sha256 and report.block["sha256"] != args.expect_block_sha256.lower():
            parser.exit(1, "Block text SHA-256 differs from the expected digest\n")
        if args.recipe_functions is not None:
            block = report.block.copy()
            block.update(recipe_functions(block.pop("text"), int(args.recipe_functions.split(".")[1])))
            print(json.dumps(block))
            return
        if args.prompt is not None:
            import doctest
            block = report.block.copy()
            text = block.pop("text")
            try:
                examples = doctest.DocTestParser().get_examples(text.replace("\r\n", "\n"))
            except ValueError as error:
                parser.exit(1, f"Cannot parse doctest block: {error}\n")
            if args.prompt > len(examples):
                parser.exit(1, f"Requested prompt {args.prompt}, found {len(examples)} in block\n")
            example = examples[args.prompt - 1]
            block.update(prompt=args.prompt, source=example.source, expectedOutput=example.want)
            if args.include_setup or args.setup_from is not None:
                first = args.setup_from or 1
                if args.setup_from is not None:
                    block["setupFrom"] = first
                block["setup"] = [{"source": prior.source, "expectedOutput": prior.want}
                                  for prior in examples[first - 1:args.prompt - 1]]
            print(json.dumps(block))
        else:
            print(json.dumps(report.block))
        return
    if args.find_heading is not None:
        print(json.dumps({"matches": report.find(args.find_heading, args.parent_heading)}))
        return
    output = {"scope": args.scope, "mainLandmarks": report.landmarks,
              "headings": report.headings, "jumps": report.jumps}
    if args.inventory:
        output["inventory"] = report.entries
    print(json.dumps(output))


if __name__ == "__main__":
    main()

"""Compare two diagnostic captures by exact line and occurrence count."""
import argparse
import ast
from bisect import bisect_left
import codecs
from collections import Counter
import hashlib
import json
from io import StringIO, TextIOWrapper
from itertools import islice, zip_longest
from pathlib import Path
import tokenize


def read_lines(path, encoding="auto"):
    with path.open("rb") as stream:
        check_unmarked = False
        if encoding == "auto":
            prefix = stream.peek(4)[:4]
            if prefix.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
                encoding = "utf-32"
            elif prefix.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
                encoding = "utf-16"
            elif prefix.startswith(codecs.BOM_UTF8):
                encoding = "utf-8-sig"
            else:
                encoding = "utf-8"
                check_unmarked = True
        with TextIOWrapper(stream, encoding=encoding) as text:
            for line in text:
                if check_unmarked and "\x00" in line:
                    raise UnicodeError(f"{path}: NUL in unmarked text; specify the encoding for this input")
                yield line.removesuffix("\n")


def line_counts(path, encoding="auto"):
    return Counter(read_lines(path, encoding))


def windows(lines):
    previous = None
    current = next(lines, None)
    for following in lines:
        yield previous, current, following
        previous, current = current, following
    if current is not None:
        yield previous, current, None


def lookup_input(path, encoding, scope_to_definition):
    lines = read_lines(path, encoding)
    if not scope_to_definition:
        return lines, None
    rows = list(lines)
    source = "\n".join(rows)
    tree = ast.parse(source, filename=str(path), type_comments=True)
    # AST decorator expressions may start below the @ in a parenthesized decorator.
    decorator_lines = []
    at_start = True
    for token in tokenize.generate_tokens(StringIO(source).readline):
        if token.type == tokenize.NEWLINE:
            at_start = True
        elif token.type not in (tokenize.INDENT, tokenize.DEDENT, tokenize.COMMENT, tokenize.NL):
            if at_start and token.string == "@":
                decorator_lines.append(token.start[0])
            at_start = False
    # Enclosing nodes precede nested definitions in the breadth-first walk.
    owners = [()] * (len(rows) + 1)
    for node in ast.walk(tree):
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            owner = (*owners[node.lineno], node.name)
            start = node.lineno
            if node.decorator_list:
                stop = bisect_left(decorator_lines, start)
                start = decorator_lines[stop - len(node.decorator_list)]
            owners[start:node.end_lineno + 1] = [owner] * (node.end_lineno - start + 1)
    return iter(rows), owners


def locate_line(args):
    source = None
    lines, old_owners = lookup_input(args.before, args.before_encoding, args.python_definition)
    for number, window in enumerate(windows(lines), 1):
        if number == args.locate_line:
            source = window
    if source is None:
        raise ValueError(f"Line {args.locate_line} is outside the before file")
    previous, quote, following = source
    original_line_failure = "outside_target"
    hits = []
    contextual = []
    exact_count = context_count = 0
    lines, new_owners = lookup_input(args.after, args.after_encoding, args.python_definition)
    for number, (left, text, right) in enumerate(windows(lines), 1):
        same_scope = new_owners is None or new_owners[number] == old_owners[args.locate_line]
        if number == args.locate_line:
            if text != quote:
                original_line_failure = "text_changed"
            elif not same_scope:
                original_line_failure = "definition_changed"
            else:
                original_line_failure = None
        if not same_scope:
            continue
        if text == quote:
            exact_count += 1
            if args.limit is None or len(hits) < args.limit:
                hits.append(number)
            if (previous is None or left == previous) and (following is None or right == following):
                context_count += 1
                if args.limit is None or len(contextual) < args.limit:
                    contextual.append(number)
    report = {"beforeLine": args.locate_line, "exactLines": hits, "contextLines": contextual}
    if args.require_same_line:
        report["originalLineMatches"] = original_line_failure is None
        if original_line_failure is not None:
            report["originalLineFailure"] = original_line_failure
    if old_owners is not None:
        report["definitionPath"] = old_owners[args.locate_line]
    if args.limit is not None:
        report.update(exactCount=exact_count, contextCount=context_count)
    return report


def line_excerpt(text, max_chars, **fields):
    if max_chars is None or len(text) <= max_chars:
        return {"text": text, **fields}
    return {"prefix": text[:max_chars], **fields, "totalChars": len(text),
            "sha256Utf8": hashlib.sha256(text.encode("utf8")).hexdigest()}


def compare_positions(args):
    before, after = Counter(), Counter()
    difference = None
    pairs = zip_longest(read_lines(args.before, args.before_encoding),
                        read_lines(args.after, args.after_encoding))
    for number, (left, right) in enumerate(pairs, 1):
        if left is not None:
            before[left] += 1
        if right is not None:
            after[right] += 1
        if left != right and difference is None:
            difference = {"line": number,
                          "before": line_excerpt(left, args.max_chars) if left is not None else None,
                          "after": line_excerpt(right, args.max_chars) if right is not None else None}
    return before, after, difference


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--locate-line", type=int, metavar="N",
                        help="list exact target lines for before line N and those matching its available neighbors. "
                             "Lines start at 1. LF, CRLF and lone CR each end a line.")
    parser.add_argument("--require-same-line", action="store_true",
                        help="with --locate-line, exit 3 if the original coordinate is outside the target or fails the selected exact match")
    parser.add_argument("--first-difference", action="store_true",
                        help="include the first unequal line position (null side means end of file)")
    parser.add_argument("--python-definition", action="store_true",
                        help="restrict lookup to hits under the same chain of Python class and function names")
    parser.add_argument("--limit", type=int, help="show up to this many entries per list, in first-seen order; lookup counts include all matches")
    parser.add_argument("--max-chars", type=int, help="limit the displayed prefix of each changed line in Unicode code points")
    parser.add_argument("--fail-on-added", action="store_true",
                        help="exit 3 after reporting if any complete line gained occurrences")
    for side in ("before", "after"):
        parser.add_argument(f"--{side}-encoding", default="auto",
                            choices=("auto", "utf-8", "utf-8-sig", "utf-16-le", "utf-16-be",
                                     "utf-32-le", "utf-32-be"),
                            help=f"override encoding detection for the {side} file")
    args = parser.parse_args()
    if args.max_chars is not None and args.max_chars < 0:
        parser.error("--max-chars must be nonnegative")
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be nonnegative")
    if args.require_same_line and args.locate_line is None:
        parser.error("--require-same-line requires --locate-line")
    if args.python_definition and args.locate_line is None:
        parser.error("--python-definition requires --locate-line")
    if args.locate_line is not None:
        if args.locate_line < 1 or args.max_chars is not None or args.fail_on_added or args.first_difference:
            parser.error("--locate-line needs a positive line number and cannot be combined with difference options")
        try:
            report = locate_line(args)
            print(json.dumps(report))
        except (OSError, ValueError, SyntaxError, RecursionError) as error:
            parser.exit(1, f"Cannot locate source line: {error}\n")
        raise SystemExit(3 if args.require_same_line and not report["originalLineMatches"] else 0)
    try:
        if args.first_difference:
            before, after, difference = compare_positions(args)
        else:
            before = line_counts(args.before, args.before_encoding)
            after = line_counts(args.after, args.after_encoding)
    except (OSError, UnicodeError) as error:
        parser.exit(1, f"Cannot read diagnostic capture: {error}\n")
    report = {"beforeLines": sum(before.values()), "afterLines": sum(after.values())}
    if args.first_difference:
        report["firstDifference"] = difference
    added = after - before
    for side, delta in (("removed", before - after), ("added", added)):
        entries = delta.items()
        if args.limit is not None:
            report[side + "Summary"] = {"occurrences": sum(delta.values()), "distinct": len(delta),
                                        "omittedDistinct": max(0, len(delta) - args.limit)}
            entries = islice(entries, min(args.limit, len(delta)))
        report[side] = [line_excerpt(text, args.max_chars, count=count) for text, count in entries]
    print(json.dumps(report, ensure_ascii=True, indent=2))
    if args.fail_on_added and added:
        raise SystemExit(3)

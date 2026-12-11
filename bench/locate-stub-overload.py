"""Reopen an overload citation by comparing its parsed parameters and return type."""
import argparse
import ast
import json
import io
import re
import tokenize
from bisect import bisect_left
from hashlib import sha256
from pathlib import Path


def source_lines_and_decorators(raw):
    encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
    text = raw.decode(encoding)
    lines = re.findall(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$", text)
    reader = io.StringIO(text, newline=None)
    starts = []
    at_start = True
    for token in tokenize.generate_tokens(reader.readline):
        if token.type == tokenize.NEWLINE:
            at_start = True
        elif token.type not in (tokenize.COMMENT, tokenize.NL, tokenize.INDENT, tokenize.DEDENT):
            if at_start and token.string == "@":
                starts.append(token.start[0])
            at_start = False
    return lines, starts


def overloads(path, name, match_declaration=False, include_conditions=False, show_source=False,
              expected_sha256=None):
    raw = path.read_bytes()
    if expected_sha256 is not None:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
            raise ValueError(f"Expected a 64-digit SHA-256 for {path}")
        if sha256(raw).hexdigest() != expected_sha256.lower():
            raise ValueError(f"Stub SHA-256 differs for {path}")
    tree = ast.parse(raw, filename=str(path))
    if show_source:
        lines, starts = source_lines_and_decorators(raw)
    parts = name.split(".")
    result = []

    def walk(body, remaining, guards):
        for node in body:
            if include_conditions and isinstance(node, ast.If):
                condition = ast.unparse(node.test)
                walk(node.body, remaining, guards + ((condition, True),))
                walk(node.orelse, remaining, guards + ((condition, False),))
            if len(remaining) > 1:
                if isinstance(node, ast.ClassDef) and node.name == remaining[0]:
                    walk(node.body, remaining[1:], guards)
                continue
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == remaining[0]:
                if any(isinstance(d, ast.Name) and d.id == "overload" for d in node.decorator_list):
                    key = (ast.dump(node.args), ast.dump(node.returns) if node.returns else None)
                    if match_declaration:
                        key += (type(node).__name__, tuple(map(ast.dump, node.decorator_list)),
                                tuple(map(ast.dump, getattr(node, "type_params", ()))))
                    evidence = {"line": node.lineno}
                    if show_source:
                        first = starts[bisect_left(starts, node.lineno) - len(node.decorator_list)]
                        evidence.update(startLine=first, endLine=node.end_lineno,
                                        source="".join(lines[first - 1:node.end_lineno]))
                    result.append((key, evidence, guards))

    walk(tree.body, parts, ())
    return result


def locate(before, after, name, ordinal, match_declaration=False, include_conditions=False, show_source=False,
           expected_sha256=(None, None), show_return_changes=False):
    return locate_many(before, after, name, [ordinal], match_declaration, include_conditions,
                       show_source, expected_sha256, show_return_changes)[0]


def locate_many(before, after, name, ordinals, match_declaration=False, include_conditions=False, show_source=False,
                expected_sha256=(None, None), show_return_changes=False):
    if not all(part.isidentifier() for part in name.split(".")):
        raise ValueError("Expected a dot-separated function or class method name")
    old = overloads(before, name, match_declaration, include_conditions, show_source, expected_sha256[0])
    for ordinal in ordinals:
        if not 1 <= ordinal <= len(old):
            raise ValueError(f"Earlier stub has {len(old)} overloads for {name}, requested {ordinal}")
    current = overloads(after, name, match_declaration, include_conditions, show_source, expected_sha256[1])
    return [match_ordinal(name, ordinal, old[ordinal - 1], current, include_conditions, show_return_changes)
            for ordinal in ordinals]


def match_ordinal(name, ordinal, entry, current, include_conditions, show_return_changes):
    key, evidence, conditions = entry
    citation = {"ordinal": ordinal, **evidence}
    if include_conditions:
        citation["conditions"] = [{"test": test, "taken": taken} for test, taken in conditions]
    matches = [{"ordinal": i, **current_evidence}
               for i, (current_key, current_evidence, guards) in enumerate(current, 1)
               if current_key == key and guards == conditions]
    result = {"name": name, "before": citation, "matches": matches}
    if show_return_changes:
        result["returnChanges"] = [
            {"ordinal": i, **current_evidence}
            for i, (candidate, current_evidence, guards) in enumerate(current, 1)
            if guards == conditions and candidate[0] == key[0] and candidate[1] != key[1]
            and candidate[2:] == key[2:]
        ]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("name", help="function name or dot-separated class method")
    parser.add_argument("ordinal", type=int, nargs="+", help="one or more one-based overload numbers in the earlier stub")
    parser.add_argument("--match-declaration", action="store_true",
                        help="also compare def/async def, ordered decorators and inline type parameters")
    parser.add_argument("--include-conditions", action="store_true",
                        help="count overloads across if/else branches in source order and require the same guards")
    parser.add_argument("--show-source", action="store_true",
                        help="include the original physical lines from the first decorator through the body")
    parser.add_argument("--show-return-changes", action="store_true",
                        help="also list candidates differing only in return annotation under the selected matching rules")
    parser.add_argument("--expect-sha256", nargs=2, metavar=("BEFORE_SHA", "AFTER_SHA"), default=(None, None),
                        help="require the SHA-256 of the raw bytes of each stub before parsing")
    args = parser.parse_args()
    try:
        results = locate_many(args.before, args.after, args.name, args.ordinal, args.match_declaration,
                              args.include_conditions, args.show_source, args.expect_sha256, args.show_return_changes)
    except (OSError, ValueError, SyntaxError) as error:
        parser.error(str(error))
    print(json.dumps(results[0] if len(results) == 1 else results))
    return 0 if all(len(row["matches"]) == 1 for row in results) else 3


if __name__ == "__main__":
    raise SystemExit(main())

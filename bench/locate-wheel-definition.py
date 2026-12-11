"""Locate a top-level function or direct class method from one wheel in another."""
import argparse
import ast
from copy import copy
from hashlib import sha256
from importlib.util import decode_source
import json
import re
import sys
import tokenize
from zipfile import BadZipFile, ZipFile


FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)


def definitions(archive, member, expected_sha256=None, *, source=None):
    if source is None:
        source = archive.read(member)
    if expected_sha256 is not None:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha256):
            raise ValueError("Expected a 64-digit hexadecimal source SHA-256")
        if sha256(source).hexdigest() != expected_sha256.lower():
            raise ValueError(f"Source SHA-256 differs for {member.filename}")
    tree = ast.parse(source, filename=member.filename)
    for node in tree.body:
        if isinstance(node, FUNCTION):
            yield None, node
        elif isinstance(node, ast.ClassDef):
            for child in node.body:
                if isinstance(child, FUNCTION):
                    yield node.name, child


def without_outer_docstring(node):
    if ast.get_docstring(node, clean=False) is not None:
        node = copy(node)
        node.body = node.body[1:]
    return ast.dump(node)


def parameter_declaration(lines, start):
    """Return the source from the declaration line through its parameter list."""
    physical = (lines[i] + "\n" for i in range(start - 1, len(lines)))
    depth = 0
    in_parameters = False
    for token in tokenize.generate_tokens(lambda: next(physical, "")):
        if token.type != tokenize.OP:
            continue
        if token.string in ("(", "[", "{"):
            if depth == 0 and token.string == "(":
                in_parameters = True
            depth += 1
        elif token.string in (")", "]", "}"):
            depth -= 1
            if in_parameters and depth == 0:
                end = start + token.end[0] - 1
                excerpt = [*lines[start - 1:end - 1], lines[end - 1][:token.end[1]]]
                return {"endLine": end, "text": "\n".join(excerpt)}
    raise ValueError(f"Missing parameter list on declaration starting at line {start}")


def declaration_fields(node):
    return {
        "kind": type(node).__name__,
        "typeParameters": [ast.dump(t) for t in getattr(node, "type_params", ())],
        "parameters": ast.dump(node.args),
        "decorators": [ast.dump(d) for d in node.decorator_list],
        "returnAnnotation": ast.dump(node.returns) if node.returns is not None else None,
    }


def locate(before, after, path, line, expected_source_sha256=None, *, same_file=False, include_docstring_changes=False, include_line_text=False, include_parameters=False, compare_declaration=False, shortlist=False):
    if shortlist and not compare_declaration:
        raise ValueError("--shortlist requires --compare-declaration")
    if compare_declaration and include_docstring_changes:
        raise ValueError("--compare-declaration and --include-docstring-changes select different matching modes")
    if not path.endswith(".py") or "/" not in path:
        raise ValueError("Expected a Python member inside a package directory")
    with ZipFile(before) as archive:
        members = [item for item in archive.infolist() if item.filename == path]
        if len(members) != 1:
            raise ValueError(f"Expected one source member named {path}")
        source = [(owner, node) for owner, node in definitions(archive, members[0], expected_source_sha256)
                  if node.lineno == line]
    if len(source) != 1:
        raise ValueError(f"No supported definition starts at {path}:{line}")
    owner, original = source[0]
    original_fields = declaration_fields(original) if compare_declaration else None
    signature = None if compare_declaration else ast.dump(original)
    stripped = without_outer_docstring(original) if include_docstring_changes else None
    prefix = path.split("/", 1)[0] + "/"
    seen = set()
    matches = []
    with ZipFile(after) as archive:
        for item in sorted(archive.infolist(), key=lambda item: item.filename):
            name = item.filename
            if (same_file or compare_declaration) and name != path:
                continue
            if not name.startswith(prefix) or not name.endswith(".py"):
                continue
            if name in seen:
                raise ValueError(f"Repeated Python member: {name}")
            seen.add(name)
            body = archive.read(item)
            lines = None
            for candidate_owner, node in definitions(archive, item, source=body):
                if (candidate_owner is None) != (owner is None) or node.name != original.name:
                    continue
                match = {"path": name, "line": node.lineno, "class": candidate_owner}
                if compare_declaration:
                    if candidate_owner != owner:
                        continue
                    fields = declaration_fields(node)
                    match["changedFields"] = [key for key in fields if fields[key] != original_fields[key]]
                else:
                    exact = ast.dump(node) == signature
                    if not exact and (not include_docstring_changes or without_outer_docstring(node) != stripped):
                        continue
                    if include_docstring_changes:
                        match["matchKind"] = "exact" if exact else "outer-docstring-only"
                if (include_line_text or include_parameters) and lines is None:
                    lines = decode_source(body).split("\n")
                if include_line_text:
                    match["lineText"] = lines[node.lineno - 1]
                if include_parameters:
                    match["declarationThroughParameters"] = parameter_declaration(lines, node.lineno)
                matches.append(match)
    report = {"name": original.name, "class": owner, "matches": matches}
    if shortlist:
        candidates = [m for m in matches if "decorators" not in m["changedFields"]]
        if len(candidates) > 1:
            candidates = [m for m in candidates if "parameters" not in m["changedFields"]]
        report["shortlistedLines"] = [m["line"] for m in candidates]
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before")
    parser.add_argument("after")
    parser.add_argument("member")
    parser.add_argument("line", type=int, help="one-based line of def or async def")
    parser.add_argument("--expect-source-sha256", metavar="HEX",
                        help="verify the old Python member's exact bytes before resolving its line")
    parser.add_argument("--include-parameters", action="store_true",
                        help="return destination source through the end of the parameter list and its one-based end line")
    parser.add_argument("--include-line-text", action="store_true",
                        help="include the decoded physical declaration line for every destination match")
    parser.add_argument("--compare-declaration", action="store_true",
                        help="compare declaration fields for every same-path, same-class, same-name destination candidate")
    parser.add_argument("--shortlist", action="store_true",
                        help="with --compare-declaration, list lines with matching decorators, using parameters to break ties")
    parser.add_argument("--same-file", action="store_true",
                        help="search only the original member path in the destination wheel")
    parser.add_argument("--include-docstring-changes", action="store_true",
                        help="also return candidates differing only in their outer function docstring")
    args = parser.parse_args()
    try:
        report = locate(args.before, args.after, args.member, args.line, args.expect_source_sha256,
                        same_file=args.same_file, include_docstring_changes=args.include_docstring_changes,
                        include_line_text=args.include_line_text, include_parameters=args.include_parameters,
                        compare_declaration=args.compare_declaration, shortlist=args.shortlist)
    except (OSError, BadZipFile, SyntaxError, ValueError, RecursionError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(report, separators=(",", ":")))

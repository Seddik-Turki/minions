"""Inspect pinned pip wheel contents and replay installation reports offline."""
import argparse
import ast
import doctest
import base64
import csv
from collections import Counter
from configparser import ConfigParser, Error as ConfigError
from importlib.machinery import PathFinder
from zipimport import zipimporter
from io import BytesIO, TextIOWrapper
from tokenize import COMMENT, TokenError, detect_encoding, tokenize
from email.parser import BytesParser
import hashlib
import json
import os
import re
import subprocess
import struct
import ssl
import sys
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile


PUBLISHED = {
    "pip-20.0-py2.py3-none-any.whl": "eea07b449d969dbc8c062c157852cf8ed2ad1b8b5ac965a6b819e62929e41703",
    "pip-20.1-py2.py3-none-any.whl": "4fdc7fd2db7636777d28d2e1432e2876e30c2b790d461f135716577f73104369",
    "pip-20.2-py2.py3-none-any.whl": "d75f1fc98262dabf74656245c509213a5d0f52137e40e8f8ed5cc256ddd02923",
    "pip-20.3-py2.py3-none-any.whl": "3236fe7288d155c238bb6c85d3e784db3a8e592e827b83fea4d36d8b749ecc4b",
    "pip-21.0-py3-none-any.whl": "cf2410eedf8735fd842e0fecd4117ca79025d7fe7c161e32f8640ed6ebe5ecb9",
    "pip-21.1-py3-none-any.whl": "ea9f2668484893e90149fd5a6124e04651ffedd67203a8aaf030d31406b937a4",
    "pip-21.2-py3-none-any.whl": "71f447dff669d8e2f72b880e3d7ddea2c85cfeba0d14f3307f66fc40ff755176",
    "pip-21.3-py3-none-any.whl": "4a1de8f97884ecfc10b48fe61c234f7e7dcf4490a37217011ad9369d899ad5a6",
    "pip-22.0-py3-none-any.whl": "6cb1ea2bd7fda0668e26ae8c3e45188f301a7ef17ff22efe1f70f3643e56a822",
    "pip-22.1-py3-none-any.whl": "802e797fb741be1c2d475533d4ea951957e4940091422bd4a24848a7ac95609d",
    "pip-22.2-py3-none-any.whl": "9abf423d5d64f3289ab9d5bf31da9e6234f2e9c5d8dcf1423bcb46b809a02c2c",
    "pip-22.3-py3-none-any.whl": "1daab4b8d3b97d1d763caeb01a4640a2250a0ea899e257b1e44b9eded91e15ab",
    "pip-23.0-py3-none-any.whl": "b5f88adff801f5ef052bcdef3daa31b55eb67b0fccd6d0106c206fa248e0463c",
    "pip-23.1-py3-none-any.whl": "64b1d4528e491aa835ec6ece0c1ac40ce6ab6d886e60740f6519db44b2e9634d",
    "pip-23.2-py3-none-any.whl": "78e5353a9dda374b462f2054f83a7b63f3f065c98236a68361845c1b0ee7e35f",
    "pip-23.3-py3-none-any.whl": "bc38bb52bc286514f8f7cb3a1ba5ed100b76aaef29b521d48574329331c5ae7b",
    "pip-24.0-py3-none-any.whl": "ba0d021a166865d2265246961bec0152ff124de910c5cc39f1156ce3fa7c69dc",
    "pip-24.1-py3-none-any.whl": "a775837439bf5da2c1a0c2fa43d5744854497c689ddbd9344cf3ea6d00598540",
    "pip-24.2-py3-none-any.whl": "2cd581cf58ab7fcfca4ce8efa6dcacd0de5bf8d0a3eb9ec927e07405f4d9e2a2",
    "pip-24.3-py3-none-any.whl": "461877c364317128146d1eb33c62c2a80e33cb23b4cafdf4ad728bc74958e0dd",
    "pip-25.0-py3-none-any.whl": "b6eb97a803356a52b2dd4bb73ba9e65b2ba16caa6bcb25a7497350a4e5859b65",
    "pip-25.1-py3-none-any.whl": "13b4aa0aaad055020a11bec8a1c2a70a2b2d080e12d89b962266029fff0a16ba",
    "pip-25.2-py3-none-any.whl": "6d67a2b4e7f14d8b31b8b52648866fa717f45a1eb70e83002f4331d07e953717",
    "pip-25.3-py3-none-any.whl": "9655943313a94722b7774661c21049070f6bbb0a1516bf02f7c8d5d9201514cd",
    "pip-26.0-py3-none-any.whl": "98436feffb9e31bc9339cf369fd55d3331b1580b6a6f1173bacacddcf9c34754",
    "pip-26.1-py3-none-any.whl": "4e8486d821d814b77319acb7b9e8bf5a4ee7590a643e7cb21029f209be8573c1",
    "pip-26.2-py3-none-any.whl": "931c303696af6fa3417112103b1cad26890e5a07eccb5b99783700e33f2b8aad",
}


def inspect_wheel(path):
    with ZipFile(path) as wheel:
        members = wheel.namelist()
        metadata_path, = [name for name in members if name.endswith(".dist-info/METADATA")]
        metadata = BytesParser().parsebytes(wheel.read(metadata_path), headersonly=True)
        if metadata["Name"].lower() != "pip":
            raise ValueError(f"expected a pip wheel: {path.name}")
        manifest = "pip/_vendor/vendor.txt"
        pins = None
        if manifest in members:
            pins = [entry for line in wheel.read(manifest).decode().splitlines()
                    if (entry := line.partition("#")[0].strip())]
        version_file = "pip/_vendor/requests/__version__.py"
        version = None
        if version_file in members:
            for node in ast.parse(wheel.read(version_file)).body:
                if (isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__version__"
                                                         for t in node.targets)
                        and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)):
                    version = {"value": node.value.value, "line": node.lineno}
        return {
            "version": metadata["Version"],
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "requiresDist": metadata.get_all("Requires-Dist", []),
            "vendoredPythonFiles": sum(name.startswith("pip/_vendor/") and name.endswith(".py")
                                       for name in members),
            "requestsSource": "pip/_vendor/requests/__init__.py" in members,
            "requestsVersionAssignment": version,
            "requestsPins": None if pins is None else
                [entry for entry in pins if entry.lower().startswith("requests==")],
        }


def download_missing(directory):
    directory.mkdir(parents=True, exist_ok=True)
    missing = [name for name in PUBLISHED if not (directory / name).exists()]
    if not missing:
        return
    with urlopen("https://pypi.org/pypi/pip/json", timeout=30) as response:
        releases = json.load(response)["releases"]
    for name in missing:
        version = name.split("-")[1]
        wheel, = [entry for entry in releases[version] if entry["filename"] == name]
        if wheel["digests"]["sha256"] != PUBLISHED[name]:
            raise ValueError(f"PyPI digest differs from the published sample: {name}")
        with urlopen(wheel["url"], timeout=30) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != PUBLISHED[name]:
            raise ValueError(f"download digest mismatch: {name}")
        output = NamedTemporaryFile(dir=directory, delete=False)
        temp_path = Path(output.name)
        try:
            with output:
                output.write(data)
            temp_path.replace(directory / name)
        finally:
            temp_path.unlink(missing_ok=True)


def python_payloads(path):
    with ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.startswith("pip/") and name.endswith(".py")]
        record, = [name for name in archive.namelist() if name.endswith(".dist-info/RECORD")]
        result = {}
        with TextIOWrapper(archive.open(record), encoding="utf8", newline="") as stream:
            for name, digest, size in csv.reader(stream):
                if not name.startswith("pip/") or not name.endswith(".py"):
                    continue
                data = archive.read(name)
                actual = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
                if size != str(len(data)) or digest != "sha256=" + actual or name in result:
                    raise ValueError(f"Invalid RECORD row in {path.name}: {name}")
                result[name] = (digest, len(data))
        if Counter(names) != Counter(result.keys()):
            raise ValueError(f"Python path inventory mismatch: {path.name}")
        return result


def pinned_wheel_name(version):
    releases = {name.split("-")[1]: name for name in PUBLISHED}
    if version not in releases:
        raise ValueError(f"unknown pinned pip version: {version}")
    return releases[version]


def pinned_wheel(directory, version):
    name = pinned_wheel_name(version)
    wheel = directory / name
    if not wheel.is_file() or hashlib.sha256(wheel.read_bytes()).hexdigest() != PUBLISHED[name]:
        raise ValueError(f"missing wheel or published digest mismatch: {name}")
    return wheel


def decoded_source_lines(source):
    encoding, _ = detect_encoding(BytesIO(source).readline)
    with TextIOWrapper(BytesIO(source), encoding=encoding) as stream:
        return stream.read().split("\n")


def source_lines_and_ignores(source, member):
    tree = ast.parse(source, filename=member, type_comments=True)
    return decoded_source_lines(source), tree.type_ignores


def compact_json_line(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def pinned_python_paths(directory, version):
    path = pinned_wheel(directory, version)
    with ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.startswith("pip/") and name.endswith(".py")]
    paths = set(names)
    if len(names) != len(paths):
        raise ValueError(f"Duplicate Python member name in {path.name}")
    return paths


def path_inventory_hash(paths):
    return hashlib.sha256(compact_json_line(sorted(paths))).hexdigest()


def python_path_delta(directory, before, after):
    def by_directory(names):
        groups = {}
        for path in sorted(names):
            parent, basename = path.rsplit("/", 1)
            groups.setdefault(parent, []).append(basename)
        return groups

    old = pinned_python_paths(directory, before)
    new = pinned_python_paths(directory, after)
    return {"base": path_inventory_hash(old), "target": path_inventory_hash(new),
            "add": by_directory(new - old),
            "remove": by_directory(old - new)}


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Repeated update field: {key!r}")
        result[key] = value
    return result


def apply_python_path_delta(directory, version, packet, expected_target=None):
    def unpack(groups):
        if not isinstance(groups, dict):
            raise ValueError("Expected directory groups")
        paths = set()
        for parent, names in groups.items():
            parts = parent.split("/")
            if parts[0] != "pip" or any(part in ("", ".", "..") for part in parts):
                raise ValueError(f"Invalid Python directory: {parent!r}")
            if not isinstance(names, list) or not names:
                raise ValueError(f"Expected a nonempty filename list for {parent!r}")
            for name in names:
                if not isinstance(name, str) or "/" in name or not name.endswith(".py"):
                    raise ValueError(f"Invalid Python basename: {name!r}")
                path = f"{parent}/{name}"
                if path in paths:
                    raise ValueError(f"Repeated update path: {path!r}")
                paths.add(path)
        return paths

    update = json.loads(Path(packet).read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(update, dict) or set(update) != {"base", "target", "add", "remove"}:
        raise ValueError("Expected base, target, add and remove fields")
    old = pinned_python_paths(directory, version)
    if path_inventory_hash(old) != update["base"]:
        raise ValueError("Base path inventory hash mismatch")
    add, remove = unpack(update["add"]), unpack(update["remove"])
    if old & add or remove - old:
        raise ValueError("Update adds an existing path or removes an absent path")
    new = (old - remove) | add
    target = path_inventory_hash(new)
    if target != update["target"]:
        raise ValueError("Target path inventory hash mismatch")
    if expected_target is not None and target != expected_target.lower():
        raise ValueError("Reconstructed path inventory differs from independently supplied digest")
    return sorted(new)


def read_python_member(directory, version, member):
    if not member.endswith(".py"):
        raise ValueError("expected a .py archive member")
    wheel = pinned_wheel(directory, version)
    with ZipFile(wheel) as archive:
        return wheel, archive.read(member)


def parsed_python_member(directory, version, member):
    wheel, source = read_python_member(directory, version, member)
    return wheel, ast.parse(source, filename=member), decoded_source_lines(source)


def physical_source_lines(source):
    lines = decoded_source_lines(source)
    if lines[-1] == "":
        lines.pop()  # Exclude the split sentinel; keep physical blank lines.
    return lines


def python_source_line(directory, version, member, line):
    if not re.fullmatch(r"[1-9][0-9]*", line):
        raise ValueError("expected a one-based line number")
    _, source = read_python_member(directory, version, member)
    lines = physical_source_lines(source)
    row = int(line)
    if row > len(lines):
        raise ValueError(f"line outside source: {row}")
    return {"version": version, "member": member, "line": row, "text": lines[row - 1]}


def matching_source_lines(directory, version, member, quote, previous=None, following=None, *, at_file_end=False):
    wheel, source = read_python_member(directory, version, member)
    lines = physical_source_lines(source)
    matches = [i + 1 for i, line in enumerate(lines) if line == quote
               and (not at_file_end or i == len(lines)-1)
               and (previous is None or (i > 0 and lines[i-1] == previous))
               and (following is None or (i+1 < len(lines) and lines[i+1] == following))]
    return {"wheel": wheel.name, "member": member, "lines": matches}


def python_source_span(directory, version, member, start, end):
    _, source = read_python_member(directory, version, member)
    lines = decoded_source_lines(source)
    # split("\n") leaves a sentinel after a final terminator or in an empty file.
    line_count = len(lines) - int(lines[-1] == "")

    def position(value):
        if not re.fullmatch(r"[1-9][0-9]*:[0-9]+", value):
            raise ValueError("expected LINE:BYTE_COLUMN (one-based line, zero-based column)")
        row, column = map(int, value.split(":"))
        if row > line_count:
            raise ValueError(f"line outside source: {row}")
        encoded = lines[row - 1].encode("utf-8")
        if column > len(encoded):
            raise ValueError(f"column outside line: {value}")
        try:
            character = len(encoded[:column].decode("utf-8"))
        except UnicodeDecodeError:
            raise ValueError(f"column splits a UTF-8 character: {value}") from None
        return row - 1, character

    first = position(start)
    through_line = end == "eol"
    if through_line:
        end = f"{first[0]+1}:{len(lines[first[0]].encode('utf-8'))}"
    last = position(end)
    if last < first:
        raise ValueError("end precedes start")
    excerpt = lines[first[0]:last[0] + 1]
    excerpt[-1] = excerpt[-1][:last[1]]
    excerpt[0] = excerpt[0][first[1]:]
    return {"version": version, "member": member, "start": start, "end": end,
            **({"lineEnd": end} if through_line else {}), "text": "\n".join(excerpt)}


def fitted_span_body(span, limit):
    row, start = span["start"].split(":")
    if row != span["end"].split(":")[0]:
        raise ValueError("--fit-span requires a single-line source span")
    text = span["text"]
    # Each character needs at least one serialized byte, before the envelope.
    if len(text) <= limit:
        body = compact_json_line(span)
        if len(body) <= limit or not text:
            return body
    start = int(start)

    def prefix(size):
        value = text[:size]
        end = start + len(value.encode("utf-8"))
        return compact_json_line({**span, "end": f"{row}:{end}", "text": value})

    return fit_prefix(prefix, len(text), limit)


def fit_prefix(prefix, length, limit):
    # Escaped text size and end-offset digit count are nondecreasing.
    if length == 0:
        return prefix(0)
    low, high = 1, min(length, limit)
    while low < high:
        middle = (low + high + 1) // 2
        if len(prefix(middle)) <= limit:
            low = middle
        else:
            high = middle - 1
    return prefix(low)  # The caller rejects an oversized first character.


def main_guard_lines(directory, version, member):
    _, tree, lines = parsed_python_member(directory, version, member)
    matches = []
    for stmt in tree.body:
        if not isinstance(stmt, ast.If):
            continue
        test = stmt.test
        if not (isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq)):
            continue
        left, right = test.left, test.comparators[0]
        if isinstance(left, ast.Constant):
            left, right = right, left
        if (isinstance(left, ast.Name) and left.id == "__name__" and
                isinstance(right, ast.Constant) and right.value == "__main__"):
            end = stmt.body[-1].end_lineno
            matches.append({"line": stmt.lineno, "endLine": end, "sourceLines": lines[stmt.lineno - 1:end]})
    return {"version": version, "member": member, "matches": matches}


def docstring_lines(directory, version, member, owner, *, examples=False):
    wheel, tree, lines = parsed_python_member(directory, version, member)
    matches = []

    def visit(node, scope):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            scope = (*scope, node.name)
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            name = ".".join(scope) or "<module>"
            if name == owner and ast.get_docstring(node, clean=False) is not None:
                expr = node.body[0]
                row = {"line": expr.lineno, "endLine": expr.end_lineno}
                if examples:
                    label = f"{wheel.name}/{member}:{expr.lineno} ({name})"
                    parsed = doctest.DocTestParser().get_examples(ast.get_docstring(node, clean=False), label)
                    row["examples"] = [
                        {"source": ex.source, "expectedOutput": ex.want, "expectedException": ex.exc_msg,
                         "inlineOptions": {option: ex.options[flag] for option, flag in doctest.OPTIONFLAGS_BY_NAME.items()
                                           if flag in ex.options}}
                        for ex in parsed
                    ]
                else:
                    row["sourceLines"] = lines[expr.lineno - 1:expr.end_lineno]
                matches.append(row)
        for child in ast.iter_child_nodes(node):
            visit(child, scope)

    visit(tree, ())
    return {"version": version, "member": member, "owner": owner, "matches": matches}


def compact_doctest_packet(report):
    defaults = {"expectedOutput": "", "expectedException": None, "inlineOptions": {}}
    matches = []
    for match in report["matches"]:
        examples = [{key: value for key, value in example.items() if key not in defaults or value != defaults[key]}
                    for example in match["examples"]]
        matches.append({**match, "examples": examples})
    packet = {**report, "matches": matches, "exampleDefaults": defaults}
    return (json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def python_declarations(directory, release):
    wheel = pinned_wheel(directory, release)
    rows = []
    with ZipFile(wheel) as archive:
        for member, field in (("WHEEL", "Tag"), ("METADATA", "Requires-Python")):
            path = f"pip-{release}.dist-info/{member}"
            raw = archive.read(path)
            values = BytesParser().parsebytes(raw).get_all(field, [])
            if not values or (field == "Requires-Python" and len(values) != 1):
                raise ValueError(f"{wheel.name}: expected {field} in {path}")
            selected = []
            for number, line in enumerate(raw.decode("utf-8").split("\n"), 1):
                line = line.removesuffix("\r")
                if not line:
                    break
                if line.lower().startswith(field.lower() + ":"):
                    selected.append(line.split(":", 1)[1].strip())
                    rows.append({"member": path, "line": number, "text": line})
            if selected != values or any(not value for value in selected):
                raise ValueError(f"{path}: cannot represent {field} as complete single-line evidence")
    return {"wheel": wheel.name, "sha256": PUBLISHED[wheel.name], "rows": rows}


def compare_type_ignore_search(wheels):
    cache = {}
    totals = Counter()
    differences = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            for member, signature in python_payloads(wheel).items():
                if signature not in cache:
                    lines, ignores = source_lines_and_ignores(archive.read(member), member)
                    actual = {ignore.lineno for ignore in ignores}
                    hits = {i for i, line in enumerate(lines, 1) if "# type: ignore" in line}
                    rows = [{"line": i, "source": lines[i - 1], "outcome": "missed" if i in actual else "extra"}
                            for i in sorted(actual ^ hits)]
                    cache[signature] = len(actual & hits), rows
                matches, rows = cache[signature]
                totals.update(files=1, matches=matches)
                for row in rows:
                    totals[row["outcome"]] += 1
                    differences.append({"wheel": wheel.name, "path": member, **row})
    return {"python": sys.version.split()[0], "totals": dict(totals), "differences": differences}


def type_ignore_directives(source, member):
    lines, ignores = source_lines_and_ignores(source, member)
    return [{"line": item.lineno, "tag": item.tag, "source": lines[item.lineno - 1]} for item in ignores]


def comment_tokens(source, pattern, *, standalone=False):
    physical_lines = BytesIO(source.replace(b"\r\n", b"\n").replace(b"\r", b"\n"))
    for token in tokenize(physical_lines.readline):
        if token.type == COMMENT and pattern.search(token.string):
            if not standalone or not token.line[:token.start[1]].strip():
                yield token


def comment_directives(source, pattern, *, standalone=False):
    return [{"line": token.start[0], "source": token.line.removesuffix("\n")}
            for token in comment_tokens(source, pattern, standalone=standalone)]


def coverage_directives(source, member):
    return comment_directives(source, re.compile(r"\bpragma:\s*no\s+cover\b", re.I))


NOQA = re.compile(r"^#\s*noqa\b", re.I)


def noqa_directives(source, member):
    return comment_directives(source, NOQA)


def noqa_locations(source, member):
    groups = {}
    for token in comment_tokens(source, NOQA):
        key = token.line[:token.start[1]].strip(), token.string.strip()
        groups.setdefault(key, []).append(token.start[0])
    return groups


def compare_noqa_locations(directory, before, after, member, *, after_member=None):
    releases = [directive_rows(directory, before, member, noqa_locations),
                directive_rows(directory, after, after_member or member, noqa_locations)]
    result = {"path": member, "releases": [{"version": r["version"], "present": r["present"]}
                                           for r in releases]}
    if after_member is not None:
        result["afterPath"] = after_member
    if not all(r["present"] for r in releases):
        return {**result, "status": "missing-member", "changes": None}
    old, new = (r["directives"] for r in releases)
    changes = []
    status = "unchanged"
    for code, comment in sorted(old.keys() | new.keys()):
        left = old.get((code, comment), [])
        right = new.get((code, comment), [])
        if left == right:
            continue
        if len(left) != len(right):
            status = "inventory-changed"
        elif status == "unchanged":
            status = "coordinates-only"
        changes.append({"sourcePrefix": code, "comment": comment,
                        "beforeLines": left, "afterLines": right})
    return {**result, "status": status, "changes": changes}


def file_noqa_directives(source, member):
    pattern = re.compile(r"^#\s*(?:flake8|ruff)\s*:\s*noqa\b", re.I)
    return comment_directives(source, pattern, standalone=True)


def scoped_coverage_directives(source, member):
    rows = coverage_directives(source, member)
    if not rows:
        return rows
    tree = ast.parse(source, filename=member)
    definitions = sorted((node for node in ast.walk(tree)
                          if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))),
                         key=lambda node: (node.lineno, node.col_offset))
    for row in rows:
        row["definitionSpans"] = [{"name": node.name, "line": node.lineno, "endLine": node.end_lineno}
                                  for node in definitions if node.lineno <= row["line"] <= node.end_lineno]
    return rows


def directive_rows(directory, version, member, extract):
    wheel = pinned_wheel(directory, version)
    with ZipFile(wheel) as archive:
        try:
            source = archive.read(member)
        except KeyError:
            return {"version": version, "present": False, "directives": None}
    return {"version": version, "present": True, "directives": extract(source, member)}


def type_ignore_rows(directory, version, member):
    return directive_rows(directory, version, member, type_ignore_directives)


def python_copies(directory, before, after, member):
    new = python_payloads(pinned_wheel(directory, after))
    if member not in new:
        raise ValueError(f"no such Python member in pip {after}: {member}")
    old = python_payloads(pinned_wheel(directory, before))
    signature = new[member]
    return {"before": before, "after": after, "member": member, "recordHash": signature[0],
            "bytes": signature[1],
            "beforePaths": sorted(path for path, value in old.items() if value == signature),
            "afterPaths": sorted(path for path, value in new.items() if value == signature)}


CHANGED_PYTHON_RULE = "shared-pip-python-member-bytes-v1"


def decode_changed_python_bitmap(inventory, before, after, packet):
    data = json.loads(Path(packet).read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(data, dict) or set(data) != {"beforeSha256", "afterSha256", "rule", "inventory", "bitmap"}:
        raise ValueError("Expected a release-bound changed-file bitmap")
    if (data["beforeSha256"], data["afterSha256"]) != (PUBLISHED[pinned_wheel_name(before)],
                                                       PUBLISHED[pinned_wheel_name(after)]):
        raise ValueError("Changed-file bitmap belongs to a different release pair")
    if data["rule"] != CHANGED_PYTHON_RULE:
        raise ValueError("Unknown changed-file comparison rule")
    paths = json.loads(inventory.read_text(encoding="utf-8-sig"))
    if not isinstance(paths, list) or not all(isinstance(p, str) and p.startswith("pip/") and
                                              p.endswith(".py") for p in paths):
        raise ValueError("Expected a JSON list of shared Python paths")
    if len(paths) != len(set(paths)) or path_inventory_hash(paths) != data["inventory"]:
        raise ValueError("Shared path inventory mismatch")
    if not isinstance(data["bitmap"], str):
        raise ValueError("Expected a base64 bitmap")
    bits = base64.b64decode(data["bitmap"], validate=True)
    if len(bits) != (len(paths) + 7) // 8 or (len(paths) % 8 and bits[-1] >> (len(paths) % 8)):
        raise ValueError("Bitmap length or unused bits differ from the inventory")
    return [path for i, path in enumerate(sorted(paths)) if bits[i // 8] & (1 << (i % 8))]


def changed_python_paths(directory, versions, *, bitmap=False):
    wheels = [pinned_wheel(directory, version) for version in versions]
    old, new = map(python_payloads, wheels)
    shared = old.keys() & new.keys()
    if bitmap:
        bits = bytearray((len(shared) + 7) // 8)
        for i, path in enumerate(sorted(shared)):
            if old[path] != new[path]:
                bits[i // 8] |= 1 << (i % 8)
        return {"beforeSha256": PUBLISHED[wheels[0].name], "afterSha256": PUBLISHED[wheels[1].name],
                "rule": CHANGED_PYTHON_RULE, "inventory": path_inventory_hash(shared),
                "bitmap": base64.b64encode(bits).decode("ascii")}
    changed = sorted(path for path in shared if old[path] != new[path])
    return {"before": versions[0], "after": versions[1], "unchanged": len(shared) - len(changed),
            "changed": changed, "added": sorted(new.keys() - old.keys()), "removed": sorted(old.keys() - new.keys())}


def compare_member_paths(wheels, budget, include_paths=False):
    """Measure file paths relative to an archive staging root, in UTF-16 units."""
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            lengths = [(len(item.filename.encode("utf-16-le")) // 2, item.filename)
                       for item in archive.infolist() if not item.is_dir()]
        longest = max(length for length, _ in lengths)
        rows.append({"wheel": wheel.name, "files": len(lengths), "longestUnits": longest,
                     "longestPaths": sorted(name for length, name in lengths if length == longest),
                     "overBudget": sum(length > budget for length, _ in lengths)})
        if include_paths:
            rows[-1]["overBudgetPaths"] = [
                {"path": name, "units": length, "excessUnits": length - budget}
                for length, name in sorted(lengths, key=lambda entry: (-entry[0], entry[1]))
                if length > budget
            ]
    return {"relativePathBudget": budget, "releases": rows}


def compare_move_candidates(wheels, scope):
    previous = {}
    previous_release = None
    transitions = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            current = {}
            for member in archive.infolist():
                name = member.filename
                if member.is_dir() or not name.startswith("pip/") or (scope == "python" and not name.endswith(".py")):
                    continue
                if name in current:
                    raise ValueError(f"Repeated member in {wheel.name}: {name}")
                current[name] = archive.read(member)
        release = wheel.name.split("-")[1]
        if previous_release is not None:
            removed = {}
            added = {}
            lost = previous.keys() - current.keys()
            gained = current.keys() - previous.keys()
            for path in sorted(lost):
                removed.setdefault(previous[path], []).append(path)
            for path in sorted(gained):
                added.setdefault(current[path], []).append(path)
            matches = [{"bytes": len(payload), "removedPaths": paths, "addedPaths": added[payload]}
                       for payload, paths in removed.items() if payload in added]
            transitions.append({"before": previous_release, "after": release, "removed": len(lost),
                                "added": len(gained), "matches": matches})
        previous, previous_release = current, release
    return {"scope": scope, "removed": sum(row["removed"] for row in transitions),
            "added": sum(row["added"] for row in transitions), "transitions": transitions}


def compare_review_reuse(wheels):
    previous = {}
    seen_paths = set()
    seen_payloads = set()
    counts = Counter()
    source_bytes = Counter()
    for wheel in wheels:
        current = python_payloads(wheel)
        # Sort paths to give same-wheel duplicates a reproducible first occurrence.
        for path, payload in sorted(current.items()):
            if previous.get(path) == payload:
                outcome = "samePathPreviousRelease"
            elif (path, payload) in seen_paths:
                outcome = "samePathEarlierRelease"
            elif payload in seen_payloads:
                outcome = "previouslySeenAtAnotherPath"
            else:
                outcome = "firstSeenPayload"
            counts[outcome] += 1
            source_bytes[outcome] += payload[1]
            seen_paths.add((path, payload))
            seen_payloads.add(payload)
        previous = current
    return {"fileOccurrences": sum(counts.values()), "outcomes": dict(counts),
            "sourceBytes": sum(source_bytes.values()), "sourceBytesByOutcome": dict(source_bytes)}


def compare_line_turnover(wheels):
    """Compare a byte-size shortlist with exact line occurrence changes at shared internal paths."""
    rows = []
    previous = {}
    for wheel in wheels:
        verified = python_payloads(wheel)
        with ZipFile(wheel) as archive:
            current = {path: (signature, Counter(archive.read(path).splitlines()))
                       for path, signature in verified.items() if path.startswith("pip/_internal/")}
        candidates = []
        for path in previous.keys() & current.keys():
            (old_signature, old_lines), (new_signature, new_lines) = previous[path], current[path]
            if old_signature == new_signature:
                continue
            delta = abs(new_signature[1] - old_signature[1])
            turnover = sum((old_lines - new_lines).values()) + sum((new_lines - old_lines).values())
            candidates.append({"path": path, "absoluteSizeDelta": delta, "lineTurnover": turnover})
        if previous:
            by_size = sorted(candidates, key=lambda r: (-r["absoluteSizeDelta"], r["path"]))
            by_lines = sorted(candidates, key=lambda r: (-r["lineTurnover"], r["path"]))
            rows.append({"toWheel": wheel.name, "changedSharedPaths": len(candidates),
                         "sizePick": by_size[0] if candidates else None,
                         "linePick": by_lines[0] if candidates else None,
                         "sizeLeaders": sum(r["absoluteSizeDelta"] == by_size[0]["absoluteSizeDelta"]
                                            for r in candidates),
                         "lineLeaders": sum(r["lineTurnover"] == by_lines[0]["lineTurnover"]
                                            for r in candidates)})
        previous = current
    return rows


def compare_cochanges(wheels):
    """Freeze the anchor and both review shortlists before scoring later releases."""
    snapshots = [python_payloads(wheel) for wheel in wheels]
    pairs = []
    for before, after in zip(snapshots, snapshots[1:]):
        shared = {path for path in before.keys() & after.keys() if path.startswith("pip/_internal/")}
        changed = {path for path in shared if before[path] != after[path]}
        pairs.append((shared, changed))
    split = len(pairs) // 2
    training = pairs[:split]
    stable_paths = set.intersection(*(shared for shared, _ in training))
    changes = Counter(path for _, changed in training for path in changed & stable_paths)
    anchors = sorted(path for path, n in changes.items() if 3 <= n < split)
    totals = {name: Counter(changed=0, unchanged=0, unavailable=0)
              for name in ("cochange", "frequency")}
    comparisons = Counter(better=0, tied=0, worse=0)
    tested_anchors = set()
    per_pair = [Counter(triggers=0, cochangeHits=0, frequencyHits=0) for _ in pairs[split:]]
    for anchor in anchors:
        candidates = stable_paths - {anchor}
        together = Counter(path for _, changed in training if anchor in changed
                           for path in changed & candidates)
        shortlists = {
            "cochange": sorted(candidates, key=lambda path: (-together[path], path))[:3],
            "frequency": sorted(candidates, key=lambda path: (-changes[path], path))[:3],
        }
        for row, (shared, changed) in zip(per_pair, pairs[split:]):
            if anchor not in changed:
                continue
            tested_anchors.add(anchor)
            row["triggers"] += 1
            hits = {}
            for name, paths in shortlists.items():
                hits[name] = len(set(paths) & changed)
                totals[name]["changed"] += hits[name]
                totals[name]["unchanged"] += len((set(paths) & shared) - changed)
                totals[name]["unavailable"] += len(set(paths) - shared)
                row[name + "Hits"] += hits[name]
            difference = hits["cochange"] - hits["frequency"]
            comparisons["better" if difference > 0 else "worse" if difference < 0 else "tied"] += 1
    return {"trainingPairs": split, "testPairs": len(per_pair), "trainingEndWheel": wheels[split].name,
            "eligibleAnchors": len(anchors), "triggeredAnchors": len(tested_anchors),
            "outcomes": totals, "pairedTriggers": comparisons,
            "testReleases": [{"toWheel": wheel.name, **row}
                             for wheel, row in zip(wheels[split + 1:], per_pair)]}


def compare_review_cache(wheels):
    from collections import OrderedDict

    stream = []
    for wheel in wheels:
        stream.extend(payload for _, payload in sorted(python_payloads(wheel).items()))
    def replay(capacity):
        cache = OrderedDict()
        hits = 0
        hit_bytes = 0
        for payload in stream:
            if payload in cache:
                cache.move_to_end(payload)
                hits += 1
                hit_bytes += payload[1]
            else:
                cache[payload] = None
                if len(cache) > capacity:
                    cache.popitem(last=False)
        return {"capacity": capacity, "hits": hits, "misses": len(stream) - hits,
                "sourceBytesOnHits": hit_bytes}

    distinct = len(set(stream))
    rows = [replay(capacity) for capacity in (64, 256, 512, 1024, distinct)]
    unlimited_bytes = rows[-1]["sourceBytesOnHits"]
    # In an LRU cache, increasing capacity preserves every earlier hit.
    low, high = 0, distinct
    while low < high:
        middle = (low + high) // 2
        if replay(middle)["sourceBytesOnHits"] * 100 >= unlimited_bytes * 95:
            high = middle
        else:
            low = middle + 1
    return {"fileOccurrences": len(stream), "distinctPayloads": distinct, "runs": rows,
            "minimumFor95PercentOfReusableBytes": replay(low),
            "precedingCapacity": replay(low - 1) if low else None}


def type_guard_counts(source, filename):
    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError:
        return Counter(unparsedFiles=1)
    counts = Counter(parsedFiles=1)
    for node in ast.walk(tree):
        if not isinstance(node, ast.If):
            continue
        if ast.unparse(node.test) not in {"TYPE_CHECKING", "typing.TYPE_CHECKING"}:
            continue
        imports = sum(isinstance(stmt, (ast.Import, ast.ImportFrom)) for stmt in node.body)
        if imports:
            counts["guardsWithDirectImports"] += 1
            counts["directImportStatements"] += imports
    if counts["directImportStatements"]:
        counts["filesWithGuardedImports"] = 1
    return counts


def compare_type_guards(wheels):
    cache = {}
    occurrences = Counter()
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            for name, digest in python_payloads(wheel).items():
                if digest not in cache:
                    cache[digest] = type_guard_counts(archive.read(name), name)
                occurrences.update(cache[digest])
    distinct = Counter()
    for counts in cache.values():
        distinct.update(counts)
    return {"python": sys.version.split()[0], "wheels": len(wheels),
            "fileOccurrences": dict(occurrences), "distinctPayloads": dict(distinct)}


def single_import_binding(statement):
    if not isinstance(statement, (ast.Import, ast.ImportFrom)) or len(statement.names) != 1:
        return None
    alias = statement.names[0]
    if isinstance(statement, ast.ImportFrom):
        if statement.level or alias.name == "*":
            return None
        return alias.asname or alias.name, statement.module, alias.name
    return alias.asname or alias.name.split(".")[0], alias.name, None

def import_fallbacks(source):
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Try) or len(node.body) != 1 or len(node.handlers) != 1:
            continue
        handler = node.handlers[0]
        if not isinstance(handler.type, ast.Name) or handler.type.id not in {"ImportError", "ModuleNotFoundError"}:
            continue
        if len(handler.body) != 1:
            continue
        left, right = single_import_binding(node.body[0]), single_import_binding(handler.body[0])
        if left and right and left[0] == right[0] and left[1] != right[1]:
            yield (node.body[0].lineno, handler.body[0].lineno, left, right)

def compare_import_fallbacks(wheels):
    cache, pairs = {}, Counter()
    files = blocks = 0
    example = None
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            for name in sorted(archive.namelist()):
                if not (name.startswith("pip/") and name.endswith(".py")):
                    continue
                source = archive.read(name)
                digest = hashlib.sha256(source).digest()
                if digest not in cache:
                    cache[digest] = list(import_fallbacks(source))
                rows = cache[digest]
                files += bool(rows)
                blocks += len(rows)
                pairs.update((left[1], right[1]) for _, _, left, right in rows)
                if rows and example is None:
                    preferred, fallback, left, right = rows[0]
                    example = {"wheel": wheel.name, "path": name, "binding": left[0],
                               "preferredModule": left[1], "preferredLine": preferred,
                               "fallbackModule": right[1], "fallbackLine": fallback}
    return {"fileOccurrences": files, "blockOccurrences": blocks,
            "distinctMatchingPayloads": sum(bool(rows) for rows in cache.values()),
            "pairs": [{"preferred": a, "fallback": b, "blocks": n}
                      for (a, b), n in pairs.most_common()], "example": example}


def direct_import_lines(tree, module):
    return sorted({node.lineno for node in ast.walk(tree) if
                   (isinstance(node, ast.Import) and any(alias.name == module for alias in node.names)) or
                   (isinstance(node, ast.ImportFrom) and node.level == 0 and node.module == module)})


def python_import_members(archive, member_path=None):
    members = sorted(name for name in archive.namelist() if name.endswith(".py"))
    if len(set(members)) != len(members):
        raise ValueError("Repeated Python member path in wheel")
    if member_path is not None:
        if member_path not in members:
            raise ValueError(f"No Python member with exact path {member_path!r}")
        return [member_path]
    return members


def absolute_import_inventory(wheel, member_path=None, directory=None):
    inventory = {}
    with ZipFile(wheel) as archive:
        members = python_import_members(archive, member_path)
        if directory is not None:
            prefix = directory.removesuffix("/") + "/"
            members = [path for path in members if path.startswith(prefix)]
            if not members:
                raise ValueError(f"No Python members under wheel directory {directory!r}")
        for path in members:
            tree = ast.parse(archive.read(path), filename=path)
            modules = set()
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    modules.update(alias.name for alias in node.names)
                elif isinstance(node, ast.ImportFrom) and node.level == 0:
                    modules.add(node.module)
            inventory[path] = sorted(modules)
    return inventory


def nodes_in_import_scope(tree, owner):
    wanted = () if owner == "<module>" else tuple(owner.split("."))
    pending = [(tree, ())]
    while pending:
        node, scope = pending.pop()
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            scope = (*scope, node.name)
            if scope != wanted[:len(scope)]:
                continue
        if scope == wanted:
            yield node
        pending.extend((child, scope) for child in reversed(list(ast.iter_child_nodes(node))))


def locate_module_imports(wheel, module, from_symbol=None, member_path=None, import_scope=None,
                          expected_member_sha256=None):
    matches, unparsed = [], []
    with ZipFile(wheel) as archive:
        members = python_import_members(archive, member_path)
        for path in members:
            data = archive.read(path)
            if expected_member_sha256 is not None:
                digest = hashlib.sha256(data).hexdigest()
                if digest != expected_member_sha256.lower():
                    raise ValueError(f"Member SHA-256 mismatch for {path}: expected {expected_member_sha256}, got {digest}")
            try:
                tree = ast.parse(data, filename=path)
            except SyntaxError as error:
                unparsed.append({"path": path, "line": error.lineno, "reason": error.msg})
                continue
            if from_symbol is not None:
                nodes = ast.walk(tree) if import_scope is None else nodes_in_import_scope(tree, import_scope)
                citations = [{"statementLine": node.lineno, "symbolLine": alias.lineno, "asName": alias.asname}
                             for node in nodes if isinstance(node, ast.ImportFrom)
                             and node.level == 0 and node.module == module
                             for alias in node.names if alias.name == from_symbol]
                if citations:
                    citations.sort(key=lambda item: (item["statementLine"], item["symbolLine"]))
                    matches.append({"path": path, "citations": citations})
                continue
            lines = direct_import_lines(tree, module)
            if lines:
                matches.append({"path": path, "lines": lines})
    return {"wheel": wheel.name, "module": module, **({"fromSymbol": from_symbol} if from_symbol is not None else {}),
            **({"memberPath": member_path} if member_path is not None else {}),
            **({"importScope": import_scope} if import_scope is not None else {}),
            "pythonMembers": len(members),
            "matches": matches, "unparsed": unparsed}


def compare_module_imports(wheels, module='subprocess'):
    direct = ('import ' + module).encode()
    from_import = ('from ' + module + ' import').encode()
    disagreements = Counter()
    cache = {}
    counts = Counter()
    examples = {}
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            for path, signature in python_payloads(wheel).items():
                if signature not in cache:
                    source = archive.read(path)
                    try:
                        tree = ast.parse(source, filename=path)
                    except SyntaxError:
                        cache[signature] = ("unparsed", None, None)
                    else:
                        imports = direct_import_lines(tree, module)
                        literal = direct in source
                        outcome = ("both" if literal else "syntaxOnly") if imports else ("literalOnly" if literal else "neither")
                        line = min(imports) if imports else next((i for i, row in enumerate(source.splitlines(), 1)
                                                                 if direct in row), None)
                        either = literal or from_import in source
                        disagreement = None
                        if either != bool(imports):
                            disagreement = "falsePositive" if either else "falseNegative"
                            if not imports:
                                line = next(i for i, row in enumerate(source.splitlines(), 1) if direct in row or from_import in row)
                        cache[signature] = (outcome, line, disagreement)
                outcome, line, disagreement = cache[signature]
                if disagreement:
                    disagreements[disagreement] += 1
                    examples.setdefault(disagreement, {"wheel": wheel.name, "path": path, "line": line})
                counts[outcome] += 1
                if outcome in ("literalOnly", "syntaxOnly") and outcome not in examples:
                    examples[outcome] = {"wheel": wheel.name, "path": path, "line": line}
    return {"python": sys.version.split()[0], "files": sum(counts.values()), "distinctPayloads": len(cache),
            "outcomes": dict(counts), "module": module, "twoLiteralDisagreements": sum(disagreements.values()),
            "twoLiteralErrors": dict(disagreements), "examples": examples}


def module_function_defaults(data, path):
    functions = {}
    for node in ast.parse(data, filename=path).body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if node.name in functions:
            functions[node.name] = None
            continue
        args = node.args
        layout = tuple((kind, param.arg) for kind, params in (
            ("posonly", args.posonlyargs), ("positional", args.args),
            ("varargs", [args.vararg] if args.vararg else []), ("keyword", args.kwonlyargs),
            ("kwargs", [args.kwarg] if args.kwarg else [])) for param in params)
        positional = args.posonlyargs + args.args
        values = [None] * (len(positional) - len(args.defaults)) + args.defaults + args.kw_defaults
        defaults = {arg.arg: ast.unparse(value) if value is not None else None
                    for arg, value in zip(positional + args.kwonlyargs, values, strict=True)}
        functions[node.name] = layout, defaults
    return {name: row for name, row in functions.items() if row is not None}


def compare_function_defaults(wheels):
    cache, previous = {}, {}
    paired = same_layout = 0
    kind_changes = Counter()
    shifted_pairs = 0
    changes = []
    mixed_changes = []
    binding_changes = []
    lost_keywords = []
    additions = []
    for wheel in wheels:
        version = wheel.name.split("-")[1]
        current = {}
        with ZipFile(wheel) as archive:
            for path in sorted(archive.namelist()):
                if path.startswith("pip/_internal/") and path.endswith(".py"):
                    data = archive.read(path)
                    digest = hashlib.sha256(data).digest()
                    if digest not in cache:
                        cache[digest] = module_function_defaults(data, path)
                    current.update(((path, name), row) for name, row in cache[digest].items())
        for path, name in sorted(previous.keys() & current.keys()):
            paired += 1
            old_layout, old = previous[path, name]
            new_layout, new = current[path, name]
            edits = {param: {"before": value, "after": new[param]}
                     for param, value in old.items() if param in new and value != new[param]}
            if edits:
                rows = changes if old_layout == new_layout else mixed_changes
                rows.append(dict(before=prior_version, after=version, path=path, function=name, parameters=edits))
            if old_layout == new_layout:
                same_layout += 1
            else:
                accepted_names = {param for kind, param in new_layout if kind in ("positional", "keyword")}
                lost = [param for kind, param in old_layout
                        if kind in ("positional", "keyword") and param not in accepted_names]
                if lost:
                    catch_all = next((param for kind, param in new_layout if kind == "kwargs"), None)
                    lost_keywords.append(dict(before=prior_version, after=version, path=path, function=name,
                                              keywords=lost, variadicKeywordParameter=catch_all))
                prior_kinds = {param: kind for kind, param in old_layout}
                added = [(kind, param) for kind, param in new_layout if param not in prior_kinds]
                if added and tuple(item for item in new_layout if item[1] in prior_kinds) == old_layout:
                    required = [param for _, param in added if param in new and new[param] is None]
                    optional = [param for _, param in added if param in new and new[param] is not None]
                    variadic = [param for _, param in added if param not in new]
                    additions.append(dict(before=prior_version, after=version, path=path, function=name,
                                          required=required, optional=optional, variadic=variadic))

                kinds = {param: {"before": prior_kinds[param], "after": kind}
                         for kind, param in new_layout if param in prior_kinds and prior_kinds[param] != kind}
                kind_changes.update(f"{edit['before']} to {edit['after']}" for edit in kinds.values())
                old_pos = [param for kind, param in old_layout if kind in ("posonly", "positional")]
                new_pos = [param for kind, param in new_layout if kind in ("posonly", "positional")]
                prior_slots = {param: slot for slot, param in enumerate(old_pos, 1)}
                moved = {param: {"before": prior_slots[param], "after": slot}
                         for slot, param in enumerate(new_pos, 1) if param in prior_slots and prior_slots[param] != slot}
                shifted_pairs += bool(moved)
                if kinds or moved:
                    binding_changes.append(dict(before=prior_version, after=version, path=path, function=name,
                                                kindChanges=kinds, positionalMoves=moved))
        previous, prior_version = current, version
    return {"paired": paired, "sameLayout": same_layout, "changedDefaults": len(changes), "changes": changes,
            "parameterKindChanges": dict(kind_changes), "pairsWithShiftedPositionalNames": shifted_pairs,
            "bindingChanges": binding_changes, "lostNamedKeywords": lost_keywords,
            "defaultChangesWithLayoutChanges": mixed_changes, "additionsPreservingOldLayout": additions}


def compare_syntax(wheels):
    fingerprints = {}
    plain_fingerprints = {}
    location_neutral = {}
    typing_examples = {}
    prior = {}
    counts = Counter()
    examples = []
    for wheel in wheels:
        payloads = python_payloads(wheel)
        with ZipFile(wheel) as archive:
            for name, signature in payloads.items():
                if signature not in fingerprints:
                    try:
                        source = archive.read(name)
                        tree = ast.parse(source, filename=name, type_comments=True)
                        structure = ast.dump(tree, include_attributes=False).encode()
                        fingerprints[signature] = hashlib.sha256(structure).digest()
                        if tree.type_ignores:
                            for directive in tree.type_ignores:
                                directive.lineno = 0
                            location_neutral[signature] = hashlib.sha256(ast.dump(tree).encode()).digest()
                        else:
                            location_neutral[signature] = fingerprints[signature]
                        plain_tree = ast.parse(source, filename=name)
                        plain_fingerprints[signature] = hashlib.sha256(ast.dump(plain_tree).encode()).digest()
                    except SyntaxError:
                        fingerprints[signature] = None
                if name not in prior or prior[name] == signature:
                    continue
                old, new = fingerprints[prior[name]], fingerprints[signature]
                if old is None or new is None:
                    counts["unparsed"] += 1
                elif old == new:
                    counts["sameTree"] += 1
                    if len(examples) < 5:
                        examples.append({"wheel": wheel.name, "path": name})
                else:
                    counts["differentTree"] += 1
                    if plain_fingerprints[prior[name]] == plain_fingerprints[signature]:
                        counts["equalWhenIgnoringTypeComments"] += 1
                        only_location = location_neutral[prior[name]] == location_neutral[signature]
                        category = "ignoreLineOnly" if only_location else "otherTypingDifference"
                        counts[category] += 1
                        typing_examples.setdefault(category, {"wheel": wheel.name, "path": name})
        prior = payloads
    return {"python": sys.version.split()[0], "changedSharedPaths": counts["sameTree"] + counts["differentTree"] + counts["unparsed"],
            "sameTree": counts["sameTree"], "differentTree": counts["differentTree"],
            "equalWhenIgnoringTypeComments": counts["equalWhenIgnoringTypeComments"],
            "ignoreLineOnly": counts["ignoreLineOnly"], "otherTypingDifference": counts["otherTypingDifference"],
            "typingExamples": typing_examples,
            "unparsed": counts["unparsed"], "sameTreeExamples": examples}


def compare_timestamps(wheels):
    prior = {}
    counts = Counter()
    uniform = []
    for wheel in wheels:
        payloads = python_payloads(wheel)
        with ZipFile(wheel) as archive:
            current = {name: (signature, archive.getinfo(name).date_time)
                       for name, signature in payloads.items()}
            if len({entry.date_time for entry in archive.infolist()}) == 1:
                uniform.append(wheel.name)
        for name in prior.keys() & current.keys():
            old_signature, old_time = prior[name]
            signature, stamp = current[name]
            content = "changed" if signature != old_signature else "unchanged"
            timestamp = "differentTime" if stamp != old_time else "sameTime"
            counts[(content, timestamp)] += 1
        prior = current
    return {"sharedPathComparisons": sum(counts.values()), "uniformTimestampWheels": uniform,
            "outcomes": {content: {stamp: counts[content, stamp] for stamp in ("sameTime", "differentTime")}
                         for content in ("changed", "unchanged")}}


def compare_excerpt_coverage(wheels, *, count_tokens=False):
    token_inputs = []
    counts = Counter(shared=0, changed=0, equalSize=0, aligned=0,
                     singleLine=0, multipleLines=0, separateRuns=0, beyondFirstWindow=0)
    missed = dict.fromkeys((64, 256, 1024), 0)
    packet_sizes = Counter(files=0, continuousBytes=0, separateBytes=0, separateSmaller=0)
    examples = {}
    previous = {}
    for wheel in wheels:
        version = wheel.name.split("-")[1]
        with ZipFile(wheel) as archive:
            current = {name: archive.read(name) for name in archive.namelist()
                       if name.startswith("pip/") and name.endswith(".py")}
        for name in sorted(previous.keys() & current.keys()):
            counts["shared"] += 1
            old, new = previous[name], current[name]
            if old == new:
                continue
            counts["changed"] += 1
            if len(old) != len(new):
                continue
            counts["equalSize"] += 1
            for width in missed:
                if old[:width] == new[:width] and old[-width:] == new[-width:]:
                    missed[width] += 1
                    if width not in examples:
                        offset = next(i for i, (a, b) in enumerate(zip(old, new)) if a != b)
                        examples[width] = dict(before=prior_version, after=version, path=name,
                                               size=len(old), firstChangedOffset=offset)
            before, after = old.split(b"\n"), new.split(b"\n")
            if list(map(len, before)) != list(map(len, after)):
                continue
            counts["aligned"] += 1
            lines = [i for i, (a, b) in enumerate(zip(before, after), 1) if a != b]
            counts["singleLine" if len(lines) == 1 else "multipleLines"] += 1
            breaks = [i for i in range(1, len(lines)) if lines[i] > lines[i - 1] + 1]
            counts["separateRuns"] += bool(breaks)
            counts["beyondFirstWindow"] += lines[-1] > lines[0] + 3
            if breaks:
                cuts = [0, *breaks, len(lines)]
                spans = [(lines[a], lines[b - 1]) for a, b in zip(cuts, cuts[1:])]
                sizes = []
                for layout in ([(lines[0], lines[-1])], spans):
                    packet = [[first, b"\n".join(after[first-1:last]).decode("utf-8", "surrogateescape")]
                              for first, last in layout]
                    wire = json.dumps(packet, separators=(",", ":")).encode("ascii") + b"\n"
                    restored = before.copy()
                    for first, payload in json.loads(wire):
                        replacement = payload.encode("utf-8", "surrogateescape").split(b"\n")
                        restored[first-1:first-1+len(replacement)] = replacement
                    if b"\n".join(restored) != new:
                        raise ValueError(f"Replacement packet did not reconstruct {wheel.name}: {name}")
                    sizes.append(len(wire))
                    if count_tokens:
                        token_inputs.append(wire.decode("ascii"))
                continuous, separate = sizes
                packet_sizes.update(files=1, continuousBytes=continuous, separateBytes=separate,
                                    separateSmaller=int(separate < continuous))
        previous, prior_version = current, version
    if count_tokens:
        script = """const enc = require('js-tiktoken').getEncoding('o200k_base');
const inputs = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(inputs.map(text => enc.encode(text).length)));"""
        totals = json.loads(subprocess.check_output(["node", "-e", script],
                            input=json.dumps(token_inputs).encode("ascii")))
        continuous, separate = totals[::2], totals[1::2]
        packet_sizes.update(continuousTokens=sum(continuous), separateTokens=sum(separate),
                            separateSmallerInTokens=sum(s < c for c, s in zip(continuous, separate, strict=True)))
    return {"counts": dict(counts), "replacementPackets": dict(packet_sizes), "missedByEdgeBytes": missed, "firstMissByEdgeBytes": examples}


def compare_newlines(wheels):
    previous = {}
    totals = Counter()
    transitions = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            current = {name: archive.read(name) for name in archive.namelist() if name.endswith(".py")}
        if previous:
            counts = Counter(changed=0, crlfOnly=0, finalLfOnly=0)
            for name in previous.keys() & current.keys():
                before, after = previous[name], current[name]
                if before == after:
                    continue
                counts["changed"] += 1
                counts["crlfOnly"] += before.replace(b"\r\n", b"\n") == after.replace(b"\r\n", b"\n")
                counts["finalLfOnly"] += before.removesuffix(b"\n") == after.removesuffix(b"\n")
            transitions.append({"to": wheel.name.split("-")[1], **counts})
            totals.update(counts)
        previous = current
    return {"totals": dict(totals), "transitions": transitions}


def compare_vendor_notice_mirrors(wheels):
    """Compare pip's metadata notice copies with their exact vendored member paths."""
    releases = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            paths = Counter(entry.filename for entry in archive.infolist() if not entry.is_dir())
            notices = []
            for path in sorted(paths):
                root, separator, vendor = path.partition(".dist-info/licenses/src/")
                if not separator or not root or "/" in root or not vendor.startswith("pip/_vendor/"):
                    continue
                if paths[path] != 1 or paths[vendor] > 1:
                    repeated = path if paths[path] != 1 else vendor
                    raise ValueError(f"{wheel.name}: duplicate archive member {repeated}")
                status = "missing"
                if paths[vendor]:
                    with archive.open(path) as metadata, archive.open(vendor) as payload:
                        while True:
                            block = metadata.read(65536)
                            if block != payload.read(65536):
                                status = "different"
                                break
                            if not block:
                                status = "identical"
                                break
                notices.append({"metadataPath": path, "vendorPath": vendor, "status": status})
        releases.append({"wheel": wheel.name, "notices": notices})
    return releases


def compare_record_order(wheels):
    releases = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            members = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
            records = [name for name in members if name.count("/") == 1 and name.endswith(".dist-info/RECORD")]
            if len(records) != 1:
                raise ValueError(f"{wheel.name}: expected one top-level .dist-info/RECORD, found {len(records)}")
            record = records[0]
            listed = []
            with TextIOWrapper(archive.open(record), encoding="utf8", newline="") as source:
                for index, row in enumerate(csv.reader(source, strict=True), start=1):
                    if len(row) != 3 or not row[0]:
                        raise ValueError(f"{wheel.name}: RECORD row {index} needs a path, hash field and size field")
                    listed.append(row[0])
        packed, declared = Counter(members), Counter(listed)
        same_inventory = packed == declared
        _, separator, version = record.removesuffix(".dist-info/RECORD").rpartition("-")
        releases.append({
            "release": version if separator else None, "members": len(members), "recordRows": len(listed),
            "archiveOnly": dict(packed - declared), "recordOnly": dict(declared - packed),
            "archiveDuplicateOccurrences": len(members) - len(packed),
            "recordDuplicateOccurrences": len(listed) - len(declared),
            "sameOrder": members == listed,
            "sortedArchivePositionsDifferent": sum(a != b for a, b in zip(sorted(members), listed))
            if same_inventory else None,
        })
    return releases


def compare_records(wheels):
    totals = Counter(uniqueAcrossBothInventories=0, oneToOneWithOtherCopies=0)
    previous = None
    previous_packed = {}
    totals["unchangedPayloadDifferentCompressedSize"] = 0
    for wheel in wheels:
        current = python_payloads(wheel)
        with ZipFile(wheel) as archive:
            packed = {name: archive.getinfo(name).compress_size for name in current}
        totals["verifiedPythonEntries"] += len(current)
        if previous is not None:
            totals["comparisons"] += 1
            for name in previous.keys() & current.keys():
                totals["sharedPaths"] += 1
                if previous[name] != current[name]:
                    totals["changedPayloads"] += 1
                    same_size = previous[name][1] == current[name][1]
                    same_packed = previous_packed[name] == packed[name]
                    totals["sameSizeChanges"] += same_size
                    totals["sameCompressedSizeChanges"] += same_packed
                    totals["bothSizesEqualChanges"] += same_size and same_packed
                elif previous_packed[name] != packed[name]:
                    totals["unchangedPayloadDifferentCompressedSize"] += 1
            old_copies = Counter(previous.values())
            new_copies = Counter(current.values())
            new_paths = current.keys() - previous.keys()
            totals["addedPythonPaths"] += len(new_paths)
            totals["addedPathsWithPriorPayload"] += sum(current[name] in old_copies for name in new_paths)
            totals["addedPathsWithPriorEmptyPayload"] += sum(
                current[name][1] == 0 and current[name] in old_copies for name in new_paths)
            totals["changedPathsWithPriorNonemptyPayload"] += sum(
                current[name] != previous[name] and current[name][1] > 0 and current[name] in old_copies
                for name in previous.keys() & current.keys())
            removed = Counter(previous[name] for name in previous.keys() - current.keys())
            added = Counter(current[name] for name in new_paths)
            for signature in removed.keys() & added.keys():
                if removed[signature] == added[signature] == 1:
                    totals["oneToOneDigestGroups"] += 1
                    if old_copies[signature] == new_copies[signature] == 1:
                        totals["uniqueAcrossBothInventories"] += 1
                    else:
                        totals["oneToOneWithOtherCopies"] += 1
                else:
                    totals["ambiguousDigestGroups"] += 1
        previous = current
        previous_packed = packed
    return dict(totals)


def compare_reports(wheels):
    """Run each verified pip containing the report module against the same local wheel."""
    target = wheels[0].resolve()
    groups = {}
    with TemporaryDirectory() as scratch:
        for wheel in wheels:
            version = wheel.name.split("-")[1]
            with ZipFile(wheel) as archive:
                if "pip/_internal/models/installation_report.py" not in archive.namelist():
                    groups.setdefault("reportModuleAbsent", []).append(version)
                    continue
            output = Path(scratch) / f"{version}.json"
            env = {**os.environ, "PYTHONPATH": str(wheel.resolve()), "PIP_CONFIG_FILE": os.devnull}
            run = subprocess.run(
                [sys.executable, "-S", "-m", "pip", "--isolated", "--disable-pip-version-check",
                 "install", "--report", str(output), "--dry-run", "--ignore-installed",
                 "--no-index", "--no-deps", str(target)],
                cwd=scratch, env=env, text=True, capture_output=True, timeout=60,
            )
            if run.returncode:
                raise RuntimeError(f"pip {version} failed: {run.stderr}")
            report = json.loads(output.read_text(encoding="utf8"))
            packages = [(item["metadata"]["name"], item["metadata"]["version"]) for item in report["install"]]
            if report["pip_version"] != version or packages != [("pip", target.name.split("-")[1])]:
                raise ValueError(f"Unexpected report producer or selected package for {version}")
            key = report["version"]
            groups.setdefault(key, []).append(version)
    return groups


def verify_launcher(command, root, version, env, cwd):
    run = subprocess.run(
        [str(command), "--version"], cwd=cwd, env={**env, "PYTHONPATH": str(root)},
        text=True, capture_output=True, check=True, timeout=30,
    )
    python_version = f"{sys.version_info.major}.{sys.version_info.minor}"
    expected = f"pip {version} from {root / 'pip'} (python {python_version})"
    if run.stdout.strip() != expected:
        raise ValueError(f"{command.name}: expected {expected!r}, got {run.stdout.strip()!r}")


def compare_verification_workload(wheels):
    """Compare archive length with the bytes hashed against RECORD."""
    rows = []
    reversals = 0
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            records = [entry for entry in archive.infolist()
                       if entry.filename.count("/") == 1 and entry.filename.endswith(".dist-info/RECORD")]
            if len(records) != 1:
                raise ValueError(f"{wheel.name}: expected one top-level .dist-info/RECORD, found {len(records)}")
            record = records[0]
            payloads = [entry for entry in archive.infolist() if not entry.is_dir() and entry != record]
            size = sum(entry.file_size for entry in payloads)
        packed = wheel.stat().st_size
        reversals += sum((packed - prior["archiveBytes"]) * (size - prior["payloadBytes"]) < 0
                         for prior in rows)
        rows.append({"wheel": wheel.name, "archiveBytes": packed, "payloadBytes": size,
                     "payloadCount": len(payloads)})
    return {"releases": rows, "comparedPairs": len(rows) * (len(rows) - 1) // 2,
            "reversedPairs": reversals, "archiveBytes": sum(row["archiveBytes"] for row in rows),
            "payloadBytes": sum(row["payloadBytes"] for row in rows)}


def compare_sizes(wheels):
    """Attribute changes in actual wheel bytes to member groups and ZIP overhead."""
    rows = []
    previous = None
    previous_vendor = {}
    for wheel in wheels:
        vendor = {}
        packed, unpacked = Counter(), Counter()
        with ZipFile(wheel) as archive:
            for member in archive.infolist():
                parts = member.filename.split("/")
                if parts[:2] == ["pip", "_vendor"]:
                    group = "vendor/" + parts[2].removesuffix(".py")
                    key = (group, member.filename)
                    if key in vendor:
                        raise ValueError(f"duplicate vendored archive member: {member.filename}")
                    vendor[key] = member.compress_size
                elif parts[0].endswith(".dist-info"):
                    group = "metadata"
                else:
                    group = parts[0]
                packed[group] += member.compress_size
                unpacked[group] += member.file_size
        size = wheel.stat().st_size
        packed["ZIP overhead"] = size - packed.total()
        assert packed["ZIP overhead"] >= 0
        row = {"version": wheel.name.split("-")[1], "wheelBytes": size,
               "uncompressedBytes": unpacked.total(), "largestUncompressed": sorted(
                   group for group in unpacked if unpacked[group] == max(unpacked.values()))}
        if previous is not None:
            deltas = {key: packed[key] - previous[key] for key in sorted(previous.keys() | packed.keys())}
            assert sum(deltas.values()) == size - rows[-1]["wheelBytes"]
            row["wheelDelta"] = sum(deltas.values())
            peak = max(deltas.values())
            row["largestIncrease"] = {k: v for k, v in deltas.items() if v == peak and v > 0}
            row["groupDeltas"] = {key: delta for key, delta in deltas.items() if delta}
            row["grossIncrease"] = sum(delta for delta in deltas.values() if delta > 0)
            row["grossDecrease"] = sum(-delta for delta in deltas.values() if delta < 0)
            growth, shrinkage = Counter(), Counter()
            for key in vendor.keys() | previous_vendor.keys():
                delta = vendor.get(key, 0) - previous_vendor.get(key, 0)
                if delta > 0:
                    growth[key[0]] += delta
                elif delta < 0:
                    shrinkage[key[0]] -= delta
            for group in growth.keys() | shrinkage.keys():
                assert growth[group] - shrinkage[group] == deltas[group]
            row["vendorOffsets"] = [
                {"group": group, "gainedBytes": growth[group], "lostBytes": shrinkage[group],
                 "offsetBytes": min(growth[group], shrinkage[group])}
                for group in sorted(growth.keys() & shrinkage.keys())
            ]
        rows.append(row)
        previous = packed
        previous_vendor = vendor
    return rows


def console_script_targets(archive):
    entries = [name for name in archive.namelist()
               if name.count("/") == 1 and name.endswith(".dist-info/entry_points.txt")]
    if not entries:
        return {}
    if len(entries) != 1:
        raise ValueError("Expected at most one top-level entry_points.txt")
    metadata = entries[0]
    config = ConfigParser(interpolation=None, default_section=None, delimiters=("=",))
    config.optionxform = str
    config.read_string(archive.read(metadata).decode("utf8"))
    return dict(config.items("console_scripts")) if config.has_section("console_scripts") else {}


def pip_command_registry(archive):
    member = "pip/_internal/commands/__init__.py"
    for statement in ast.parse(archive.read(member)).body:
        if isinstance(statement, ast.AnnAssign):
            targets = [statement.target]
        elif isinstance(statement, ast.Assign):
            targets = statement.targets
        else:
            continue
        if not any(isinstance(t, ast.Name) and t.id == "commands_dict" for t in targets):
            continue
        value = statement.value
        if isinstance(value, ast.Dict):
            entries = zip(value.keys, value.values)
        elif (isinstance(value, ast.Call) and isinstance(value.func, ast.Name)
              and value.func.id == "OrderedDict" and len(value.args) == 1
              and isinstance(value.args[0], ast.List)):
            entries = (pair.elts for pair in value.args[0].elts)
        else:
            raise ValueError(f"Unrecognized commands_dict in {member}")
        commands = {}
        for key, info in entries:
            if not (isinstance(info, ast.Call) and isinstance(info.func, ast.Name)
                    and info.func.id == "CommandInfo" and len(info.args) == 3):
                raise ValueError(f"Unrecognized command declaration in {member}")
            name, module, cls = map(ast.literal_eval, (key, *info.args[:2]))
            if name in commands:
                raise ValueError(f"Duplicate command {name} in {member}")
            commands[name] = f"{module}:{cls}"
        return commands
    raise ValueError(f"No commands_dict in {member}")


def compare_pip_main(wheels):
    member = "pip/_internal/cli/main.py"
    target = "pip._internal.cli.main:main"
    rows = []
    previous = None
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            aliases = sorted(name for name, value in console_script_targets(archive).items() if value == target)
            source = archive.read(member)
            commands = pip_command_registry(archive)
        functions = [node for node in ast.parse(source).body
                     if isinstance(node, ast.FunctionDef) and node.name == "main"]
        if len(functions) != 1:
            raise ValueError(f"{wheel.name}: expected one top-level main function in {member}")
        tree = ast.dump(functions[0], include_attributes=False)
        body = [ast.dump(statement, include_attributes=False) for statement in functions[0].body]
        row = {"release": wheel.name.split("-")[1], "aliases": aliases, "subcommandTargets": commands}
        if previous is not None:
            old_source, old_tree, old_body, old_aliases, old_commands = previous
            row.update(sharedAliases=sorted(set(aliases).intersection(old_aliases)),
                       moduleBytesChanged=source != old_source, functionTreeChanged=tree != old_tree,
                       functionBodyChanged=body != old_body,
                       addedCommands=sorted(commands.keys() - old_commands.keys()),
                       removedCommands=sorted(old_commands.keys() - commands.keys()),
                       retargetedCommands=sorted(k for k in commands.keys() & old_commands.keys()
                                                 if commands[k] != old_commands[k]))
        rows.append(row)
        previous = source, tree, body, aliases, commands
    return rows


def compare_pe_machines(wheels, include_subsystem=False):
    machines = {0x014c: "x86", 0x8664: "x64", 0xaa64: "arm64"}
    rows = []
    for wheel in wheels:
        members = {}
        with ZipFile(wheel) as archive:
            for name in sorted(archive.namelist()):
                if not name.lower().endswith(".exe"):
                    continue
                data = archive.read(name)
                offset = int.from_bytes(data[60:64], "little")
                if (len(data) < 64 or data[:2] != b"MZ" or offset < 64 or
                        offset + 24 > len(data) or data[offset:offset + 4] != b"PE\x00\x00"):
                    raise ValueError(f"Invalid PE header: {wheel.name}/{name}")
                machine = int.from_bytes(data[offset + 4:offset + 6], "little")
                members[name] = machines.get(machine, f"0x{machine:04x}")
                if include_subsystem:
                    start = offset + 24
                    size = int.from_bytes(data[offset + 20:offset + 22], "little")
                    magic = int.from_bytes(data[start:start + 2], "little")
                    if size < 70 or start + size > len(data) or magic not in (0x10b, 0x20b):
                        raise ValueError(f"Invalid PE optional header: {wheel.name}/{name}")
                    subsystem = int.from_bytes(data[start + 68:start + 70], "little")
                    members[name] = {"machine": members[name],
                                     "subsystem": {2: "gui", 3: "console"}.get(subsystem, f"0x{subsystem:04x}")}
        rows.append({"wheel": wheel.name, "members": members})
    return rows


def member_sha256(archive, name):
    digest = hashlib.sha256()
    with archive.open(name) as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def compare_executable_members(wheels):
    rows = []
    previous_targets = {}
    previous = {}
    previous_wheel = None
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            files = [entry for entry in archive.infolist() if not entry.is_dir()]
            if len({entry.filename for entry in files}) != len(files):
                raise ValueError(f"Duplicate member path in {wheel.name}")
            unix_files = [entry for entry in files if entry.create_system == 3]
            current = {entry.filename: entry.external_attr >> 16 for entry in unix_files}
            executable = [name for name, mode in current.items() if mode & 0o111]
            shared = previous.keys() & current.keys()
            changed = sorted(name for name in shared if (previous[name] ^ current[name]) & 0o777)
            rw_counts = {}
            changes = []
            if changed:
                with ZipFile(previous_wheel) as before:
                    for name in changed:
                        old, new = previous[name], current[name]
                        before_hash = member_sha256(before, name)
                        after_hash = member_sha256(archive, name)
                        if (old ^ new) & 0o666:
                            modes = (old & 0o777, new & 0o777)
                            counts = rw_counts.setdefault(modes, {"samePayload": 0, "changedPayload": 0})
                            counts["samePayload" if before_hash == after_hash else "changedPayload"] += 1
                        if (old ^ new) & 0o111:
                            changes.append({"path": name, "beforeMode": oct(old), "afterMode": oct(new),
                                            "beforeSha256": before_hash, "afterSha256": after_hash})
            targets = console_script_targets(archive)
            target_changes = [{"command": command, "before": previous_targets[command], "after": targets[command]}
                              for command in sorted(previous_targets.keys() & targets.keys())
                              if previous_targets[command] != targets[command]]
            rows.append({"wheel": wheel.name, "files": len(files), "unixFiles": len(unix_files),
                         "unixExecutableMembers": executable, "consoleScripts": sorted(targets),
                         "consoleScriptTargets": targets, "sharedCommandTargetChanges": target_changes,
                         "sharedExecuteBitChanges": changes,
                         "sharedUnixPaths": len(shared) if previous_wheel else None,
                         "readWriteChanges": [{"beforeMode": oct(old), "afterMode": oct(new), **counts}
                                              for (old, new), counts in sorted(rw_counts.items())]})
            previous = current
            previous_targets = targets
            previous_wheel = wheel
    return rows


def compare_launchers(wheels):
    """Compare declared console scripts with launchers generated by one pinned installer."""
    installer, = [wheel for wheel in wheels if wheel.name.split("-")[1] == "24.1"]
    env = {**os.environ, "PYTHONPATH": str(installer.resolve()), "PIP_CONFIG_FILE": os.devnull}
    env.pop("ENSUREPIP_OPTIONS", None)
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            declared = sorted(console_script_targets(archive))
        with TemporaryDirectory() as scratch:
            target = Path(scratch) / "target"
            subprocess.run(
                [sys.executable, "-S", "-m", "pip", "--isolated", "--disable-pip-version-check",
                 "install", "--no-index", "--no-deps", "--no-compile", "--target", str(target),
                 str(wheel.resolve())],
                cwd=scratch, env=env, check=True, stdout=subprocess.DEVNULL, timeout=60,
            )
            commands = sorted(path for path in (target / "bin").iterdir() if path.is_file())
            installed = [path.name.removesuffix(".exe") for path in commands]
            version = wheel.name.split("-")[1]
            for command in commands:
                verify_launcher(command, target, version, env, scratch)
            generic, = [path for path in commands if path.name in {"pip", "pip.exe"}]
            verify_launcher(generic, installer.resolve(), "24.1", env, scratch)
            rows.append({"release": version, "declared": declared, "installed": installed,
                         "verifiedLaunchers": len(commands), "alternateImportVersion": "24.1"})
    return rows


CERTIFICATE_MEMBER = "pip/_vendor/certifi/cacert.pem"


def wheel_certificates(wheel):
    begin, end = b"-----BEGIN CERTIFICATE-----", b"-----END CERTIFICATE-----"
    with ZipFile(wheel) as archive:
        raw = archive.read(CERTIFICATE_MEMBER)
    blocks = re.findall(begin + b"(.*?)" + end, raw, re.DOTALL)
    if not blocks or len(blocks) != raw.count(begin) or len(blocks) != raw.count(end):
        raise ValueError(f"Incomplete certificate bundle in {wheel.name}")
    return raw, [base64.b64decode(b"".join(block.split()), validate=True) for block in blocks]


def compare_certificates(wheels):
    previous = None
    rows = []
    for wheel in wheels:
        raw, certificates = wheel_certificates(wheel)
        fingerprints = {hashlib.sha256(der).hexdigest() for der in certificates}
        rows.append({"wheel": wheel.name, "member": CERTIFICATE_MEMBER, "bundleSha256": hashlib.sha256(raw).hexdigest(),
                     "certificates": len(certificates), "distinct": len(fingerprints),
                     "added": sorted(fingerprints - previous) if previous is not None else None,
                     "removed": sorted(previous - fingerprints) if previous is not None else None})
        previous = fingerprints
    return rows


def compare_certificate_subjects(wheels):
    subjects = {}
    history = {}
    previous = {}
    previous_wheel = None
    collisions = []
    transitions = []
    for wheel in wheels:
        _, certificates = wheel_certificates(wheel)
        current = {}
        for der in certificates:
            fingerprint = hashlib.sha256(der).hexdigest()
            if fingerprint not in subjects:
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                context.load_verify_locations(cadata=der)
                certificate, = context.get_ca_certs()
                subjects[fingerprint] = certificate["subject"]
            subject = subjects[fingerprint]
            current.setdefault(subject, set()).add(fingerprint)
            history.setdefault(subject, set()).add(fingerprint)
        for subject, members in current.items():
            if len(members) > 1:
                collisions.append({"wheel": wheel.name, "subject": subject, "fingerprints": sorted(members)})
            if subject in previous and previous[subject] != members:
                transitions.append({"from": previous_wheel, "to": wheel.name, "subject": subject,
                                    "before": sorted(previous[subject]), "after": sorted(members)})
        previous, previous_wheel = current, wheel.name
    return {"distinctCertificates": len(subjects), "distinctSubjects": len(history),
            "reusedSubjects": sum(len(group) > 1 for group in history.values()),
            "collisions": collisions, "transitions": transitions}


def zip_member_spans(wheel, archive):
    entries = archive.infolist()
    offsets = sorted([entry.header_offset for entry in entries] + [archive.start_dir])
    spans = {start: end - start for start, end in zip(offsets, offsets[1:])}
    with wheel.open("rb") as raw:
        raw.seek(archive.start_dir)
        for entry in entries:
            header = raw.read(46)
            if len(header) != 46 or header[:4] != b"PK\x01\x02":
                raise ValueError(f"Invalid central directory entry for {entry.filename}")
            variable_bytes = sum(struct.unpack_from("<HHH", header, 28))
            spans[entry.header_offset] += len(header) + variable_bytes
            raw.seek(variable_bytes, 1)
    return spans


def compare_duplicate_content(wheels):
    rows = []
    for wheel in wheels:
        seen = {}
        duplicates = empty = raw_bytes = compressed_bytes = archive_bytes = 0
        largest = None
        with ZipFile(wheel) as archive:
            spans = zip_member_spans(wheel, archive)
            for member in sorted(archive.infolist(), key=lambda item: item.filename):
                if member.is_dir():
                    continue
                data = archive.read(member)
                if not data:
                    empty += 1
                    continue
                if data not in seen:
                    seen[data] = member.filename
                    continue
                duplicates += 1
                raw_bytes += len(data)
                compressed_bytes += member.compress_size
                archive_bytes += spans[member.header_offset]
                if largest is None or member.compress_size > largest["compressedBytes"]:
                    largest = {"first": seen[data], "repeat": member.filename,
                               "compressedBytes": member.compress_size, "bytes": len(data)}
        rows.append({"release": wheel.name.split("-")[1], "wheelBytes": wheel.stat().st_size,
                     "emptyFiles": empty, "repeatedNonemptyFiles": duplicates,
                     "repeatedBytes": raw_bytes, "repeatedCompressedBytes": compressed_bytes,
                     "repeatedBytesIncludingZipRecords": archive_bytes,
                     "largestRepeatedCompressedMember": largest})
    return rows


def compare_directories(wheels):
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            explicit = {entry.filename.rstrip("/") for entry in archive.infolist() if entry.is_dir()}
            directories = set(explicit)
            for entry in archive.infolist():
                directories.update(str(parent) for parent in PurePosixPath(entry.filename).parents
                                   if parent != PurePosixPath("."))
            rows.append({"release": wheel.name.split("-")[1], "directoryEntries": len(explicit),
                         "logicalDirectories": len(directories), "implicitDirectories": len(directories - explicit)})
    return rows


def compare_typing_markers(wheels):
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            names = archive.namelist()
            markers = sorted(name for name in names if name.endswith("/py.typed"))
            rows.append({
                "release": wheel.name.split("-")[1],
                "packageMarker": "pip/py.typed" in markers,
                "markerPaths": markers,
                "emptyMarkerPaths": [name for name in markers if archive.getinfo(name).file_size == 0],
                "stubFiles": sum(name.endswith(".pyi") for name in names),
            })
    return rows


def compare_project_urls(wheels):
    metadata_bytes = 0
    rows = []
    for path in wheels:
        with ZipFile(path) as wheel:
            member, = [name for name in wheel.namelist() if name.endswith(".dist-info/METADATA")]
            raw = wheel.read(member)
        metadata_bytes += len(raw)
        headers = BytesParser().parsebytes(raw, headersonly=True)
        rows.append({"version": headers["Version"], "homePage": headers["Home-page"],
                     "projectUrls": headers.get_all("Project-URL", [])})
    return {"metadataBytes": metadata_bytes, "releases": rows}


def compare_metadata_paths(wheels):
    """Compare paths relative to each wheel's own distribution metadata directory."""
    rows = []
    previous = None
    for wheel in wheels:
        distribution, version, _ = wheel.name.split("-", 2)
        prefix = f"{distribution}-{version}.dist-info/"
        current = {}
        with ZipFile(wheel) as archive:
            for entry in archive.infolist():
                if entry.is_dir() or not entry.filename.startswith(prefix):
                    continue
                path = entry.filename[len(prefix):]
                if path in current:
                    raise ValueError(f"duplicate metadata member in {wheel.name}: {path}")
                current[path] = hashlib.sha256(archive.read(entry)).digest()
        if "METADATA" not in current:
            raise ValueError(f"missing {prefix}METADATA in {wheel.name}")
        if previous is not None:
            shared = previous.keys() & current.keys()
            rows.append({"beforeWheel": previous_name, "afterWheel": wheel.name,
                         "unchanged": sorted(path for path in shared if previous[path] == current[path]),
                         "modified": sorted(path for path in shared if previous[path] != current[path]),
                         "removed": sorted(previous.keys() - current.keys()),
                         "added": sorted(current.keys() - previous.keys())})
        previous, previous_name = current, wheel.name
    return rows


def compare_compressed_size_changes(wheels):
    import runpy
    compare = runpy.run_path(str(Path(__file__).with_name("compare-zip-builds.py")))["compare"]
    rows = []
    for before, after in zip(wheels, wheels[1:]):
        report = compare(before, after)
        rows.append({"before": before.name, "after": after.name,
                     "pairedEntries": report["pairedByNameAndOccurrence"],
                     "changedPayloads": report["changedPayloads"],
                     "changedPayloadsAtSameCompressedSize": report["changedPayloadsAtSameCompressedSize"]})
    return rows


def recurring_same_size_paths(wheels):
    import runpy
    comparator = runpy.run_path(str(Path(__file__).with_name("compare-zip-builds.py")))
    frequencies = Counter()
    previous = None
    for wheel in wheels:
        current, _ = comparator["inventory"](wheel)
        if previous is not None:
            changed = comparator["same_size_changed_members"](previous, current)
            frequencies.update({name for name, occurrence in changed})
        previous = current
    most = max(frequencies.values(), default=0)
    return {"releasePairs": max(0, len(wheels) - 1), "distinctPaths": len(frequencies),
            "pathTransitionCount": frequencies.total(),
            "paths": [{"member": path, "transitions": count} for path, count in
                      sorted(frequencies.items(), key=lambda item: (-item[1], item[0]))],
            "pathsByNumberOfTransitions": dict(sorted(Counter(frequencies.values()).items())),
            "mostTransitions": most, "mostFrequentPaths": sorted(k for k, v in frequencies.items() if v == most)}


def compare_path_case_changes(wheels):
    """Report unambiguous spelling changes between successive file inventories."""
    previous = None
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            current = {}
            for entry in archive.infolist():
                if not entry.is_dir():
                    current.setdefault(entry.filename.casefold(), []).append(entry.filename)
        if previous is not None:
            changes = []
            ambiguous = []
            for key in sorted(previous.keys() & current.keys()):
                before, after = sorted(previous[key]), sorted(current[key])
                if before == after:
                    continue
                if len(before) == len(after) == 1:
                    changes.append({"before": before[0], "after": after[0]})
                else:
                    ambiguous.append({"before": before, "after": after})
            old_paths = {name for names in previous.values() for name in names}
            new_paths = {name for names in current.values() for name in names}
            rows.append({"beforeWheel": previous_wheel, "afterWheel": wheel.name,
                         "removedPaths": len(old_paths - new_paths), "addedPaths": len(new_paths - old_paths),
                         "caseOnlyCandidates": changes, "ambiguousGroups": ambiguous})
        previous, previous_wheel = current, wheel.name
    return rows


def compare_path_case(wheels):
    """Compare complete ZIP path spellings, including implicit directories."""
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            entries = archive.infolist()
        files = [entry.filename for entry in entries if not entry.is_dir()]
        spellings = {}
        basenames = Counter(name.rsplit("/", 1)[-1].casefold() for name in set(files))
        for position, entry in enumerate(entries, start=1):
            parts = entry.filename.rstrip("/").split("/")
            for depth in range(1, len(parts) + 1):
                path = "/".join(parts[:depth])
                spellings.setdefault(path.casefold(), {}).setdefault(path, (position, entry.filename))
        variants = [paths for _, paths in sorted(spellings.items()) if len(paths) > 1]
        witnesses = [{"spelling": spelling, "memberIndex": position, "memberPath": member}
                     for paths in variants for spelling, (position, member) in paths.items()]
        rows.append({"wheel": wheel.name, "files": len(files),
                     "duplicateFileEntries": len(files) - len(set(files)),
                     "repeatedFoldedBasenames": sum(n > 1 for n in basenames.values()),
                     "caseVariants": [sorted(paths) for paths in variants],
                     "firstCaseWitnesses": witnesses})
    return rows


def compare_entry_positions(wheels):
    previous = {}
    previous_name = None
    reports = []
    for wheel in wheels:
        current = {}
        with ZipFile(wheel) as archive:
            for index, entry in enumerate(archive.infolist()):
                if entry.is_dir():
                    continue
                if entry.filename in current:
                    raise ValueError(f"ambiguous member in {wheel.name}: {entry.filename}")
                current[entry.filename] = (index, hashlib.sha256(archive.read(entry)).digest())
        if previous_name is not None:
            counts = {"movedChanged": 0, "movedUnchanged": 0, "stationaryChanged": 0, "stationaryUnchanged": 0}
            for name in previous.keys() & current.keys():
                old_index, old_digest = previous[name]
                index, digest = current[name]
                position = "moved" if index != old_index else "stationary"
                content = "Changed" if digest != old_digest else "Unchanged"
                counts[position + content] += 1
            reports.append({"before": previous_name, "after": wheel.name, **counts})
        previous, previous_name = current, wheel.name
    return reports


def find_members(wheels, basename, *, exact_path=None):
    reports = []
    for wheel in wheels:
        matches = []
        with ZipFile(wheel) as archive:
            for index, entry in enumerate(archive.infolist()):
                if entry.is_dir() or entry.filename.rsplit("/", 1)[-1] != basename:
                    continue
                if exact_path is not None and entry.filename != exact_path:
                    continue
                with archive.open(entry) as stream:
                    digest = hashlib.sha256()
                    for block in iter(lambda: stream.read(65536), b""):
                        digest.update(block)
                matches.append({"path": entry.filename, "entryIndex": index, "bytes": entry.file_size,
                                "sha256": digest.hexdigest()})
        reports.append({"wheel": wheel.name, "matches": matches})
    return reports


def member_history(wheels, path):
    runs = []
    basename = path.rsplit("/", 1)[-1]
    for report in find_members(wheels, basename, exact_path=path):
        version = report["wheel"].split("-")[1]
        digests = [entry["sha256"] for entry in report["matches"]]
        if not runs or runs[-1]["digests"] != digests:
            runs.append({"firstRelease": version, "lastRelease": version, "releases": 1, "digests": digests})
        else:
            runs[-1]["lastRelease"] = version
            runs[-1]["releases"] += 1
    return {"path": path, "runs": runs}


def compare_named_members(before, after, basename):
    inventories = find_members([before, after], basename)
    grouped = {}
    for side, inventory in zip(("before", "after"), inventories):
        for match in inventory["matches"]:
            path = match["path"]
            row = grouped.setdefault(path, {"path": path, "before": [], "after": []})
            row[side].append({k: v for k, v in match.items() if k != "path"})
    for row in grouped.values():
        old, new = row["before"], row["after"]
        if not old:
            status = "added"
        elif not new:
            status = "removed"
        elif len(old) != 1 or len(new) != 1:
            status = "ambiguous"
        elif old[0]["sha256"] == new[0]["sha256"]:
            status = "unchanged"
        else:
            status = "changed"
        row["status"] = status
    return {"before": before.name, "after": after.name, "basename": basename,
            "paths": [grouped[path] for path in sorted(grouped)]}


def compare_file_growth(wheels):
    """Rank signed member growth in both unpacked and compressed bytes."""
    def growth(before, after):
        deltas = {key: after.get(key, 0) - before.get(key, 0)
                  for key in before.keys() | after.keys()}
        peak = max(deltas.values())
        return sum(deltas.values()), peak, sorted(key for key, n in deltas.items() if n == peak)

    pairs = []
    previous = None
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            payload = sum(member.compress_size for member in archive.infolist())
            sizes, compressed = {}, {}
            for member in archive.infolist():
                if member.is_dir() or not member.filename.startswith("pip/"):
                    continue
                if member.filename in sizes:
                    raise ValueError(f"duplicate wheel member {member.filename}")
                sizes[member.filename] = member.file_size
                compressed[member.filename] = member.compress_size
        other_payload = payload - sum(compressed.values())
        structure = wheel.stat().st_size - payload
        if previous is not None:
            net, peak, leaders = growth(previous, sizes)
            compressed_net, compressed_peak, compressed_leaders = growth(previous_compressed, compressed)
            largest = max(sizes.values())
            pairs.append({"before": previous_wheel.name, "after": wheel.name,
                          "netBytes": net, "largestBytes": largest,
                          "largestPaths": sorted(key for key, n in sizes.items() if n == largest),
                          "maxGrowthBytes": peak, "maxGrowthPaths": leaders,
                          "compressedNetBytes": compressed_net, "compressedMaxGrowthBytes": compressed_peak,
                          "compressedMaxGrowthPaths": compressed_leaders,
                          "otherPayloadDeltaBytes": other_payload - previous_other,
                          "archiveStructureDeltaBytes": structure - previous_structure,
                          "wheelDownloadDeltaBytes": wheel.stat().st_size - previous_wheel.stat().st_size})
        previous, previous_compressed, previous_wheel = sizes, compressed, wheel
        previous_other, previous_structure = other_payload, structure
    return pairs


def compare_license_files(wheels):
    """Locate each declared License-File at its exact archive path in the pinned corpus."""
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            names = set(archive.namelist())
            metadata, = [name for name in names if name.endswith(".dist-info/METADATA")]
            directory = metadata.rsplit("/", 1)[0]
            headers = BytesParser().parsebytes(archive.read(metadata), headersonly=True)
            declared = headers.get_all("License-File", [])
            direct = [name for name in declared if f"{directory}/{name}" in names]
            nested = [name for name in declared if f"{directory}/licenses/{name}" in names]
            basename_counts = Counter(name.rsplit("/", 1)[-1] for name in declared)
            # Include the project license even in releases with no License-File header.
            declared_paths = {f"{directory}/{prefix}{name}" for prefix in ("", "licenses/") for name in declared}
            candidates = declared_paths | {f"{directory}/LICENSE.txt", f"{directory}/licenses/LICENSE.txt"}
            members = []
            project_notices = []
            by_basename = {}
            for entry in archive.infolist():
                if entry.filename not in candidates or entry.is_dir():
                    continue
                payload = archive.read(entry)
                digest = hashlib.sha256(payload).hexdigest()
                basename = entry.filename.rsplit("/", 1)[-1]
                if entry.filename in declared_paths:
                    by_basename.setdefault(basename, set()).add(digest)
                members.append({"path": entry.filename, "bytes": len(payload), "sha256": digest})
                if entry.filename in (f"{directory}/LICENSE.txt", f"{directory}/licenses/LICENSE.txt"):
                    first_line, _, remainder = payload.replace(b"\r\n", b"\n").partition(b"\n")
                    try:
                        first_line_text = first_line.decode("utf-8")
                    except UnicodeDecodeError:
                        first_line_text = None
                    project_notices.append({
                        "path": entry.filename, "sha256": digest, "firstLine": first_line_text,
                        "crlfCount": payload.count(b"\r\n"), "lfCount": payload.count(b"\n"),
                        "afterFirstLineLfSha256": hashlib.sha256(remainder).hexdigest(),
                    })
            rows.append({
                "members": members, "projectNotices": project_notices,
                "distinctDigestsByRepeatedBasename": {name: len(by_basename.get(name, ()))
                                                      for name, count in basename_counts.items() if count > 1},
                "emptyMembers": [entry["path"] for entry in members if entry["bytes"] == 0],
                "release": wheel.name.split("-")[1], "metadataVersion": headers["Metadata-Version"],
                "licenseExpression": headers.get("License-Expression"),
                "license": headers.get("License"),
                "licenseClassifiers": [value for value in headers.get_all("Classifier", [])
                                       if value.startswith("License ::")],
                "declarations": len(declared), "direct": direct, "underLicenses": nested,
                "missing": sorted(set(declared) - set(direct) - set(nested)),
                "repeatedBasenames": {name: count for name, count in basename_counts.items() if count > 1},
                "shipsTopLevelLicense": any(f"{directory}/{prefix}LICENSE.txt" in names
                                            for prefix in ("", "licenses/")),
            })
    return rows


def find_notice_copies(wheels):
    """Find other wheel members with the same payload as an inventoried notice."""
    rows = []
    for wheel, inventory in zip(wheels, compare_license_files(wheels), strict=True):
        members = inventory["members"]
        paths = {member["path"] for member in members}
        sizes = {member["bytes"] for member in members}
        originals = {}
        for member in members:
            originals.setdefault(member["sha256"], []).append(member["path"])
        copies = []
        with ZipFile(wheel) as archive:
            for entry in archive.infolist():
                if entry.is_dir() or entry.filename in paths or entry.file_size not in sizes:
                    continue
                digest = hashlib.sha256(archive.read(entry)).hexdigest()
                if digest in originals:
                    copies.append({"path": entry.filename, "sha256": digest, "matches": originals[digest]})
        rows.append({"release": inventory["release"], "inventoryCount": len(members), "copies": copies})
    return rows


def group_notice_reviews(wheels):
    """Group inventory members by exact content, retaining release and archive path."""
    groups = {}
    all_bytes = 0
    occurrences = 0
    for row in compare_license_files(wheels):
        for member in row["members"]:
            group = groups.setdefault(member["sha256"], {"bytes": member["bytes"], "members": []})
            group["members"].append({"release": row["release"], "path": member["path"]})
            all_bytes += member["bytes"]
            occurrences += 1
    return {"occurrences": occurrences, "distinctContents": len(groups), "allNoticeBytes": all_bytes,
            "distinctNoticeBytes": sum(group["bytes"] for group in groups.values()), "bySha256": groups}


def plan_notice_retention(wheels, width):
    """Plan distinct body fetches while keeping the last width release inventories' bodies."""
    cached = {}
    rows = []
    for index, inventory in enumerate(compare_license_files(wheels)):
        sizes = {member["sha256"]: member["bytes"] for member in inventory["members"]}
        fetch = sorted(sizes.keys() - cached.keys())
        cached = {key: entry for key, entry in cached.items() if index - entry[0] < width}
        if width and index + 1 < len(wheels):
            cached.update((key, (index, size)) for key, size in sizes.items())
        else:
            cached.clear()
        rows.append({"release": inventory["release"], "fetchDigests": fetch,
                     "fetchBytes": sum(sizes[key] for key in fetch),
                     "retainedBytes": sum(size for _, size in cached.values())})
    return {"retentionReleases": width, "fetches": sum(len(row["fetchDigests"]) for row in rows),
            "fetchBytes": sum(row["fetchBytes"] for row in rows),
            "peakRetainedBytes": max((row["retainedBytes"] for row in rows), default=0), "releases": rows}


def read_notice_body(wheel, digest):
    if not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
        raise ValueError("expected a 64-digit SHA-256 for the notice body")
    digest = digest.lower()
    inventory, = compare_license_files([wheel])
    paths = sorted(m["path"] for m in inventory["members"] if m["sha256"] == digest)
    if not paths:
        raise ValueError(f"No declared or project notice with SHA-256 {digest} in {wheel.name}")
    with ZipFile(wheel) as archive:
        return notice_reply(archive, wheel, digest, paths)


def notice_reply(archive, wheel, digest, paths):
    data = archive.read(paths[0])
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Notice bytes differ from requested digest")
    return {"wheel": wheel.name, "sha256": digest, "paths": paths, "text": data.decode("utf-8")}


def notice_chunk_body(notice, offset, limit, stop=None):
    text = notice["text"]
    if not 0 <= offset <= len(text):
        raise ValueError(f"notice offset must be between 0 and {len(text)} Unicode code points")

    def prefix(count):
        end = offset + count
        return compact_json_line({**notice, "start": offset, "end": end, "total": len(text),
                                  "text": text[offset:end]})

    if stop is None:
        stop = len(text)
    if not offset <= stop <= len(text) or (stop == offset and offset != len(text)):
        raise ValueError("notice end must follow the offset and stay within the notice (equal allowed at EOF)")
    return fit_prefix(prefix, stop - offset, limit)


def notice_texts(wheels):
    for wheel, inventory in zip(wheels, compare_license_files(wheels), strict=True):
        with ZipFile(wheel) as archive:
            for member in inventory["members"]:
                path = member["path"]
                yield inventory["release"], path, archive.read(path).decode("utf-8")


def find_notice_text(wheels, phrase):
    matches = []
    for release, path, text in notice_texts(wheels):
        for number, line in enumerate(text.replace("\r\n", "\n").split("\n"), start=1):
            if phrase in line:
                matches.append({"release": release, "path": path, "firstLine": number})
                break
    return matches


def find_wrapped_notice_text(wheels, phrase):
    """Find the first span with literal fragments separated by any whitespace."""
    pattern = re.compile(r"\s+".join(re.escape(fragment) for fragment in phrase.split()))
    matches = []
    for release, path, text in notice_texts(wheels):
        match = pattern.search(text)
        if match:
            start = 1 + text.count("\n", 0, match.start())
            matches.append({"release": release, "path": path, "firstLine": start,
                            "lastLine": start + match.group().count("\n")})
    return matches


def notice_wording_changes(wheels, phrase):
    """Separate inventory changes from wording changes at retained metadata-relative paths."""
    needle = " ".join(phrase.split())
    previous = None
    rows = []
    for wheel in wheels:
        release = wheel.name.split("-")[1]
        current = {}
        for _, path, text in notice_texts([wheel]):
            relative = path.split(".dist-info/", 1)[1].removeprefix("licenses/")
            if relative in current:
                raise ValueError(f"Ambiguous notice path in {release}: {relative}")
            current[relative] = needle in " ".join(text.split())
        row = {"release": release, "inventory": len(current), "matching": sum(current.values())}
        if previous is not None:
            retained = current.keys() & previous.keys()
            row.update(addedMatchingPaths=sorted(k for k in current.keys() - previous.keys() if current[k]),
                       removedMatchingPaths=sorted(k for k in previous.keys() - current.keys() if previous[k]),
                       gainedWording=sorted(k for k in retained if current[k] and not previous[k]),
                       lostWording=sorted(k for k in retained if previous[k] and not current[k]))
        rows.append(row)
        previous = current
    return rows


def notice_packet_sizes(wheels):
    """Tokenize complete flat and grouped notice packets, including every source location."""
    flat = []
    grouped = {}
    for release, path, text in notice_texts(wheels):
        flat.append([release, path, text])
        grouped.setdefault(text, []).append([release, path])
    shared = [[text, locations] for text, locations in grouped.items()]
    expanded = [(release, path, text) for text, locations in shared for release, path in locations]
    assert Counter(expanded) == Counter(map(tuple, flat))
    script = ("const enc=require('js-tiktoken').getEncoding('o200k_base');"
              "const packets=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
              "console.log(JSON.stringify(packets.map(text=>({"
              "tokens:enc.encode(text).length,"
              "rowTokens:JSON.parse(text).map(row=>enc.encode(JSON.stringify(row)).length)}))))")
    packets = [json.dumps(rows, ensure_ascii=False, separators=(",", ":")) for rows in (flat, shared)]
    tokens = json.loads(subprocess.check_output(["node", "-e", script],
                        input=json.dumps(packets).encode("utf-8")))
    return {name: {"rows": len(rows), "utf8Bytes": len(packet.encode("utf-8")), "tokens": count["tokens"],
                   "largestRowTokens": max(count["rowTokens"]),
                   "rowsOver8192Tokens": sum(n > 8192 for n in count["rowTokens"])}
            for name, rows, packet, count in zip(("flat", "grouped"), (flat, shared), packets, tokens,
                                                 strict=True)}


def compare_launcher_epochs(wheels):
    """Exercise each wheel's bundled Windows script generator at two UTC epochs."""
    if sys.platform != "win32":
        raise SystemExit("Windows is required to generate these launchers")
    probe = """
from hashlib import sha256
from io import BytesIO
import json, os
from pathlib import Path, PurePosixPath
from zipfile import ZipFile
from pip._vendor.distlib.scripts import ScriptMaker
out = Path("generated")
out.mkdir()
maker = ScriptMaker(None, str(out))
maker.variants = {""}
maker.clobber = True
samples = []
for epoch in (946684800, 978307200):
    os.environ["SOURCE_DATE_EPOCH"] = str(epoch)
    launcher, = maker.make("sample = pip:main")
    data = Path(launcher).read_bytes()
    with ZipFile(BytesIO(data)) as archive:
        entry, = archive.infolist()
        assert entry.filename == "__main__.py"
        samples.append((entry.date_time, sha256(archive.read(entry)).digest(),
                        sha256(data[:entry.header_offset]).digest()))
print(json.dumps({"timestamps": [s[0] for s in samples],
                  "scriptEqual": samples[0][1] == samples[1][1],
                  "prefixEqual": samples[0][2] == samples[1][2]}))
"""
    results = []
    for wheel in wheels:
        with TemporaryDirectory() as scratch:
            with ZipFile(wheel) as archive:
                archive.extractall(scratch)
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTHON")}
            output = subprocess.check_output([sys.executable, "-B", "-S", "-c", probe],
                                             cwd=scratch, env=env, text=True, timeout=60)
            results.append({"release": wheel.name.split("-")[1], **json.loads(output)})
    return {"python": sys.version.split()[0], "platform": sys.platform, "runs": results}


def compare_installed_record(wheels):
    """Install the pinned 26.1 wheel with its own installer into two empty prefixes."""
    wheel, = (w.resolve() for w in wheels if w.name.split("-")[1] == "26.1")
    results = []
    with ZipFile(wheel) as archive:
        original = {entry.filename for entry in archive.infolist() if not entry.is_dir()}
    for compile_bytecode in (True, False):
        with TemporaryDirectory() as scratch:
            prefix = Path(scratch) / "prefix"
            env = {**os.environ, "PYTHONPATH": str(wheel), "PIP_CONFIG_FILE": os.devnull}
            subprocess.run([sys.executable, "-B", "-S", "-m", "pip", "--isolated", "--disable-pip-version-check",
                            "install", "--ignore-installed", "--no-index", "--no-deps", "--prefix", str(prefix),
                            "--compile" if compile_bytecode else "--no-compile", str(wheel)],
                           cwd=scratch, env=env, check=True, capture_output=True, text=True, timeout=90)
            record, = prefix.rglob("*.dist-info/RECORD")
            site = record.parent.parent
            with record.open(encoding="utf8", newline="") as stream:
                rows = list(csv.reader(stream))
            names = {name for name, _, _ in rows}
            if len(names) != len(rows):
                raise ValueError("Repeated installed RECORD path")
            listed = {(site / name).resolve() for name in names}
            installed = {path.resolve() for path in prefix.rglob("*") if path.is_file()}
            if listed != installed or len(listed) != len(rows):
                raise ValueError("Installed files and RECORD paths disagree")
            unhashed = []
            for name, digest, size in rows:
                member = (site / name).resolve()
                member.relative_to(prefix.resolve())
                data = member.read_bytes()
                if not digest and not size:
                    unhashed.append(name)
                    continue
                expected = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
                if digest != "sha256=" + expected or size != str(len(data)):
                    raise ValueError(f"Installed RECORD mismatch: {name}")
            results.append({"compile": compile_bytecode, "archiveFiles": len(original), "installedRows": len(rows),
                            "missingArchivePaths": sorted(original - names),
                            "addedBytecode": sum(name.endswith(".pyc") for name in names - original),
                            "otherAddedPaths": sorted(name for name in names - original if not name.endswith(".pyc")),
                            "unhashedBytecode": sum(name.endswith(".pyc") for name in unhashed),
                            "otherUnhashedPaths": sorted(name for name in unhashed if not name.endswith(".pyc"))})
    return {"python": sys.version.split()[0], "platform": sys.platform, "runs": results}


def compare_startup(wheels, self_download=False):
    """Run the unpacked, digest-verified distribution with the invoking interpreter."""
    rows = []
    for wheel in wheels:
        version = wheel.name.split("-")[1]
        with TemporaryDirectory() as scratch:
            with ZipFile(wheel) as archive:
                archive.extractall(scratch)
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTHON")}
            env["PIP_CONFIG_FILE"] = os.devnull
            run = subprocess.run(
                [sys.executable, "-B", "-S", "-m", "pip", "--isolated", "--disable-pip-version-check", "--version"],
                cwd=scratch, env=env, text=True, capture_output=True, timeout=30,
            )
            if run.returncode:
                reason = next((line for line in reversed(run.stderr.splitlines()) if line.strip()), "")
                if not reason:
                    raise RuntimeError(f"pip {version} exited {run.returncode} without a diagnostic")
            else:
                expected = f"pip {version} from {Path(scratch) / 'pip'} (python {sys.version_info.major}.{sys.version_info.minor})"
                if run.stdout.strip() != expected:
                    raise ValueError(f"Unexpected startup origin: {run.stdout.strip()!r}")
                reason = None
            row = {"release": version, "exitCode": run.returncode, "diagnostic": reason}
            if self_download and run.returncode == 0:
                dest = Path(scratch) / "downloads"
                operation = subprocess.run(
                    [sys.executable, "-B", "-S", "-m", "pip", "--isolated", "--disable-pip-version-check",
                     "--no-cache-dir", "download", "--no-index", "--no-deps", "--only-binary=:all:",
                     "--find-links", str(wheel.resolve().parent), "--dest", str(dest), f"pip=={version}"],
                    cwd=scratch, env=env, text=True, capture_output=True, timeout=60,
                )
                files = list(dest.glob("*.whl"))
                if operation.returncode == 0:
                    if [f.name for f in files] != [wheel.name] or hashlib.sha256(files[0].read_bytes()).hexdigest() != PUBLISHED[wheel.name]:
                        raise ValueError(f"Incorrect self-download for {wheel.name}")
                diagnostic = next((line for line in reversed(operation.stderr.splitlines()) if line.strip()), None)
                row["download"] = {"exitCode": operation.returncode, "wheelsWritten": len(files),
                                   "diagnostic": diagnostic.replace(scratch, "<unpacked>") if operation.returncode and diagnostic else None}
            rows.append(row)
    return {"python": sys.version.split()[0], "platform": sys.platform, "runs": rows}


def compare_import_paths(wheels):
    """Find .py modules with a same-name regular package in the same archive."""
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            names = Counter(archive.namelist())
            collisions = []
            for init in sorted(name for name in names if name.endswith("/__init__.py")):
                module = init.removesuffix("/__init__.py") + ".py"
                if module not in names:
                    continue
                for member in (module, init):
                    if names[member] > 1:
                        raise ValueError(f"duplicate wheel member {member} in {wheel.name}")
                with TemporaryDirectory() as scratch:
                    module_path = Path(archive.extract(module, scratch))
                    archive.extract(init, scratch)
                    spec = PathFinder.find_spec(module_path.stem, [str(module_path.parent)])
                    if spec is None or spec.origin is None:
                        raise ValueError(f"No import origin for {module} in {wheel.name}")
                    selected = Path(spec.origin).relative_to(scratch).as_posix()
                wheel_path = wheel.resolve()
                member_path = Path(module)
                archive_spec = zipimporter(str(wheel_path / member_path.parent)).find_spec(member_path.stem)
                if archive_spec is None or archive_spec.origin is None:
                    raise ValueError(f"No archive import origin for {module} in {wheel.name}")
                archive_selected = Path(archive_spec.origin).relative_to(wheel_path).as_posix()
                classes = {member: [node.name for node in ast.parse(archive.read(member)).body
                                    if isinstance(node, ast.ClassDef)] for member in (module, init)}
                collisions.append({"module": module, "package": init, "selected": selected,
                                   "archiveSelected": archive_selected, "moduleBytes": archive.getinfo(module).file_size,
                                   "initBytes": archive.getinfo(init).file_size, "topLevelClasses": classes})
        parts = wheel.name.split("-")
        rows.append({"release": parts[1] if len(parts) >= 5 else None, "collisions": collisions})
    return rows


def compare_cache_command(wheels):
    """Compare top-level help with an offline read of an explicit scratch cache path."""
    rows = []
    env = {key: value for key, value in os.environ.items()
           if not key.upper().startswith(("PYTHON", "PIP_"))}
    env["PIP_CONFIG_FILE"] = os.devnull
    for wheel in wheels:
        with TemporaryDirectory() as scratch:
            with ZipFile(wheel) as archive:
                archive.extractall(scratch)
            cache = Path(scratch) / "fixture-cache"
            cache.mkdir()
            prefix = [sys.executable, "-B", "-S", "-m", "pip", "--isolated",
                      "--disable-pip-version-check", "--cache-dir", str(cache)]
            help_run = subprocess.run(prefix + ["--help"], cwd=scratch, env=env,
                                      text=True, capture_output=True, timeout=30)
            operation = subprocess.run(prefix + ["cache", "dir"], cwd=scratch, env=env,
                                       text=True, capture_output=True, timeout=30)
            if help_run.returncode == 0 and not re.search(r"^  install\s", help_run.stdout, re.M):
                raise ValueError(f"Unrecognized top-level help in {wheel.name}")
            rows.append({"release": wheel.name.split("-")[1], "helpExit": help_run.returncode,
                         "advertised": None if help_run.returncode else
                             bool(re.search(r"^  cache\s", help_run.stdout, re.M)),
                         "operationExit": operation.returncode,
                         "returnedRequestedPath": operation.returncode == 0
                             and Path(operation.stdout.strip()) == cache,
                         "diagnostic": (operation.stderr.strip().splitlines() or [None])[-1]
                             if operation.returncode else None})
    return {"python": sys.version.split()[0], "platform": sys.platform, "runs": rows}


def compare_inspect_dependencies(wheels):
    """Compare inventory and dependency validation on the same offline environment."""
    rows = []
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("PIP_", "PYTHON"))}
    env["PIP_CONFIG_FILE"] = os.devnull
    prefix = [sys.executable, "-B", "-S", "-m", "pip", "--isolated", "--disable-pip-version-check"]
    for wheel in wheels:
        release = wheel.name.split("-")[1]
        with ZipFile(wheel) as archive, TemporaryDirectory() as scratch:
            if "inspect" not in pip_command_registry(archive):
                rows.append({"release": release, "declared": False})
                continue
            archive.extractall(scratch)
            root = Path(scratch)
            site = root / "fixture-site"
            site.mkdir()
            env["PYTHONPATH"] = str(site)
            parent = site / "sample_parent-1.dist-info"
            parent.mkdir()
            (parent / "METADATA").write_text("Metadata-Version: 2.1\nName: sample-parent\n"
                                             "Version: 1\nRequires-Dist: sample-child>=2\n")
            results = []
            for version in (None, "1", "2"):
                if version:
                    child = site / f"sample_child-{version}.dist-info"
                    child.mkdir()
                    (child / "METADATA").write_text(f"Metadata-Version: 2.1\nName: sample-child\nVersion: {version}\n")
                inspect = subprocess.run(prefix + ["inspect", "--path", str(site)], cwd=scratch, env=env,
                                         text=True, capture_output=True, timeout=30)
                check = subprocess.run(prefix + ["check"], cwd=scratch, env=env,
                                       text=True, capture_output=True, timeout=30)
                result = {"fixtureChild": version, "inspectExit": inspect.returncode, "checkExit": check.returncode,
                          "checkMessage": ((check.stdout + check.stderr).strip().splitlines() or [None])[-1]}
                if inspect.returncode == 0:
                    metadata = {row["metadata"]["name"]: row["metadata"] for row in json.loads(inspect.stdout)["installed"]}
                    result.update(requiresDist=metadata["sample-parent"]["requires_dist"],
                                  observedChild=metadata.get("sample-child", {}).get("version"))
                else:
                    result["inspectDiagnostic"] = (inspect.stderr.strip().splitlines() or [None])[-1]
                results.append(result)
                if version:
                    (child / "METADATA").unlink()
                    child.rmdir()
            rows.append({"release": release, "declared": True, "cases": results})
    return {"python": sys.version.split()[0], "platform": sys.platform, "runs": rows}


def compare_subcommand_help(wheels, command):
    rows = []
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("PYTHON", "PIP_"))}
    env.update(PIP_CONFIG_FILE=os.devnull, COLUMNS="240")
    for wheel in wheels:
        with TemporaryDirectory() as scratch:
            with ZipFile(wheel) as archive:
                declared = command in pip_command_registry(archive)
                archive.extractall(scratch)
            prefix = [sys.executable, "-B", "-S", "-m", "pip", "--isolated", "--disable-pip-version-check"]
            row = {"release": wheel.name.split("-")[1], "declared": declared}
            for label, args in (("topHelp", ["--help"]), ("commandHelp", [command, "--help"])):
                run = subprocess.run(prefix + args, cwd=scratch, env=env, capture_output=True,
                                     text=True, timeout=30)
                row[label + "Exit"] = run.returncode
                if label == "topHelp":
                    row["listed"] = None if run.returncode else bool(
                        re.search(rf"^  {re.escape(command)}\s", run.stdout, re.MULTILINE))
                else:
                    usage = run.stdout.partition("Usage:")[2].lstrip().split("\n\n", 1)[0]
                    row["commandUsageShown"] = run.returncode == 0 and bool(
                        re.search(rf"\bpip {re.escape(command)}(?:\s|$)", usage))
                if run.returncode:
                    lines = run.stderr.strip().splitlines()
                    row[label + "Diagnostic"] = lines[-1].replace(scratch, "<wheel>") if lines else None
            rows.append(row)
    return {"python": sys.version.split()[0], "platform": sys.platform, "command": command, "runs": rows}


def compare_command_options(wheels):
    """Read the option declarations in install and download help from each wheel."""
    options = ("--dry-run", "--report", "--no-deps")
    rows = []
    for wheel in wheels:
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTHON")}
        env["PIP_CONFIG_FILE"] = os.devnull
        with TemporaryDirectory() as scratch:
            with ZipFile(wheel) as archive:
                archive.extractall(scratch)
            for command in ("install", "download"):
                run = subprocess.run(
                    [sys.executable, "-B", "-S", "-m", "pip", "--isolated", command, "--help"],
                    cwd=scratch, env=env, capture_output=True, text=True, timeout=30,
                )
                if run.returncode:
                    rows.append({"release": wheel.name.split("-")[1], "command": command,
                                 "advertised": None, "diagnostic": (run.stderr.strip().splitlines() or [f"exit {run.returncode}"])[-1].replace(scratch, "<wheel>")})
                    continue
                declared = set()
                for line in run.stdout.splitlines():
                    if line.lstrip().startswith("-"):
                        declaration = re.split(r"\s{2,}", line.strip(), maxsplit=1)[0]
                        declared.update(re.findall(r"--[\w-]+", declaration))
                if "--help" not in declared:
                    raise ValueError(f"Unrecognized help format in {wheel.name} {command}")
                rows.append({"release": wheel.name.split("-")[1], "command": command,
                             "advertised": [option for option in options if option in declared]})
    return rows


def compare_python_classifiers(wheels):
    """Compare exact classifiers and Requires-Python for each pinned wheel independently."""
    resolver, = [wheel for wheel in wheels if wheel.name.split("-")[1] == "26.2"]
    sys.path.insert(0, str(resolver.resolve()))
    try:
        from pip._vendor.packaging.specifiers import SpecifierSet
    finally:
        sys.path.pop(0)
    targets = ["2.7", *(f"3.{minor}" for minor in range(4, 17))]
    rows = []
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            metadata, = [name for name in archive.namelist() if name.endswith(".dist-info/METADATA")]
            headers = BytesParser().parsebytes(archive.read(metadata), headersonly=True)
        constraint = SpecifierSet(headers["Requires-Python"])
        classifiers = set(headers.get_all("Classifier", []))
        counts = Counter()
        differences = []
        for target in targets:
            declared = f"Programming Language :: Python :: {target}" in classifiers
            allowed = constraint.contains(target + ".0")
            if declared == allowed:
                counts["both" if allowed else "neither"] += 1
            else:
                counts["constraintOnly" if allowed else "classifierOnly"] += 1
                differences.append({"target": target + ".0", "classifier": declared, "allowed": allowed})
        rows.append({"release": headers["Version"], "requiresPython": str(headers["Requires-Python"]),
                     "targetsCompared": len(targets), "counts": dict(counts), "differences": differences})
    return rows


def compare_python_targets(wheels):
    """Compare explicit minor-version classifiers with an offline resolver selection."""
    releases = {}
    python_tags = {}
    for wheel in wheels:
        with ZipFile(wheel) as archive:
            metadata, = [name for name in archive.namelist() if name.endswith(".dist-info/METADATA")]
            headers = BytesParser().parsebytes(archive.read(metadata), headersonly=True)
            version = headers["Version"]
            releases[version] = headers
            # These pinned pure-Python wheels use only major-version interpreter tags.
            interpreter, abi, platform = wheel.stem.rsplit("-", 3)[1:]
            tags = interpreter.split(".")
            if (abi, platform) != ("none", "any") or set(tags) - {"py2", "py3"}:
                raise ValueError(f"Unexpected tags for the filename comparison: {wheel.name}")
            internal = BytesParser().parsebytes(archive.read(metadata.removesuffix("METADATA") + "WHEEL"))
            if set(internal.get_all("Tag", [])) != {f"{tag}-none-any" for tag in tags}:
                raise ValueError(f"Filename and WHEEL tags disagree: {wheel.name}")
            python_tags[version] = tags
    resolver, = [wheel for wheel in wheels if wheel.name.split("-")[1] == "26.2"]
    env = {**os.environ, "PYTHONPATH": str(resolver.resolve()), "PIP_CONFIG_FILE": os.devnull}
    cases = [("pip", target) for target in ["2.7", *(f"3.{minor}" for minor in range(4, 17))]]
    cases.append(("pip==20.0", "3.15"))
    # Test both exact pins across each observed within-major interpreter-floor change.
    for major, target in [(24, "3.7"), (25, "3.8"), (26, "3.9")]:
        cases.extend([(f"pip=={major}.0", target), (f"pip=={major}.1", target)])

    rows = []
    for requirement, target in cases:
        classifier = f"Programming Language :: Python :: {target}"
        advertised = [version for version, headers in releases.items()
                      if requirement in ("pip", f"pip=={version}") and classifier in headers.get_all("Classifier", [])]
        major_tag = "py" + target.split(".")[0]
        tagged = [version for version, tags in python_tags.items()
                  if requirement in ("pip", f"pip=={version}") and major_tag in tags]
        with TemporaryDirectory() as scratch:
            run = subprocess.run(
                [sys.executable, "-S", "-m", "pip", "--isolated", "--disable-pip-version-check", "download",
                 "--no-index", "--no-deps", "--only-binary=:all:", "--find-links", str(resolver.resolve().parent),
                 "--python-version", target, "--dest", scratch, requirement],
                cwd=scratch, env=env, capture_output=True, text=True, timeout=60,
            )
            downloads = list(Path(scratch).glob("*.whl"))
            selected = None
            if run.returncode:
                wrong_python = ("Packages require a different Python" in run.stderr
                                or "Package 'pip' requires a different Python:" in run.stderr)
                if downloads or not wrong_python:
                    raise RuntimeError(f"Unexpected resolver failure for {requirement} on {target}: {run.stderr}")
            else:
                fetched, = downloads
                if hashlib.sha256(fetched.read_bytes()).hexdigest() != PUBLISHED[fetched.name]:
                    raise ValueError(f"Unexpected download: {fetched.name}")
                selected = fetched.name.split("-")[1]
            requested_version = requirement.removeprefix("pip==") if requirement.startswith("pip==") else None
            requested_wheel = None
            if requested_version is not None:
                filename, = [wheel.name for wheel in wheels if wheel.name.split("-")[1] == requested_version]
                requested_wheel = {"filename": filename, "requiresPython": releases[requested_version]["Requires-Python"]}
            rows.append({"targetPython": target, "requirement": requirement, "requestedWheel": requested_wheel,
                         "latestWithClassifier": advertised[-1] if advertised else None,
                         "latestWithFilenameTag": tagged[-1] if tagged else None,
                         "resolverSelection": selected,
                         "requiresPython": releases[selected]["Requires-Python"] if selected else None})
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", metavar="PATH", type=Path, help="wheel corpus directory, or one local .whl for supported single-wheel comparisons")
    parser.add_argument("--published", action="store_true", help="verify the exact published wheel set offline")
    parser.add_argument("--download", action="store_true", help="fetch missing published wheels and verify the corpus")
    comparisons = parser.add_mutually_exclusive_group()
    for flag, replay, help_text in [
        ("--compare-verification-workload", compare_verification_workload, "estimate payload bytes from ZIP metadata for one local .whl or the pinned corpus"),
        ("--compare-sizes", compare_sizes, "attribute wheel download growth by member group"),
        ("--compare-import-paths", compare_import_paths, "find module files paired with a same-name package"),
        ("--compare-cache-command", compare_cache_command, "compare the advertised cache command with a real offline cache dir invocation"),
        ("--compare-command-options", compare_command_options, "compare install and download help across releases"),
        ("--compare-self-download", lambda wheels: compare_startup(wheels, self_download=True),
         "check startup, then use that pip to download its own exact wheel offline"),
        ("--compare-launcher-epochs", compare_launcher_epochs, "check Windows launcher timestamps across the pinned wheels"),
        ("--compare-installed-record", compare_installed_record, "compare installed RECORD with and without bytecode compilation"),
        ("--compare-startup", compare_startup, "exercise pip --version on the current interpreter"),
        ("--compare-python-classifiers", compare_python_classifiers, "compare explicit minor classifiers and interpreter constraints per wheel"),
        ("--compare-python-targets", compare_python_targets, "compare Python classifiers with pip 26.2 resolver choices"),
        ("--compare-function-defaults", compare_function_defaults, "find changed defaults under stable internal function parameter layouts"),
        ("--compare-syntax", compare_syntax, "compare syntax trees for changed shared Python paths"),
        ("--compare-import-fallbacks", compare_import_fallbacks, "count alternate absolute imports that bind the same local name"),
        ("--compare-subprocess-imports", compare_module_imports, "compare literal and syntax-based subprocess import searches"),
        ("--compare-type-ignore-search", compare_type_ignore_search, "replay literal directive matches and quote each disagreement"),
        ("--excerpt-packet-tokens", lambda wheels: compare_excerpt_coverage(wheels, count_tokens=True),
         "measure line replacement packets with js-tiktoken o200k_base"),
        ("--compare-excerpt-coverage", compare_excerpt_coverage, "measure edits hidden by head and tail or first changed-line excerpts"),
        ("--compare-newlines", compare_newlines, "count changed Python paths differing only in CRLF encoding or final LF"),
        ("--compare-line-turnover", compare_line_turnover, "compare file-size rankings with line occurrence turnover"),
        ("--compare-cochanges", compare_cochanges, "evaluate historical file co-changes on later release pairs"),
        ("--compare-review-cache", compare_review_cache, "replay bounded LRU caches for content-only review results"),
        ("--compare-review-reuse", compare_review_reuse, "count reusable byte-identical Python payloads"),
        ("--compare-timestamps", compare_timestamps, "compare ZIP timestamps with verified Python payload changes"),
        ("--compare-vendor-notice-mirrors", compare_vendor_notice_mirrors, "compare pip metadata notice copies with exact vendored paths"),
        ("--compare-record-order", compare_record_order, "compare ZIP and RECORD path order and multiplicity"),
        ("--compare-records", compare_records, "compare Python payloads across the pinned releases"),
        ("--compare-reports", compare_reports, "exercise installation reports offline (use Python 3.11)"),
        ("--compare-pe-subsystems", lambda wheels: compare_pe_machines(wheels, include_subsystem=True),
         "identify bundled Windows executables by architecture and subsystem"),
        ("--compare-inspect-dependencies", compare_inspect_dependencies, "compare inventory and dependency checks on missing, too-old and compatible fixture packages"),
        ("--compare-pip-main", compare_pip_main, "compare pip console aliases, target module bytes and the main function syntax tree"),
        ("--compare-pe-machines", compare_pe_machines, "read the COFF machine type of each bundled .exe"),
        ("--compare-executable-members", compare_executable_members, "compare ZIP execute bits with declared console scripts"),
        ("--compare-launchers", compare_launchers, "compare declared and installed command names with pip 24.1"),
        ("--compare-certificate-subjects", compare_certificate_subjects, "find shared subjects across bundled CA certificates"),
        ("--compare-certificates", compare_certificates, "compare bundled certificate fingerprints between releases"),
        ("--compare-typing-markers", compare_typing_markers, "list typing markers by package path and count stub files"),
        ("--compare-project-urls", compare_project_urls, "show legacy homepage and ordered project URL headers"),
        ("--compare-metadata-paths", compare_metadata_paths, "compare paths and bytes relative to versioned metadata directories"),
        ("--recurring-same-size-paths", recurring_same_size_paths, "summarize exact paths with equal-size payload changes across release pairs"),
        ("--compare-compressed-size-changes", compare_compressed_size_changes, "count content changes hidden by equal compressed sizes across adjacent releases"),
        ("--compare-path-case-changes", compare_path_case_changes, "compare file spellings across adjacent pinned releases"),
        ("--compare-path-case", compare_path_case, "find case-folded path variants including directory prefixes"),
        ("--compare-duplicate-content", compare_duplicate_content, "measure repeated nonempty wheel payloads"),
        ("--compare-directories", compare_directories, "count explicit and implicit wheel directories"),
        ("--compare-entry-positions", compare_entry_positions, "compare archive position and content on shared file paths"),
        ("--compare-file-growth", compare_file_growth, "compare largest pip/ files with the largest unpacked byte increases"),
        ("--notice-packet-tokens", notice_packet_sizes, "measure complete notice packets with js-tiktoken o200k_base"),
        ("--find-notice-copies", find_notice_copies, "locate other shipped files identical to inventoried notices"),
        ("--group-notice-reviews", group_notice_reviews, "group declared and project notices by digest for content review"),
        ("--compare-license-files", compare_license_files, "locate declared license files inside each wheel"),
        ("--compare-type-guards", compare_type_guards, "count direct imports under literal TYPE_CHECKING guards"),
    ]:
        comparisons.add_argument(flag, action="store_const", const=replay, dest="compare", help=help_text)
    comparisons.add_argument("--python-requirements", nargs="+", metavar="VERSION",
                             help="emit one compact [wheel, Requires-Python] JSON line per requested pinned release")
    comparisons.add_argument("--python-declarations", nargs="+", metavar="VERSION",
                             help="quote wheel tags and the Python requirement from each requested pinned release")
    comparisons.add_argument("--compare-permissions", type=Path, metavar="AFTER_WHEEL",
                             help="compare stored Unix permissions and console scripts in two local wheels")
    comparisons.add_argument("--compare-member", nargs=2, metavar=("AFTER_WHEEL", "BASENAME"),
                             help="compare exact paths for a filename in two local wheel archives")
    comparisons.add_argument("--read-notice", nargs=2, metavar=("VERSION", "SHA256"),
                             help="read one UTF-8 notice body and all matching declared or project paths in a pinned wheel")
    comparisons.add_argument("--notice-wording-changes", metavar="PHRASE",
                             help="explain changes in matching notice counts across adjacent releases")
    comparisons.add_argument("--find-wrapped-notice-text", metavar="PHRASE",
                             help="allow variable whitespace in a notice phrase and report its first line span")
    comparisons.add_argument("--find-notice-text", metavar="PHRASE",
                             help="find a case-sensitive literal on one line of a declared or project notice")
    comparisons.add_argument("--member-history", metavar="PATH",
                             help="group consecutive pinned releases with the same exact member contents")
    comparisons.add_argument("--find-member", metavar="BASENAME",
                             help="list each exact basename match with its archive entry index and content digest")
    comparisons.add_argument("--member-path-budget", type=int, metavar="UNITS",
                             help="count file paths exceeding the supplied relative UTF-16 path budget")
    comparisons.add_argument("--compare-subcommand-help", metavar="COMMAND",
                             help="compare a static pip command declaration, its top-level listing and command-specific help")
    comparisons.add_argument("--move-candidates", choices=("python", "all"),
                             help="group removed and added pip/ paths with identical bytes at adjacent releases")
    comparisons.add_argument("--absolute-import-inventory", action="store_true",
                             help="emit absolute import module names for every Python member of one wheel")
    comparisons.add_argument("--locate-module-imports", metavar="NAME",
                             help="list direct absolute import lines and unparsed Python members in one local wheel")
    comparisons.add_argument("--compare-module-imports", metavar="NAME", help="compare two literal searches with direct imports of an exact module")
    comparisons.add_argument("--scoped-coverage-lines", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="include named class and function AST spans containing each marked line")
    comparisons.add_argument("--compare-noqa-locations", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="compare suppression text, occurrence counts and citation lines")
    comparisons.add_argument("--file-noqa-lines", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="quote standalone Flake8 and Ruff file-wide noqa comments in two pinned wheels")
    comparisons.add_argument("--noqa-lines", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="quote comments beginning with a noqa marker in one Python member of two pinned wheels")
    comparisons.add_argument("--coverage-lines", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="quote comment lines matching pragma: no cover in one Python member of two pinned wheels")
    comparisons.add_argument("--doctest-examples", nargs=3, metavar=("VERSION", "MEMBER", "OWNER"),
                             help="parse an owner's ordered examples, expected outputs and inline flags without running them")
    comparisons.add_argument("--match-source-line", nargs=3, metavar=("VERSION", "MEMBER", "TEXT"),
                             help="list one-based lines matching the entire decoded line, including indentation")
    parser.add_argument("--previous-line", help="require this exact immediately preceding physical line")
    next_context = parser.add_mutually_exclusive_group()
    next_context.add_argument("--at-file-end", action="store_true", help="require the last physical line of the member")
    next_context.add_argument("--following-line", help="require this exact immediately following physical line")
    comparisons.add_argument("--python-source-line", nargs=3, metavar=("VERSION", "MEMBER", "LINE"),
                             help="quote a whole Python source line by its one-based physical line number")
    comparisons.add_argument("--python-source-span", nargs=4, metavar=("VERSION", "MEMBER", "START", "END"),
                             help="quote a Python source span using AST LINE:BYTE_COLUMN positions (end exclusive); use eol for the end of the starting line")
    comparisons.add_argument("--main-guard-lines", nargs=2, metavar=("VERSION", "MEMBER"),
                             help="quote module-level __name__ equality guards through the end of their true branch")
    comparisons.add_argument("--docstring-lines", nargs=3, metavar=("VERSION", "MEMBER", "OWNER"),
                             help="show every docstring source range for an exact dotted owner or <module>")
    comparisons.add_argument("--type-ignore-lines", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="quote type-ignore directive lines in one Python member of two pinned wheels")
    comparisons.add_argument("--python-copies", nargs=3, metavar=("BEFORE", "AFTER", "MEMBER"),
                             help="list all Python paths in two pinned wheels matching the later member's payload")
    comparisons.add_argument("--apply-python-path-delta", nargs=2, metavar=("BASE", "UPDATE_JSON"),
                             help="check both inventory hashes and print the reconstructed Python paths")
    comparisons.add_argument("--python-path-delta", nargs=2, metavar=("BEFORE", "AFTER"),
                             help="emit a compact filename update with base and target inventory hashes")
    comparisons.add_argument("--decode-changed-python-bitmap", nargs=3, metavar=("BEFORE", "AFTER", "PACKET"),
                             help="decode a release-bound packet using PATH as the JSON shared path list")
    comparisons.add_argument("--changed-python-bitmap", nargs=2, metavar=("BEFORE", "AFTER"),
                             help="emit a release-pinned bitmap of retained Python members with changed bytes")
    comparisons.add_argument("--changed-python", nargs=2, metavar=("BEFORE", "AFTER"),
                             help="list changed, added and removed Python paths in two pinned pip wheels")
    parser.add_argument("--release", metavar="VERSION",
                        help="limit --group-notice-reviews or --member-path-budget to one pinned wheel")
    parser.add_argument("--compact-examples", action="store_true",
                        help="emit parsed examples as compact UTF-8 JSON with shared defaults and one final LF")
    parser.add_argument("--digest-only", action="store_true",
                        help="with --absolute-import-inventory, print only its SHA-256 and one LF")
    parser.add_argument("--expect-member-sha256", metavar="HEX",
                        help="verify the exact member bytes before locating import citations")
    parser.add_argument("--expect-inventory-sha256", metavar="HEX",
                        help="verify the target path-list or absolute-import inventory against its independent SHA-256")
    parser.add_argument("--from-symbol", metavar="NAME",
                        help="with --locate-module-imports, cite an exact from-import name before aliasing")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--import-directory", metavar="DIR",
                           help="with --absolute-import-inventory, scan Python members recursively under DIR")
    selection.add_argument("--import-member", metavar="PATH",
                        help="scan one exact Python member path for import citations or an absolute-import inventory")
    parser.add_argument("--import-scope", metavar="OWNER",
                        help="with --from-symbol, match the dotted class/function scope or '<module>'")
    parser.add_argument("--require-one-citation", action="store_true",
                        help="exit 3 unless the selected import scan is complete and finds one cited line (one alias occurrence with --from-symbol)")
    parser.add_argument("--max-reply-bytes", type=int, metavar="N",
                        help="for a source line, source span or --read-notice, cap compact UTF-8 JSON including its final LF")
    parser.add_argument("--retention-releases", type=int, metavar="N",
                        help="with --group-notice-reviews, plan raw body fetches retaining N releases")
    parser.add_argument("--notice-reply-sizes", action="store_true",
                        help="with --group-notice-reviews --release, include each full compact reply size in bytes (null with replySizeError for non-UTF-8 text)")
    parser.add_argument("--notice-end", type=int, metavar="N",
                        help="with --notice-offset, stop at or before exclusive Unicode code point N")
    parser.add_argument("--notice-offset", type=int, metavar="N",
                        help="with --read-notice and --max-reply-bytes, fit a chunk from zero-based Unicode code point N")
    parser.add_argument("--fit-span", action="store_true",
                        help="with a capped single-line span, return the longest fitting prefix; resume at its end")
    parser.add_argument("--after-member", metavar="PATH",
                        help="compare noqa locations against this Python member in the later wheel")
    args = parser.parse_args()
    if args.after_member is not None and (not args.compare_noqa_locations or not args.after_member.endswith(".py")):
        parser.error("--after-member requires --compare-noqa-locations and a .py path")
    if args.retention_releases is not None and (args.compare is not group_notice_reviews or
                                               args.release is not None or args.retention_releases < 0):
        parser.error("--retention-releases requires --group-notice-reviews, the complete corpus and N >= 0")
    if args.notice_reply_sizes and (args.compare is not group_notice_reviews or args.release is None):
        parser.error("--notice-reply-sizes requires --group-notice-reviews and --release")
    if args.notice_end is not None and args.notice_offset is None:
        parser.error("--notice-end requires --notice-offset")
    if args.notice_offset is not None and (not args.read_notice or args.max_reply_bytes is None):
        parser.error("--notice-offset requires --read-notice and --max-reply-bytes")
    if args.fit_span and (args.max_reply_bytes is None or not args.python_source_span):
        parser.error("--fit-span needs --python-source-span and --max-reply-bytes")
    if args.max_reply_bytes is not None:
        if args.max_reply_bytes < 0 or not (args.python_source_line or args.python_source_span or args.read_notice):
            parser.error("--max-reply-bytes needs a nonnegative limit and a source line, source span or notice read")
    if (args.previous_line is not None or args.following_line is not None) and not args.match_source_line:
        parser.error("--previous-line and --following-line require --match-source-line")
    if args.at_file_end and not args.match_source_line:
        parser.error("--at-file-end requires --match-source-line")
    if args.import_scope is not None:
        if args.from_symbol is None:
            parser.error("--import-scope requires --from-symbol")
        if args.import_scope != "<module>" and not all(part.isidentifier() for part in args.import_scope.split(".")):
            parser.error("--import-scope expects a dotted class/function name or <module>")
    if args.require_one_citation and args.locate_module_imports is None:
        parser.error("--require-one-citation requires --locate-module-imports")
    if args.import_directory is not None:
        if not args.absolute_import_inventory:
            parser.error("--import-directory requires --absolute-import-inventory")
        if any(part in ("", ".", "..") for part in args.import_directory.removesuffix("/").split("/")):
            parser.error("--import-directory expects a relative wheel directory")
    if args.import_member is not None and args.locate_module_imports is None and not args.absolute_import_inventory:
        parser.error("--import-member requires --locate-module-imports or --absolute-import-inventory")
    if args.from_symbol is not None:
        if args.locate_module_imports is None:
            parser.error("--from-symbol requires --locate-module-imports")
        if not args.from_symbol.isidentifier() and args.from_symbol != "*":
            parser.error("--from-symbol expects one identifier or a literal *")

    if args.digest_only and not args.absolute_import_inventory:
        parser.error("--digest-only requires --absolute-import-inventory")
    if args.expect_member_sha256 is not None:
        if args.locate_module_imports is None or args.import_member is None:
            parser.error("--expect-member-sha256 requires --locate-module-imports and --import-member")
        if not re.fullmatch(r"[0-9A-Fa-f]{64}", args.expect_member_sha256):
            parser.error("--expect-member-sha256 expects 64 hexadecimal digits")
    if args.expect_inventory_sha256 is not None:
        if not (args.apply_python_path_delta or args.absolute_import_inventory):
            parser.error("--expect-inventory-sha256 requires --apply-python-path-delta or --absolute-import-inventory")
        if not re.fullmatch(r"[0-9A-Fa-f]{64}", args.expect_inventory_sha256):
            parser.error("expected a 64-digit hexadecimal inventory SHA-256")
    if args.compact_examples and not args.doctest_examples:
        parser.error("--compact-examples requires --doctest-examples")
    if args.release is not None and args.member_path_budget is None and args.compare is not group_notice_reviews:
        parser.error("--release requires --member-path-budget or --group-notice-reviews")
    if args.member_path_budget is not None:
        if args.member_path_budget < 0:
            parser.error("relative path budget must be nonnegative")
        from functools import partial
        args.compare = partial(compare_member_paths, budget=args.member_path_budget)
    if args.find_wrapped_notice_text is not None or args.notice_wording_changes is not None:
        compare = notice_wording_changes if args.notice_wording_changes is not None else find_wrapped_notice_text
        phrase = args.notice_wording_changes if args.notice_wording_changes is not None else args.find_wrapped_notice_text
        if not phrase.split():
            parser.error("expected notice wording containing at least one non-whitespace character")
        from functools import partial
        args.compare = partial(compare, phrase=phrase)
    if args.find_notice_text is not None:
        phrase = args.find_notice_text
        if not phrase or "\n" in phrase:
            parser.error("expected one nonempty line of notice text")
        from functools import partial
        args.compare = partial(find_notice_text, phrase=phrase)
    if args.compare_subcommand_help is not None:
        command = args.compare_subcommand_help
        if not re.fullmatch(r"[a-z][a-z0-9-]*", command):
            parser.error("--compare-subcommand-help expects a lowercase command name")
        from functools import partial
        args.compare = partial(compare_subcommand_help, command=command)
    if args.move_candidates is not None:
        from functools import partial
        args.compare = partial(compare_move_candidates, scope=args.move_candidates)
    if args.absolute_import_inventory:
        if args.download or args.published or args.directory.suffix.lower() != ".whl":
            parser.error("--absolute-import-inventory takes one local wheel")
        try:
            inventory = absolute_import_inventory(args.directory, args.import_member, args.import_directory)
        except (OSError, BadZipFile, ValueError, SyntaxError) as error:
            parser.error(str(error))
        body = compact_json_line(inventory)
        if args.digest_only or args.expect_inventory_sha256 is not None:
            actual = hashlib.sha256(body).hexdigest()
            if args.expect_inventory_sha256 is not None and actual != args.expect_inventory_sha256.lower():
                parser.error(f"Absolute-import inventory SHA-256 mismatch: expected {args.expect_inventory_sha256}, got {actual}")
            if args.digest_only:
                body = (actual + "\n").encode("ascii")
        sys.stdout.buffer.write(body)
        raise SystemExit
    if args.compare_module_imports is not None or args.locate_module_imports is not None:
        module = args.compare_module_imports if args.locate_module_imports is None else args.locate_module_imports
        if not all(part.isidentifier() for part in module.split(".")):
            parser.error("expected a dotted module name with nonempty identifiers")
        if args.compare_module_imports is not None and not module.isascii():
            parser.error("expected an ASCII module name")
        from functools import partial
        if args.locate_module_imports is not None:
            if args.download or args.published or args.directory.suffix.lower() != ".whl":
                parser.error("--locate-module-imports takes one local wheel")
            try:
                result = locate_module_imports(args.directory, module, args.from_symbol, args.import_member, args.import_scope,
                                               args.expect_member_sha256)
            except (OSError, BadZipFile, ValueError) as error:
                parser.error(str(error))
            print(json.dumps(result, indent=2))
            if args.require_one_citation:
                field = "citations" if args.from_symbol is not None else "lines"
                count = sum(len(match[field]) for match in result["matches"])
                if result["unparsed"] or count != 1:
                    raise SystemExit(3)
            raise SystemExit
        args.compare = partial(compare_module_imports, module=module)
    if args.compare_member is not None or args.find_member is not None:
        basename = args.compare_member[1] if args.compare_member else args.find_member
        if not basename or "/" in basename or "\\" in basename:
            parser.error("member lookup requires a filename without directory components")
    if args.decode_changed_python_bitmap:
        if args.published or args.download:
            parser.error("--decode-changed-python-bitmap takes a local path list and packet")
        try:
            result = decode_changed_python_bitmap(args.directory, *args.decode_changed_python_bitmap)
        except (ValueError, OSError) as error:
            parser.error(str(error))
        sys.stdout.buffer.write(compact_json_line(result))
        raise SystemExit
    if args.compare_permissions:
        if args.published or args.download:
            parser.error("--compare-permissions takes two local wheels")
        try:
            result = compare_executable_members([args.directory, args.compare_permissions])
        except (OSError, BadZipFile, ValueError, ConfigError) as error:
            parser.error(str(error))
        print(json.dumps(result, indent=2))
        raise SystemExit
    if args.compare_member:
        if args.published or args.download:
            parser.error("--compare-member takes two local wheels")
        try:
            result = compare_named_members(args.directory, Path(args.compare_member[0]), basename)
        except (OSError, BadZipFile) as error:
            parser.error(str(error))
        print(json.dumps(result, indent=2))
        raise SystemExit
    if args.member_history is not None:
        if not args.member_history or args.member_history.endswith("/"):
            parser.error("--member-history requires a file path inside a wheel")
        from functools import partial
        args.compare = partial(member_history, path=args.member_history)
    if args.find_member is not None:
        from functools import partial
        args.compare = partial(find_members, basename=args.find_member)
    if (args.compare in (compare_import_paths, compare_path_case, compare_record_order, compare_verification_workload, compare_vendor_notice_mirrors) or args.find_member is not None) and args.directory.suffix.lower() == ".whl" and not args.directory.is_dir():
        if args.published or args.download:
            parser.error("--published and --download require the complete corpus directory")
        try:
            result = args.compare([args.directory])
        except (OSError, BadZipFile, ValueError, SyntaxError, csv.Error) as error:
            parser.error(str(error))
        print(json.dumps(result, indent=2))
        raise SystemExit
    if args.download:
        download_missing(args.directory)
    wheels = sorted(args.directory.glob("pip-*.whl"))
    if args.published or args.download or (args.compare and args.release is None):
        names = {wheel.name for wheel in wheels}
        if names != PUBLISHED.keys():
            parser.error(f"published corpus mismatch: missing={sorted(PUBLISHED.keys() - names)}, extra={sorted(names - PUBLISHED.keys())}")
        for wheel in wheels:
            if hashlib.sha256(wheel.read_bytes()).hexdigest() != PUBLISHED[wheel.name]:
                parser.error(f"published digest mismatch: {wheel.name}")
    if not wheels:
        parser.error("no pip wheels in directory")
    if args.release is not None:
        try:
            wheel = pinned_wheel(args.directory, args.release)
        except ValueError as error:
            parser.error(str(error))
        if args.compare is group_notice_reviews:
            result = group_notice_reviews([wheel])
            if args.notice_reply_sizes:
                with ZipFile(wheel) as archive:
                    for digest, group in result["bySha256"].items():
                        paths = sorted(member["path"] for member in group["members"])
                        try:
                            reply = notice_reply(archive, wheel, digest, paths)
                        except UnicodeDecodeError:
                            group.update(replyBytes=None, replySizeError="Notice text is not valid UTF-8")
                        else:
                            group["replyBytes"] = len(compact_json_line(reply))
        else:
            result = compare_member_paths([wheel], args.member_path_budget, include_paths=True)
    elif args.read_notice:
        version, digest = args.read_notice
        try:
            result = read_notice_body(pinned_wheel(args.directory, version), digest)
        except (ValueError, OSError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.match_source_line:
        try:
            result = matching_source_lines(args.directory, *args.match_source_line,
                                           previous=args.previous_line, following=args.following_line,
                                           at_file_end=args.at_file_end)
        except (ValueError, OSError, SyntaxError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.python_source_line:
        try:
            result = python_source_line(args.directory, *args.python_source_line)
        except (ValueError, OSError, SyntaxError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.python_source_span:
        try:
            result = python_source_span(args.directory, *args.python_source_span)
        except (ValueError, OSError, SyntaxError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.main_guard_lines:
        try:
            result = main_guard_lines(args.directory, *args.main_guard_lines)
        except (ValueError, OSError, SyntaxError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.docstring_lines or args.doctest_examples:
        try:
            result = docstring_lines(args.directory, *(args.docstring_lines or args.doctest_examples),
                                     examples=args.doctest_examples is not None)
        except (ValueError, OSError, SyntaxError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.python_declarations or args.python_requirements:
        try:
            versions = args.python_declarations or args.python_requirements
            result = [python_declarations(args.directory, version) for version in versions]
        except (ValueError, OSError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.compare_noqa_locations:
        before, after, member = args.compare_noqa_locations
        if not member.endswith(".py"):
            parser.error("expected a .py archive member")
        try:
            result = compare_noqa_locations(args.directory, before, after, member, after_member=args.after_member)
        except (ValueError, SyntaxError, TokenError) as error:
            parser.error(str(error))
    elif (args.type_ignore_lines or args.coverage_lines or args.scoped_coverage_lines or
          args.noqa_lines or args.file_noqa_lines):
        before, after, member = (args.type_ignore_lines or args.coverage_lines or
                                 args.scoped_coverage_lines or args.noqa_lines or args.file_noqa_lines)
        extract = type_ignore_directives
        if args.file_noqa_lines:
            extract = file_noqa_directives
        elif args.noqa_lines:
            extract = noqa_directives
        elif args.coverage_lines:
            extract = coverage_directives
        elif args.scoped_coverage_lines:
            extract = scoped_coverage_directives
        if not member.endswith(".py"):
            parser.error("expected a .py archive member")
        try:
            result = {"path": member, "releases": [directive_rows(args.directory, v, member, extract) for v in (before, after)]}
        except (ValueError, SyntaxError, TokenError) as error:
            parser.error(str(error))
    elif args.python_copies:
        try:
            result = python_copies(args.directory, *args.python_copies)
        except ValueError as error:
            parser.error(str(error))
    elif args.python_path_delta or args.apply_python_path_delta:
        try:
            if args.apply_python_path_delta:
                result = apply_python_path_delta(args.directory, *args.apply_python_path_delta,
                                                 expected_target=args.expect_inventory_sha256)
            else:
                result = python_path_delta(args.directory, *args.python_path_delta)
        except (ValueError, OSError, BadZipFile) as error:
            parser.error(str(error))
    elif args.changed_python or args.changed_python_bitmap:
        try:
            result = changed_python_paths(args.directory, args.changed_python or args.changed_python_bitmap,
                                          bitmap=args.changed_python_bitmap is not None)
        except (ValueError, OSError, BadZipFile, KeyError) as error:
            parser.error(str(error))
    elif args.retention_releases is not None:
        result = plan_notice_retention([args.directory / name for name in PUBLISHED], args.retention_releases)
    elif args.compare:
        result = args.compare([args.directory / name for name in PUBLISHED])
    else:
        result = [inspect_wheel(wheel) for wheel in wheels]
    if args.python_requirements:
        for declaration in result:
            header, = [row["text"] for row in declaration["rows"] if row["member"].endswith("/METADATA")]
            requirement = header.split(":", 1)[1].strip()
            sys.stdout.buffer.write(compact_json_line([declaration["wheel"], requirement]))
    elif args.python_path_delta or args.apply_python_path_delta or args.changed_python_bitmap:
        sys.stdout.buffer.write(compact_json_line(result))
    elif args.max_reply_bytes is not None:
        try:
            if args.notice_offset is not None:
                body = notice_chunk_body(result, args.notice_offset, args.max_reply_bytes, args.notice_end)
            elif args.fit_span:
                body = fitted_span_body(result, args.max_reply_bytes)
            else:
                body = compact_json_line(result)
        except ValueError as error:
            parser.error(str(error))
        if len(body) > args.max_reply_bytes:
            kind = "Notice" if args.read_notice else "Source"
            parser.exit(1, f"{kind} reply requires {len(body)} bytes (limit {args.max_reply_bytes})\n")
        sys.stdout.buffer.write(body)
    elif args.compact_examples:
        sys.stdout.buffer.write(compact_doctest_packet(result))
    else:
        print(json.dumps(result, indent=2))

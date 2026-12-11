"""Relocate a source line between matching code objects compiled by CPython 3.12."""
import argparse
import dis
import json
from pathlib import Path
import sys
from types import CodeType


def find_code(path, qualname, first_line=None):
    root = compile(path.read_bytes(), str(path), "exec", dont_inherit=True, optimize=0)
    pending = [root]
    matches = []
    while pending:
        code = pending.pop()
        if code.co_qualname == qualname and (first_line is None or code.co_firstlineno == first_line):
            matches.append(code)
        pending.extend(item for item in code.co_consts if isinstance(item, CodeType))
    if len(matches) != 1:
        where = "" if first_line is None else f" starting on line {first_line}"
        raise ValueError(f"{path}: expected one code object named {qualname!r}{where}, found {len(matches)}")
    return matches[0]


def relocate(before, after, line, offset):
    if before.co_code != after.co_code:
        raise ValueError("Instruction bytes differ between the selected code objects")
    target = {i.offset: i.positions.lineno for i in dis.get_instructions(after, show_caches=True)}
    candidates = {target[i.offset] for i in dis.get_instructions(before, show_caches=True)
                  if i.positions.lineno == line and (offset is None or i.offset == offset)}
    if not candidates:
        raise ValueError("No instruction matches the supplied old line and offset selection")
    lines = sorted(n for n in candidates if n is not None)
    return {"candidateLines": lines, "missingTargetLine": None in candidates,
            "unique": len(lines) == 1 and None not in candidates}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("qualname", help="exact qualified name, e.g. Class.method or <module>")
    parser.add_argument("line", type=int, help="one-based old source line")
    parser.add_argument("--offset", type=int, help="old instruction byte offset, including cache slots")
    parser.add_argument("--old-first-line", type=int, help="select the old frame by co_firstlineno")
    parser.add_argument("--new-first-line", type=int, help="select the new frame by co_firstlineno")
    args = parser.parse_args()
    if sys.implementation.name != "cpython" or sys.version_info[:2] != (3, 12):
        parser.error("requires CPython 3.12")
    if args.line < 1 or (args.offset is not None and args.offset < 0):
        parser.error("line must be positive and offset nonnegative")
    if any(n is not None and n < 1 for n in (args.old_first_line, args.new_first_line)):
        parser.error("frame definition lines must be positive")
    try:
        before = find_code(args.before, args.qualname, args.old_first_line)
        after = find_code(args.after, args.qualname, args.new_first_line)
        result = relocate(before, after, args.line, args.offset)
    except (OSError, SyntaxError, ValueError, RecursionError, OverflowError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()

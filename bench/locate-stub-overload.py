"""Reopen an overload citation by comparing its parsed parameters and return type."""
import argparse
import ast
import json
from pathlib import Path


def overloads(path, name):
    tree = ast.parse(path.read_bytes(), filename=str(path))
    parts = name.split(".")
    bodies = [tree.body]
    for part in parts[:-1]:
        bodies = [node.body for body in bodies for node in body
                  if isinstance(node, ast.ClassDef) and node.name == part]
    result = []
    for body in bodies:
        for node in body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == parts[-1]:
                if any(isinstance(d, ast.Name) and d.id == "overload" for d in node.decorator_list):
                    result.append((ast.dump(node.args), ast.dump(node.returns) if node.returns else None,
                                   node.lineno))
    return result


def locate(before, after, name, ordinal):
    if not all(part.isidentifier() for part in name.split(".")):
        raise ValueError("Expected a dot-separated function or class method name")
    old = overloads(before, name)
    if not 1 <= ordinal <= len(old):
        raise ValueError(f"Earlier stub has {len(old)} overloads for {name}, requested {ordinal}")
    params, returns, line = old[ordinal - 1]
    matches = [{"ordinal": i, "line": row[2]}
               for i, row in enumerate(overloads(after, name), 1)
               if row[:2] == (params, returns)]
    return {"name": name, "before": {"ordinal": ordinal, "line": line}, "matches": matches}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("name", help="function name or dot-separated class method")
    parser.add_argument("ordinal", type=int, help="one-based overload number in the earlier stub")
    args = parser.parse_args()
    try:
        result = locate(args.before, args.after, args.name, args.ordinal)
    except (OSError, ValueError, SyntaxError) as error:
        parser.error(str(error))
    print(json.dumps(result))
    return 0 if len(result["matches"]) == 1 else 3


if __name__ == "__main__":
    raise SystemExit(main())

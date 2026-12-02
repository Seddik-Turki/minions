"""Inventory literal np.reshape calls in the pinned wheel, including direct pytest contexts."""
import ast
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def assertion_context(call, parents):
    node = call
    while node in parents:
        child, node = node, parents[node]
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            break
        if isinstance(node, ast.With) and child in node.body:
            for item in node.items:
                expr = item.context_expr
                if isinstance(expr, ast.Call) and ast.unparse(expr.func) in {"pytest.raises", "pytest.warns"}:
                    return {"line": expr.lineno, "assertion": ast.unparse(expr)}
    return None


def survey(wheel):
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != "0d30c543f02e84e92c4b1f415b7c6b5326cbe45ee7882b6b77db7195fb971e3a":
        raise ValueError("expected the NumPy 2.1.3 Windows CPython 3.12 x86-64 wheel")
    calls = []
    paths = set()
    scanned = 0
    with ZipFile(wheel) as archive:
        for name in sorted(archive.namelist()):
            if not name.endswith(".py"):
                continue
            scanned += 1
            tree = ast.parse(archive.read(name), filename=name)
            parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
            for call in ast.walk(tree):
                if not isinstance(call, ast.Call) or ast.unparse(call.func) != "np.reshape":
                    continue
                paths.add(name)
                calls.append({"path": name, "line": call.lineno, "call": ast.unparse(call),
                              "context": assertion_context(call, parents)})
    counts = Counter(row["context"]["assertion"].split("(")[0] if row["context"] else "other" for row in calls)
    return {"python_files_scanned": scanned, "files_with_calls": len(paths), "call_count": len(calls),
            "context_counts": counts, "calls": sorted(calls, key=lambda row: (row["path"], row["line"]))}


if __name__ == "__main__":
    print(json.dumps(survey(Path(sys.argv[1])), indent=2))

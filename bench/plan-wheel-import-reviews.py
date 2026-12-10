"""Plan reviews of relative-import target digests across two wheel snapshots."""
import argparse
import ast
from collections import defaultdict, deque
from hashlib import sha256
from importlib.util import resolve_name
import json
from zipfile import BadZipFile, ZipFile


def snapshot(wheel, package, parsed):
    inventory, reverse = {}, defaultdict(set)
    with ZipFile(wheel) as archive:
        for member in archive.infolist():
            path = member.filename
            if not path.startswith(package + "/") or not path.endswith(".py"):
                continue
            if path in inventory:
                raise ValueError(f"Repeated Python member: {path}")
            data = archive.read(member)
            digest = sha256(data).digest()
            if digest not in parsed:
                try:
                    tree = ast.parse(data, filename=path)
                except (ValueError, SyntaxError) as error:
                    raise ValueError(f"Cannot parse {path}: {error}") from error
                parsed[digest] = {"." * n.level + (n.module or "") for n in ast.walk(tree)
                                  if isinstance(n, ast.ImportFrom) and n.level}
            inventory[path] = digest
    for path, digest in inventory.items():
        owner = ".".join(path.split("/")[:-1])
        for spec in parsed[digest]:
            try:
                base = resolve_name(spec, owner).replace(".", "/")
            except ImportError as error:
                raise ValueError(f"Cannot resolve {spec!r} in {path}") from error
            for target in (base + ".py", base + "/__init__.py"):
                if target in inventory and target != path:
                    reverse[target].add(path)
    return inventory, reverse


def callers(reverse, changes, transitive):
    seen = set(changes)
    pending = deque(changes)
    while pending:
        for caller in reverse.get(pending.popleft(), ()):
            if caller not in seen:
                seen.add(caller)
                if transitive:
                    pending.append(caller)
    return seen - changes


def plan(before, after, package, transitive=False):
    if not package.isidentifier():
        raise ValueError("Expected a top-level Python package name")
    parsed = {}
    old, previous = snapshot(before, package, parsed)
    new, current = snapshot(after, package, parsed)
    if not (new or old):
        raise ValueError(f"No Python members found for {package!r} in either wheel")
    changed = {p for p in old.keys() | new.keys() if old.get(p) != new.get(p)}
    affected = callers(previous, changed, transitive) | callers(current, changed, transitive)
    return {"addedOrModified": sorted(changed & new.keys()), "removed": sorted(old.keys() - new.keys()),
            "affectedImporters": sorted(affected)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before")
    parser.add_argument("after")
    parser.add_argument("--package", required=True)
    parser.add_argument("--transitive", action="store_true")
    args = parser.parse_args()
    try:
        print(json.dumps(plan(args.before, args.after, args.package, args.transitive), separators=(",", ":")))
    except (OSError, BadZipFile, ValueError) as error:
        parser.exit(1, f"{error}\n")

"""Compare minimum positional call shapes in two published click.core modules."""
import argparse
import ast
import hashlib
import inspect
from pathlib import Path
from zipfile import ZipFile

DIGESTS = (
    "ae74fb96c20a0277a1d615f1e4d73c8414f5a98db8b799a7931d1582f3390c28",
    "6b303f0b2aa85f1cb4e5303078fadcbcd4e476f114fab9b5007005711839325c",
)
P = inspect.Parameter


def signatures(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Expected pinned Click wheel")
    with ZipFile(path) as archive:
        module = ast.parse(archive.read("click/core.py"))
    result = {}
    for cls in module.body:
        if not isinstance(cls, ast.ClassDef) or cls.name.startswith("_"):
            continue
        for fn in cls.body:
            if not isinstance(fn, ast.FunctionDef) or fn.name.startswith("_") or fn.decorator_list:
                continue
            args = fn.args
            positional = args.posonlyargs + args.args
            required = len(positional) - len(args.defaults)
            params = [P(a.arg, P.POSITIONAL_ONLY if i < len(args.posonlyargs) else P.POSITIONAL_OR_KEYWORD,
                        default=P.empty if i < required else None) for i, a in enumerate(positional)]
            if args.vararg:
                params.append(P(args.vararg.arg, P.VAR_POSITIONAL))
            params.extend(P(a.arg, P.KEYWORD_ONLY, default=P.empty if d is None else None)
                          for a, d in zip(args.kwonlyargs, args.kw_defaults))
            if args.kwarg:
                params.append(P(args.kwarg.arg, P.VAR_KEYWORD))
            result[f"{cls.name}.{fn.name}"] = inspect.Signature(params), fn.lineno
    return result


def compare(old, new):
    shared = sorted(old.keys() & new.keys())
    print("Shared undecorated public-name method definitions:", len(shared))
    for name in shared:
        old_sig, old_line = old[name]
        new_sig, new_line = new[name]
        positional, keywords = [], {}
        for p in old_sig.parameters.values():
            if p.default is P.empty and p.kind in (P.POSITIONAL_ONLY, P.POSITIONAL_OR_KEYWORD):
                positional.append(None)
            elif p.default is P.empty and p.kind is P.KEYWORD_ONLY:
                keywords[p.name] = None
        old_sig.bind(*positional, **keywords)
        try:
            new_sig.bind(*positional, **keywords)
        except TypeError as error:
            print(f"{name} old:{old_line} new:{new_line} {error}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    args = parser.parse_args()
    compare(signatures(args.old, DIGESTS[0]), signatures(args.new, DIGESTS[1]))

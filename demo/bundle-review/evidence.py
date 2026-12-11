"""Extract evidence for one exact module name from Webpack JSON stats."""
import argparse
import json
from pathlib import Path
from urllib.request import urlopen

REVISION = "a90b30c6dedae8343acaed2b0f7857c95ec89bd1"
ROOT = f"https://raw.githubusercontent.com/webpack/webpack-bundle-analyzer/{REVISION}"
MODULE = "./node_modules/lodash/lodash.js"


def objects(value):
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise ValueError("expected an array of stats objects")
    return value


def descendants(items, fields):
    for item in objects(items):
        yield item
        for field in fields:
            if field in item:
                yield from descendants(item[field], fields)


def compilations(stats, path="root"):
    yield stats, path
    for index, child in enumerate(objects(stats.get("children", []))):
        yield from compilations(child, f"{path}.children[{index}]")


def chunk_ids(value):
    if value is None:
        return []
    if not isinstance(value, list) or any(type(item) not in (str, int) for item in value):
        raise ValueError("expected an array of chunk IDs")
    return value


def matching_modules(compilation, target):
    def matches(module):
        return module.get("name") == target and module.get("type", "module") == "module"

    found = False
    for module in descendants(compilation.get("modules", []), ("modules", "children")):
        if matches(module):
            found = True
            yield module, {}
    if found:
        return

    # Some stats presets list modules only inside chunks. Keep each occurrence scoped
    # to its listing; unrelated chunk IDs in another compilation may be identical.
    for chunk in objects(compilation.get("chunks", [])):
        for module in descendants(chunk.get("modules", []), ("modules", "children")):
            if matches(module):
                yield module, {"listedInChunk": chunk.get("id")}


def evidence(stats, source, target, local):
    if not isinstance(stats, dict):
        raise ValueError("expected a Webpack stats object")
    records = [{"source": source}]
    for name, entry in stats.get("entrypoints", {}).items():
        assets = [item if isinstance(item, str) else item["name"] for item in entry["assets"]]
        records.append({"rootEntrypoint": name, "assets": assets})
    for compilation, path in compilations(stats):
        compilation_scope = {"compilation": compilation.get("name") or "(root)"}
        if local:
            compilation_scope["compilationPath"] = path
        for module, listing in matching_modules(compilation, target):
            scope = {**compilation_scope, **listing}
            chunks = chunk_ids(module.get("chunks"))
            records.append({**scope, "module": target, "moduleStatBytes": module.get("size"), "chunks": chunks})
            joined = False
            if chunks:
                ids = set(chunks)
                for asset in descendants(compilation.get("assets", []), ("children",)):
                    if asset.get("type", "asset") == "asset" and asset.get("name") and ids.intersection(chunk_ids(asset.get("chunks"))):
                        records.append({**scope, "asset": asset["name"], "assetBytes": asset.get("size")})
                        joined = True
            if not joined:
                records.append({**scope, "status": "no asset established by explicit chunk IDs"})
            reasons = list(descendants([] if module.get("reasons") is None else module["reasons"], ("children",)))
            if module.get("reasons") is None or module.get("filteredReasons") or any(r.get("filteredChildren") for r in reasons):
                records.append({**scope, "status": "import reasons missing or filtered"})
            for reason in reasons:
                importer = reason.get("moduleName")
                if importer and importer != target and reason.get("active") is not False:
                    records.append({**scope, "importer": importer, "location": reason.get("loc"),
                                    "reason": reason.get("type"), "active": reason.get("active")})
    if not any("module" in row for row in records):
        raise ValueError("module name not found in listed module records; check the exact name and stats options")
    return records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("case", nargs="?", choices=("with-worker-loader", "with-multiple-entrypoints"))
    group.add_argument("--stats", type=Path, help="use a local stats JSON file")
    parser.add_argument("--module", help="exact Webpack module name for local stats")
    args = parser.parse_args()
    if bool(args.stats) != bool(args.module) or args.module == "":
        parser.error("--stats and a nonempty --module must be used together")
    try:
        if args.stats:
            source = args.stats.name
            with args.stats.open(encoding="utf-8-sig") as stream:
                stats = json.load(stream)
        else:
            source = f"{ROOT}/test/stats/{args.case}/stats.json"
            with urlopen(source, timeout=30) as stream:
                stats = json.load(stream)
        rows = evidence(stats, source, args.module or MODULE, bool(args.stats))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as error:
        parser.exit(1, f"Could not extract Webpack evidence: {error}\n")
    for row in rows:
        print(json.dumps(row, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()

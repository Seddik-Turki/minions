"""Extract Lodash import evidence from one pinned Webpack Bundle Analyzer fixture."""
import argparse
import json
from urllib.request import urlopen

REVISION = "a90b30c6dedae8343acaed2b0f7857c95ec89bd1"
ROOT = f"https://raw.githubusercontent.com/webpack/webpack-bundle-analyzer/{REVISION}"
MODULE = "./node_modules/lodash/lodash.js"


def compilations(stats):
    yield stats
    for child in stats.get("children", []):
        yield from compilations(child)


def evidence(case):
    url = f"{ROOT}/test/stats/{case}/stats.json"
    with urlopen(url, timeout=30) as response:
        stats = json.load(response)
    records = [{"source": url}]
    for name, entry in stats["entrypoints"].items():
        assets = [item if isinstance(item, str) else item["name"] for item in entry["assets"]]
        records.append({"rootEntrypoint": name, "assets": assets})
    for compilation in compilations(stats):
        for module in compilation["modules"]:
            if module["name"] != MODULE:
                continue
            scope = compilation.get("name") or "(root)"
            chunks = module["chunks"]
            records.append({"compilation": scope, "module": MODULE, "moduleStatBytes": module["size"], "chunks": chunks})
            for asset in compilation["assets"]:
                if set(chunks).intersection(asset["chunks"]):
                    records.append({"compilation": scope, "asset": asset["name"], "assetBytes": asset["size"]})
            for reason in module["reasons"]:
                importer = reason.get("moduleName")
                if importer and importer != MODULE and reason.get("active") is not False:
                    records.append({"compilation": scope, "importer": importer, "location": reason.get("loc"),
                                    "reason": reason["type"], "active": reason.get("active")})
    if not any("module" in row for row in records):
        raise ValueError("Pinned fixture has no matching module")
    return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=("with-worker-loader", "with-multiple-entrypoints"))
    for row in evidence(parser.parse_args().case):
        print(json.dumps(row, ensure_ascii=False, separators=(",", ":")))

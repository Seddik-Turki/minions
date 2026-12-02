"""Compare join keys for Natural Earth v5.1.2 administrative features across selected scales."""
import argparse
from collections import Counter
import hashlib
import json
import urllib.request

REV = "f1890d9f152c896d250a77557a5751a93d494776"
DIGESTS = {
    "110m": "6866c877d39cba9c357620878839b336d569f8c662d3cfab4cb1dbe2d39c977f",
    "10m": "239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255",
    "50m": "3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb",
}


def records(scale):
    url = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{REV}/geojson/ne_{scale}_admin_0_countries.geojson"
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != DIGESTS[scale]:
        raise ValueError(f"Unexpected {scale} file digest")
    rows = [f["properties"] for f in json.loads(data)["features"]]
    keys = Counter(r["ADM0_A3"] for r in rows)
    if any(n != 1 or not k or k == "-99" for k, n in keys.items()):
        raise ValueError(f"Expected distinct administrative codes in {scale}")
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scales", nargs=2, choices=DIGESTS, default=["110m", "50m"])
    args = parser.parse_args()
    left, right = (records(scale) for scale in args.scales)
    pairs = [(a, b) for a in left for b in right if a["ISO_A3"] == b["ISO_A3"]]
    intended = {(a["ADM0_A3"], b["ADM0_A3"]) for a in left for b in right if a["ADM0_A3"] == b["ADM0_A3"]}
    observed = {(a["ADM0_A3"], b["ADM0_A3"]) for a, b in pairs}
    print(json.dumps({
        "leftRows": len(left), "rightRows": len(right),
        "isoPairs": len(pairs), "sharedAdministrativeCodes": len(intended),
        "crossCodePairs": len(observed - intended), "missedCodePairs": len(intended - observed),
        "leftOnlyCodes": sorted({r["ADM0_A3"] for r in left} - {r["ADM0_A3"] for r in right}),
        "rightOnlyCodes": sorted({r["ADM0_A3"] for r in right} - {r["ADM0_A3"] for r in left}),
        "sentinelRows": {s: [r["ADM0_A3"] for r in rows if r["ISO_A3"] == "-99"]
                         for s, rows in zip(args.scales, (left, right))},
    }, indent=2))

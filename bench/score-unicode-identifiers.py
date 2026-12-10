"""Compare identifier pairs and count single-scalar rewrites in the local Unicode database."""
import json
from pathlib import Path
from unicodedata import normalize, unidata_version

receipt = json.loads((Path(__file__).parent / "receipts/unicode-identifiers.json").read_text(encoding="utf-8"))
expected = {}
for key, pair in receipt["pairs"].items():
    left, right = ("".join(map(chr, points)) for points in pair)
    if normalize("NFC", left) == normalize("NFC", right):
        expected[key] = "NFC"
    elif normalize("NFKC", left) == normalize("NFKC", right):
        expected[key] = "NFKC_ONLY"
    else:
        expected[key] = "DISTINCT"

decoder = json.JSONDecoder()
answer = decoder.raw_decode(receipt["answer"][receipt["answer"].index("{"):])[0]
ordered = [answer[str(i)] for i in range(1, len(expected) + 1)]
print("Expected:", json.dumps(expected))
print("Correct by supplied ID:", sum(answer.get(k) == v for k, v in expected.items()))
print("Correct after positional alignment:", sum(a == b for a, b in zip(ordered, expected.values())))

nfc = nfkc = total = 0
for code in range(0x110000):
    if 0xD800 <= code <= 0xDFFF:
        continue
    char = chr(code)
    total += 1
    nfc += char != normalize("NFC", char)
    nfkc += char != normalize("NFKC", char)
print(f"Unicode {unidata_version}: {total} scalars, {nfc} changed by NFC, {nfkc} changed by NFKC")

trial = receipt["idTrial"]
assert len(trial["rows"]) == len(expected)
for row, label in zip(trial["rows"], expected.values(), strict=True):
    assert row["nfcEqual"] == (label == "NFC")
    assert row["nfkcEqual"] == (label in ("NFC", "NFKC_ONLY"))
selected = [r["recordId"] for r in trial["rows"] if r["nfkcEqual"] and not r["nfcEqual"]]
assert len(set(r["recordId"] for r in trial["rows"])) == len(expected)
for run in trial["runs"]:
    reply = run["answer"].strip()
    try:
        decoded = json.loads(reply)
        bare_json = True
    except json.JSONDecodeError:
        lines = reply.splitlines()
        assert lines[0] == "```json" and lines[-1] == "```"
        decoded = json.loads("\n".join(lines[1:-1]))
        bare_json = False
    assert decoded == selected
    print(f"{run['format']}: {len(decoded)} exact ordered IDs; bare JSON: {bare_json}")

"""Compare Python lowercase and default full folding over Unicode 15.0 scalars."""
import hashlib
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

if unicodedata.unidata_version != "15.0.0":
    sys.exit("Use Python with Unicode 15.0.0 (for example Python 3.12)")
raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "cdd49e55eae3bbf1f0a3f6580c974a0263cb86a6a08daa10fbf705b4808a56f7":
    sys.exit("Unicode reference digest mismatch")
source = raw.decode("utf-8")
if source.splitlines()[0] != "# CaseFolding-15.0.0.txt":
    sys.exit("Expected CaseFolding-15.0.0.txt")
mapping = {}
for line in source.splitlines():
    fields = line.partition("#")[0].strip().split(";")
    if len(fields) >= 3 and fields[1].strip() in {"C", "F"}:
        mapping[chr(int(fields[0], 16))] = "".join(chr(int(x, 16)) for x in fields[2].split())

# Only nonidentity sources and their one-scalar targets can share a folded key.
groups = defaultdict(set)
checked = changed = expanded = 0
for code in range(0x110000):
    if 0xD800 <= code <= 0xDFFF:
        continue
    char = chr(code)
    folded = char.casefold()
    assert folded == mapping.get(char, char), hex(code)
    checked += 1
    changed += folded != char.lower()
    expanded += len(folded) > 1
    if folded != char:
        groups[folded].add(char.lower())
        if len(folded) == 1 and folded.casefold() == folded:
            groups[folded].add(folded.lower())
print("Scalars checked:", checked, "different from lower:", changed, "expanded folds:", expanded)
print("Folded keys merging distinct lowercase keys among single scalars:", sum(len(keys) > 1 for keys in groups.values()))
for a, b in [("Ma\u00dfe", "MASSE"), ("\u03c2", "\u03c3"), ("\u0130", "i"), ("\u00e9", "e\u0301")]:
    print(ascii(a), ascii(b), "lower equal:", a.lower() == b.lower(), "fold equal:", a.casefold() == b.casefold())

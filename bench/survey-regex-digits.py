"""Compare one-character numeric ID filters on every Unicode scalar in Python and Node."""
import json
import re
import subprocess
import unicodedata

NODE_SCAN = r"""
const shorthand = [];
const decimal = [];
for (let cp = 0; cp <= 0x10ffff; cp++) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const char = String.fromCodePoint(cp);
  if (/^\d$/u.test(char)) shorthand.push(cp);
  if (/^\p{Decimal_Number}$/u.test(char)) decimal.push(cp);
}
console.log(JSON.stringify({shorthand, decimal, unicode: process.versions.unicode, node: process.version}));
"""


def compare(left, right):
    return {"both": len(left & right), "pythonOnly": len(left - right), "nodeOnly": len(right - left)}


def integer_guards():
    counts = {name: {"acceptedAndParsed": 0, "acceptedButFailed": 0, "rejectedButParsed": 0}
              for name in ("isdecimal", "isdigit", "isnumeric")}
    for cp in range(0x110000):
        if 0xd800 <= cp <= 0xdfff:
            continue
        char = chr(cp)
        try:
            int(char, 10)
            parsed = True
        except ValueError:
            parsed = False
        for name, accepted in (("isdecimal", char.isdecimal()), ("isdigit", char.isdigit()),
                               ("isnumeric", char.isnumeric())):
            if accepted:
                counts[name]["acceptedAndParsed" if parsed else "acceptedButFailed"] += 1
            elif parsed:
                counts[name]["rejectedButParsed"] += 1
    return counts


def main():
    node = json.loads(subprocess.check_output(["node", "-e", NODE_SCAN]))
    pattern = re.compile(r"\d")
    python_digits = {cp for cp in range(0x110000)
                     if not 0xd800 <= cp <= 0xdfff and pattern.fullmatch(chr(cp))}
    shorthand = set(node["shorthand"])
    decimal = set(node["decimal"])
    print(json.dumps({
        "unicodeScalars": 0x110000 - 0x800,
        "pythonIntegerGuards": integer_guards(),
        "pythonUnicode": unicodedata.unidata_version,
        "node": node["node"], "nodeUnicode": node["unicode"],
        "shorthandComparison": compare(python_digits, shorthand),
        "decimalPropertyComparison": compare(python_digits, decimal),
        "firstNodeOnlyDecimal": min((f"U+{cp:06X}" for cp in decimal - python_digits), default=None),
    }, indent=2))


if __name__ == "__main__":
    main()

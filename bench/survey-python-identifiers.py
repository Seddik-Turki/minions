"""Compare original Python identifier spellings with the names stored by the parser."""
import ast
import json
import platform
import sys
import unicodedata
from collections import Counter


def main():
    groups = Counter()
    changed = 0
    for value in range(sys.maxunicode + 1):
        spelling = chr(value)
        if not spelling.isidentifier():
            continue
        name = ast.parse(spelling, mode="eval").body.id
        assert name == unicodedata.normalize("NFKC", spelling)
        changed += spelling != name
        groups[name] += 1

    source = "K = 1\n\u212a = 2\nvalues = {'K': 1, '\u212a': 2}\nprint(K, len(values), values['K'])"
    namespace = {}
    exec(source, namespace)
    assert namespace["K"] == 2 and namespace["values"] == {"K": 1, "\u212a": 2}
    print(json.dumps({
        "python": platform.python_version(), "unicode": unicodedata.unidata_version,
        "singleCharacterIdentifiers": groups.total(), "parsedNames": len(groups),
        "changedSpellings": changed, "sharedNames": sum(n > 1 for n in groups.values()),
    }))


if __name__ == "__main__":
    main()

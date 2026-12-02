"""Check whether a second entity decode alters parsed Python documentation examples."""
import ast
from collections import Counter
import hashlib
import sys
from html import unescape
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from lxml import html

raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != "87eb7fa9ffec111a02d0a0515bd219a09735942e3d488e4f88d51f5befc895fa":
    sys.exit("Expected python-3.12.0-docs-html.zip from the Python release archive")

class Events(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.events = []

    def handle_entityref(self, name):
        self.events.append(("named", name))

    def handle_charref(self, name):
        self.events.append(("numeric", name))

    def handle_data(self, data):
        self.events.append(("data", data))


span_results = Counter()
blocks = changed = 0
changed_pages = set()
with ZipFile(BytesIO(raw)) as archive:
    pages = sorted(name for name in archive.namelist() if name.endswith(".html"))
    for name in pages:
        root = html.fromstring(archive.read(name), parser=html.HTMLParser(encoding="utf-8"))
        for index, element in enumerate(root.iter("pre"), 1):
            blocks += 1
            parsed = element.text_content()
            wrapper = element.getparent().getparent().get("class", "").split()
            if "highlight-python3" in wrapper:
                spaced = " ".join(element.itertext())
                span_results["python3 blocks"] += 1
                if spaced != parsed:
                    span_results["text changed"] += 1
                try:
                    original_tree = ast.parse(parsed)
                except (SyntaxError, ValueError):
                    span_results["original unparseable"] += 1
                else:
                    try:
                        spaced_tree = ast.parse(spaced)
                    except (SyntaxError, ValueError):
                        outcome = "became unparseable"
                    else:
                        outcome = "same AST" if ast.dump(original_tree) == ast.dump(spaced_tree) else "different AST"
                    span_results[outcome] += 1
                    if name.endswith("/howto/logging-cookbook.html") and index == 55:
                        before = original_tree.body[0].value.value
                        after = spaced_tree.body[0].value.value
                        assert before == "ASCII section\ufeffUnicode section"
                        assert after == before.replace("\ufeff", " \ufeff ")

                    if outcome == "different AST" and span_results[outcome] <= 3:
                        print("changed AST", name, index, ascii(parsed[:100]), ascii(spaced[:100]))
            decoded = unescape(parsed)
            if name.endswith("/library/html.parser.html") and index == 8:
                for example in [parsed, decoded]:
                    command = example.splitlines()[0].removeprefix(">>> ")
                    call = ast.parse(command, mode="eval").body
                    assert isinstance(call, ast.Call) and ast.unparse(call.func) == "parser.feed"
                    argument = ast.literal_eval(call.args[0])
                    parser = Events()
                    parser.feed(argument)
                    parser.close()
                    print("feed", repr(argument), parser.events)
            if decoded != parsed:
                changed += 1
                changed_pages.add(name)
                offset = next((i for i, (a, b) in enumerate(zip(parsed, decoded)) if a != b),
                              min(len(parsed), len(decoded)))
                print(name, index, offset, ascii(parsed[offset:offset+30]), ascii(decoded[offset:offset+30]))
print("HTML pages", len(pages), "pre blocks", blocks, "changed blocks", changed, "changed pages", len(changed_pages))
print("Space separator", dict(span_results))

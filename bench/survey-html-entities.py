"""Compare Python 3.12 entity decoding against HTML5 text and attribute parsing."""
from html import unescape
from html.entities import html5

import html5lib

names = sorted(html5)
for suffix in ["", "x", "7", "=", "!"]:
    tokens = ["&" + name + suffix for name in names]
    source = "".join(f'<span data-value="{token}">{token}</span>' for token in tokens)
    elements = list(html5lib.parseFragment(source))
    assert len(elements) == len(tokens)
    text_differences = attr_differences = 0
    for name, token, element in zip(names, tokens, elements, strict=True):
        decoded = unescape(token)
        text = element.text or ""
        attr = element.attrib["data-value"]
        text_differences += text != decoded
        attr_differences += attr != decoded
        literal_attribute = not name.endswith(";") and suffix in {"x", "7", "="}
        assert attr == (token if literal_attribute else decoded), token
        assert text == decoded, token
    print("suffix", repr(suffix), "cases", len(tokens),
          "text differences", text_differences, "attribute differences", attr_differences)

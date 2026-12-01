"""Audit fragment-only hyperlinks in two pinned sets of packaged npm HTML pages."""
import argparse
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import tarfile
from urllib.parse import unquote


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.targets = set()
        self.references = set()
        self.has_base = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "base" and "href" in attrs:
            self.has_base = True
        if attrs.get("id"):
            self.targets.add(attrs["id"])
        if tag == "a":
            if attrs.get("name"):
                self.targets.add(attrs["name"])
            href = attrs.get("href") or ""
            if href.startswith("#") and len(href) > 1:
                self.references.add(unquote(href[1:]))


def inspect(path, digest):
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected archive digest: {path}")
    references, targets = set(), set()
    pages = 0
    with tarfile.open(path) as archive:
        for member in archive:
            if not (member.isfile() and member.name.startswith("package/docs/output/") and member.name.endswith(".html")):
                continue
            page = Page()
            page.feed(archive.extractfile(member).read().decode("utf8"))
            page.close()
            if page.has_base:
                raise ValueError(f"Resolve the base URL before treating fragments as same-page: {member.name}")
            references.update((member.name, fragment) for fragment in page.references)
            targets.update((member.name, fragment) for fragment in page.targets)
            pages += 1
    print(f"{pages} pages; {len(references)} distinct same-page fragment references; "
          f"{len(references - targets)} missing targets")
    return references, targets


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm_11_0_0", type=Path)
    parser.add_argument("npm_11_1_0", type=Path)
    args = parser.parse_args()
    old_refs, old_targets = inspect(args.npm_11_0_0, "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289")
    new_refs, new_targets = inspect(args.npm_11_1_0, "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7")
    print("Previously working references still present with missing target:", len((old_refs & old_targets & new_refs) - new_targets))
    removed = old_targets - new_targets
    print(f"Removed targets: {len(removed)}; referenced by same-page links in old pages: {len(removed & old_refs)}")
    for path, target in sorted(removed & old_refs):
        print(f"{path}#{target}")

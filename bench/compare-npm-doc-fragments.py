"""Audit same-page fragments and relative HTML links in two pinned sets of packaged npm HTML pages."""
import argparse
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import posixpath
import tarfile
from urllib.parse import unquote, urlsplit


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.targets = set()
        self.references = set()
        self.relative_html = set()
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
            else:
                url = urlsplit(href)
                if not url.scheme and not url.netloc and not url.path.startswith("/") and url.path.endswith(".html"):
                    self.relative_html.add((unquote(url.path), unquote(url.fragment)))


def inspect(path, digest):
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected archive digest: {path}")
    references, targets = set(), set()
    pages = set()
    links = set()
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
            pages.add(member.name)
            for relative, fragment in page.relative_html:
                destination = posixpath.normpath(posixpath.join(posixpath.dirname(member.name), relative))
                links.add((member.name, destination, fragment))
    print(f"{len(pages)} pages; {len(references)} distinct same-page fragment references; "
          f"{len(references - targets)} missing targets")
    missing_pages = {link for link in links if link[1] not in pages}
    missing_anchors = {link for link in links if link[1] in pages and link[2] and link[1:] not in targets}
    print(f"{len(links)} distinct relative HTML links; {len(missing_pages)} missing pages; "
          f"{len(missing_anchors)} missing fragments on existing pages")
    inbound = {dest for source, dest, _ in links if source != dest}
    print("Pages with no incoming relative HTML link from another audited page:", len(pages - inbound))
    return references, targets, links, missing_pages | missing_anchors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("npm_11_0_0", type=Path)
    parser.add_argument("npm_11_1_0", type=Path)
    args = parser.parse_args()
    old_refs, old_targets, old_links, old_missing = inspect(args.npm_11_0_0, "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289")
    new_refs, new_targets, new_links, new_missing = inspect(args.npm_11_1_0, "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7")
    print("Previously working references still present with missing target:", len((old_refs & old_targets & new_refs) - new_targets))
    removed = old_targets - new_targets
    print(f"Removed targets: {len(removed)}; referenced by same-page links in old pages: {len(removed & old_refs)}")
    for path, target in sorted(removed & old_refs):
        print(f"{path}#{target}")

    print(f"Unresolved relative HTML links: {len(old_missing & new_missing)} shared; "
          f"{len(old_missing - new_missing)} old-only; {len(new_missing - old_missing)} new-only")
    for link in sorted(new_missing):
        print(*link)
    for label, edges in [("added", new_links - old_links), ("removed", old_links - new_links)]:
        print(f"{label} relative HTML links: {len(edges)}")
        for source, destination, fragment in sorted(edges):
            print(f"{source} -> {destination}" + ("#" + fragment if fragment else ""))

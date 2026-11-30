# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown-it-py==4.0.0", "html5lib==1.1"]
# ///
"""Compare project Markdown blobs from a named Git revision, without worker calls."""
import argparse
import json
import subprocess

import html5lib
from markdown_it import MarkdownIt


def tree(node):
    return (node.tag, sorted(node.attrib.items()), node.text, node.tail,
            tuple(tree(child) for child in node))


parser = argparse.ArgumentParser()
parser.add_argument("checkout")
parser.add_argument("revision")
args = parser.parse_args()


def git(*command):
    return subprocess.check_output(["git", "-C", args.checkout, *command])


commit = git("rev-parse", "--verify", "--end-of-options", args.revision + "^{commit}").decode().strip()
files = []
for entry in git("ls-tree", "-rz", commit).split(b"\0"):
    if not entry:
        continue
    meta, path = entry.split(b"\t", 1)
    mode, _, blob = meta.split()
    if mode in (b"100644", b"100755") and path.lower().endswith(b".md"):
        files.append((path.decode("utf-8", "surrogateescape"), blob.decode()))

common = MarkdownIt("commonmark")
options = {"html": True, "xhtmlOut": True}
renderers = {"default": MarkdownIt("default"),
             "matchedOptions": MarkdownIt("default", options),
             "matchedOptionsWithoutTables": MarkdownIt("default", options).disable("table")}
by_blob = {}
for _, blob in files:
    if blob in by_blob:
        continue
    markdown = git("cat-file", "blob", blob).decode("utf-8")
    baseline = tree(html5lib.parseFragment(common.render(markdown)))
    by_blob[blob] = [name for name, renderer in renderers.items()
                     if tree(html5lib.parseFragment(renderer.render(markdown))) != baseline]

print(json.dumps({"commit": commit, "markdownPaths": len(files), "distinctBlobs": len(by_blob),
                  "changedPaths": {name: [path for path, blob in files if name in by_blob[blob]]
                                   for name in renderers},
                  "changedDistinctBlobs": {name: sum(name in changed for changed in by_blob.values())
                                           for name in renderers}}, indent=2))

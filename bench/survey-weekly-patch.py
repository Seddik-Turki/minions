"""Replay the weekly Minions patch-size and hunk-budget studies."""
import argparse
import re
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", help="Minions checkout containing both pinned commits")
    repo = parser.parse_args().repo
    command = ["git", "-C", repo, "diff", "--no-renames", "--no-color", "--src-prefix=a/",
               "--dst-prefix=b/", "--no-ext-diff", "--no-textconv", "--full-index",
               "--unified=3", "--diff-algorithm=myers"]
    revisions = ["94d62eaf", "50bf0826", "--"]
    patch = subprocess.check_output(command + revisions)
    # Git prefixes hunk content with a marker, so only a file header starts this way.
    starts = [m.start() for m in re.finditer(b"^diff --git ", patch, re.MULTILINE)]
    assert starts[0] == 0
    sizes = [end - start for start, end in zip(starts, starts[1:] + [len(patch)])]
    paths = subprocess.check_output(command + ["--name-only", "-z"] + revisions).split(b"\0")[:-1]
    assert len(paths) == len(sizes)
    loads = [0] * 8
    for size in sorted(sizes, reverse=True):
        slot = loads.index(min(loads))
        loads[slot] += size
    blocks = [sum(sizes[i*len(sizes)//8:(i+1)*len(sizes)//8]) for i in range(8)]
    print("Files, patch bytes, largest path and bytes:", len(sizes), len(patch),
          paths[sizes.index(max(sizes))].decode(), max(sizes))
    print("Contiguous assignment bytes:", blocks)
    print("Largest-first assignment bytes:", loads)
    print("Cap, oversized files, fit by hunk, still oversized, largest blocked excerpt:")
    for cap in (65536, 262144, 1048576):
        oversized_files = rescued = 0
        blocked = []
        for path, start, size in zip(paths, starts, sizes):
            if size <= cap:
                continue
            oversized_files += 1
            body = patch[start:start+size]
            hunks = [m.start() for m in re.finditer(b"^@@ ", body, re.MULTILINE)]
            largest = max((hunks[0] + end - pos for pos, end in
                           zip(hunks, hunks[1:] + [size])), default=size)
            if largest <= cap:
                rescued += 1
            else:
                blocked.append((largest, path))
        print(cap, oversized_files, rescued, len(blocked), max(blocked, default=None))


if __name__ == "__main__":
    main()

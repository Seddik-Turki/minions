"""Count ambiguous extension declarations in GitHub Linguist v8.0.0 (PyYAML 6.0.2)."""
import argparse
from collections import defaultdict
from hashlib import sha256
from pathlib import Path, PurePosixPath
import subprocess
import yaml

DIGEST = "dbec4175ef33c2ec3de3a9bd734f7f512c4bbfc32736158ef7430a5a0de03b6b"


def survey(path, samples_repo=None):
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Expected the pinned Linguist v8.0.0 languages.yml")
    catalog = yaml.safe_load(raw)
    extensions = defaultdict(set)
    for language, properties in catalog.items():
        for extension in properties.get("extensions", []):
            extensions[extension].add(language)
    print(f"{len(catalog)} language entries, {len(extensions)} distinct extension strings, "
          f"{sum(len(names) > 1 for names in extensions.values())} shared by multiple entries")
    for extension in [".h", ".m", ".rs", ".py"]:
        print(extension + " | " + " | ".join(sorted(extensions[extension])))


    if samples_repo is not None:
        compare_samples(samples_repo, extensions)


def compare_samples(repo, extensions):
    commit = "5e5d705a6e0ac9d79826bb18a0c30d33ee303a5a"

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    observed = defaultdict(list)
    blob_paths = defaultdict(list)
    for entry in git("ls-tree", "-rz", commit, "samples/").split(b"\0"):
        if not entry:
            continue
        metadata, raw_path = entry.split(b"\t", 1)
        if metadata.split()[0] not in (b"100644", b"100755"):
            continue
        path = PurePosixPath(raw_path.decode("utf8"))
        if len(path.parts) < 3:
            continue
        blob_paths[metadata.split()[2]].append(path)
        if len(extensions.get(path.suffix, ())) > 1:
            observed[path.suffix].append(path)
    cross_label = [paths for paths in blob_paths.values() if len({p.parts[1] for p in paths}) > 1]
    print(f"{sum(map(len, blob_paths.values()))} regular sample paths, {len(blob_paths)} blobs, "
          f"{len(cross_label)} blobs under multiple language directories")
    for paths in cross_label:
        print("shared content | " + " | ".join(map(str, paths)))
    labels = {suffix: {p.parts[1] for p in paths} for suffix, paths in observed.items()}
    print(f"{sum(map(len, observed.values()))} regular sample files with a shared final suffix; "
          f"{len(observed)} such suffixes observed, {sum(len(names) > 1 for names in labels.values())} in multiple sample directories")
    excerpts = [("XML/WebElement.rs", 1), ("Rust/main.rs", 1), ("RenderScript/convolve3x3.rs", 17),
                ("Rust/task.rs", 36), ("Rust/hashmap.rs", 11)]
    selected = {"samples/" + name for name, _ in excerpts}
    available = {str(p) for p in observed[".rs"]}
    if selected != available:
        raise ValueError(f".rs sample mismatch: omitted={sorted(available - selected)}, "
                         f"unexpected={sorted(selected - available)}")
    for label, (name, start) in zip("ABCDE", excerpts):
        lines = git("show", f"{commit}:samples/{name}").decode().splitlines()
        print(label + ".rs | " + " | ".join(lines[start - 1:start + 2]))

    seen = set()
    for sample in sorted(observed[".m"], key=lambda p: sha256(str(p).encode()).digest()):
        language = sample.parts[1]
        if language in seen:
            continue
        seen.add(language)
        lines = git("show", f"{commit}:{sample}").decode("utf8").splitlines()
        start = max(0, (len(lines) - 3) // 2)
        print(f"M{len(seen)}.m | " + " | ".join(lines[start:start + 3]))
        print(f"key M{len(seen)}.m | {sample} | source line {start + 1}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("--samples-repo", type=Path, help="Linguist checkout containing the v8.0.0 commit")
    args = parser.parse_args()
    survey(args.catalog, args.samples_repo)

"""Compare executable modes and content IDs at paths shared by two Git commits."""
import argparse
import json
import subprocess


def blob_tree(repo, revision):
    git = ["git", "-C", repo]
    commit = subprocess.check_output(
        git + ["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        text=True,
    ).strip()
    tree = subprocess.check_output(git + ["ls-tree", "-rz", commit])
    blobs = {}
    for record in tree.split(b"\0"):
        if record:
            metadata, name = record.split(b"\t", 1)
            mode, kind, oid = metadata.decode("ascii").split()
            if kind == "blob":
                blobs[name] = (mode, oid)
    return commit, blobs


def survey(repo, before, after):
    old_commit, old = blob_tree(repo, before)
    new_commit, new = blob_tree(repo, after)
    shared = old.keys() & new.keys()
    changes = []
    for name in sorted(shared):
        old_mode, old_oid = old[name]
        new_mode, new_oid = new[name]
        if {old_mode, new_mode} == {"100644", "100755"}:
            changes.append(dict(path=name.decode("utf8", "surrogateescape"),
                                oldMode=old_mode, newMode=new_mode, oldBlob=old_oid, newBlob=new_oid))
    return dict(before=old_commit, after=new_commit, sharedBlobPaths=len(shared),
                executableModeChanges=len(changes),
                modeOnly=sum(row["oldBlob"] == row["newBlob"] for row in changes), changes=changes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("before")
    parser.add_argument("after")
    args = parser.parse_args()
    print(json.dumps(survey(args.repo, args.before, args.after), indent=2))

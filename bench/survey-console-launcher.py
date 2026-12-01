"""Compare console-script claims with the SHA-256 of a selected installed launcher."""
import argparse
import base64
from hashlib import sha256
from importlib.metadata import entry_points
import json
import os
from pathlib import Path


def inspect(command, launcher):
    with launcher.open("rb") as source:
        selected = os.fstat(source.fileno())
        digest = sha256(source.read()).digest()
    expected = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    claims = []
    for entry in entry_points(group="console_scripts", name=command):
        matches = []
        for item in entry.dist.files or ():
            path = Path(entry.dist.locate_file(item))
            try:
                recorded_file = path.stat()
            except (FileNotFoundError, NotADirectoryError):
                continue
            if os.path.samestat(selected, recorded_file):
                recorded = item.hash
                matches.append({"path": item.as_posix(), "sha256Matches": recorded.value == expected
                                if recorded and recorded.mode == "sha256" else None})
        claims.append({"distribution": entry.dist.metadata["Name"], "version": entry.dist.version,
                       "entryPoint": entry.value, "launcherRecords": matches})
    return {"command": command, "launcherSha256": digest.hex(),
            "claims": sorted(claims, key=lambda row: (row["distribution"], row["entryPoint"]))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command")
    parser.add_argument("launcher", type=Path)
    args = parser.parse_args()
    print(json.dumps(inspect(args.command, args.launcher), indent=2))

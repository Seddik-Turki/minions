"""Replay npm undeprecate against a disposable loopback registry."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

PIN = "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7"


def run(archive_path):
    with archive_path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != PIN:
            raise ValueError("Expected the pinned npm 11.1.0 tarball")
    node = shutil.which("node")
    if not node:
        raise ValueError("Node.js is required")
    requests = []
    versions = {v: {"name": "demo", "version": v, "deprecated": "old"}
                for v in ("1.0.0", "2.0.0")}

    class Registry(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            requests.append(("GET", self.path, None))
            data = json.dumps({"name": "demo", "versions": versions}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_PUT(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append(("PUT", self.path, body))
            self.send_response(200)
            self.end_headers()

    with tempfile.TemporaryDirectory() as directory, HTTPServer(("127.0.0.1", 0), Registry) as server:
        root = Path(directory)
        with tarfile.open(archive_path) as archive:
            archive.extractall(root, filter="data")
        cli = root / "package/bin/npm-cli.js"
        env = {k: v for k, v in os.environ.items()
               if k.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"}}
        rc = root / "npmrc"
        rc.write_text("", encoding="utf8")
        env.update(HOME=directory, USERPROFILE=directory, NPM_CONFIG_USERCONFIG=str(rc),
                   NPM_CONFIG_CACHE=str(root / "cache"), NPM_CONFIG_GLOBALCONFIG=str(root / "globalrc"),
                   NPM_CONFIG_UPDATE_NOTIFIER="false")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for spec, matches in (("1", True), ("3", False)):
                for dry in (True, False):
                    requests.clear()
                    args = [node, str(cli), "undeprecate", f"demo@{spec}",
                            f"--registry=http://127.0.0.1:{server.server_port}", "--fetch-retries=0",
                            "--prefer-online"]
                    if dry:
                        args.append("--dry-run")
                    result = subprocess.run(args, cwd=root, env=env, capture_output=True, timeout=30)
                    if result.returncode:
                        raise ValueError(result.stderr.decode(errors="replace"))
                    expected = ["GET", "PUT"] if matches and not dry else ["GET"]
                    methods = [method for method, _, _ in requests]
                    if methods != expected or requests[0][1] != "/demo?write=true":
                        raise ValueError(f"Unexpected registry trace: {requests}")
                    if "PUT" in methods:
                        _, path, body = requests[-1]
                        warnings = {v: row["deprecated"] for v, row in body["versions"].items()}
                        if path != "/demo" or warnings != {"1.0.0": "", "2.0.0": "old"}:
                            raise ValueError(f"Unexpected update: {requests[-1]}")
                    print(f"demo@{spec} dryRun={dry}: {' '.join(methods)}")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    try:
        run(parser.parse_args().archive)
    except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, f"{exc}\n")

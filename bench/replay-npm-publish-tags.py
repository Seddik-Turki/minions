"""Replay npm tag selection against a disposable loopback registry."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import threading

PINS = [
    ("11.0.0", "f69aa67502f6fc1fe330e4b454110d625205e95df557aef9779e1e813e0e1289"),
    ("11.1.0", "0f144846f78cc0eb230b0e228f736d5c06362e4ea867c72f059790568454abb7"),
]
NAME = "minions-offline-tag-fixture"
VERSION = "1.0.0-beta.1"


class Registry(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_error(404)

    def do_PUT(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.uploads.append((self.path, body["dist-tags"]))
        self.send_response(201)
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *args):
        pass


def replay(root, server, archives):
    fixture = root / "fixture"
    fixture.mkdir()
    host = f"127.0.0.1:{server.server_port}"
    config = root / "npmrc"
    config.write_text(f"registry=http://{host}/\n//{host}/:_authToken=fixture-only\n", encoding="ascii")
    env = {k: v for k, v in os.environ.items() if k.upper() in {
        "PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR"}}
    env.update(HOME=str(root), USERPROFILE=str(root), NO_PROXY="127.0.0.1")
    rows = []
    for archive, (release, pin) in zip(archives, PINS, strict=True):
        if hashlib.sha256(archive.read_bytes()).hexdigest() != pin:
            raise ValueError(f"Expected the pinned npm {release} archive")
        with tarfile.open(archive) as tar:
            tar.extractall(root / release, filter="data")
        cli = root / release / "package/bin/npm-cli.js"
        for source in ("none", "manifest", "cli"):
            manifest = {"name": NAME, "version": VERSION}
            if source == "manifest":
                manifest["publishConfig"] = {"tag": "next"}
            (fixture / "package.json").write_text(json.dumps(manifest), encoding="ascii")
            args = ["node", cli, "publish", "--ignore-scripts", "--no-update-notifier",
                    "--fetch-retries=0", "--cache", root/"cache", "--userconfig", config,
                    "--globalconfig", root/"global.npmrc", f"--registry=http://{host}/"]
            if source == "cli":
                args.append("--tag=next")
            server.uploads.clear()
            result = subprocess.run(args, cwd=fixture, env=env, capture_output=True,
                                    text=True, timeout=60)
            notice = re.search(r"with tag (\S+) and", result.stderr)
            rows.append({"npm": release, "tagSource": source, "exit": result.returncode,
                         "notice": notice[1] if notice else None, "uploads": list(server.uploads)})
            rejected = source == "none" or (release == "11.0.0" and source == "manifest")
            if rejected:
                assert result.returncode == 1 and "You must specify a tag" in result.stderr
                assert not server.uploads
            else:
                assert result.returncode == 0, result.stderr
                assert server.uploads == [("/" + NAME, {"next": VERSION})]
                assert notice and notice[1] == ("latest" if source == "manifest" else "next")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, nargs=2, metavar="TGZ", help="npm 11.0.0 then 11.1.0")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Registry) as server:
        server.uploads = []
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            rows = replay(Path(tmp), server, args.archives)
        finally:
            server.shutdown()
            thread.join()
    print(json.dumps(rows, indent=2))


if __name__ == "__main__":
    main()

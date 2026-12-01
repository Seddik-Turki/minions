"""Trace hooks in a synthetic npm pack and offline consumer install."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def compare_pack_integrity(npm, publisher, root, env):
    probe = root / "integrity-publisher"
    shutil.copytree(publisher, probe)
    hook = probe / "hook.cjs"
    hook.write_text("require('node:fs').writeFileSync('prepared.txt', process.env.MINIONS_BUILD_LABEL);\n",
                    encoding="utf8")

    def pack(label, flags):
        output = subprocess.check_output([npm, "pack", "--json", "--pack-destination", str(root), *flags],
                                         cwd=probe, env={**env, "MINIONS_BUILD_LABEL": label}, timeout=60)
        return json.loads(output)[0]

    preview = pack("alpha", ["--dry-run"])
    for label in ("alpha", "bravo"):
        actual = pack(label, [])
        archive = root / actual["filename"]
        digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode("ascii")
        assert actual["integrity"] == "sha512-" + digest
        with tarfile.open(archive) as tar:
            assert tar.extractfile("package/prepared.txt").read() == label.encode()
        assert preview["files"] == actual["files"]
        same = preview["integrity"] == actual["integrity"]
        assert same == (label == "alpha")
        print(f"preview alpha, pack {label}: file rows identical, integrity matches={same}")


def replay():
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise SystemExit("npm was not found")
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        publisher = root / "publisher"
        publisher.mkdir()
        trace = root / "events.txt"
        env = {k: v for k, v in os.environ.items() if not k.lower().startswith("npm_config_")}
        env.update(MINIONS_TEST_TRACE=str(trace), npm_config_cache=str(root / "cache"),
                   npm_config_userconfig=str(root / "user.npmrc"), npm_config_globalconfig=str(root / "global.npmrc"),
                   npm_config_offline="true", npm_config_audit="false", npm_config_fund="false")
        (publisher / "hook.cjs").write_text(
            "const fs = require('node:fs');\n"
            "fs.appendFileSync(process.env.MINIONS_TEST_TRACE, process.env.npm_lifecycle_event + '\\n');\n"
            "if (process.env.npm_lifecycle_event === 'prepare') fs.writeFileSync('prepared.txt', 'prepared');\n",
            encoding="utf8")
        manifest = {"name": "minions-hook-fixture", "version": "1.0.0",
                    "scripts": {"prepare": "node hook.cjs", "postinstall": "node hook.cjs"}}
        (publisher / "package.json").write_text(json.dumps(manifest), encoding="utf8")

        def run(cwd, args):
            trace.write_text("", encoding="utf8")
            subprocess.run([npm, *args], cwd=cwd, env=env, stdout=subprocess.PIPE, check=True, timeout=60)
            return trace.read_text(encoding="utf8").splitlines()

        print("npm", subprocess.check_output([npm, "--version"], env=env, text=True).strip())
        dry_runs = [(False, False, b"prepared"), (True, False, None), (True, True, b"previous build")]
        for ignore, prebuilt, expected in dry_runs:
            probe = root / f"dry-run-{ignore}-{prebuilt}"
            shutil.copytree(publisher, probe)
            marker = probe / "prepared.txt"
            if prebuilt:
                marker.write_bytes(b"previous build")
            trace.write_text("", encoding="utf8")
            flags = ["--ignore-scripts"] if ignore else []
            output = subprocess.check_output([npm, "pack", "--dry-run", "--json", *flags],
                                             cwd=probe, env=env, timeout=60)
            files = {entry["path"] for entry in json.loads(output)[0]["files"]}
            events = trace.read_text(encoding="utf8").splitlines()
            assert events == ([] if ignore else ["prepare"]), events
            assert (marker.read_bytes() if marker.exists() else None) == expected
            assert ("prepared.txt" in files) == (expected is not None)
            assert not list(probe.glob("*.tgz"))
            print(f"dry-run ignoreScripts={ignore} prebuilt={prebuilt}: {events}, marker={expected!r}")

        compare_pack_integrity(npm, publisher, root, env)
        events = run(publisher, ["pack", "--pack-destination", str(root), "--silent"])
        archive = root / "minions-hook-fixture-1.0.0.tgz"
        with tarfile.open(archive) as tar:
            assert tar.extractfile("package/prepared.txt").read() == b"prepared"
        assert events == ["prepare"], events
        print("pack", events)
        for ignore in (False, True):
            consumer = root / f"consumer-{ignore}"
            consumer.mkdir()
            (consumer / "package.json").write_text('{"private":true}', encoding="utf8")
            flags = ["--ignore-scripts"] if ignore else []
            events = run(consumer, ["install", "--offline", *flags, str(archive)])
            assert events == ([] if ignore else ["postinstall"]), events
            marker = consumer / "node_modules" / manifest["name"] / "prepared.txt"
            assert marker.read_bytes() == b"prepared"
            print(f"install ignoreScripts={ignore}", events, "prepared.txt present")


if __name__ == "__main__":
    replay()

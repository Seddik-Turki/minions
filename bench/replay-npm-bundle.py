"""Compare npm archive membership with one direct dependency bundled or unbundled."""
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def write_package(path, name, dependencies):
    path.mkdir(parents=True)
    manifest = {"name": name, "version": "1.0.0", "dependencies": dependencies}
    (path / "package.json").write_text(json.dumps(manifest), encoding="utf8")


def main():
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise SystemExit("Install npm to run this replay.")
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder) / "publisher"
        write_package(root, "sample-publisher", {"sample-mid": "1.0.0", "sample-other": "1.0.0"})
        modules = root / "node_modules"
        write_package(modules / "sample-mid", "sample-mid", {"sample-leaf": "1.0.0"})
        for name in ["sample-leaf", "sample-other"]:
            write_package(modules / name, name, {})
        manifest_path = root / "package.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf8"))
        for bundled in [[], ["sample-mid"]]:
            manifest["bundleDependencies"] = bundled
            manifest_path.write_text(json.dumps(manifest), encoding="utf8")
            output = subprocess.check_output([npm, "pack", "--offline", "--ignore-scripts", "--json",
                                              "--pack-destination", folder], cwd=root, text=True)
            archive = Path(folder) / json.loads(output)[0]["filename"]
            with tarfile.open(archive) as tar:
                manifests = sorted(item.name for item in tar if item.name.startswith("package/node_modules/")
                                   and item.name.endswith("/package.json"))
            expected = [f"package/node_modules/{name}/package.json" for name in
                        (["sample-leaf", "sample-mid"] if bundled else [])]
            if manifests != expected:
                raise SystemExit(f"Unexpected archive for {bundled}: {manifests}")
            print(json.dumps({"bundleDependencies": bundled, "archiveDependencyManifests": manifests}))


if __name__ == "__main__":
    main()

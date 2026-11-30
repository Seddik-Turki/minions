"""Replay a --help invocation across two pinned Click and Typer releases."""
import argparse
from email.parser import BytesParser
import hashlib
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

CLICK = {
    "8.1.7": "ae74fb96c20a0277a1d615f1e4d73c8414f5a98db8b799a7931d1582f3390c28",
    "8.2.0": "6b303f0b2aa85f1cb4e5303078fadcbcd4e476f114fab9b5007005711839325c",
}
TYPER = {
    "0.15.3": "c86a65ad77ca531f03de08d1b9cb67cd09ad02ddddf4b34745b5008f43b239bd",
    "0.15.4": "eb0651654dcdea706780c466cf06d8f174405a659ffff8f163cfbfee98c0e173",
    "0.16.0": "1f79bed11d4d02d4310e3c1b7ba594183bcedb0ac73b27a9e5f28f6fb5b98855",
}


def click_requirement(wheel):
    from packaging.requirements import Requirement

    with ZipFile(wheel) as archive:
        metadata, = (name for name in archive.namelist() if name.endswith(".dist-info/METADATA"))
        fields = BytesParser().parsebytes(archive.read(metadata))
    requirement, = (r for r in map(Requirement, fields.get_all("Requires-Dist")) if r.name.lower() == "click")
    return requirement


def probe(click_wheel, typer_wheel):
    sys.path[:0] = [str(click_wheel), str(typer_wheel)]
    import click
    import typer
    from click.testing import CliRunner
    from typer.main import get_command

    for module, wheel in ((click, click_wheel), (typer, typer_wheel)):
        if wheel not in Path(module.__file__).parents:
            raise RuntimeError(f"Unexpected import path for {module.__name__}")

    app = typer.Typer(add_completion=False)

    @app.command()
    def greet(name: str):
        print(name)

    result = CliRunner().invoke(get_command(app), ["--help"])
    print("exit", result.exit_code, "NAME in help", "NAME" in result.output, repr(result.exception))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--probe"]:
        probe(*map(Path, sys.argv[2:]))
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("wheels", type=Path, nargs="+")
        args = parser.parse_args()
        wheels = {hashlib.sha256(p.read_bytes()).hexdigest(): p.resolve() for p in args.wheels}
        required = set(CLICK.values()) | {TYPER["0.15.3"], TYPER["0.16.0"]}
        if len(wheels) != len(args.wheels) or set(wheels) not in (required, required | {TYPER["0.15.4"]}):
            parser.error("Expected both Click wheels and Typer 0.15.3 and 0.16.0, optionally also 0.15.4")
        for typer_version, typer_digest in TYPER.items():
            if typer_digest not in wheels:
                continue
            requirement = click_requirement(wheels[typer_digest])
            for click_version, click_digest in CLICK.items():
                allowed = requirement.specifier.contains(click_version)
                print(f"Typer {typer_version}, Click {click_version}: {requirement}, allowed={allowed}", flush=True)
                subprocess.run([sys.executable, "-I", __file__, "--probe",
                                wheels[click_digest], wheels[typer_digest]], check=True)

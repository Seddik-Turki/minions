"""Run two offline bisections against a synthetic CSV exporter in a temporary repo."""

import argparse
import csv
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def replay(first_bad):
    with tempfile.TemporaryDirectory() as directory:
        repo = Path(directory) / "repo"
        repo.mkdir()
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", LC_ALL="C")

        def git(*args, check=True):
            return subprocess.run(
                ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                 *args], cwd=repo, env=env, text=True, capture_output=True, check=check,
            )

        git("init", "--quiet", "--template=")
        fixture = repo / "input.csv"
        sample = "sku,qty\nABC,2\n"
        def check_header(source):
            output = subprocess.check_output([sys.executable, "export.py", source], cwd=repo, text=True)
            header = next(csv.reader(output.splitlines()))
            verdict = "good" if header == ["sku", "qty"] else "bad"
            print(f"{source.name}: header {','.join(header)} -> {verdict}")
            return verdict

        commits = []
        for revision in ("baseline", "middle", "last"):
            if revision == "middle":
                fixture.unlink()
            else:
                fixture.write_text(sample, encoding="utf-8")
            reverse = revision == "last" or revision == first_bad
            columns = ["qty", "sku"] if reverse else ["sku", "qty"]
            (repo / "export.py").write_text(
                "import csv, sys\n"
                "with open(sys.argv[1], newline='') as source:\n"
                f"    writer = csv.DictWriter(sys.stdout, fieldnames={columns!r})\n"
                "    writer.writeheader()\n"
                "    writer.writerows(csv.DictReader(source))\n",
                encoding="utf-8",
            )
            git("add", "--all")
            git("commit", "-qm", revision)
            commits.append(git("rev-parse", "HEAD").stdout.strip())
            if revision != "middle" and check_header(fixture) != ("good" if revision == "baseline" else "bad"):
                raise RuntimeError("Endpoint observation differs from the expected header check")

        # Keep the restored input outside the checkout so the tested revision stays intact.
        restored = Path(directory) / "restored.csv"
        restored.write_text(sample, encoding="utf-8")
        for restore in (False, True):
            git("bisect", "start", commits[2], commits[0])
            selected = git("rev-parse", "HEAD").stdout.strip()
            if selected != commits[1]:
                raise RuntimeError("Expected Git to select the middle commit")
            source = restored if restore else fixture
            if source.is_file():
                verdict = check_header(source)
            else:
                verdict = "skip"
                print("Missing input.csv -> skip")
            result = git("bisect", verdict, check=False)
            log = git("bisect", "log").stdout.splitlines()
            if restore:
                expected = commits[1] if first_bad == "middle" else commits[2]
                if result.returncode or not any(line.startswith(f"# first bad commit: [{expected}]") for line in log):
                    raise RuntimeError("Git did not identify the expected first bad commit")
            else:
                candidates = {line.split("[", 1)[1].split("]", 1)[0] for line in log
                              if line.startswith("# possible first bad commit: [")}
                if candidates != set(commits[1:]):
                    raise RuntimeError("Git did not report both candidate commits")
            print("\n".join(line for line in log if "first bad commit:" in line))
            git("bisect", "reset")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--first-bad", choices=("middle", "last"), required=True)
    replay(parser.parse_args().first_bad)

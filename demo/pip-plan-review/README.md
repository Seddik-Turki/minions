# Review a Python requirements change

Generate two dry-run reports with the same interpreter, platform, pip version, indexes and resolver options. From each revision, run the first command with its corresponding output path. Keep both report files for the comparison.

```sh
python -m pip install --dry-run --ignore-installed --report before.json -r requirements.txt
# After the requirements change
python -m pip install --dry-run --ignore-installed --report after.json -r requirements.txt
python demo/pip-plan-review/compare.py before.json after.json
```

A row with an empty `before` or `after` (`null`) indicates a distribution entering or leaving the plan. The other rows show changes in version, requested extras, yanked status, explicit requirement status, or use of a direct URL reference. For example, a package can keep its version while moving from a transitive dependency to an explicit requirement. The `requested` flag identifies that change. The independent `directURL` flag describes how pip obtained the requirement.

Add `--sha256` to compare the recorded archive digest as well. Two wheels with the same name and version can have different bytes. A digest changing from or to `null` means the available hash evidence changed. If both reports lack a SHA-256, the helper cannot establish whether the bytes match. It reads only the reports and leaves download URLs and local artifact paths out of the output. [Archive hash fields](https://packaging.python.org/en/latest/specifications/direct-url-data-structure/#archive-urls)

The default comparison uses only the package selection fields. For a Minions review, give the worker the comparison and the relevant requirements diff. Ask it to cite the declaration explaining each change or identify the missing dependency evidence. A report alone does not identify the parent of every transitive dependency.

[pip installation report specification](https://pip.pypa.io/en/stable/reference/installation-report/)

## Why did two CI jobs select different patch releases?

Requests published two wheels tagged `py3-none-any` with different Python requirements. Version 2.32.4 declares `Requires-Python: >=3.8`. Version 2.32.5 raises that floor to `>=3.9`. A CI matrix that spans this boundary can resolve the same requirement differently. [Requests 2.32.4](https://pypi.org/project/requests/2.32.4/) and [Requests 2.32.5](https://pypi.org/project/requests/2.32.5/)

From a scratch directory, download the two wheels into a fresh `wheels` directory. The remaining commands resolve against those files offline. Keep the version range fixed and change only pip's target Python version.

```sh
python -m pip download --index-url https://pypi.org/simple --only-binary=:all: --no-deps --dest wheels requests==2.32.4
python -m pip download --index-url https://pypi.org/simple --only-binary=:all: --no-deps --dest wheels requests==2.32.5
python -m pip install --dry-run --ignore-installed --only-binary=:all: --no-deps --no-index --find-links wheels --python-version 3.8 --report py38.json "requests>=2.32.4,<=2.32.5"
python -m pip install --dry-run --ignore-installed --only-binary=:all: --no-deps --no-index --find-links wheels --python-version 3.9 --report py39.json "requests>=2.32.4,<=2.32.5"
python "/path/to/minions/demo/pip-plan-review/compare.py" --requires-python py38.json py39.json
```

The comparison shows one changed distribution. The Python 3.8 target selects 2.32.4 and the 3.9 target selects 2.32.5. The `requiresPython` field shows the constraint from each selected distribution. The option compares the recorded text literally, including compound constraints. A missing declaration appears as `null`. The dry runs isolate selection of Requests itself and skip its dependencies. To investigate a real CI failure, give Minions the comparison, the declared requirement and the CI matrix excerpt. Ask which jobs cross the observed version boundary and which still need an actual install and test run.

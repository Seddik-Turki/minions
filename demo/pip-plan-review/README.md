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

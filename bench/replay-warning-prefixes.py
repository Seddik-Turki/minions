"""Replay warning filename attribution with overlapping package path prefixes (Python 3.12+)."""
import json
import warnings


def capture_locations():
    filenames = {
        "core": "/demo/pkg/core.py",
        "api": "/demo/pkg/api.py",
        "plugin": "/demo/pkg_extra/plugin.py",
        "app": "/demo/app.py",
    }
    sources = {
        "core": 'def emit(prefix):\n    warnings.warn("legacy", DeprecationWarning, skip_file_prefixes=(prefix,))',
        "api": "def api(prefix):\n    emit(prefix)",
        "plugin": "def plugin(prefix):\n    api(prefix)",
        "app": "def run(prefix):\n    plugin(prefix)",
    }
    namespace = {"warnings": warnings}
    for key, source in sources.items():
        exec(compile(source, filenames[key], "exec"), namespace)
    locations = {}
    for prefix in ("/demo/pkg/", "/demo/pkg"):
        with warnings.catch_warnings(record=True) as records:
            warnings.simplefilter("always")
            namespace["run"](prefix)
        record, = records
        locations[prefix] = [record.filename, record.lineno]
    return locations


if __name__ == "__main__":
    print(json.dumps(capture_locations(), indent=2))

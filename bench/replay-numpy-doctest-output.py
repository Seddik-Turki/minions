import contextlib
import doctest
import io
import json
import numpy as np

if np.__version__ not in {"2.1.3", "2.2.3"}:
    raise SystemExit("Run this replay with NumPy 2.1.3 or 2.2.3.")

cases = [
    (np.set_printoptions, "np.arange(10)", "np.set_printoptions(precision=4, threshold=5)"),
    (np.set_printoptions, "with np.printoptions(", ""),
    (np.sum, "np.ones(128,", ""),
    (np.sum, "np.sum([0.5, 0.7,", ""),
    (np.diff, "u8_arr[1,...]", "u8_arr = np.array([1, 0], dtype=np.uint8)"),
    (np.ma.diff, "u8_arr[1,...]", "u8_arr = np.array([1, 0], dtype=np.uint8)"),
    (np.ma.diff, "np.ma.diff(u8_arr)", "u8_arr = np.array([1, 0], dtype=np.uint8)"),
    (np.ma.MaskedArray.ptp, "y.ptp(axis=1).view(", "y = np.ma.MaskedArray([[1,127],[0,127],[-1,127],[-2,127]], dtype=np.int8)"),
]
report = []
for func, prefix, setup in cases:
    example, = [e for e in doctest.DocTestParser().get_examples(func.__doc__) if e.source.startswith(prefix)]
    env = {"np": np}
    stream = io.StringIO()
    with np.printoptions(), np.errstate(over="ignore"), contextlib.redirect_stdout(stream):
        exec(setup, env)
        exec(compile(example.source, "<example>", "single"), env)
    report.append({"function": func.__module__ + "." + func.__qualname__, "source": example.source,
                   "expected": example.want, "observed": stream.getvalue(),
                   "matched": stream.getvalue() == example.want})
print(json.dumps({"numpy": np.__version__, "examples": report}, separators=(",", ":")))

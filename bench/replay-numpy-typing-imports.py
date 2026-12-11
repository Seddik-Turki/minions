import numpy as np
from numpy import _globals

assert np.__version__ in {"2.1.3", "2.2.3"}
assert np.bool is np.bool_
assert np._CopyMode is _globals._CopyMode
assert [m.name for m in np._CopyMode] == ["ALWAYS", "NEVER", "IF_NEEDED"]
for alias in (np.bool, np.bool_):
    answer = np.trapezoid(np.array([True, False, True], dtype=alias))
    assert type(answer) is np.float64 and answer == 1.0
for dtype in (np.int64, np.float64):
    for flag in (True, False):
        result = np.int64(7).astype(dtype, copy=flag)
        assert type(result) is dtype and result == 7
    for mode in np._CopyMode:
        try:
            np.int64(7).astype(dtype, copy=mode)
        except ValueError as error:
            assert "_CopyMode enum is not allowed" in str(error)
        else:
            raise AssertionError((dtype, mode))
print(np.__version__, "2 alias calls, 4 boolean controls, 6 enum rejections")

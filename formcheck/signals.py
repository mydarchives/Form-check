"""1-D signal utilities: gap filling and smoothing."""
from __future__ import annotations

import numpy as np
from scipy.signal import savgol_filter


def fill_gaps(x: np.ndarray, max_gap: int | None = None) -> np.ndarray:
    """Linearly interpolate NaNs. Gaps longer than max_gap frames stay NaN."""
    x = np.asarray(x, dtype=float).copy()
    n = len(x)
    good = ~np.isnan(x)
    if good.sum() < 2:
        return x
    idx = np.arange(n)
    filled = np.interp(idx, idx[good], x[good])
    # don't extrapolate past the ends
    first, last = idx[good][0], idx[good][-1]
    filled[:first] = np.nan
    filled[last + 1:] = np.nan
    if max_gap is not None:
        run_start = None
        for i in range(n + 1):
            bad = i < n and not good[i]
            if bad and run_start is None:
                run_start = i
            elif not bad and run_start is not None:
                if i - run_start > max_gap:
                    filled[run_start:i] = np.nan
                run_start = None
    return filled


def smooth(x: np.ndarray, fps: float, window_s: float = 0.25, order: int = 2) -> np.ndarray:
    """Savitzky-Golay smoothing on the finite stretches of x."""
    x = np.asarray(x, dtype=float)
    out = x.copy()
    win = max(order + 2, int(round(window_s * fps))) | 1  # odd, > order
    good = ~np.isnan(x)
    # smooth each contiguous finite run separately
    i, n = 0, len(x)
    while i < n:
        if not good[i]:
            i += 1
            continue
        j = i
        while j < n and good[j]:
            j += 1
        seg = x[i:j]
        w = min(win, (len(seg) // 2) * 2 - 1)
        if w > order:
            out[i:j] = savgol_filter(seg, w, order)
        i = j
    return out


def derivative(x: np.ndarray, fps: float) -> np.ndarray:
    return np.gradient(x) * fps

"""Rep segmentation from the vertical position of the tracked point."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.signal import find_peaks


@dataclass
class Rep:
    start: int   # frame the movement leaves the rest position
    turn: int    # bottom of a squat / top of a deadlift
    end: int     # back at rest

    def as_dict(self):
        return {"start": self.start, "turn": self.turn, "end": self.end}


def excursion(y: np.ndarray, rest: str) -> np.ndarray:
    """Distance away from the rest position, positive into the rep (px)."""
    finite = y[np.isfinite(y)]
    if rest == "top":
        base = np.percentile(finite, 3)
        return y - base
    base = np.percentile(finite, 97)
    return base - y


def segment(y: np.ndarray, fps: float, rest: str, min_rom_px: float,
            expected: int | None = None, edge_frac: float = 0.04) -> tuple[list[Rep], list[str]]:
    """Split the signal into reps. Returns (reps, warnings)."""
    warnings: list[str] = []
    d = excursion(y, rest)
    dz = np.where(np.isfinite(d), d, 0.0)
    if not np.any(dz > 0):
        return [], ["no movement found"]
    robust_max = np.percentile(dz[dz > 0], 99)
    prom = max(min_rom_px, 0.4 * robust_max)
    peaks, props = find_peaks(dz, prominence=prom, distance=max(1, int(0.5 * fps)))
    if expected and len(peaks) > expected:
        keep = np.sort(np.argsort(props["prominences"])[::-1][:expected])
        warnings.append(f"found {len(peaks)} rep-like movements, kept the {expected} largest")
        peaks = peaks[keep]
    if expected and len(peaks) < expected:
        warnings.append(f"expected {expected} reps but found {len(peaks)}")

    reps: list[Rep] = []
    bounds = [0] + list(((peaks[:-1] + peaks[1:]) // 2)) + [len(d) - 1]
    for k, p in enumerate(peaks):
        lo, hi = bounds[k], bounds[k + 1]
        before = dz[lo:p + 1]
        after = dz[p:hi + 1]
        m1, m2 = before.min(), after.min()
        thr1 = m1 + edge_frac * (dz[p] - m1)
        thr2 = m2 + edge_frac * (dz[p] - m2)
        s_idx = np.where(before <= thr1)[0]
        e_idx = np.where(after <= thr2)[0]
        start = lo + int(s_idx[-1]) if len(s_idx) else lo
        end = p + int(e_idx[0]) if len(e_idx) else hi
        while start < p and not np.isfinite(y[start]):
            start += 1
        while end > p and not np.isfinite(y[end]):
            end -= 1
        if end - start < 0.3 * fps:
            continue
        reps.append(Rep(start, int(p), end))
    return reps, warnings

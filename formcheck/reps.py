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
    # neighbouring reps split at the rest point between them (not the midpoint, which can
    # land partway into the next rep when the pause before it is short)
    bounds = [0] + [int(a + np.argmin(dz[a:b + 1])) for a, b in zip(peaks[:-1], peaks[1:])] + [len(d) - 1]
    for k, p in enumerate(peaks):
        lo, hi = bounds[k], bounds[k + 1]
        before = dz[lo:p + 1]
        after = dz[p:hi + 1]
        # a rep runs from leaving rest to getting back to the same level: going on past it
        # (stepping off a pull-up bar, settling lower after a squat) is not part of the rep
        base = max(before.min(), after.min())
        thr = base + edge_frac * (dz[p] - base)
        s_idx = np.where(before <= thr)[0]
        e_idx = np.where(after <= thr)[0]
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


# Lifts done hanging from a bar: reps only count while the hands are on it, so getting
# on (jumping or stepping up) and off (climbing or dropping down) is not a rep.
HANGING = {"pullup", "muscleup"}


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """(start, end_exclusive) of each True run."""
    m = np.concatenate([[False], mask, [False]]).astype(int)
    d = np.diff(m)
    return list(zip(np.where(d == 1)[0], np.where(d == -1)[0]))


def on_bar_mask(wrist_y: np.ndarray, shoulder_y: np.ndarray, hip_y: np.ndarray,
                fps: float) -> np.ndarray | None:
    """Frames where the hands are on the bar: the wrists at the bar's height, which is
    where they sit while the hands are overhead. None if that can't be told."""
    torso = np.nanmedian(np.abs(hip_y - shoulder_y))
    if not np.isfinite(torso) or torso <= 0:
        return None
    with np.errstate(invalid="ignore"):
        overhead = wrist_y < shoulder_y - 0.3 * torso
    if overhead.sum() < 0.5 * fps:
        return None
    bar_y = np.nanmedian(wrist_y[overhead])
    with np.errstate(invalid="ignore"):
        on = np.abs(wrist_y - bar_y) < 0.4 * torso
    # bridge short dropouts (pose misses, a hand re-gripping), then drop short blips
    for a, b in _runs(~on):
        if 0 < a and b < len(on) and b - a < 0.4 * fps:
            on[a:b] = True
    for a, b in _runs(on):
        if b - a < 0.5 * fps:
            on[a:b] = False
    return on

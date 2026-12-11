"""Joint angles from 2-D landmarks (degrees). All functions are vectorized over frames."""
from __future__ import annotations

import numpy as np


def joint_angle(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    """Angle ABC at b. Inputs (..., 2). 180 = straight."""
    v1, v2 = a - b, c - b
    dot = np.sum(v1 * v2, axis=-1)
    n = np.linalg.norm(v1, axis=-1) * np.linalg.norm(v2, axis=-1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.degrees(np.arccos(np.clip(dot / n, -1.0, 1.0)))


def lean_from_vertical(top: np.ndarray, bottom: np.ndarray) -> np.ndarray:
    """Angle of the segment bottom->top from vertical. 0 = upright, 90 = horizontal."""
    v = top - bottom
    with np.errstate(invalid="ignore"):
        return np.degrees(np.arctan2(np.abs(v[..., 0]), -v[..., 1]))

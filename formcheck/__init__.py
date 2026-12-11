"""formcheck: lifting form analysis from a single side-view video.

Combines MediaPipe body tracking (joint angles, mid-foot, facing direction)
with weight-plate tracking (bar path, velocity) to segment reps, compute
metrics, score each rep against per-lift checks, and render an overlay video.
"""

__version__ = "0.1.0"

from .pipeline import analyze  # noqa: F401

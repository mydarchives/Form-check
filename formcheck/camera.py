"""Camera motion compensation for handheld / gimbal footage.

Tracks background features frame to frame (masking out the lifter and the
plate), fits a similarity transform (shift, rotation, zoom) with RANSAC, and
chains them so every frame can be mapped into frame 0's coordinates. Bar and
body positions are then measured in that steady frame.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .video import VideoInfo, frames


@dataclass
class CameraMotion:
    # (n, 2, 3) affine maps from frame i pixel coords into frame 0 coords
    to_ref: np.ndarray
    inliers: np.ndarray  # background points used per frame (0 = no estimate)

    @property
    def n(self) -> int:
        return len(self.to_ref)

    def scale(self) -> np.ndarray:
        """Zoom of each frame relative to frame 0 (>1 = zoomed out since frame 0)."""
        a = self.to_ref
        return np.sqrt(np.abs(a[:, 0, 0] * a[:, 1, 1] - a[:, 0, 1] * a[:, 1, 0]))

    def magnitude(self, width: int, height: int) -> dict:
        """How much the camera moved: max shift of the image centre (px) and zoom range."""
        c = np.array([width / 2, height / 2, 1.0])
        centres = self.to_ref @ c
        shift = np.linalg.norm(centres - centres[0], axis=1)
        s = self.scale()
        return {"max_shift_px": float(shift.max()), "zoom_range": float(s.max() / s.min())}

    def apply(self, xy: np.ndarray) -> np.ndarray:
        """Map points (n, 2) or (n, k, 2), one set per frame, into frame-0 coords."""
        xy = np.asarray(xy, float)
        flat = xy.reshape(len(xy), -1, 2)
        A, t = self.to_ref[:, :, :2], self.to_ref[:, :, 2]
        out = np.einsum("nij,nkj->nki", A, flat) + t[:, None, :]
        return out.reshape(xy.shape)

    def apply_inverse_point(self, i: int, p: np.ndarray) -> np.ndarray:
        """Map a frame-0 point into frame i (for drawing the overlay)."""
        M = np.vstack([self.to_ref[i], [0, 0, 1]])
        q = np.linalg.solve(M, np.array([p[0], p[1], 1.0]))
        return q[:2]


def _mask(shape, boxes, circles):
    m = np.full(shape, 255, np.uint8)
    for x0, y0, x1, y1 in boxes:
        cv2.rectangle(m, (int(x0), int(y0)), (int(x1), int(y1)), 0, -1)
    for x, y, r in circles:
        cv2.circle(m, (int(x), int(y)), int(r * 1.3), 0, -1)
    return m


def estimate(info: VideoInfo, person_boxes: np.ndarray | None = None,
             plates: np.ndarray | None = None, max_side: int = 640) -> CameraMotion:
    """person_boxes: (n, 4) x0,y0,x1,y1 per frame in full-res px (NaN ok).
    plates: (n, 3) x,y,r per frame (NaN ok). Both get masked out."""
    n = info.n_frames
    s = min(1.0, max_side / max(info.width, info.height))
    to_ref = np.tile(np.array([[1.0, 0, 0], [0, 1.0, 0]]), (n, 1, 1))
    inl = np.zeros(n, int)
    prev = None
    acc = np.eye(3)  # maps current frame -> frame 0
    for i, f in frames(info.path):
        if i >= n:
            break
        g = cv2.cvtColor(cv2.resize(f, None, fx=s, fy=s), cv2.COLOR_BGR2GRAY)
        boxes, circles = [], []
        if person_boxes is not None and np.all(np.isfinite(person_boxes[i])):
            boxes.append(person_boxes[i] * s)
        if plates is not None and np.all(np.isfinite(plates[i])):
            circles.append(plates[i] * s)
        mask = _mask(g.shape, boxes, circles)
        if prev is not None:
            pg, pmask = prev
            pts = cv2.goodFeaturesToTrack(pg, 400, 0.01, 8, mask=pmask)
            M = None
            if pts is not None and len(pts) >= 12:
                nxt, st, _ = cv2.calcOpticalFlowPyrLK(pg, g, pts, None, winSize=(21, 21), maxLevel=3)
                ok = st.ravel() == 1
                if ok.sum() >= 12:
                    # maps current-frame points to previous-frame points
                    M, inliers = cv2.estimateAffinePartial2D(nxt[ok], pts[ok], method=cv2.RANSAC,
                                                             ransacReprojThreshold=2.0)
                    if M is not None:
                        good = inliers.ravel() == 1
                        spread = np.std(pts[ok][good].reshape(-1, 2), axis=0)
                        # need many background points spread over the image in both
                        # directions; points along a single edge slide and fake motion
                        if good.sum() >= 30 and spread.min() > 0.08 * min(g.shape):
                            inl[i] = int(good.sum())
                        else:
                            M = None
            if M is None:
                M = np.array([[1.0, 0, 0], [0, 1.0, 0]])  # assume no motion this frame
            # back to full-res coordinates
            M = M.copy()
            M[:, 2] /= s
            acc = acc @ np.vstack([M, [0, 0, 1]])
            to_ref[i] = acc[:2]
        prev = (g, mask)
    return CameraMotion(to_ref, inl)


def person_boxes_from_pose(xy: np.ndarray, pad: float = 0.25) -> np.ndarray:
    """Bounding box of the landmarks per frame, padded by a fraction of its size."""
    import warnings
    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        x0, y0 = np.nanmin(xy[:, :, 0], 1), np.nanmin(xy[:, :, 1], 1)
        x1, y1 = np.nanmax(xy[:, :, 0], 1), np.nanmax(xy[:, :, 1], 1)
    w, h = x1 - x0, y1 - y0
    return np.stack([x0 - pad * w, y0 - pad * h, x1 + pad * w, y1 + pad * h], 1)

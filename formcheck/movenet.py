"""Backup body tracker for when the plate hides the lifter's head.

MediaPipe finds a person from the head and face first, so with the head behind the plate
(a back squat filmed at shoulder height) it finds nobody, even with the hips and knees in
plain view. MoveNet Thunder (Google, Apache 2.0) finds the body as a whole. It looks at a
square crop around the lifter, placed from the plate's position, about 10 times a second;
the gaps are filled in when the landmarks are smoothed.

Model: docs/models/movenet_thunder.onnx, MoveNet SinglePose Thunder v4 converted to ONNX
(see tools/convert_movenet.py). It runs on OpenCV's dnn module, here and in the browser."""
from __future__ import annotations

import os

import cv2
import numpy as np

from .pose import PoseTrack
from .video import VideoInfo, frames

MODEL = os.path.join(os.path.dirname(os.path.dirname(__file__)), "docs", "models",
                     "movenet_thunder.onnx")
SIZE = 256
# MoveNet's 17 keypoints (COCO order) -> MediaPipe's 33 landmark indices
TO_MP = (0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
MIN_SCORE = 0.1   # MoveNet's own scores run low: 0.1 is its documented "maybe there"
FULL_SCORE = 0.2  # a score this high counts as fully visible (visibility 1)
RATE_HZ = 10
# where the lifter is relative to the plate, in plate radii: crop centre below the plate's
# centre, and the crop's side. Bar on the back: the body hangs below the plate.
CROP = {"squat": (2.0, 6.5)}


def supports(lift: str) -> bool:
    return lift in CROP


def crop_matrix(cx: float, cy: float, r: float, lift: str) -> tuple[np.ndarray, float, float, float]:
    """Affine map from the frame to the model's 256x256 input, and the crop (x0, y0, side)."""
    below, side_r = CROP[lift]
    side = side_r * r
    x0, y0 = cx - side / 2, cy + below * r - side / 2
    s = SIZE / side
    return np.array([[s, 0, -x0 * s], [0, s, -y0 * s]], np.float32), x0, y0, side


def track(info: VideoInfo, lift: str, cx: np.ndarray, cy: np.ndarray, r: float,
          model_path: str = MODEL, progress=None) -> PoseTrack:
    """Run MoveNet on crops placed from the plate track (cx, cy per frame, radius r)."""
    net = cv2.dnn.readNetFromONNX(model_path)
    n = info.n_frames
    xy = np.full((n, 33, 2), np.nan)
    vis = np.zeros((n, 33))
    step = max(1, round(info.fps / RATE_HZ))
    for i, frame in frames(info.path):
        if i >= n or i % step or not (np.isfinite(cx[i]) and np.isfinite(cy[i])):
            continue
        m, x0, y0, side = crop_matrix(cx[i], cy[i], r, lift)
        img = cv2.warpAffine(frame, m, (SIZE, SIZE), flags=cv2.INTER_LINEAR,
                             borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
        net.setInput(cv2.dnn.blobFromImage(img, 1.0, (SIZE, SIZE), (0, 0, 0), swapRB=True))
        k = net.forward().reshape(17, 3)  # (y, x, score), 0..1 within the crop
        for q, j in enumerate(TO_MP):
            if k[q, 2] >= MIN_SCORE:
                xy[i, j] = (x0 + k[q, 1] * side, y0 + k[q, 0] * side)
                vis[i, j] = min(1.0, k[q, 2] / FULL_SCORE)
        if progress and i % 30 == 0:
            progress(i, n)
    fill_between_checks(vis, step)
    return PoseTrack(xy, vis)


def fill_between_checks(vis: np.ndarray, step: int) -> None:
    """Visibility on the frames between checked ones: interpolated (positions are filled
    in later, when the landmarks are smoothed)."""
    idx = np.arange(0, len(vis), step)
    if len(idx) < 2:
        return
    for j in range(vis.shape[1]):
        vis[:, j] = np.interp(np.arange(len(vis)), idx, vis[idx, j])

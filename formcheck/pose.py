"""Body tracking with MediaPipe Pose Landmarker (33 landmarks per frame)."""
from __future__ import annotations

import os
from dataclasses import dataclass

import cv2
import numpy as np

from .signals import fill_gaps, smooth
from .video import VideoInfo, frames

# MediaPipe landmark indices
NOSE = 0
L_EAR, R_EAR = 7, 8
L_SHOULDER, R_SHOULDER = 11, 12
L_ELBOW, R_ELBOW = 13, 14
L_WRIST, R_WRIST = 15, 16
L_HIP, R_HIP = 23, 24
L_KNEE, R_KNEE = 25, 26
L_ANKLE, R_ANKLE = 27, 28
L_HEEL, R_HEEL = 29, 30
L_FOOT, R_FOOT = 31, 32

SIDE = {
    "left": dict(shoulder=L_SHOULDER, elbow=L_ELBOW, wrist=L_WRIST, hip=L_HIP,
                 knee=L_KNEE, ankle=L_ANKLE, heel=L_HEEL, foot=L_FOOT),
    "right": dict(shoulder=R_SHOULDER, elbow=R_ELBOW, wrist=R_WRIST, hip=R_HIP,
                  knee=R_KNEE, ankle=R_ANKLE, heel=R_HEEL, foot=R_FOOT),
}

SKELETON = [
    (11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24), (23, 24),
    (23, 25), (25, 27), (27, 29), (29, 31), (27, 31), (24, 26), (26, 28), (28, 30),
    (30, 32), (28, 32), (0, 11), (0, 12),
]

DEFAULT_MODEL = os.path.join(os.path.dirname(os.path.dirname(__file__)), "models",
                             "pose_landmarker_full.task")
MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
             "pose_landmarker_full/float16/latest/pose_landmarker_full.task")


@dataclass
class PoseTrack:
    """Landmarks in full-resolution pixels.

    xy:  (n_frames, 33, 2) pixel coords, NaN where not detected
    vis: (n_frames, 33) visibility 0..1
    """
    xy: np.ndarray
    vis: np.ndarray

    @property
    def detected(self) -> np.ndarray:
        # any landmark: the backup tracker leaves points it can't see (e.g. the head) empty
        return ~np.all(np.isnan(self.xy[:, :, 0]), axis=1)

    @property
    def detection_rate(self) -> float:
        return float(self.detected.mean()) if len(self.xy) else 0.0

    def point(self, idx: int) -> np.ndarray:
        return self.xy[:, idx, :]

    def visible_side(self) -> str:
        """The side facing the camera: higher visibility on hip/knee/ankle/shoulder/elbow."""
        keys = ("shoulder", "elbow", "hip", "knee", "ankle")
        score = {s: np.nanmean([np.nanmean(self.vis[:, SIDE[s][k]]) for k in keys])
                 for s in SIDE}
        return max(score, key=score.get)


def _landmarker(model_path: str):
    from mediapipe.tasks.python import BaseOptions
    from mediapipe.tasks.python import vision

    if not os.path.exists(model_path):
        raise FileNotFoundError(
            f"pose model not found at {model_path}. Download it with:\n"
            f"  curl -L -o {model_path} {MODEL_URL}")
    opts = vision.PoseLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=model_path),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=1,
        min_pose_detection_confidence=0.5,
        min_pose_presence_confidence=0.5,
        min_tracking_confidence=0.5,
    )
    return vision.PoseLandmarker.create_from_options(opts)


def track_pose(info: VideoInfo, model_path: str = DEFAULT_MODEL,
               max_side: int = 960, progress=None) -> PoseTrack:
    """Run pose on every frame. Frames are downscaled to max_side for speed;
    landmarks are returned in full-resolution pixels."""
    import mediapipe as mp

    n = info.n_frames
    xy = np.full((n, 33, 2), np.nan)
    vis = np.zeros((n, 33))
    scale = min(1.0, max_side / max(info.width, info.height))
    last_ts = -1
    with _landmarker(model_path) as lm:
        for i, frame in frames(info.path):
            if i >= n:  # frame count in header can be short
                xy = np.concatenate([xy, np.full((1, 33, 2), np.nan)])
                vis = np.concatenate([vis, np.zeros((1, 33))])
            small = cv2.resize(frame, None, fx=scale, fy=scale) if scale < 1 else frame
            rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
            ts = max(last_ts + 1, int(round(i * 1000.0 / info.fps)))
            last_ts = ts
            res = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), ts)
            if res.pose_landmarks:
                pts = res.pose_landmarks[0]
                xy[i, :, 0] = [p.x * info.width for p in pts]
                xy[i, :, 1] = [p.y * info.height for p in pts]
                vis[i] = [p.visibility for p in pts]
            if progress and i % 30 == 0:
                progress(i, n)
    return PoseTrack(xy, vis)


def smooth_pose(track: PoseTrack, fps: float, window_s: float = 0.2) -> PoseTrack:
    """Fill short dropouts (<0.25 s) and smooth each coordinate."""
    xy = track.xy.copy()
    max_gap = int(0.25 * fps)
    for j in range(xy.shape[1]):
        for c in range(2):
            xy[:, j, c] = smooth(fill_gaps(xy[:, j, c], max_gap), fps, window_s)
    return PoseTrack(xy, track.vis)


def detect_image(image_bgr: np.ndarray, model_path: str = DEFAULT_MODEL):
    """Single-image detection (used by tests / quick checks). Returns (33,2) px or None."""
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions
    from mediapipe.tasks.python import vision

    opts = vision.PoseLandmarkerOptions(base_options=BaseOptions(model_asset_path=model_path),
                                        running_mode=vision.RunningMode.IMAGE)
    with vision.PoseLandmarker.create_from_options(opts) as lm:
        rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
        res = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
    if not res.pose_landmarks:
        return None
    h, w = image_bgr.shape[:2]
    return np.array([[p.x * w, p.y * h] for p in res.pose_landmarks[0]])

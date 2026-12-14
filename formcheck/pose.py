"""Body tracking with MediaPipe Pose Landmarker (33 landmarks per frame)."""
from __future__ import annotations

import os
from dataclasses import dataclass

import cv2
import numpy as np

from .signals import fill_gaps, smooth
from .video import VideoInfo, frames, read_frame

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


# Finding the lifter among other people in view. The tracker follows one person, and can
# lock onto someone in the background. So first everyone is found in frames spread over
# the video, the lifter is picked out, and if anyone else is in view, tracking runs on a
# strip of the frame around the lifter only. (Tracking everyone in every frame tracks
# the lifter worse.) A lifter hanging from a bar (arms over the face) is hard to find,
# hence the lower threshold for this search.
MAX_PEOPLE = 4
SEARCH_CONF = 0.3
N_SAMPLES = 24


def sample_indices(n: int, n_samples: int = N_SAMPLES) -> list[int]:
    m = min(n_samples, n)
    return [(k * (n - 1)) // max(1, m - 1) for k in range(m)]


def _center_size(xy: np.ndarray):
    """Torso centre and length (shoulder midpoint to hip midpoint) of one person."""
    sh = (xy[L_SHOULDER] + xy[R_SHOULDER]) / 2
    hp = (xy[L_HIP] + xy[R_HIP]) / 2
    return (sh + hp) / 2, float(np.hypot(*(sh - hp)))


def _group_people(samples: list) -> list:
    """samples: per sampled frame, a list of people ((33,2) px). Groups them across the
    samples by where they are; each group is a list of (sample, centre, size, xy)."""
    groups = []
    for k, people in enumerate(samples):
        seen = []
        for xy in people:
            c, s = _center_size(xy)
            if not np.isfinite(s) or s < 1:
                continue
            # MediaPipe sometimes returns the same person twice: keep the first
            if any(np.hypot(*(c - q)) <= 0.5 * s for q in seen):
                continue
            seen.append(c)
            best, bd = None, np.inf
            for g in groups:
                if g[-1][0] == k:
                    continue  # one entry per group per frame
                gc, gs = g[-1][1], max(g[-1][2], s)
                dx, dy = abs(c[0] - gc[0]), abs(c[1] - gc[1])
                if dx < 0.75 * gs and dy < 3 * gs and dx + dy < bd:
                    best, bd = g, dx + dy
            if best is None:
                groups.append([(k, c, s, xy)])
            else:
                best.append((k, c, s, xy))
    return groups


def lifter_strip(samples: list, width: float):
    """Scores each group of people: seen often, big (near the camera), moving (the lifter
    goes up and down; someone resting doesn't), near the middle of the frame. If anyone
    else was seen beside the lifter (in two or more samples), returns the strip of the
    frame (x0, x1) that holds the lifter and keeps others out as far as it can; else None."""
    groups = _group_people(samples)
    if len(groups) < 2:
        return None

    def score(g):
        size = float(np.median([e[2] for e in g]))
        ys = [e[1][1] for e in g]
        travel = (np.percentile(ys, 90) - np.percentile(ys, 10)) / size
        mid = abs(float(np.median([e[1][0] for e in g])) - width / 2) / (width / 2)
        return len(g) * size * (1 + travel) * (1 - 0.5 * min(1.0, mid))

    lifter = max(groups, key=score)
    xs = np.concatenate([e[3][:, 0] for e in lifter])
    lo, hi = float(np.nanmin(xs)), float(np.nanmax(xs))
    # others: seen twice or more, beside the space the lifter takes up (a lifter lying on
    # a bench can be found twice, shifted along the body; someone behind the lifter can't
    # be cropped out anyway)
    others = [g for g in groups if g is not lifter and len(g) >= 2
              and not lo <= float(np.median([e[1][0] for e in g])) <= hi]
    if not others:
        return None
    cx = float(np.median([e[1][0] for e in lifter]))
    pad = max(0.5 * (hi - lo), float(np.median([e[2] for e in lifter])))
    x0, x1 = max(0.0, lo - pad), min(float(width), hi + pad)
    # stop halfway to anyone else beside the lifter (never cutting into the lifter)
    for g in others:
        ox = float(np.median([e[1][0] for e in g]))
        if ox < cx:
            x0 = max(x0, min(lo, (ox + lo) / 2))
        else:
            x1 = min(x1, max(hi, (ox + hi) / 2))
    if x1 - x0 > 0.9 * width:
        return None
    return int(x0), int(np.ceil(x1))


def find_lifter_strip(info: VideoInfo, model_path: str = DEFAULT_MODEL, max_side: int = 960):
    """Finds everyone in frames spread over the video; see lifter_strip."""
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions
    from mediapipe.tasks.python import vision

    opts = vision.PoseLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=model_path),
        running_mode=vision.RunningMode.IMAGE, num_poses=MAX_PEOPLE,
        min_pose_detection_confidence=SEARCH_CONF, min_pose_presence_confidence=0.5)
    scale = min(1.0, max_side / max(info.width, info.height))
    samples = []
    with vision.PoseLandmarker.create_from_options(opts) as lm:
        for i in sample_indices(info.n_frames):
            try:
                frame = read_frame(info.path, i)
            except IndexError:  # frame count in header can be long
                continue
            small = cv2.resize(frame, None, fx=scale, fy=scale) if scale < 1 else frame
            res = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB,
                                     data=cv2.cvtColor(small, cv2.COLOR_BGR2RGB)))
            samples.append([np.array([[p.x * info.width, p.y * info.height] for p in pts])
                            for pts in res.pose_landmarks])
    return lifter_strip(samples, info.width)


def track_pose(info: VideoInfo, model_path: str = DEFAULT_MODEL,
               max_side: int = 960, progress=None, strip=None) -> PoseTrack:
    """Run pose on every frame. Frames are downscaled to max_side for speed;
    landmarks are returned in full-resolution pixels. strip: (x0, x1), track only in
    that part of the frame (see find_lifter_strip)."""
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
            x0, cw = 0, info.width
            if strip is not None:
                x0, cw = strip[0], strip[1] - strip[0]
                frame = frame[:, strip[0]:strip[1]]
            small = cv2.resize(frame, None, fx=scale, fy=scale) if scale < 1 else frame
            rgb = cv2.cvtColor(np.ascontiguousarray(small), cv2.COLOR_BGR2RGB)
            ts = max(last_ts + 1, int(round(i * 1000.0 / info.fps)))
            last_ts = ts
            res = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), ts)
            if res.pose_landmarks:
                pts = res.pose_landmarks[0]
                xy[i, :, 0] = [x0 + p.x * cw for p in pts]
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

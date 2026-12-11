"""Render the annotated video: skeleton, bar path, live speed, rep scores."""
from __future__ import annotations

import os
import shutil
import subprocess

import cv2
import numpy as np

from .pose import SKELETON, PoseTrack
from .video import VideoInfo, frames

GREEN, AMBER, RED = (80, 200, 80), (0, 190, 255), (60, 60, 230)
WHITE, BLACK, CYAN = (255, 255, 255), (0, 0, 0), (255, 220, 0)


def _color(score):
    if score is None:
        return WHITE
    return GREEN if score >= 80 else AMBER if score >= 50 else RED


def _text(img, s, org, scale, color=WHITE, thick=2):
    cv2.putText(img, s, org, cv2.FONT_HERSHEY_SIMPLEX, scale, BLACK, thick + 3, cv2.LINE_AA)
    cv2.putText(img, s, org, cv2.FONT_HERSHEY_SIMPLEX, scale, color, thick, cv2.LINE_AA)


def _pt(p):
    return None if not np.all(np.isfinite(p)) else (int(p[0]), int(p[1]))


def render(info: VideoInfo, out_path: str, lift_name: str, series, reps: list[dict],
           pose: PoseTrack | None, midfoot_x: float | None, speed_unit: str, cam=None) -> str:
    """series / midfoot_x are in analysis coordinates (camera-steadied if cam is given);
    pose is in original frame coordinates."""
    h, w = info.height, info.width
    s = h / 1080.0 * 1.2
    tmp = out_path + ".tmp.mp4"
    vw = cv2.VideoWriter(tmp, cv2.VideoWriter_fourcc(*"mp4v"), info.fps, (w, h))
    rep_of = np.full(info.n_frames + 10, -1)
    for k, r in enumerate(reps):
        rep_of[r["start"]:r["end"] + 1] = k
    done_scores: list = []

    def to_frame(i, pts):
        """analysis coords -> frame i pixels"""
        pts = np.asarray(pts, float).reshape(-1, 2)
        if cam is None:
            return pts
        A, t = cam.to_ref[i, :, :2], cam.to_ref[i, :, 2]
        return (pts - t) @ np.linalg.inv(A).T

    for i, f in frames(info.path):
        if i >= len(series.y):
            break
        # skeleton
        if pose is not None and np.isfinite(pose.xy[i, 0, 0]):
            for a, b in SKELETON:
                pa, pb = _pt(pose.xy[i, a]), _pt(pose.xy[i, b])
                if pa and pb:
                    cv2.line(f, pa, pb, (230, 230, 230), max(2, int(3 * s)), cv2.LINE_AA)
            for j in range(11, 33):
                p = _pt(pose.xy[i, j])
                if p:
                    cv2.circle(f, p, max(3, int(4 * s)), CYAN, -1, cv2.LINE_AA)
        # mid-foot line
        if midfoot_x is not None and np.isfinite(midfoot_x):
            (ax, ay), (bx, by) = to_frame(i, [[midfoot_x, 0], [midfoot_x, h]])
            for k in range(0, 36, 2):
                p0 = (int(ax + (bx - ax) * k / 36), int(ay + (by - ay) * k / 36))
                p1 = (int(ax + (bx - ax) * (k + 1) / 36), int(ay + (by - ay) * (k + 1) / 36))
                cv2.line(f, p0, p1, (200, 200, 200), 1, cv2.LINE_AA)
        # bar path for the current rep (or the last 2 s)
        k = rep_of[i]
        lo = reps[k]["start"] if k >= 0 else max(0, i - int(2 * info.fps))
        path = np.stack([series.x[lo:i + 1], series.y[lo:i + 1]], 1)
        path = path[np.all(np.isfinite(path), 1)]
        path = to_frame(i, path).astype(np.int32) if len(path) else path.astype(np.int32)
        if len(path) > 1:
            cv2.polylines(f, [path], False, CYAN, max(2, int(4 * s)), cv2.LINE_AA)
        p = _pt(to_frame(i, [series.x[i], series.y[i]])[0])
        if p:
            cv2.circle(f, p, max(5, int(9 * s)), (0, 0, 255), -1, cv2.LINE_AA)
        # completed reps
        while len(done_scores) < len(reps) and i >= reps[len(done_scores)]["end"]:
            done_scores.append(reps[len(done_scores)])
        # HUD
        pad = int(20 * s)
        _text(f, lift_name.upper(), (pad, int(45 * s)), 1.1 * s)
        cur = k + 1 if k >= 0 else len(done_scores)
        _text(f, f"Rep {cur}/{len(reps)}", (pad, int(90 * s)), 1.0 * s)
        v = series.vy[i]
        if np.isfinite(v):
            _text(f, f"{v:+.2f} {speed_unit}", (pad, int(135 * s)), 0.9 * s, CYAN)
        y = int(185 * s)
        for n, r in enumerate(done_scores[-8:], start=max(1, len(done_scores) - 7)):
            sc = r.get("score")
            _text(f, f"#{n}: {sc if sc is not None else '-'}  {r['mean_con_vel']:.2f} {speed_unit}",
                  (pad, y), 0.75 * s, _color(sc))
            y += int(36 * s)
        # cue for a rep that just finished (shown for 1.5 s)
        if done_scores and i - done_scores[-1]["end"] < 1.5 * info.fps:
            bad = [c for c in done_scores[-1]["checks"] if c["status"] in ("fix", "borderline")]
            if bad:
                _text(f, bad[0]["label"] + ": " + bad[0]["status"], (pad, h - int(40 * s)),
                      0.8 * s, _color(0 if bad[0]["status"] == "fix" else 60))
        vw.write(f)
    vw.release()
    # re-encode to H.264 so it plays in browsers / phones
    if shutil.which("ffmpeg"):
        r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp, "-c:v", "libx264",
                            "-pix_fmt", "yuv420p", "-crf", "23", "-movflags", "+faststart", out_path])
        if r.returncode == 0:
            os.remove(tmp)
            return out_path
    os.replace(tmp, out_path)
    return out_path

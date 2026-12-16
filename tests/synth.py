"""Synthetic test videos with known ground truth."""
from __future__ import annotations

import os

import cv2
import numpy as np

HERE = os.path.dirname(__file__)
PERSON = os.path.join(HERE, "data", "person.jpg")


def rep_curve(n_frames, fps, n_reps, amp, rest_s=1.0, rep_s=2.0):
    """0 at rest, rising to amp at the middle of each rep (cosine)."""
    d = np.zeros(n_frames)
    t0 = int(rest_s * fps)
    L = int(rep_s * fps)
    for k in range(n_reps):
        s = t0 + k * (L + int(0.6 * fps))
        idx = np.arange(L)
        d[s:s + L] = amp * 0.5 * (1 - np.cos(2 * np.pi * idx / L))
    return d


def draw_plate(img, cx, cy, r):
    cv2.circle(img, (int(cx), int(cy)), int(r), (30, 30, 30), -1, cv2.LINE_AA)
    cv2.circle(img, (int(cx), int(cy)), int(r), (200, 200, 200), max(2, int(r * 0.06)), cv2.LINE_AA)
    cv2.circle(img, (int(cx), int(cy)), int(r * 0.15), (170, 170, 170), -1, cv2.LINE_AA)


def plate_video(path, n_reps=3, fps=30, size=(960, 540), r=55, amp=120, drift=0, hard=False):
    """Plate only, no person. Returns ground truth dict."""
    w, h = size
    n = int((1.0 + n_reps * 2.6 + 1.0) * fps)
    d = rep_curve(n, fps, n_reps, amp)
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    base = (w * 0.5, h * 0.3)
    for i in range(n):
        img = np.full((h, w, 3), (110, 120, 125), np.uint8)
        cv2.rectangle(img, (0, int(h * 0.9)), (w, h), (60, 70, 70), -1)
        if hard:
            # a stored plate on the wall (same size, never moves) + clutter
            draw_plate(img, w * 0.15, h * 0.35, r)
            cv2.rectangle(img, (int(w * 0.7), int(h * 0.2)), (int(w * 0.8), int(h * 0.85)), (80, 80, 90), -1)
        draw_plate(img, base[0] + drift * d[i] / amp, base[1] + d[i], r)
        if hard:
            # motion blur proportional to speed, sensor noise
            v = abs(d[min(i + 1, n - 1)] - d[i])
            k = int(min(15, 1 + v))
            if k > 1:
                ker = np.zeros((k, k), np.float32); ker[:, k // 2] = 1.0 / k
                img = cv2.filter2D(img, -1, ker)
            noise = np.random.default_rng(i).normal(0, 8, img.shape)
            img = np.clip(img + noise, 0, 255).astype(np.uint8)
        vw.write(img)
    vw.release()
    return {"n_reps": n_reps, "rom_m": amp * 0.225 / r, "radius": r, "fps": fps, "n": n}


def person_video(path, n_reps=3, fps=30, size=(1280, 720), r=50, amp=110):
    """The sample person photo moving up and down with a plate fixed to them."""
    w, h = size
    person = cv2.imread(PERSON)
    ph = int(h * 0.75)
    person = cv2.resize(person, (int(person.shape[1] * ph / person.shape[0]), ph))
    n = int((1.0 + n_reps * 2.6 + 1.0) * fps)
    d = rep_curve(n, fps, n_reps, amp)
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    x0 = (w - person.shape[1]) // 2
    for i in range(n):
        img = np.full((h, w, 3), (200, 190, 170), np.uint8)
        y0 = int(h * 0.05 + d[i])
        y1 = min(h, y0 + ph)
        img[y0:y1, x0:x0 + person.shape[1]] = person[: y1 - y0]
        # plate at the lifter's upper back (approx. relative to the photo)
        draw_plate(img, x0 + person.shape[1] * 0.62, y0 + ph * 0.38, r)
        vw.write(img)
    vw.release()
    return {"n_reps": n_reps, "rom_m": amp * 0.225 / r, "radius": r, "fps": fps, "n": n}


def gimbal_video(path, n_reps=3, fps=30, size=(720, 1280), r=110, amp=330, follow=0.6):
    """Plate in front of a textured gym-like background; the camera tilts to follow
    the bar (follow=0.6 cancels 60% of its on-screen motion) and zooms slightly."""
    w, h = size
    rng = np.random.default_rng(1)
    big = np.full((h * 2, w * 2, 3), 140, np.uint8)
    for _ in range(900):  # clutter: racks, plates on the wall, posters
        x, y = rng.integers(0, w * 2), rng.integers(0, h * 2)
        c = tuple(int(v) for v in rng.integers(30, 230, 3))
        if rng.random() < 0.7:
            cv2.rectangle(big, (x, y), (x + rng.integers(10, 80), y + rng.integers(10, 80)), c, -1)
        else:
            cv2.line(big, (x, y), (x + rng.integers(-90, 90), y + rng.integers(-90, 90)), c, 3)
    n = int((1.0 + n_reps * 2.6 + 1.0) * fps)
    d = rep_curve(n, fps, n_reps, amp)
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(n):
        cam_dy = follow * d[i]                 # camera tilts down with the bar
        zoom = 1.0 + 0.03 * d[i] / amp         # and zooms in a little
        M = np.array([[zoom, 0, -w / 2 * zoom + w / 2 - 0], [0, zoom, -(h / 2 + cam_dy) * zoom + h / 2]])
        M[:, 2] += [-w / 2 * 0, 0]
        world = big[h // 2: h // 2 + h * 1, w // 2: w // 2 + w].copy()
        # draw the plate in world coords, then view the world through the camera
        world_full = big.copy()
        draw_plate(world_full, w // 2 + w * 0.5, h // 2 + h * 0.35 + d[i], r)
        Mf = M.copy()
        Mf[:, 2] -= M[:, :2] @ np.array([w // 2, h // 2])
        img = cv2.warpAffine(world_full, Mf, (w, h))
        vw.write(img)
    vw.release()
    return {"n_reps": n_reps, "rom_m": amp * 0.225 / r, "radius": r, "fps": fps, "n": n}


def bar_end_video(path, n_reps=3, fps=30, size=(540, 960), amp=260, drift=0):
    """An empty bar seen end-on at an angle: a steel sleeve with an end cap moving up and
    down over a busy background (stored plates, a rack, noise). Returns ground truth
    (tip positions per frame)."""
    w, h = size
    n = int((1.0 + n_reps * 2.6 + 1.0) * fps)
    d = rep_curve(n, fps, n_reps, amp)
    rng = np.random.default_rng(7)
    bg = rng.normal(115, 25, (h, w, 3)).clip(0, 255).astype(np.uint8)
    bg = cv2.GaussianBlur(bg, (5, 5), 0)
    cv2.rectangle(bg, (int(w * 0.75), 0), (int(w * 0.82), h), (40, 40, 45), -1)  # rack upright
    draw_plate(bg, w * 0.2, h * 0.75, 70)                                          # stored plate
    tips = np.zeros((n, 2))
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(n):
        img = bg.copy()
        tx, ty = w * 0.55 + drift * d[i] / amp, h * 0.3 + d[i]
        tips[i] = tx, ty
        # sleeve: from the tip back up-left out of view, then the end cap
        p0 = np.array([tx, ty]); u = np.array([-0.8, -0.35]); u /= np.linalg.norm(u)
        nrm = np.array([-u[1], u[0]]) * 16
        poly = np.array([p0 + nrm, p0 - nrm, p0 - nrm + u * 600, p0 + nrm + u * 600], np.int32)
        cv2.fillPoly(img, [poly], (175, 178, 182))
        cv2.line(img, tuple((p0 + nrm * 0.4).astype(int)), tuple((p0 + nrm * 0.4 + u * 600).astype(int)), (225, 228, 232), 4)
        cv2.ellipse(img, (int(tx), int(ty)), (12, 17), 20, 0, 360, (150, 150, 145), -1)
        cv2.ellipse(img, (int(tx), int(ty)), (12, 17), 20, 0, 360, (90, 90, 95), 3)
        vw.write(img)
    vw.release()
    return {"n_reps": n_reps, "tips": tips, "fps": fps, "n": n}

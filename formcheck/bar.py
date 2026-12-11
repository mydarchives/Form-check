"""Bar tracking by following the end of a weight plate (Hough circles)."""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .signals import fill_gaps, smooth
from .video import VideoInfo, frames

PLATE_DIAMETER_M = 0.45  # standard 45 lb / 20 kg bumper and most iron plates


@dataclass
class BarTrack:
    x: np.ndarray          # px, smoothed
    y: np.ndarray          # px, smoothed
    r: np.ndarray          # detected radius per frame (raw, NaN if missed)
    found: np.ndarray      # bool per frame: circle actually detected (not interpolated)
    source: str            # "plate" or "wrist"
    raw: np.ndarray | None = None  # (n, 3) unsmoothed x, y, r

    @property
    def radius_px(self) -> float:
        return float(np.nanmedian(self.r)) if np.any(~np.isnan(self.r)) else float("nan")

    @property
    def hit_rate(self) -> float:
        return float(self.found.mean()) if len(self.found) else 0.0


# The hands hold the bar, so the plate centre stays within about a radius of the wrists in
# every barbell lift (wider grips on squats included); 2.5 leaves room for pose noise.
MAX_HAND_DIST = 2.5


def _gray(frame: np.ndarray) -> np.ndarray:
    g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    return cv2.medianBlur(g, 5)


def _hough(gray, rmin, rmax, min_dist, param2=40):
    c = cv2.HoughCircles(gray, cv2.HOUGH_GRADIENT, dp=1.2, minDist=min_dist,
                         param1=100, param2=param2, minRadius=int(rmin), maxRadius=int(rmax))
    return [] if c is None else c[0]


def find_seed(info: VideoInfo, n_samples: int = 24, hint_xy=None,
              r_range: tuple[float, float] | None = None) -> tuple[float, float, float] | None:
    """Find the plate automatically: the largest circle that keeps showing up at a
    consistent size across sampled frames. hint_xy (e.g. the lifter's wrist) breaks ties;
    r_range (px) limits plausible radii, e.g. from the lifter's torso length."""
    h = min(info.width, info.height)
    rmin, rmax = r_range if r_range else (0.05 * h, 0.32 * h)
    step = max(1, info.n_frames // n_samples)
    cands = []  # (frame, x, y, r, ring)
    for i, frame in frames(info.path):
        if i % step:
            continue
        g = _gray(frame)
        mag = _grad_mag(g)
        for x, y, r in _hough(g, rmin, rmax, min_dist=rmin * 2, param2=30):
            cands.append((i, x, y, r, ring_coverage(mag, x, y, r)))
    if not cands:
        return None
    cands = np.array(cands)
    n_frames_sampled = len(np.unique(cands[:, 0]))
    best, best_score = None, -1.0
    for _, x, y, r, ring in cands:
        # support: how many sampled frames have a circle of similar radius within one
        # radius horizontally (the bar moves mostly vertically)
        sim = cands[(np.abs(cands[:, 3] - r) < 0.12 * r) & (np.abs(cands[:, 1] - x) < 1.5 * r)]
        support = len(np.unique(sim[:, 0])) / n_frames_sampled
        # a real plate has an edge all the way round; texture makes partial arcs
        score = support * np.median(sim[:, 4]) ** 2
        # the bar moves; a clock or a plate on a storage rack doesn't
        moving = min(1.0, float(np.std(sim[:, 2])) / (0.3 * r))
        score *= 0.2 + 0.8 * moving
        if hint_xy is not None and np.all(np.isfinite(hint_xy)):
            score *= 1.0 / (1.0 + 0.25 * np.hypot(x - hint_xy[0], y - hint_xy[1]) / r)
        if score > best_score:
            best_score, best = score, (float(np.median(sim[:, 1])), float(np.median(sim[:, 2])),
                                       float(np.median(sim[:, 3])))
    if best_score < 0.05:
        return None
    return best


def _grad_mag(gray: np.ndarray) -> np.ndarray:
    g = gray.astype(np.float32)
    return cv2.magnitude(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))


def ring_coverage(mag: np.ndarray, x: float, y: float, r: float, n: int = 64) -> float:
    """Fraction of directions with a clear edge at radius r (+-6%)."""
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    radii = np.linspace(0.94 * r, 1.06 * r, 7)
    px = (x + np.outer(np.cos(th), radii)).astype(np.float32)
    py = (y + np.outer(np.sin(th), radii)).astype(np.float32)
    inside = (px >= 0) & (px < mag.shape[1]) & (py >= 0) & (py < mag.shape[0])
    vals = cv2.remap(mag, px, py, cv2.INTER_LINEAR)
    peak = np.where(inside, vals, 0).max(axis=1)
    thr = max(60.0, 0.25 * float(np.percentile(peak, 90)))
    return float((peak > thr).mean())


def relocate(frame: np.ndarray, r: float, near=None) -> tuple[float, float, float] | None:
    """Search the whole frame for a plate of about radius r (full ring edge, best wins).
    near: where the plate should be (the lifter's hands); far-away circles such as
    ceiling lights are penalised and anything over MAX_HAND_DIST radii away is ignored."""
    g = _gray(frame)
    mag = _grad_mag(g)
    best, best_s = None, 0.0
    for x, y, cr in _hough(g, 0.85 * r, 1.15 * r, min_dist=r, param2=25):
        cov = ring_coverage(mag, x, y, cr)
        if cov < 0.5:  # not a full ring: texture, a partial arc, an occluded plate
            continue
        sc = cov
        if near is not None and np.all(np.isfinite(near)):
            dist = np.hypot(x - near[0], y - near[1]) / r
            if dist > MAX_HAND_DIST:
                continue
            sc /= 1.0 + dist
        if sc > best_s:
            best, best_s = (float(x), float(y), float(cr)), sc
    return best


def track_plate(info: VideoInfo, seed: tuple[float, float, float], progress=None,
                hint: np.ndarray | None = None) -> BarTrack:
    """Track the plate frame-by-frame in a window around its last position.

    The seed gives the plate's size and typical position; its position in the first
    frame is found by searching the whole frame, and after ~0.5 s of misses the plate
    is searched for again everywhere (camera moved, or someone walked in front).
    hint: (n, 2) per-frame position the plate should be near (the lifter's wrists);
    a tracked circle that strays over MAX_HAND_DIST radii from it is dropped and searched for again."""
    n = info.n_frames
    xs, ys, rs = (np.full(n, np.nan) for _ in range(3))
    px, py, pr = seed
    if hint is not None:
        # wrists are noisy (hands behind the head, occlusion): use a 1 s running median
        from scipy.ndimage import median_filter
        hint = np.asarray(hint, float).copy()
        k = max(3, int(info.fps) | 1)
        for c in range(2):
            col = hint[:, c]
            ok = np.isfinite(col)
            if ok.sum() > k:
                col[ok] = median_filter(col[ok], size=k, mode="nearest")
    miss = 0
    lost = True  # need a full-frame search before trusting the window
    relocate_after = max(3, int(0.5 * info.fps))
    for i, frame in frames(info.path):
        if i >= n:
            xs, ys, rs = (np.append(a, np.nan) for a in (xs, ys, rs))
            n += 1
        h_i = hint[i] if hint is not None and i < len(hint) and np.all(np.isfinite(hint[i])) else None
        if lost or miss >= relocate_after:
            found_at = relocate(frame, pr, near=h_i if h_i is not None else (px, py))
            if found_at is None:
                miss += 1
                continue
            px, py, _ = found_at
            lost, miss = False, 0
        win = pr * (1.6 + 0.5 * min(miss, 6))
        x0, y0 = int(max(0, px - win - pr)), int(max(0, py - win - pr))
        x1 = int(min(frame.shape[1], px + win + pr))
        y1 = int(min(frame.shape[0], py + win + pr))
        roi = _gray(frame[y0:y1, x0:x1])
        best = None
        for p2 in (40, 30, 22):
            cs = list(_hough(roi, pr * 0.85, pr * 1.15, min_dist=pr, param2=p2))
            if cs:
                cs.sort(key=lambda c: np.hypot(c[0] + x0 - px, c[1] + y0 - py))
                best = cs[0]
                break
        if best is not None:
            cx, cy, cr = best[0] + x0, best[1] + y0, best[2]
            strayed = h_i is not None and np.hypot(cx - h_i[0], cy - h_i[1]) > MAX_HAND_DIST * pr
            if strayed:
                lost = True
            elif np.hypot(cx - px, cy - py) <= win:
                xs[i], ys[i], rs[i] = cx, cy, cr
                px, py = cx, cy
                # follow slow radius changes (zoom), but never drift far from the seed size
                pr = float(np.clip(0.8 * pr + 0.2 * cr, 0.7 * seed[2], 1.4 * seed[2]))
                miss = 0
                continue
        miss += 1
        if progress and i % 30 == 0:
            progress(i, n)
    found = ~np.isnan(xs)
    refined = refine_radius(info, xs, ys, rs)
    if refined is not None:
        # keep per-frame changes (zoom) but correct the Hough bias
        rs = rs * (refined / np.nanmedian(rs[found]))
    return make_track(xs, ys, rs, info.fps, "plate")


def make_track(xs, ys, rs, fps, source) -> BarTrack:
    found = ~np.isnan(xs)
    gap = int(0.3 * fps)
    x = smooth(fill_gaps(xs, gap), fps)
    y = smooth(fill_gaps(ys, gap), fps)
    t = BarTrack(x, y, rs, found, source)
    t.raw = np.stack([xs, ys, rs], 1)
    return t


def refine_radius(info: VideoInfo, xs, ys, rs, n_frames: int = 15) -> float | None:
    """Hough radii are quantized and tend to land inside the rim. Measure the outer
    edge directly: along 64 rays from the centre, take the strongest intensity edge
    within +-20% of the Hough radius, then the median over rays and frames."""
    idx = np.where(~np.isnan(xs))[0]
    if len(idx) == 0:
        return None
    pick = set(idx[np.linspace(0, len(idx) - 1, min(n_frames, len(idx))).astype(int)].tolist())
    th = np.linspace(0, 2 * np.pi, 64, endpoint=False)
    est = []
    for i, frame in frames(info.path):
        if i not in pick:
            continue
        g = cv2.GaussianBlur(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (3, 3), 0).astype(float)
        r0 = rs[i]
        radii = np.linspace(0.8 * r0, 1.2 * r0, 80)
        px = xs[i] + np.outer(np.cos(th), radii)
        py = ys[i] + np.outer(np.sin(th), radii)
        ok = (px >= 0) & (px < g.shape[1] - 1) & (py >= 0) & (py < g.shape[0] - 1)
        prof = np.where(ok, cv2.remap(g.astype(np.float32), px.astype(np.float32),
                                      py.astype(np.float32), cv2.INTER_LINEAR), np.nan)
        grad = np.abs(np.diff(prof, axis=1))
        good_rays = np.all(np.isfinite(grad), axis=1)
        if good_rays.sum() < 16:
            continue
        grad = grad[good_rays]
        # outermost edge that is at least half as strong as the ray's strongest edge
        best = []
        for row in grad:
            strong = np.where(row >= 0.5 * row.max())[0]
            best.append(radii[strong[-1]] + (radii[1] - radii[0]) / 2)
        est.append(np.median(best))
        if len(est) >= n_frames:
            break
    return float(np.median(est)) if est else None


def from_wrists(wrist_xy: np.ndarray, fps: float) -> BarTrack:
    """Fallback when no plate is visible: the hands hold the bar."""
    return make_track(wrist_xy[:, 0], wrist_xy[:, 1], np.full(len(wrist_xy), np.nan), fps, "wrist")


def stabilize(track: BarTrack, cam, fps: float) -> BarTrack:
    """Re-express the raw track in the camera-steady (frame 0) coordinates."""
    raw = track.raw
    xy = cam.apply(raw[:, :2])
    r = raw[:, 2] * cam.scale()
    return make_track(xy[:, 0], xy[:, 1], r, fps, track.source)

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


def _near_dist(x: float, y: float, pts) -> float | None:
    """Distance from (x, y) to the nearest of several points (e.g. both wrists), or None."""
    if pts is None:
        return None
    pts = np.atleast_2d(np.asarray(pts, float))
    ok = np.all(np.isfinite(pts), axis=1)
    if not ok.any():
        return None
    return float(np.min(np.hypot(pts[ok, 0] - x, pts[ok, 1] - y)))


def _gray(frame: np.ndarray) -> np.ndarray:
    g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    return cv2.medianBlur(g, 5)


def _hough(gray, rmin, rmax, min_dist, param2=40):
    c = cv2.HoughCircles(gray, cv2.HOUGH_GRADIENT, dp=1.2, minDist=min_dist,
                         param1=100, param2=param2, minRadius=int(rmin), maxRadius=int(rmax))
    return [] if c is None else c[0]


# with no hint of the plate's size, the whole-frame circle search runs on frames scaled
# down to this short side: about 10x faster, and the tracker refines the plate afterwards
SEED_SIDE = 360


def find_seed(info: VideoInfo, n_samples: int = 24, hint_xy=None,
              r_range: tuple[float, float] | None = None) -> tuple[float, float, float] | None:
    """Find the plate automatically: the largest circle that keeps showing up at a
    consistent size across sampled frames. hint_xy (the lifter's wrists, one or several
    points; the nearest counts) breaks ties;
    r_range (px) limits plausible radii, e.g. from the lifter's torso length."""
    h = min(info.width, info.height)
    rmin, rmax = r_range if r_range else (0.05 * h, 0.32 * h)
    sc = 1.0 if r_range else min(1.0, SEED_SIDE / h)
    step = max(1, info.n_frames // n_samples)
    cands = []  # (frame, x, y, r, ring)
    for i, frame in frames(info.path):
        if i % step:
            continue
        g = _gray(frame)
        mag = _grad_mag(g)
        gs = g if sc == 1.0 else cv2.resize(g, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
        for x, y, r in _hough(gs, rmin * sc, rmax * sc, min_dist=rmin * 2 * sc, param2=30):
            x, y, r = x / sc, y / sc, r / sc
            cands.append((i, x, y, r, ring_coverage(mag, x, y, r)))
    if not cands:
        return None
    cands = np.array(cands)
    n_frames_sampled = len(np.unique(cands[:, 0]))
    best, best_score = None, -1.0
    no_hands = _near_dist(0.0, 0.0, hint_xy) is None
    for _, x, y, r, ring in cands:
        # support: how many sampled frames have a circle of similar radius within one
        # radius horizontally (the bar moves mostly vertically)
        sim = cands[(np.abs(cands[:, 3] - r) < 0.12 * r) & (np.abs(cands[:, 1] - x) < 1.5 * r)]
        support = len(np.unique(sim[:, 0])) / n_frames_sampled
        if no_hands:
            # no hands to go on: follow one circle, the similar circle nearest this one in
            # each frame. Pooling them all lets a busy background (a wall of stored plates)
            # look like one moving plate and blur the real plate's edge score
            sim = np.array([fs[np.argmin(np.hypot(fs[:, 1] - x, fs[:, 2] - y))]
                            for fs in (sim[sim[:, 0] == f] for f in np.unique(sim[:, 0]))])
        # a real plate has an edge all the way round; texture makes partial arcs
        score = support * np.median(sim[:, 4]) ** 2
        # the bar moves; a clock or a plate on a storage rack doesn't
        moving = min(1.0, float(np.std(sim[:, 2])) / (0.3 * r))
        score *= 0.2 + 0.8 * moving
        d = _near_dist(x, y, hint_xy)
        if d is not None:
            score *= 1.0 / (1.0 + 0.25 * d / r)
        if score > best_score:
            best_score, best = score, (float(np.median(sim[:, 1])), float(np.median(sim[:, 2])),
                                       float(np.median(sim[:, 3])))
    if best_score < 0.05:
        return None
    return best


# --- finding the plate from the bar: from an angled camera the bar is a long straight line
# through the hands, and the plates sit centred on it at either end. Searching only for
# circles centred on that line ignores the round shapes all over a gym.
BAR_MAX_TILT = 55  # degrees from horizontal: bars run sideways, legs and torso up and down
BAR_LINE_LIFTS = ("deadlift", "row")  # the bar hangs in the hands, in clear view


def bar_line(gray: np.ndarray, hands: np.ndarray, torso: float):
    """The longest run of collinear edge segments through the hands, at most BAR_MAX_TILT from
    horizontal: (point on it, unit direction) or None."""
    e = cv2.Canny(cv2.GaussianBlur(gray, (5, 5), 0), 50, 150)
    lines = cv2.HoughLinesP(e, 1, np.pi / 180, 40, minLineLength=max(10, int(0.25 * torso)),
                            maxLineGap=max(2, int(0.08 * torso)))
    if lines is None:
        return None
    L = lines.reshape(-1, 4).astype(float)
    tol = max(3.0, 0.03 * torso)
    best, best_len = None, 1.5 * torso  # at least this long in all
    for x1, y1, x2, y2 in L:
        u = np.array([x2 - x1, y2 - y1])
        u /= np.hypot(*u)
        if abs(u[1]) > np.sin(np.radians(BAR_MAX_TILT)):
            continue
        nrm = np.array([-u[1], u[0]])
        p0 = np.array([x1, y1])
        if min(abs(float((h - p0) @ nrm)) for h in hands) > 0.35 * torso:
            continue
        ok = (np.abs((L[:, :2] - p0) @ nrm) < tol) & (np.abs((L[:, 2:] - p0) @ nrm) < tol)
        tot = float(np.hypot(L[ok, 2] - L[ok, 0], L[ok, 3] - L[ok, 1]).sum())
        if tot > best_len:
            best_len, best = tot, (p0, u)
    return best


def circles_on_line(gray: np.ndarray, p0, u, torso: float, step: float = 3.0):
    """Circle search with the centre on the line p0 + t*u: each edge point votes for the
    centres and radii it could be on the rim of, if its edge faces that centre. Returns up
    to 6 (rim coverage 0-1, x, y, r), best first."""
    nrm = np.array([-u[1], u[0]])
    g = cv2.GaussianBlur(gray, (5, 5), 0)
    gf = g.astype(np.float32)
    gx, gy = cv2.Sobel(gf, cv2.CV_32F, 1, 0), cv2.Sobel(gf, cv2.CV_32F, 0, 1)
    ys, xs = np.nonzero(cv2.Canny(g, 40, 120))
    t = (xs - p0[0]) * u[0] + (ys - p0[1]) * u[1]
    s = (xs - p0[0]) * nrm[0] + (ys - p0[1]) * nrm[1]
    rmin, rmax = 0.3 * torso, 1.2 * torso
    keep = (np.abs(s) < rmax) & (np.abs(s) > 0.15 * rmin)  # not the bar's own edges
    if keep.sum() < 20:
        return []
    t, s, xk, yk = t[keep], s[keep], xs[keep], ys[keep]
    gt = gx[yk, xk] * u[0] + gy[yk, xk] * u[1]
    gs = gx[yk, xk] * nrm[0] + gy[yk, xk] * nrm[1]
    gm = np.hypot(gt, gs) + 1e-6
    t0s = np.arange(t.min(), t.max() + step, step)
    nr = int((rmax - rmin) / step)
    acc = np.zeros((len(t0s), nr))
    for k, t0 in enumerate(t0s):
        dt = t - t0
        r = np.hypot(dt, s)
        ok = (r >= rmin) & (r < rmin + nr * step)
        if not ok.any():
            continue
        dt, ss, rr = dt[ok], s[ok], r[ok]
        facing = np.abs(dt * gt[ok] + ss * gs[ok]) / (rr * gm[ok]) > 0.85
        # each of 64 directions counts once, so one long straight edge can't fake a circle;
        # a rim may wander one size step (a plate seen at an angle is a slight oval)
        rb = ((rr[facing] - rmin) / step).astype(int)
        ab = ((np.arctan2(ss[facing], dt[facing]) + np.pi) / (2 * np.pi) * 64).astype(int) % 64
        cell = np.zeros((nr, 64), bool)
        cell[rb, ab] = True
        c3 = cell.copy()
        c3[1:] |= cell[:-1]
        c3[:-1] |= cell[1:]
        acc[k] = c3.sum(1) / 64.0
    out = []
    for _ in range(6):
        k, j = np.unravel_index(int(np.argmax(acc)), acc.shape)
        if acc[k, j] < 0.3:
            break
        r = rmin + j * step
        x, y = p0 + t0s[k] * u
        out.append((float(acc[k, j]), float(x), float(y), float(r)))
        kk = int(0.6 * r / step)
        acc[max(0, k - kk):k + kk + 1, :] = 0
    return out


def find_seed_on_bar(info: VideoInfo, wrists: np.ndarray, torso: float,
                     n_samples: int = 24) -> tuple[float, float, float] | None:
    """The near plate, found along the bar (see bar_line). wrists: (n, 2, 2) per frame.
    None when the bar isn't seen as a line (a straight side view, where it points at the
    camera) in enough frames."""
    step = max(1, info.n_frames // n_samples)
    found = []  # (frame, angle, p0, u)
    grays = {}
    for i, frame in frames(info.path):
        if i % step or i >= len(wrists):
            continue
        hands = wrists[i]
        if not np.isfinite(hands).all():
            continue
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        line = bar_line(gray, hands, torso)
        if line is not None:
            if line[1][0] < 0:
                line = (line[0], -line[1])
            found.append((i, float(np.degrees(np.arctan2(line[1][1], line[1][0]))), *line))
            grays[i] = gray
    if len(found) < 4:
        return None
    # the bar's angle: the one most frames agree on (others caught a leg or the floor)
    ang = np.array([f[1] for f in found])
    votes = np.array([(np.abs(ang - a) < 6).sum() for a in ang])
    if votes.max() < max(4, 0.25 * len(found)):
        return None
    a0 = ang[int(np.argmax(votes))]
    picks = []
    for i, a, p0, u in found:
        if abs(a - a0) >= 6:
            continue
        cs = circles_on_line(grays[i], p0, u, torso)
        if not cs:
            continue
        # the plates at both ends are about equally complete; the near one looks bigger
        top = max(c[0] for c in cs)
        picks.append(max((c for c in cs if c[0] >= 0.9 * top), key=lambda c: c[3])[1:])
    if len(picks) < 3:
        return None
    # the same plate in most frames: the bar moves up and down through the lift, so match
    # the picks by sideways position and size, not height
    P_ = np.array(picks)  # in frame order
    support = [(np.abs(P_[:, 0] - x) < 0.3 * r) & (np.abs(P_[:, 2] - r) < 0.15 * r) for x, y, r in P_]
    k = int(np.argmax([m.sum() for m in support]))
    if support[k].sum() < max(3, 0.4 * len(picks)):
        return None
    m = support[k]
    # where it is first seen, nearest where tracking starts
    j = int(np.argmax(m))
    return float(P_[j, 0]), float(P_[j, 1]), float(np.median(P_[m, 2]))


def tap_seed(frame: np.ndarray, tx: float, ty: float) -> tuple[float, float, float] | None:
    """The plate the user pointed at: of the circles around (tx, ty) in this frame, the one
    with the most complete edge, nearer centres preferred. None if no circle is there."""
    g = _gray(frame)
    mag = _grad_mag(g)
    h = min(g.shape)
    for p2 in (30, 22):
        best, best_s = None, 0.0
        for x, y, r in _hough(g, 0.04 * h, 0.35 * h, 0.04 * h, p2):
            d = float(np.hypot(x - tx, y - ty))
            if d > 0.6 * r:
                continue
            s = ring_coverage(mag, x, y, r) / (1.0 + d / r)
            if s > best_s:
                best_s, best = s, (float(x), float(y), float(r))
        if best is not None:
            return best
    return None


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
    near: where the plate should be (the lifter's hands, or where it was last seen);
    far-away circles such as ceiling lights are penalised and anything over MAX_HAND_DIST
    radii away is ignored."""
    g = _gray(frame)
    mag = _grad_mag(g)
    best, best_s = None, 0.0
    for x, y, cr in _hough(g, 0.85 * r, 1.15 * r, min_dist=r, param2=25):
        cov = ring_coverage(mag, x, y, cr)
        if cov < 0.5:  # not a full ring: texture, a partial arc, an occluded plate
            continue
        sc = cov
        d = _near_dist(x, y, near)
        if d is not None:
            dist = d / r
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
    hint: (n, 2) or (n, k, 2) per-frame positions the plate should be near (the lifter's
    wrists; the nearest one counts, so it doesn't matter which arm is the near one);
    a tracked circle that strays over MAX_HAND_DIST radii from it is dropped and searched for again."""
    n = info.n_frames
    xs, ys, rs = (np.full(n, np.nan) for _ in range(3))
    px, py, pr = seed
    if hint is not None:
        # wrists are noisy (hands behind the head, occlusion): use a 1 s running median
        from scipy.ndimage import median_filter
        hint = np.asarray(hint, float).copy()
        if hint.ndim == 2:
            hint = hint[:, None, :]
        k = max(3, int(info.fps) | 1)
        for j in range(hint.shape[1]):
            for c in range(2):
                col = hint[:, j, c]
                ok = np.isfinite(col)
                if ok.sum() > k:
                    col[ok] = median_filter(col[ok], size=k, mode="nearest")
    seg = np.full(n, -1)  # which stretch of tracking each frame belongs to
    hand_d = np.full(n, np.nan)  # distance from the tracked circle to the nearest wrist
    cur_seg = -1
    last_i = -10 ** 9  # last frame the plate was found in
    strayed_out = False  # lost because the tracked circle left the hands
    miss = 0
    lost = True  # need a full-frame search before trusting the window
    relocate_after = max(3, int(0.5 * info.fps))
    for i, frame in frames(info.path):
        if i >= n:
            xs, ys, rs = (np.append(a, np.nan) for a in (xs, ys, rs))
            seg = np.append(seg, -1)
            hand_d = np.append(hand_d, np.nan)
            n += 1
        h_i = hint[i] if hint is not None and i < len(hint) and np.isfinite(hint[i]).all(axis=1).any() else None
        if lost or miss >= relocate_after:
            # first search: near the seed (a median over the whole clip); within a second of
            # losing it in a miss: where it was last seen (the far hand can be by another
            # circle); otherwise near the hands, or where it was last seen
            if cur_seg < 0:
                near = (seed[0], seed[1])
            elif (i - last_i <= info.fps and not strayed_out) or h_i is None:
                near = (px, py)
            else:
                near = h_i
            found_at = relocate(frame, pr, near=near)
            if found_at is None:
                miss += 1
                continue
            px, py, _ = found_at
            lost, miss = False, 0
            cur_seg += 1
        # how far the plate can move in the image in one frame: the bar moves at most ~3 m/s
        # (13 plate radii per second; the plate is 45 cm, 2 radii, across), and a camera
        # following the lifter adds its own motion, so allow about twice that
        win = pr * (max(0.8, 30.0 / info.fps) + 0.5 * min(miss, 6))
        x0, y0 = int(max(0, px - win - pr)), int(max(0, py - win - pr))
        x1 = int(min(frame.shape[1], px + win + pr))
        y1 = int(min(frame.shape[0], py + win + pr))
        roi = _gray(frame[y0:y1, x0:x1])
        best = None
        for p2 in (40, 30, 22):
            lo, hi = max(0.85 * pr, 0.8 * seed[2]), min(1.15 * pr, 1.2 * seed[2])
            cs = list(_hough(roi, lo, hi, min_dist=pr, param2=p2))
            if cs:
                cs.sort(key=lambda c: np.hypot(c[0] + x0 - px, c[1] + y0 - py))
                best = cs[0]
                break
        if best is not None:
            cx, cy, cr = best[0] + x0, best[1] + y0, best[2]
            d_h = _near_dist(cx, cy, h_i)
            strayed = d_h is not None and d_h > MAX_HAND_DIST * pr
            if strayed:
                lost = strayed_out = True
            elif np.hypot(cx - px, cy - py) <= win:
                xs[i], ys[i], rs[i] = cx, cy, cr
                seg[i] = cur_seg
                if d_h is not None:
                    hand_d[i] = d_h
                px, py = cx, cy
                last_i, strayed_out = i, False
                # follow slow radius changes (zoom), but never drift far from the seed size
                pr = float(np.clip(0.8 * pr + 0.2 * cr, 0.8 * seed[2], 1.2 * seed[2]))
                miss = 0
                continue
        miss += 1
        if progress and i % 30 == 0:
            progress(i, n)
    drop_inconsistent_segments(xs, ys, rs, seg, pr, info.fps, hand_d)
    found = ~np.isnan(xs)
    refined = refine_radius(info, xs, ys, rs)
    if found.any():
        # keep per-frame changes (zoom) but correct the Hough bias. The seed radius is a
        # median over the whole clip, so the final size stays close to it: Hough runs ~5%
        # small, but an edge measured much further out is the rack or another plate.
        med = np.nanmedian(rs[found])
        target = refined if refined is not None else med
        target = float(np.clip(target, 0.95 * seed[2], 1.12 * seed[2]))
        rs = rs * (target / med)
    return make_track(xs, ys, rs, info.fps, "plate")


def drop_inconsistent_segments(xs, ys, rs, seg, r: float, fps: float,
                               hand_d: np.ndarray | None = None) -> None:
    """After a full-frame search the tracker may pick up a different circle. Where one
    stretch of tracking ends and the next starts further away than the bar could have moved
    in the time between, one of them may be the wrong circle (in place):
    - with hand positions (hand_d: per-frame distance to the nearest wrist), drop the stretch
      that stays clearly further from the hands; if both stay as close (a camera that moved
      between them), keep both;
    - without them, drop the shorter."""
    def hand(s):
        if hand_d is None:
            return np.nan
        v = hand_d[seg == s]
        return float(np.nanmedian(v)) / r if np.isfinite(v).any() else np.nan
    kept = set()
    while True:
        ids = [s for s in np.unique(seg[seg >= 0])]
        spans = []
        for s in ids:
            f = np.where(seg == s)[0]
            spans.append((f[0], f[-1], len(f), s))
        spans.sort()
        changed = False
        for (a0, a1, na, sa), (b0, b1, nb, sb) in zip(spans[:-1], spans[1:]):
            jump = np.hypot(xs[b0] - xs[a1], ys[b0] - ys[a1])
            allowed = r * (0.5 + 4.0 * (b0 - a1) / fps)  # bars average well under 1 m/s
            if jump > allowed and (sa, sb) not in kept:
                ha, hb = hand(sa), hand(sb)
                if np.isfinite(ha) and np.isfinite(hb):
                    if max(ha, hb) < 0.8 or max(ha, hb) < 1.5 * min(ha, hb):
                        kept.add((sa, sb))  # both by the hands: the camera moved
                        continue
                    drop = sa if ha > hb else sb
                else:
                    drop = sa if na < nb else sb
                k = seg == drop
                xs[k] = ys[k] = rs[k] = np.nan
                seg[k] = -1
                changed = True
                break
        if not changed:
            return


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


def from_wrists(wrist_xy: np.ndarray, fps: float, source: str = "wrist") -> BarTrack:
    """Fallback when no plate is visible: the hands hold the bar (or, in a squat, the
    shoulders carry it)."""
    return make_track(wrist_xy[:, 0], wrist_xy[:, 1], np.full(len(wrist_xy), np.nan), fps, source)


def moves_with_body(plate_y: np.ndarray, body_y: np.ndarray, torso: float) -> bool:
    """Whether a tracked circle moves up and down with the body point that carries the bar
    the whole time (the shoulders in a squat; the hands let go between reps in other lifts,
    so they can't be used). A circle that doesn't (plates stored on the rack while squatting
    an empty bar) is not on the bar. On test clips: plate on the bar 0.88 correlation,
    1.33x the shoulders' travel; stored plates 0.22-0.63, up to 2.1x. True when it can't be
    told (the body hardly moves, or too few frames)."""
    ok = np.isfinite(plate_y) & np.isfinite(body_y)
    if ok.sum() < 10 or not np.isfinite(torso):
        return True
    a, b = plate_y[ok], body_y[ok]
    body_range = np.percentile(b, 95) - np.percentile(b, 5)
    if body_range < 0.15 * torso:
        return True
    plate_range = np.percentile(a, 95) - np.percentile(a, 5)
    if np.std(a) == 0:
        return False
    corr = float(np.corrcoef(a, b)[0, 1])
    return corr >= 0.7 and 0.5 <= plate_range / body_range <= 1.8


def stabilize(track: BarTrack, cam, fps: float) -> BarTrack:
    """Re-express the raw track in the camera-steady (frame 0) coordinates."""
    raw = track.raw
    xy = cam.apply(raw[:, :2])
    r = raw[:, 2] * cam.scale()
    return make_track(xy[:, 0], xy[:, 1], r, fps, track.source)


# ---- following the end of the bar (an empty bar, or no plate in view) ----------------
# The user taps the end of the bar (the sleeve tip nearest the camera) in the first frame.
# It is followed by template matching against two templates, the tapped one and the last
# good match (the sleeve changes look as the bar tilts and moves), in a window around
# where it was heading. Sizes are fractions of the frame's long side, so the browser
# version (smaller frames) behaves the same.
END_PATCH = 0.022    # template half-size
END_SEARCH = 3.0     # search window half-size, in template half-sizes
END_MAX_SEARCH = 8.0  # ... widened while lost, up to this
END_ACCEPT = 0.5     # match score to accept
END_UPDATE = 0.7     # ... and to refresh the last-good template


def _patch(g: np.ndarray, x: float, y: float, h: int) -> np.ndarray | None:
    x, y = int(round(x)), int(round(y))
    if x - h < 0 or y - h < 0 or x + h + 1 > g.shape[1] or y + h + 1 > g.shape[0]:
        return None
    return g[y - h:y + h + 1, x - h:x + h + 1]


class BarEndTracker:
    def __init__(self, x: float, y: float, size: tuple[int, int]):
        self.h = max(6, int(round(END_PATCH * max(size))))
        self.pos = (float(x), float(y))
        self.vel = (0.0, 0.0)
        self.t0 = self.tl = None
        self.misses = 0

    def step(self, g: np.ndarray) -> tuple[float, float, float]:
        """g: grayscale frame. Returns (x, y, score); x, y NaN when not found."""
        h = self.h
        if self.t0 is None:
            # first frame: take the template at the tap (clamped inside the frame)
            x = min(max(self.pos[0], h), g.shape[1] - h - 1)
            y = min(max(self.pos[1], h), g.shape[0] - h - 1)
            self.t0 = self.tl = _patch(g, x, y, h).copy()
            self.pos = (x, y)
            return x, y, 1.0
        px, py = self.pos[0] + self.vel[0], self.pos[1] + self.vel[1]
        s = int(round(h * min(END_MAX_SEARCH, END_SEARCH * (1 + 0.5 * self.misses))))
        x0, y0 = int(max(0, round(px) - s - h)), int(max(0, round(py) - s - h))
        x1, y1 = int(min(g.shape[1], round(px) + s + h + 1)), int(min(g.shape[0], round(py) + s + h + 1))
        win = g[y0:y1, x0:x1]
        best = (-1.0, None)
        if win.shape[0] > 2 * h + 1 and win.shape[1] > 2 * h + 1:
            for t in (self.t0, self.tl):
                r = cv2.matchTemplate(win, t, cv2.TM_CCOEFF_NORMED)
                _, mv, _, ml = cv2.minMaxLoc(r)
                if mv > best[0]:
                    best = (mv, (x0 + ml[0] + h, y0 + ml[1] + h))
        score, at = best
        if at is None or score < END_ACCEPT:
            self.misses += 1
            self.vel = (0.5 * self.vel[0], 0.5 * self.vel[1])
            return float("nan"), float("nan"), max(score, 0.0)
        x, y = float(at[0]), float(at[1])
        # velocity from the last found position (damped: the bar turns around at each end)
        k = 1 + self.misses
        self.vel = (0.5 * (x - self.pos[0]) / k, 0.5 * (y - self.pos[1]) / k)
        self.pos = (x, y)
        self.misses = 0
        if score >= END_UPDATE:
            p = _patch(g, x, y, h)
            if p is not None:
                self.tl = p.copy()
        return x, y, float(score)


def track_bar_end(info: VideoInfo, x: float, y: float) -> BarTrack:
    """Follow the end of the bar from a point the user tapped in the first frame."""
    tr = BarEndTracker(x, y, (info.width, info.height))
    xs, ys = np.full(info.n_frames, np.nan), np.full(info.n_frames, np.nan)
    for i, frame in frames(info.path):
        if i >= info.n_frames:
            break
        xs[i], ys[i], _ = tr.step(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))
    t = make_track(xs, ys, np.full(info.n_frames, np.nan), info.fps, "bar end")
    t.mark_r = tr.h  # how much to leave out of the camera-motion estimate around it
    return t


def end_vs_body(end_xy: np.ndarray, carrier_xy: np.ndarray, torso: float) -> dict:
    """Compare the bar end with the body point that carries the bar (shoulders in a squat,
    hands otherwise). Unless the camera looks straight along the bar (a true side view),
    the bar's end is nearer the camera than the body, so it looks bigger and moves further
    in the picture: `mag` is how much further (slope of its height against the carrier's;
    None when it can't be told). `offset` is how far it sits to the side of the carrier,
    in torso lengths: about 0 in a side view, large when the camera looks along the body
    from behind or in front (then forward/back can't be measured)."""
    out = {"mag": None, "offset": None}
    ok = np.all(np.isfinite(end_xy), axis=1) & np.all(np.isfinite(carrier_xy), axis=1)
    if ok.sum() < 10 or not np.isfinite(torso) or torso <= 0:
        return out
    e, c = end_xy[ok], carrier_xy[ok]
    out["offset"] = float(np.median(np.abs(e[:, 0] - c[:, 0]))) / torso
    if np.percentile(c[:, 1], 95) - np.percentile(c[:, 1], 5) < 0.15 * torso or np.std(e[:, 1]) == 0:
        return out
    if np.corrcoef(e[:, 1], c[:, 1])[0, 1] < 0.8:
        return out
    a = float(np.polyfit(c[:, 1], e[:, 1], 1)[0])
    if 0.6 <= a <= 3.0:
        out["mag"] = a
    return out


def rescale(track: BarTrack, k: float, fps: float) -> BarTrack:
    """Shrink a track's movement by k about its first position (bar end -> body depth)."""
    raw = track.raw.copy()
    ok = np.where(np.all(np.isfinite(raw[:, :2]), axis=1))[0]
    if not len(ok):
        return track
    a = raw[ok[0], :2]
    raw[:, :2] = a + (raw[:, :2] - a) / k
    t = make_track(raw[:, 0], raw[:, 1], raw[:, 2], fps, track.source)
    if hasattr(track, "mark_r"):
        t.mark_r = track.mark_r
    return t
